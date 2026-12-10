// Weather for the front desk: current conditions at the hotel from Open-Meteo,
// which needs no API key. A result is cached for 30 minutes so a lobby screen
// does not call the internet on every refresh, and a failed call never blocks
// the dashboard.

const express = require('express');
const router = express.Router();
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');

const CACHE_MS = 30 * 60 * 1000;
const cache = new Map();

const WEATHER_API_BASE = () => process.env.WEATHER_API_BASE || 'https://api.open-meteo.com';
const GEOCODE_API_BASE = () => process.env.WEATHER_GEOCODE_BASE || 'https://geocoding-api.open-meteo.com';

const WEATHER_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Light showers', 81: 'Showers', 82: 'Heavy showers',
  85: 'Snow showers', 86: 'Heavy snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail'
};

function describe(code) {
  return WEATHER_CODES[Number(code)] || 'Unknown';
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Weather service returned ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function geocode(property) {
  if (Number.isFinite(Number(property.weather_lat)) && Number.isFinite(Number(property.weather_lon)) &&
      property.weather_lat !== null && property.weather_lon !== null) {
    return {
      latitude: Number(property.weather_lat),
      longitude: Number(property.weather_lon),
      place: property.weather_place || property.city || property.name
    };
  }
  const name = String(property.city || property.name || '').trim();
  if (!name) throw new Error('The property has no city. Set a location for the weather.');
  const url = `${GEOCODE_API_BASE()}/v1/search?name=${encodeURIComponent(name)}&count=1&language=en&format=json`;
  const data = await fetchJson(url);
  const hit = data && Array.isArray(data.results) ? data.results[0] : null;
  if (!hit) throw new Error(`The city "${name}" was not found. Set the weather location as an administrator.`);
  return { latitude: Number(hit.latitude), longitude: Number(hit.longitude), place: hit.name || name };
}

router.get('/', authenticateToken, async (req, res) => {
  const propertyId = req.user.property_id;
  const force = req.query.refresh === '1';
  const cached = cache.get(propertyId);
  if (!force && cached && Date.now() - cached.at < CACHE_MS) {
    return res.json({ success: true, cached: true, ...cached.data });
  }
  try {
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const location = await geocode(property);
    const url = `${WEATHER_API_BASE()}/v1/forecast?latitude=${location.latitude}&longitude=${location.longitude}` +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=3&timezone=auto';
    const data = await fetchJson(url);
    const payload = {
      place: location.place,
      latitude: location.latitude,
      longitude: location.longitude,
      current: {
        temperature: data.current ? data.current.temperature_2m : null,
        feels_like: data.current ? data.current.apparent_temperature : null,
        humidity: data.current ? data.current.relative_humidity_2m : null,
        wind_speed: data.current ? data.current.wind_speed_10m : null,
        weather_code: data.current ? data.current.weather_code : null,
        description: describe(data.current ? data.current.weather_code : null)
      },
      daily: data.daily ? data.daily.time.map((day, index) => ({
        date: day,
        weather_code: data.daily.weather_code[index],
        description: describe(data.daily.weather_code[index]),
        max: data.daily.temperature_2m_max[index],
        min: data.daily.temperature_2m_min[index]
      })) : [],
      fetched_at: new Date().toISOString()
    };
    cache.set(propertyId, { at: Date.now(), data: payload });
    res.json({ success: true, cached: false, ...payload });
  } catch (err) {
    // A hotel without internet still gets a working dashboard. The last good
    // reading is better than an error box.
    if (cached) return res.json({ success: true, cached: true, stale: true, ...cached.data });
    res.json({ success: false, error: err.message || 'Weather is not available right now.' });
  }
});

// Only an administrator may move the hotel marker used for the weather.
router.patch('/location', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const body = req.body || {};
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      return res.status(400).json({ success: false, error: 'Latitude must be between -90 and 90.' });
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      return res.status(400).json({ success: false, error: 'Longitude must be between -180 and 180.' });
    }
    await db.run(
      'UPDATE properties SET weather_lat = ?, weather_lon = ?, weather_place = ? WHERE id = ?',
      [latitude, longitude, String(body.place || '').trim() || null, req.user.property_id]
    );
    cache.delete(req.user.property_id);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'property.weather_location_updated',
      entityType: 'property',
      entityId: req.user.property_id,
      details: { latitude, longitude, place: body.place || null },
      req
    });
    res.json({ success: true, message: 'Weather location saved' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

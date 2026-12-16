// Weather for the front desk: current conditions at the hotel from Open-Meteo,
// which needs no API key. A result is cached for 30 minutes so a lobby screen
// does not call the internet on every refresh, and a failed call never blocks
// the dashboard.

const express = require('express');
const router = express.Router();
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const { buildAddressCandidates } = require('../../services/weather-location');

const CACHE_MS = 30 * 60 * 1000;
const cache = new Map();

const WEATHER_API_BASE = () => process.env.WEATHER_API_BASE || 'https://api.open-meteo.com';
const MARINE_API_BASE = () => process.env.WEATHER_MARINE_BASE || 'https://marine-api.open-meteo.com';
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
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Weather service returned ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function num(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function addressText(property) {
  return [property.address, property.city, property.state, property.country]
    .map(part => String(part || '').trim())
    .filter(Boolean)
    .join(', ');
}

// Open-Meteo geocoding searches place names. Try the full hotel address first,
// then the city, so a street line that is not in the place database still falls
// back to the correct town.
async function geocodeAddress(property) {
  // City and state are tried first when present. When they are empty, the
  // place names inside the full address are tried (most specific to broadest),
  // so an address like "12 MG Road, Bengaluru, Karnataka 560001" still finds
  // the weather location without a city or state field.
  const candidates = buildAddressCandidates(property);
  const full = addressText(property);
  const city = String(property.city || '').trim();
  if (!candidates.length) {
    throw new Error('The hotel has no address or city. Add the address in Settings so the weather can find the hotel.');
  }

  const country = String(property.country || '').trim().toLowerCase();
  const state = String(property.state || '').trim().toLowerCase();
  let lastError = null;
  // Try a few candidates only. A long list of failed lookups made the
  // dashboard weather card wait too long on a slow or offline connection.
  for (const candidate of candidates.slice(0, 4)) {
    const url = `${GEOCODE_API_BASE()}/v1/search?name=${encodeURIComponent(candidate.text)}&count=5&language=en&format=json`;
    try {
      const data = await fetchJson(url);
      const results = data && Array.isArray(data.results) ? data.results : [];
      if (!results.length) continue;
      const sameCountry = results.filter(hit => !country || String(hit.country || '').toLowerCase() === country);
      const pool = sameCountry.length ? sameCountry : results;
      const sameState = pool.filter(hit => !state || String(hit.admin1 || '').toLowerCase() === state);
      const hit = (sameState.length ? sameState : pool)[0];
      return {
        latitude: Number(hit.latitude),
        longitude: Number(hit.longitude),
        place: [hit.name, hit.admin1, hit.country].filter(Boolean).join(', '),
        source: candidate.mode
      };
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  throw new Error(`The address "${full || city || String(property.address || '')}" was not found. Set exact coordinates in the weather panel, or check the city and country in Settings.`);
}

async function geocode(property) {
  if (property.weather_lat !== null && property.weather_lat !== undefined &&
      property.weather_lon !== null && property.weather_lon !== undefined &&
      Number.isFinite(Number(property.weather_lat)) && Number.isFinite(Number(property.weather_lon))) {
    return {
      latitude: Number(property.weather_lat),
      longitude: Number(property.weather_lon),
      place: property.weather_place || property.city || property.name,
      source: 'saved'
    };
  }
  return geocodeAddress(property);
}

// A local estimate only. It is not an official cyclone warning. The score uses
// gusts, CAPE (storm energy) and the pressure fall in the next 24 hours.
function cyclonePotential(current, hourly) {
  const gust = num(current.wind_gusts) || num(current.wind_speed) || 0;
  const capeValues = (hourly && hourly.cape ? hourly.cape : []).slice(0, 24).map(Number).filter(Number.isFinite);
  const pressureValues = (hourly && hourly.pressure_msl ? hourly.pressure_msl : []).slice(0, 24).map(Number).filter(Number.isFinite);
  const cape = capeValues.length ? Math.max(...capeValues) : 0;
  const pressureNow = num(current.pressure_msl);
  const pressureMin = pressureValues.length ? Math.min(...pressureValues) : null;
  const pressureDrop = pressureNow !== null && pressureMin !== null ? pressureNow - pressureMin : 0;

  let score = 0;
  const reasons = [];
  if (gust >= 90) { score += 3; reasons.push(`very strong gusts near ${Math.round(gust)} km/h`); }
  else if (gust >= 62) { score += 2; reasons.push(`strong gusts near ${Math.round(gust)} km/h`); }
  else if (gust >= 45) { score += 1; reasons.push(`fresh gusts near ${Math.round(gust)} km/h`); }
  if (cape >= 2500) { score += 2; reasons.push(`high storm energy (CAPE ${Math.round(cape)} J/kg)`); }
  else if (cape >= 1000) { score += 1; reasons.push(`moderate storm energy (CAPE ${Math.round(cape)} J/kg)`); }
  if (pressureDrop >= 6) { score += 2; reasons.push(`pressure falling ${pressureDrop.toFixed(1)} hPa in 24 hours`); }
  else if (pressureDrop >= 3) { score += 1; reasons.push(`pressure falling ${pressureDrop.toFixed(1)} hPa in 24 hours`); }

  const level = score >= 5 ? 'high' : score >= 3 ? 'watch' : 'low';
  return {
    level,
    label: level === 'high' ? 'High potential' : level === 'watch' ? 'Watch' : 'Low',
    score,
    reasons: reasons.length ? reasons : ['no strong wind, storm energy or pressure fall is expected'],
    note: 'Local estimate from Open-Meteo data. It is not an official cyclone warning. Follow the India Meteorological Department for official alerts.'
  };
}

async function loadMarine(latitude, longitude) {
  try {
    const url = `${MARINE_API_BASE()}/v1/marine?latitude=${latitude}&longitude=${longitude}` +
      '&current=wave_height,wave_direction,wave_period,sea_level_height_msl' +
      '&daily=wave_height_max,wave_direction_dominant,wave_period_max' +
      '&timezone=auto&forecast_days=3';
    const data = await fetchJson(url, 5000);
    if (!data || !data.current) return null;
    const daily = data.daily || {};
    const days = Array.isArray(daily.time) ? daily.time.map((date, index) => ({
      date,
      wave_max: num(daily.wave_height_max ? daily.wave_height_max[index] : null),
      wave_direction: num(daily.wave_direction_dominant ? daily.wave_direction_dominant[index] : null),
      wave_period: num(daily.wave_period_max ? daily.wave_period_max[index] : null)
    })) : [];
    const sea = num(data.current.sea_level_height_msl);
    const wave = num(data.current.wave_height);
    const period = num(data.current.wave_period);
    // An inland point comes back as zero, not as an error. Show "no marine
    // point" instead of a fake calm sea in the middle of a city.
    if (![sea, wave, period].some(value => value !== null && value !== 0)) return null;
    return {
      sea_level_height: sea,
      wave_height: wave,
      wave_direction: num(data.current.wave_direction),
      wave_period: period,
      daily: days
    };
  } catch (err) {
    // An inland hotel has no marine point. This is not an error for the PMS.
    return null;
  }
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
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,dew_point_2m,precipitation,rain,showers,snowfall,' +
      'weather_code,cloud_cover,pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility,is_day' +
      '&hourly=pressure_msl,cape,wind_gusts_10m,temperature_2m,precipitation' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_sum,' +
      'precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max' +
      '&forecast_days=7&timezone=auto';
    const data = await fetchJson(url);
    const currentRaw = data.current || {};
    const dailyRaw = data.daily || {};
    const hourlyRaw = data.hourly || {};

    const days = Array.isArray(dailyRaw.time) ? dailyRaw.time.map((day, index) => ({
      date: day,
      weather_code: num(dailyRaw.weather_code ? dailyRaw.weather_code[index] : null),
      description: describe(dailyRaw.weather_code ? dailyRaw.weather_code[index] : null),
      max: num(dailyRaw.temperature_2m_max ? dailyRaw.temperature_2m_max[index] : null),
      min: num(dailyRaw.temperature_2m_min ? dailyRaw.temperature_2m_min[index] : null),
      sunrise: dailyRaw.sunrise ? dailyRaw.sunrise[index] : null,
      sunset: dailyRaw.sunset ? dailyRaw.sunset[index] : null,
      uv_index: num(dailyRaw.uv_index_max ? dailyRaw.uv_index_max[index] : null),
      precipitation: num(dailyRaw.precipitation_sum ? dailyRaw.precipitation_sum[index] : null),
      rain_chance: num(dailyRaw.precipitation_probability_max ? dailyRaw.precipitation_probability_max[index] : null),
      wind_max: num(dailyRaw.wind_speed_10m_max ? dailyRaw.wind_speed_10m_max[index] : null),
      gust_max: num(dailyRaw.wind_gusts_10m_max ? dailyRaw.wind_gusts_10m_max[index] : null)
    })) : [];

    const hourly = Array.isArray(hourlyRaw.time) ? hourlyRaw.time.slice(0, 24).map((time, index) => ({
      time,
      pressure_msl: num(hourlyRaw.pressure_msl ? hourlyRaw.pressure_msl[index] : null),
      cape: num(hourlyRaw.cape ? hourlyRaw.cape[index] : null),
      gust: num(hourlyRaw.wind_gusts_10m ? hourlyRaw.wind_gusts_10m[index] : null),
      temperature: num(hourlyRaw.temperature_2m ? hourlyRaw.temperature_2m[index] : null),
      precipitation: num(hourlyRaw.precipitation ? hourlyRaw.precipitation[index] : null)
    })) : [];

    const current = {
      temperature: num(currentRaw.temperature_2m),
      feels_like: num(currentRaw.apparent_temperature),
      humidity: num(currentRaw.relative_humidity_2m),
      dew_point: num(currentRaw.dew_point_2m),
      precipitation: num(currentRaw.precipitation),
      rain: num(currentRaw.rain),
      showers: num(currentRaw.showers),
      snowfall: num(currentRaw.snowfall),
      cloud_cover: num(currentRaw.cloud_cover),
      pressure_msl: num(currentRaw.pressure_msl),
      surface_pressure: num(currentRaw.surface_pressure),
      wind_speed: num(currentRaw.wind_speed_10m),
      wind_direction: num(currentRaw.wind_direction_10m),
      wind_gusts: num(currentRaw.wind_gusts_10m),
      visibility: num(currentRaw.visibility),
      is_day: num(currentRaw.is_day),
      weather_code: num(currentRaw.weather_code),
      description: describe(currentRaw.weather_code)
    };

    const marine = await loadMarine(location.latitude, location.longitude);
    const cyclone = cyclonePotential(current, hourlyRaw);
    const today = days[0] || {};
    const payload = {
      place: location.place,
      latitude: location.latitude,
      longitude: location.longitude,
      location_source: location.source,
      address: addressText(property),
      timezone: data.timezone || null,
      elevation: num(data.elevation),
      current,
      today: {
        max: today.max === undefined ? null : today.max,
        min: today.min === undefined ? null : today.min,
        sunrise: today.sunrise || null,
        sunset: today.sunset || null,
        uv_index: today.uv_index === undefined ? null : today.uv_index,
        rain_chance: today.rain_chance === undefined ? null : today.rain_chance,
        precipitation: today.precipitation === undefined ? null : today.precipitation,
        wind_max: today.wind_max === undefined ? null : today.wind_max,
        gust_max: today.gust_max === undefined ? null : today.gust_max
      },
      daily: days,
      hourly,
      marine,
      cyclone,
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

// Find the hotel from the address saved in Settings and keep the result. This
// gives an administrator one button instead of typing coordinates.
router.post('/location/from-address', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const location = await geocodeAddress(property);
    await db.run(
      'UPDATE properties SET weather_lat = ?, weather_lon = ?, weather_place = ? WHERE id = ?',
      [location.latitude, location.longitude, location.place, req.user.property_id]
    );
    cache.delete(req.user.property_id);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'property.weather_location_from_address',
      entityType: 'property',
      entityId: req.user.property_id,
      details: { latitude: location.latitude, longitude: location.longitude, place: location.place, source: location.source },
      req
    });
    res.json({ success: true, message: `Weather location set to ${location.place}.`, location });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;

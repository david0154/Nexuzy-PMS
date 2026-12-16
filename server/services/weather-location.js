// Builds geocoding search candidates from the hotel address.
// Open-Meteo geocoding works best with a place name (city / district / state),
// not a full street line. When city and state are empty but the full address
// has everything, the address is split into parts and the place names are
// tried from most specific to broadest.
function cleanPart(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/[|;]+/g, ',')
    .trim();
}

function isPlaceName(part) {
  if (!part || part.length < 2 || part.length > 80) return false;
  // A pincode, house number or flat number is not a place name.
  if (/^\d+([\s-]\d+)*$/.test(part)) return false;
  if (/^(india|bharat)$/i.test(part)) return false;
  const letters = part.replace(/[^A-Za-z\u00C0-\uFFFF]/g, '');
  return letters.length >= 2;
}

function splitAddress(address) {
  return cleanPart(address)
    .split(/[,\n\r\t]+/)
    .map(cleanPart)
    .filter(Boolean);
}

function buildAddressCandidates(property) {
  const prop = property || {};
  const city = cleanPart(prop.city);
  const state = cleanPart(prop.state);
  const country = cleanPart(prop.country);
  const name = cleanPart(prop.name);
  const address = cleanPart(prop.address);
  const parts = splitAddress(address);
  const placeParts = parts.filter(isPlaceName);
  const raw = [];

  const push = (text, mode) => {
    const value = cleanPart(text).replace(/,\s*$/, '');
    if (!value) return;
    const key = value.toLowerCase();
    if (raw.some(item => item.text.toLowerCase() === key)) return;
    raw.push({ text: value, mode });
  };

  // City and state are the most reliable place names when they are filled.
  if (city) {
    if (state) push(`${city}, ${state}`, 'city_state');
    if (country && country.toLowerCase() !== 'india') push(`${city}, ${country}`, 'city_country');
    push(city, 'city');
  }
  if (state) {
    if (country && country.toLowerCase() !== 'india') push(`${state}, ${country}`, 'state_country');
    push(state, 'state');
  }

  // Full address without a trailing pincode, then the meaningful place names
  // found inside the address (from the end: usually state, city, locality).
  const addressNoPin = parts.filter(part => !/^\d{5,6}$/.test(part)).join(', ');
  if (addressNoPin && addressNoPin !== address) push(addressNoPin, 'address');
  if (address && parts.length <= 1) push(address, 'address');

  // Address fallbacks when the city/state fields are blank or incomplete.
  const reversed = [...placeParts].reverse();
  if (reversed.length >= 2) push(`${reversed[1]}, ${reversed[0]}`, 'address_tail');
  for (const part of reversed) push(part, 'address_part');
  // Then try pairs from the front (locality + city) for short addresses.
  if (placeParts.length >= 2) push(`${placeParts[0]}, ${placeParts[1]}`, 'address_head');
  // Keep the full address as a last network attempt when place names fail.
  if (address && parts.length > 1) push(address, 'address_full');
  if (name) push(name, 'name');

  return raw.slice(0, 10);
}

module.exports = { buildAddressCandidates, splitAddress, isPlaceName };

import fs from 'node:fs';
import path from 'node:path';
import { resolveAircraftCountry, decodeCallsign } from '../public/aviation-meta.js';

const OPENSKY_STATES_URL = 'https://opensky-network.org/api/states/all';
const OPENSKY_OAUTH_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const ADSBFI_BASE_URL = 'https://opendata.adsb.fi/api/v3';
const ADSBFI_V2_BASE_URL = 'https://opendata.adsb.fi/api/v2';
const ADSBLOL_BASE_URL = 'https://api.adsb.lol/v2';
const FLYITALY_GLOBAL_URL = 'https://api.flyitalyadsb.com/v2/lat/0/lon/0/dist/20040';
const UPSTASH_WARMSTART_KEY = 'aeroglobe:live_warmstart:v1';
const MAX_WARMSTART_FLIGHTS = 3000;

const USER_AGENT = 'AeroGlobe3D/1.5 (+https://github.com/knoxxr/flight-tracker-3d)';

// 96-cell seamless global grid (~463km / 250NM radius overlapping circles) covering:
// - All continents including inland/secondary cities
// - Oceanic island & coastal corridors (North Atlantic, Caribbean, North/South Pacific, Indian Ocean, Mediterranean)
export const GLOBAL_LIVE_HUBS = [
  // East Asia (Korea, Japan, China, Taiwan)
  { id: 'KR-N', name: 'Seoul/Incheon', lat: 37.5, lon: 126.9 },
  { id: 'KR-S', name: 'Busan/Jeju', lat: 34.3, lon: 127.8 },
  { id: 'JP-E', name: 'Tokyo/Kanto', lat: 35.7, lon: 139.8 },
  { id: 'JP-W', name: 'Osaka/Fukuoka', lat: 34.4, lon: 133.5 },
  { id: 'JP-N', name: 'Sapporo/Hokkaido', lat: 43.0, lon: 141.5 },
  { id: 'JP-S', name: 'Okinawa/Ryukyu', lat: 26.2, lon: 127.7 },
  { id: 'CN-N', name: 'Beijing/Tianjin', lat: 39.9, lon: 116.4 },
  { id: 'CN-NE', name: 'Shenyang/Harbin', lat: 43.8, lon: 125.3 },
  { id: 'CN-E', name: 'Shanghai/Nanjing', lat: 31.2, lon: 121.5 },
  { id: 'CN-C', name: 'Wuhan/Zhengzhou', lat: 32.0, lon: 114.0 },
  { id: 'CN-W', name: 'Chengdu/Chongqing', lat: 30.6, lon: 104.1 },
  { id: 'CN-S', name: 'Guangzhou/HongKong', lat: 22.8, lon: 113.6 },
  { id: 'CN-NW', name: 'Xian/Lanzhou', lat: 35.0, lon: 107.0 },
  { id: 'TW', name: 'Taipei/Taiwan', lat: 24.5, lon: 121.0 },

  // Europe (Full Continental + Nordics + Mediterranean + Islands)
  { id: 'UK-S', name: 'London/South UK', lat: 51.5, lon: -0.5 },
  { id: 'UK-N', name: 'Manchester/Scotland', lat: 55.2, lon: -3.2 },
  { id: 'IE', name: 'Dublin/Ireland', lat: 53.3, lon: -7.5 },
  { id: 'FR-N', name: 'Paris/Benelux', lat: 49.5, lon: 3.0 },
  { id: 'FR-S', name: 'Lyon/Marseille', lat: 44.5, lon: 4.5 },
  { id: 'ES-C', name: 'Madrid/Portugal', lat: 40.2, lon: -4.5 },
  { id: 'ES-E', name: 'Barcelona/Balearics', lat: 40.8, lon: 2.2 },
  { id: 'ES-S', name: 'Canary Islands', lat: 28.1, lon: -15.4 },
  { id: 'DE-W', name: 'Frankfurt/Amsterdam', lat: 50.8, lon: 7.2 },
  { id: 'DE-N', name: 'Berlin/Hamburg', lat: 53.0, lon: 12.0 },
  { id: 'DE-S', name: 'Munich/Zurich/Vienna', lat: 47.8, lon: 11.5 },
  { id: 'IT-N', name: 'Milan/Venice', lat: 45.4, lon: 10.5 },
  { id: 'IT-S', name: 'Rome/Naples/Sicily', lat: 40.5, lon: 14.5 },
  { id: 'NO', name: 'Oslo/Bergen', lat: 60.2, lon: 9.0 },
  { id: 'SE', name: 'Stockholm/Gothenburg', lat: 59.3, lon: 17.8 },
  { id: 'FI', name: 'Helsinki/Baltics', lat: 60.3, lon: 25.0 },
  { id: 'PL', name: 'Warsaw/Prague', lat: 51.5, lon: 19.5 },
  { id: 'RO', name: 'Bucharest/Budapest', lat: 45.8, lon: 23.0 },
  { id: 'GR', name: 'Athens/Aegean', lat: 38.0, lon: 23.8 },
  { id: 'TR-W', name: 'Istanbul/Ankara', lat: 40.8, lon: 30.0 },
  { id: 'TR-E', name: 'Antalya/Cyprus', lat: 36.2, lon: 34.0 },

  // North Atlantic Oceanic Corridors
  { id: 'ATL-IS', name: 'Reykjavik/Iceland', lat: 64.0, lon: -22.6 },
  { id: 'ATL-AZ', name: 'Azores/Mid-Atlantic', lat: 38.5, lon: -28.0 },
  { id: 'ATL-GL', name: 'Greenland/Nuuk', lat: 64.2, lon: -51.7 },
  { id: 'ATL-NL', name: 'Newfoundland/Gander', lat: 48.9, lon: -54.6 },
  { id: 'ATL-BM', name: 'Bermuda/W-Atlantic', lat: 32.3, lon: -64.8 },

  // North America (Full Continental USA, Canada, Mexico, Caribbean)
  { id: 'US-NE', name: 'New York/Boston', lat: 41.2, lon: -73.0 },
  { id: 'US-MA', name: 'Washington/Charlotte', lat: 37.2, lon: -78.5 },
  { id: 'US-SE', name: 'Atlanta/Nashville', lat: 34.0, lon: -84.5 },
  { id: 'US-FL', name: 'Miami/Orlando', lat: 27.0, lon: -81.0 },
  { id: 'US-GL', name: 'Chicago/Detroit', lat: 42.0, lon: -86.5 },
  { id: 'US-MN', name: 'Minneapolis/North Plains', lat: 45.0, lon: -94.0 },
  { id: 'US-MW', name: 'Kansas City/St Louis', lat: 38.8, lon: -93.0 },
  { id: 'US-TXN', name: 'Dallas/Oklahoma', lat: 33.2, lon: -97.0 },
  { id: 'US-TXS', name: 'Houston/New Orleans', lat: 29.8, lon: -94.5 },
  { id: 'US-CO', name: 'Denver/Rockies', lat: 39.8, lon: -105.0 },
  { id: 'US-AZ', name: 'Phoenix/Las Vegas', lat: 34.5, lon: -112.8 },
  { id: 'US-UT', name: 'Salt Lake/Idaho', lat: 41.5, lon: -112.0 },
  { id: 'US-SOCAL', name: 'Los Angeles/San Diego', lat: 33.9, lon: -118.2 },
  { id: 'US-NOCAL', name: 'San Francisco/Reno', lat: 38.0, lon: -122.0 },
  { id: 'US-NW', name: 'Seattle/Portland', lat: 46.8, lon: -122.3 },
  { id: 'CA-E', name: 'Toronto/Montreal', lat: 44.5, lon: -77.0 },
  { id: 'CA-W', name: 'Vancouver/Calgary', lat: 50.5, lon: -118.5 },
  { id: 'CA-C', name: 'Winnipeg/Central CA', lat: 49.9, lon: -97.2 },
  { id: 'US-AK', name: 'Anchorage/Alaska', lat: 61.2, lon: -150.0 },
  { id: 'MX-C', name: 'Mexico City/Guadalajara', lat: 19.6, lon: -99.5 },
  { id: 'MX-E', name: 'Cancun/Yucatan', lat: 21.0, lon: -87.0 },
  { id: 'CAR-E', name: 'Puerto Rico/Caribbean', lat: 18.4, lon: -66.0 },
  { id: 'CAR-W', name: 'Panama/Costa Rica', lat: 9.5, lon: -81.0 },

  // Pacific Ocean Corridors & Coastal Gateways
  { id: 'PAC-HI', name: 'Honolulu/Hawaii', lat: 21.3, lon: -157.9 },
  { id: 'PAC-GU', name: 'Guam/Micronesia', lat: 13.5, lon: 144.8 },
  { id: 'PAC-FJ', name: 'Fiji/South Pacific', lat: -17.8, lon: 177.5 },
  { id: 'PAC-PF', name: 'Tahiti/French Polynesia', lat: -17.5, lon: -149.6 },
  { id: 'PAC-JP-E', name: 'East Hokkaido/Kurile Gateway', lat: 43.5, lon: 146.0 },
  { id: 'PAC-AK-W', name: 'Aleutians/Bering Gateway', lat: 53.9, lon: -166.5 },
  { id: 'PAC-CA-W', name: 'California Oceanic Gateway', lat: 35.5, lon: -124.5 },

  // Southeast & South Asia
  { id: 'SEA-VN', name: 'Hanoi/Ho Chi Minh', lat: 14.5, lon: 107.0 },
  { id: 'SEA-TH', name: 'Bangkok/Myanmar', lat: 14.0, lon: 100.5 },
  { id: 'SEA-PH', name: 'Manila/Cebu', lat: 13.0, lon: 122.0 },
  { id: 'SEA-MY', name: 'Singapore/Kuala Lumpur', lat: 2.2, lon: 103.0 },
  { id: 'SEA-IDW', name: 'Jakarta/Java', lat: -6.5, lon: 108.0 },
  { id: 'SEA-IDE', name: 'Bali/Sulawesi', lat: -7.5, lon: 116.0 },
  { id: 'IN-N', name: 'Delhi/North India', lat: 28.5, lon: 77.2 },
  { id: 'IN-W', name: 'Mumbai/Ahmedabad', lat: 19.8, lon: 73.0 },
  { id: 'IN-S', name: 'Bengaluru/Chennai/SriLanka', lat: 12.5, lon: 78.5 },
  { id: 'IN-E', name: 'Kolkata/Dhaka', lat: 22.8, lon: 88.5 },
  { id: 'PK', name: 'Karachi/Lahore', lat: 28.0, lon: 70.0 },

  // Middle East & Indian Ocean
  { id: 'ME-AE', name: 'Dubai/Doha/Muscat', lat: 25.0, lon: 54.5 },
  { id: 'ME-SA', name: 'Riyadh/Jeddah', lat: 24.0, lon: 44.0 },
  { id: 'ME-IL', name: 'Cairo/Amman/Levant', lat: 30.5, lon: 33.5 },
  { id: 'IO-MV', name: 'Maldives/Indian Ocean', lat: 4.2, lon: 73.5 },
  { id: 'IO-MU', name: 'Mauritius/Reunion', lat: -20.3, lon: 57.5 },
  { id: 'ATL-CV', name: 'Cape Verde/South Atlantic Gateway', lat: 16.7, lon: -22.9 },

  // Africa
  { id: 'AF-MA', name: 'Casablanca/Algiers', lat: 34.5, lon: -3.0 },
  { id: 'AF-NG', name: 'Lagos/West Africa', lat: 6.5, lon: 3.4 },
  { id: 'AF-ET', name: 'Addis Ababa/Nairobi', lat: 4.0, lon: 37.8 },
  { id: 'AF-ZA1', name: 'Johannesburg/Pretoria', lat: -26.1, lon: 28.2 },
  { id: 'AF-ZA2', name: 'Cape Town', lat: -33.9, lon: 18.6 },

  // South America
  { id: 'SA-CO', name: 'Bogota/Medellin', lat: 5.0, lon: -74.5 },
  { id: 'SA-PE', name: 'Lima/Quito', lat: -10.0, lon: -77.5 },
  { id: 'SA-BR1', name: 'Sao Paulo/Rio', lat: -23.2, lon: -45.5 },
  { id: 'SA-BR2', name: 'Brasilia/Salvador', lat: -15.0, lon: -44.0 },
  { id: 'SA-AR', name: 'Buenos Aires/Montevideo', lat: -34.6, lon: -58.4 },
  { id: 'SA-CL', name: 'Santiago/Chile', lat: -33.4, lon: -70.7 },

  // Oceania (Australia & New Zealand)
  { id: 'AU-SYD', name: 'Sydney/Brisbane', lat: -31.0, lon: 151.5 },
  { id: 'AU-MEL', name: 'Melbourne/Adelaide', lat: -37.2, lon: 143.0 },
  { id: 'AU-PER', name: 'Perth/West Australia', lat: -31.9, lon: 116.0 },
  { id: 'AU-DRW', name: 'Darwin/Timor Sea Gateway', lat: -12.4, lon: 130.9 },
  { id: 'NZ', name: 'Auckland/Wellington', lat: -38.5, lon: 175.0 }
];

/**
 * Parse a raw 17-element OpenSky state vector array into a normalized live ADS-B flight object.
 */
export function parseOpenSkyStateVector(vec, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(vec) || vec.length < 12) return null;
  const lon = vec[5];
  const lat = vec[6];
  if (typeof lat !== 'number' || typeof lon !== 'number' || Number.isNaN(lat) || Number.isNaN(lon)) {
    return null;
  }

  const icao24 = String(vec[0] || '').trim().toLowerCase();
  if (!icao24) return null;

  const callsign = String(vec[1] || '').trim() || icao24.toUpperCase();
  const country = resolveAircraftCountry(icao24, '', vec[2]);
  const csInfo = decodeCallsign(callsign);
  const lastContact = typeof vec[4] === 'number' ? vec[4] : nowSec;
  const baroAltM = typeof vec[7] === 'number' ? vec[7] : (typeof vec[13] === 'number' ? vec[13] : 0);
  const onGround = Boolean(vec[8]);
  const velocityMs = typeof vec[9] === 'number' ? vec[9] : 0;
  const heading = typeof vec[10] === 'number' ? ((vec[10] % 360) + 360) % 360 : 0;
  const verticalRateMs = typeof vec[11] === 'number' ? vec[11] : 0;
  const squawk = vec[14] ? String(vec[14]).trim() : '----';

  const altitudeM = Math.max(0, Math.round(baroAltM));
  const altitudeFt = Math.round(altitudeM * 3.28084);
  const speedKts = Math.round(velocityMs * 1.94384);
  const speedKmh = Math.round(velocityMs * 3.6);
  const verticalRateFpm = Math.round(verticalRateMs * 196.85);

  const geomAltM = typeof vec[13] === 'number' ? Math.max(0, Math.round(vec[13])) : null;
  const altGeomFt = geomAltM !== null ? Math.round(geomAltM * 3.28084) : null;
  const posSourceMap = { 0: 'ADS-B', 1: 'ASTERIX', 2: 'MLAT', 3: 'FLARM' };
  const positionSource = typeof vec[16] === 'number' ? (posSourceMap[vec[16]] || 'ADS-B') : 'ADS-B';

  return {
    icao24,
    callsign,
    iataFlight: csInfo?.iataFlight || null,
    airlineName: csInfo?.airlineKo || csInfo?.airlineEn || null,
    originCountry: country.nameKo,
    countryFlag: country.flag,
    countryIso: country.iso,
    aircraftType: 'ADS-B',
    aircraftLabel: 'Live Transponder',
    registration: icao24.toUpperCase(),
    squawk,
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    altitudeM,
    altitudeFt,
    altGeomFt,
    speedMs: Number(velocityMs.toFixed(1)),
    speedKts,
    speedKmh,
    heading: Number(heading.toFixed(1)),
    verticalRateMs: Number(verticalRateMs.toFixed(2)),
    verticalRateFpm,
    onGround,
    positionSource,
    category: null,
    mach: null,
    ias: null,
    tas: null,
    navAltFt: null,
    navQnh: null,
    oat: null,
    windDir: null,
    windSpeedKts: null,
    emergency: null,
    year: null,
    rssi: null,
    messages: null,
    source: 'opensky',
    lastContact
  };
}

/**
 * Parse an ADS-B Exchange v2 / adsb.fi v3 / adsb.lol v2 / FlyItalyADSB aircraft object.
 */
export function parseAdsbFiAircraft(ac, nowSec = Math.floor(Date.now() / 1000), source = 'adsbfi') {
  if (!ac || typeof ac.lat !== 'number' || typeof ac.lon !== 'number') return null;
  if (Number.isNaN(ac.lat) || Number.isNaN(ac.lon)) return null;
  const icao24 = String(ac.hex || '').trim().toLowerCase();
  if (!icao24) return null;

  const speedKts = typeof ac.gs === 'number' ? Math.round(ac.gs) : 0;
  const onGround = ac.alt_baro === 'ground' || (ac.alt_baro === 0 && speedKts < 45);
  const altFtRaw = typeof ac.alt_baro === 'number'
    ? ac.alt_baro
    : (typeof ac.alt_geom === 'number' ? ac.alt_geom : 0);
  const altitudeFt = Math.max(0, Math.round(altFtRaw));
  const altitudeM = Math.round(altitudeFt * 0.3048);
  const altGeomFt = typeof ac.alt_geom === 'number' ? Math.max(0, Math.round(ac.alt_geom)) : null;

  const speedMs = Number((speedKts * 0.514444).toFixed(1));
  const speedKmh = Math.round(speedKts * 1.852);
  const heading = typeof ac.track === 'number'
    ? ((ac.track % 360) + 360) % 360
    : (typeof ac.true_heading === 'number' ? ((ac.true_heading % 360) + 360) % 360 : 0);
  const verticalRateFpm = typeof ac.baro_rate === 'number'
    ? Math.round(ac.baro_rate)
    : (typeof ac.geom_rate === 'number' ? Math.round(ac.geom_rate) : 0);
  const verticalRateMs = Number((verticalRateFpm * 0.00508).toFixed(2));

  const callsign = String(ac.flight || '').trim() || String(ac.r || '').trim() || icao24.toUpperCase();
  const registration = String(ac.r || icao24.toUpperCase()).trim();
  const country = resolveAircraftCountry(icao24, registration, '');
  const csInfo = decodeCallsign(callsign);
  const seenSec = typeof ac.seen_pos === 'number'
    ? Math.round(ac.seen_pos)
    : (typeof ac.seen === 'number' ? Math.round(ac.seen) : 0);

  const navAltFt = typeof ac.nav_altitude_mcp === 'number'
    ? Math.round(ac.nav_altitude_mcp)
    : (typeof ac.nav_altitude_fms === 'number' ? Math.round(ac.nav_altitude_fms) : null);

  return {
    icao24,
    callsign,
    iataFlight: csInfo?.iataFlight || null,
    airlineName: csInfo?.airlineKo || String(ac.ownOp || '').trim() || null,
    originCountry: country.nameKo,
    countryFlag: country.flag,
    countryIso: country.iso,
    aircraftType: String(ac.t || 'ADS-B').trim(),
    aircraftLabel: String(ac.desc || ac.t || 'Live Transponder').trim(),
    registration,
    squawk: ac.squawk ? String(ac.squawk).trim() : '----',
    lat: Number(ac.lat.toFixed(4)),
    lon: Number(ac.lon.toFixed(4)),
    altitudeM,
    altitudeFt,
    altGeomFt,
    speedMs,
    speedKts,
    speedKmh,
    heading: Number(heading.toFixed(1)),
    verticalRateMs,
    verticalRateFpm,
    onGround,
    positionSource: ac.type ? String(ac.type).toUpperCase().replace('_ICAO', '') : 'ADS-B',
    category: ac.category ? String(ac.category).trim() : null,
    mach: typeof ac.mach === 'number' ? Number(ac.mach.toFixed(3)) : null,
    ias: typeof ac.ias === 'number' ? Math.round(ac.ias) : null,
    tas: typeof ac.tas === 'number' ? Math.round(ac.tas) : null,
    navAltFt,
    navQnh: typeof ac.nav_qnh === 'number' ? Number(ac.nav_qnh.toFixed(1)) : null,
    oat: typeof ac.oat === 'number' ? Math.round(ac.oat) : (typeof ac.tat === 'number' ? Math.round(ac.tat) : null),
    windDir: typeof ac.wd === 'number' ? Math.round(ac.wd) : null,
    windSpeedKts: typeof ac.ws === 'number' ? Math.round(ac.ws) : null,
    emergency: ac.emergency && ac.emergency !== 'none' ? String(ac.emergency) : null,
    isMilitary: Boolean((ac.dbFlags || 0) & 1),
    year: ac.year ? String(ac.year).trim() : null,
    rssi: typeof ac.rssi === 'number' ? Number(ac.rssi.toFixed(1)) : null,
    messages: typeof ac.messages === 'number' ? ac.messages : null,
    source,
    lastContact: Math.max(0, nowSec - seenSec)
  };
}

/**
 * Dead-reckon a live ADS-B aircraft position forward by elapsedSec using its groundspeed and true track.
 */
export function deadReckonFlight(flight, elapsedSec) {
  if (!flight || flight.onGround || !flight.speedMs || elapsedSec <= 0 || elapsedSec > 180) {
    return flight;
  }
  const distKm = (flight.speedMs * elapsedSec) / 1000;
  const angularDist = distKm / 6371.0088;
  const bearing = (flight.heading * Math.PI) / 180;
  const lat1 = (flight.lat * Math.PI) / 180;
  const lon1 = (flight.lon * Math.PI) / 180;

  const sinLat2 = Math.sin(lat1) * Math.cos(angularDist) +
    Math.cos(lat1) * Math.sin(angularDist) * Math.cos(bearing);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lon2 = lon1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDist) * Math.cos(lat1),
    Math.cos(angularDist) - Math.sin(lat1) * Math.sin(lat2)
  );

  let nextLon = (lon2 * 180) / Math.PI;
  if (nextLon > 180) nextLon -= 360;
  if (nextLon < -180) nextLon += 360;

  const nextAltM = Math.max(0, Math.round(flight.altitudeM + (flight.verticalRateMs || 0) * elapsedSec));

  return {
    ...flight,
    lat: Number(((lat2 * 180) / Math.PI).toFixed(4)),
    lon: Number(nextLon.toFixed(4)),
    altitudeM: nextAltM,
    altitudeFt: Math.round(nextAltM * 3.28084)
  };
}

export class LiveAdsbClient {
  constructor(options = {}) {
    this.username = options.username || process.env.OPENSKY_USERNAME || '';
    this.password = options.password || process.env.OPENSKY_PASSWORD || '';
    this.clientId = options.clientId || process.env.OPENSKY_CLIENT_ID || '';
    this.clientSecret = options.clientSecret || process.env.OPENSKY_CLIENT_SECRET || '';
    this.flyItalyKey = options.flyItalyKey || process.env.FLYITALY_API_KEY || '';
    this.flyItalyGlobal = String(options.flyItalyGlobal ?? process.env.FLYITALY_GLOBAL ?? '').toLowerCase() === 'true';

    this.pollIntervalMs = Number(options.pollIntervalMs || process.env.OPENSKY_POLL_INTERVAL_MS || 20000);
    // Virtually uncapped so global snapshots show ALL airborne aircraft worldwide
    this.maxFlights = Number(options.maxFlights || process.env.MAX_FLIGHTS || 15000);

    // Single-shot global snapshot caches
    this.cachedOpenSky = [];
    this.lastOpenSkyFetchMs = 0;
    this.lastOpenSkySuccessMs = 0;
    this.openSkyBackoffUntilMs = 0;
    this.lastOpenSkyError = null;
    this.inFlightOpenSky = null;
    this.oauthToken = null;
    this.oauthExpiresAt = 0;

    this.cachedFlyItaly = [];
    this.lastFlyItalyFetchMs = 0;
    this.lastFlyItalySuccessMs = 0;

    // 103-cell seamless global grid aggregator (adsb.fi + adsb.lol) + priority camera queue
    this.hubFlights = new Map(); // icao24 -> { flight, fetchedAt }
    this.scannedCells = new Set();
    this.activeHubCoverage = new Map(); // cellId -> { lat, lon, count, updatedAt }
    this.hubCursor = 0;
    this.priorityQueue = [];
    this.harvesterTimer = null;
    this.harvesterBusy = false;
    this.inFlightBoot = null;
    this.lastClientActivityMs = Date.now();
    this.lastFocusQuery = { lat: null, lon: null, at: 0 };

    // Strict global upstream rate guard (<= 1 req / 1.2s per provider regardless of visitor count)
    this.minProviderIntervalMs = Number(options.minProviderIntervalMs || 1200);
    this.lastAdsbFiCallMs = 0;
    this.lastAdsbLolCallMs = 0;
    this.adsbFiBackoffUntilMs = 0;
    this.adsbLolBackoffUntilMs = 0;
    this.upstreamCallCounts = { opensky: 0, flyitaly: 0, adsbfi: 0, adsblol: 0, singleIcao: 0, special: 0 };

    // Selected-aircraft high-frequency live tracker (4s per-ICAO cache + in-flight dedup)
    this.singleAircraftCache = new Map(); // icao24 -> { at, flight }
    this.singleAircraftInFlight = new Map(); // icao24 -> Promise

    // Global special feeds (adsb.lol /v2/mil & /v2/sqk/7700,7600,7500)
    this.specialFeedTimer = null;
    this.specialFeedBusy = false;
    this.specialFeedCycle = 0;
    this.specialFeeds = { milCount: 0, emergencyCount: 0, lastAt: null };

    // 1-second cold-boot warm-start persistence (Upstash Redis 5-min TTL + optional local file)
    this.serverless = Boolean(options.serverless ?? (process.env.VERCEL === '1'));
    this.upstashUrl = options.upstashUrl ?? process.env.UPSTASH_REDIS_REST_URL ?? '';
    this.upstashToken = options.upstashToken ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? '';
    this.warmStartFile = this.serverless
      ? (options.warmStartFile ?? null)
      : (options.warmStartFile ?? process.env.LIVE_WARMSTART_FILE ?? null);
    this.warmPersistTimer = null;
    this.warmRestoredCount = 0;
    this.lastWarmPersistAt = null;
    this.lastServerlessHarvestMs = 0;
    this.inFlightServerlessBatch = null;
    this.lastSpecialFeedMs = 0;

    this.diagnostics = {
      opensky: { status: 'idle', count: 0, error: null, at: null },
      flyitaly: { status: 'idle', count: 0, error: null, at: null },
      adsbfi: { status: 'idle', count: 0, error: null, at: null },
      adsblol: { status: 'idle', count: 0, error: null, at: null }
    };
  }

  /**
   * Restore recent warm-start live snapshot and start global 103-cell + special military/emergency feeds.
   */
  startWarmup() {
    this.lastClientActivityMs = Date.now();
    this.loadWarmStartState().catch(() => {});
    this._ensureHubHarvesterRunning();
    this._ensureSpecialFeedRunning();
    this._ensureWarmPersistRunning();
  }

  stop() {
    if (this.harvesterTimer) {
      clearInterval(this.harvesterTimer);
      this.harvesterTimer = null;
    }
    if (this.specialFeedTimer) {
      clearInterval(this.specialFeedTimer);
      this.specialFeedTimer = null;
    }
    if (this.warmPersistTimer) {
      clearInterval(this.warmPersistTimer);
      this.warmPersistTimer = null;
    }
  }

  async getAuthHeaders() {
    if (this.clientId && this.clientSecret) {
      if (!this.oauthToken || Date.now() >= this.oauthExpiresAt - 30000) {
        const body = new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.clientId,
          client_secret: this.clientSecret
        });
        const tokenRes = await fetch(OPENSKY_OAUTH_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
          body,
          signal: AbortSignal.timeout(6000)
        });
        if (!tokenRes.ok) {
          throw new Error(`OpenSky OAuth failed (HTTP ${tokenRes.status})`);
        }
        const tokenData = await tokenRes.json();
        this.oauthToken = tokenData.access_token;
        this.oauthExpiresAt = Date.now() + (tokenData.expires_in || 1800) * 1000;
      }
      return { Authorization: `Bearer ${this.oauthToken}` };
    }

    if (this.username && this.password) {
      const encoded = Buffer.from(`${this.username}:${this.password}`).toString('base64');
      return { Authorization: `Basic ${encoded}` };
    }

    return {};
  }

  async fetchFlyItalyGlobal() {
    if (!this.flyItalyKey || !this.flyItalyGlobal) {
      return { ok: false, source: 'flyitaly', flights: [] };
    }
    const now = Date.now();
    if (this.cachedFlyItaly.length > 0 && now - this.lastFlyItalyFetchMs < 15_000) {
      const elapsedSec = (now - this.lastFlyItalySuccessMs) / 1000;
      return {
        ok: true,
        source: 'flyitaly',
        updatedAt: this.lastFlyItalySuccessMs,
        totalRaw: this.cachedFlyItaly.length,
        flights: this.cachedFlyItaly.map((f) => deadReckonFlight(f, elapsedSec))
      };
    }

    this.lastFlyItalyFetchMs = now;
    try {
      const res = await fetch(FLYITALY_GLOBAL_URL, {
        headers: {
          Accept: 'application/json',
          'X-Api-Key': this.flyItalyKey,
          'User-Agent': USER_AGENT
        },
        signal: AbortSignal.timeout(10_000)
      });
      if (!res.ok) {
        const msg = `FlyItalyADSB HTTP ${res.status}`;
        this.diagnostics.flyitaly = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'flyitaly', error: msg, flights: [] };
      }
      const data = await res.json();
      const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, 'flyitaly');
        if (f && !f.onGround) flights.push(f);
      }
      this.cachedFlyItaly = this.sampleEvenly(flights, this.maxFlights);
      this.lastFlyItalySuccessMs = Date.now();
      this.diagnostics.flyitaly = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return {
        ok: true,
        source: 'flyitaly',
        updatedAt: this.lastFlyItalySuccessMs,
        totalRaw: flights.length,
        flights: this.cachedFlyItaly
      };
    } catch (err) {
      const msg = err?.message || 'FlyItalyADSB 연결 실패';
      this.diagnostics.flyitaly = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'flyitaly', error: msg, flights: [] };
    }
  }

  async fetchOpenSky() {
    const now = Date.now();
    if (this.cachedOpenSky.length > 0 && now - this.lastOpenSkyFetchMs < this.pollIntervalMs) {
      const elapsedSec = (now - this.lastOpenSkySuccessMs) / 1000;
      return {
        ok: true,
        source: 'opensky',
        cached: true,
        updatedAt: this.lastOpenSkySuccessMs,
        flights: this.cachedOpenSky.map((f) => deadReckonFlight(f, elapsedSec))
      };
    }

    if (now < this.openSkyBackoffUntilMs) {
      const waitSec = Math.ceil((this.openSkyBackoffUntilMs - now) / 1000);
      return {
        ok: false,
        source: 'opensky',
        error: `${this.lastOpenSkyError || 'OpenSky 요청 제한'} (${waitSec}초 후 재시도)`,
        flights: []
      };
    }

    if (this.inFlightOpenSky) return this.inFlightOpenSky;
    this.inFlightOpenSky = this._doFetchOpenSky().finally(() => {
      this.inFlightOpenSky = null;
    });
    return this.inFlightOpenSky;
  }

  async _doFetchOpenSky() {
    this.lastOpenSkyFetchMs = Date.now();
    try {
      const headers = {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...(await this.getAuthHeaders())
      };

      const res = await fetch(OPENSKY_STATES_URL, {
        headers,
        signal: AbortSignal.timeout(7500)
      });

      if (!res.ok) {
        const msg = res.status === 429
          ? 'OpenSky 요청 한도 초과 (HTTP 429)'
          : `OpenSky 응답 오류 (HTTP ${res.status})`;
        this.lastOpenSkyError = msg;
        this.openSkyBackoffUntilMs = Date.now() + (res.status === 429 || res.status === 403 ? 120_000 : 45_000);
        this.diagnostics.opensky = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'opensky', error: msg, flights: [] };
      }

      const data = await res.json();
      const rawStates = Array.isArray(data?.states) ? data.states : [];
      const nowSec = Math.floor(Date.now() / 1000);

      const parsed = [];
      for (const vec of rawStates) {
        const flight = parseOpenSkyStateVector(vec, nowSec);
        if (flight && !flight.onGround) {
          parsed.push(flight);
        }
      }

      const sampled = this.sampleEvenly(parsed, this.maxFlights);
      this.cachedOpenSky = sampled;
      this.lastOpenSkySuccessMs = Date.now();
      this.lastOpenSkyError = null;
      this.openSkyBackoffUntilMs = 0;
      this.diagnostics.opensky = { status: 'HTTP 200', count: parsed.length, error: null, at: new Date().toISOString() };

      return {
        ok: true,
        source: 'opensky',
        cached: false,
        totalRaw: parsed.length,
        updatedAt: this.lastOpenSkySuccessMs,
        flights: sampled
      };
    } catch (err) {
      const msg = err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? 'OpenSky 응답 시간 초과'
        : (err?.message || 'OpenSky Network에 연결할 수 없습니다');
      this.lastOpenSkyError = msg;
      this.openSkyBackoffUntilMs = Date.now() + 60_000;
      this.diagnostics.opensky = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'opensky', error: msg, flights: [] };
    }
  }

  async fetchAdsbFi(lat = 37.46, lon = 126.44, distNm = 250) {
    const now = Date.now();
    if (now < this.adsbFiBackoffUntilMs) {
      return { ok: false, skipped: true, source: 'adsbfi', error: 'adsb.fi 429 백오프 대기 중', flights: [] };
    }
    if (now - this.lastAdsbFiCallMs < this.minProviderIntervalMs) {
      return { ok: false, skipped: true, source: 'adsbfi', error: 'adsb.fi 전역 속도 제한', flights: [] };
    }
    this.lastAdsbFiCallMs = now;
    this.upstreamCallCounts.adsbfi++;

    try {
      const clampedDist = Math.max(10, Math.min(250, Math.round(distNm)));
      const url = `${ADSBFI_BASE_URL}/lat/${Number(lat).toFixed(3)}/lon/${Number(lon).toFixed(3)}/dist/${clampedDist}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(7000)
      });

      if (!res.ok) {
        const msg = `adsb.fi HTTP ${res.status}`;
        if (res.status === 429 || res.status === 403) {
          this.adsbFiBackoffUntilMs = Date.now() + 60_000;
        }
        this.diagnostics.adsbfi = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'adsbfi', error: msg, flights: [] };
      }

      const data = await res.json();
      const list = Array.isArray(data?.aircraft) ? data.aircraft : (Array.isArray(data?.ac) ? data.ac : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, 'adsbfi');
        if (f && !f.onGround) flights.push(f);
      }

      this.diagnostics.adsbfi = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return { ok: true, source: 'adsbfi', updatedAt: Date.now(), totalRaw: flights.length, flights };
    } catch (err) {
      const msg = err?.message || 'adsb.fi 연결 실패';
      this.diagnostics.adsbfi = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'adsbfi', error: msg, flights: [] };
    }
  }

  async fetchAdsbLol(lat = 37.46, lon = 126.44, distNm = 250) {
    const now = Date.now();
    if (now < this.adsbLolBackoffUntilMs) {
      return { ok: false, skipped: true, source: 'adsblol', error: 'adsb.lol 429 백오프 대기 중', flights: [] };
    }
    if (now - this.lastAdsbLolCallMs < this.minProviderIntervalMs) {
      return { ok: false, skipped: true, source: 'adsblol', error: 'adsb.lol 전역 속도 제한', flights: [] };
    }
    this.lastAdsbLolCallMs = now;
    this.upstreamCallCounts.adsblol++;

    try {
      const clampedDist = Math.max(10, Math.min(250, Math.round(distNm)));
      const url = `${ADSBLOL_BASE_URL}/point/${Number(lat).toFixed(3)}/${Number(lon).toFixed(3)}/${clampedDist}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(7000)
      });

      if (!res.ok) {
        const msg = `adsb.lol HTTP ${res.status}`;
        if (res.status === 429 || res.status === 403) {
          this.adsbLolBackoffUntilMs = Date.now() + 60_000;
        }
        this.diagnostics.adsblol = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'adsblol', error: msg, flights: [] };
      }

      const data = await res.json();
      const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, 'adsblol');
        if (f && !f.onGround) flights.push(f);
      }

      this.diagnostics.adsblol = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return { ok: true, source: 'adsblol', updatedAt: Date.now(), totalRaw: flights.length, flights };
    } catch (err) {
      const msg = err?.message || 'adsb.lol 연결 실패';
      this.diagnostics.adsblol = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'adsblol', error: msg, flights: [] };
    }
  }

  _mergeIntoHubCache(flights) {
    const now = Date.now();
    for (const f of flights) {
      this.hubFlights.set(f.icao24, { flight: f, fetchedAt: now });
    }
    if (typeof this.onFlightsObserved === 'function' && flights.length > 0) {
      this.onFlightsObserved(flights, now);
    }
    // Retain contacts up to 320s (5m20s) so flights stay continuously live across 103-cell idle sweeps
    for (const [key, entry] of this.hubFlights.entries()) {
      if (now - entry.fetchedAt > 320_000) {
        this.hubFlights.delete(key);
      }
    }
  }

  _getHubSnapshot() {
    const now = Date.now();
    const list = [];
    for (const entry of this.hubFlights.values()) {
      const ageSec = (now - entry.fetchedAt) / 1000;
      if (ageSec <= 320) {
        list.push(deadReckonFlight(entry.flight, Math.min(ageSec, 120)));
      }
    }
    return this.sampleEvenly(list, this.maxFlights);
  }

  getActiveCoverageHubs() {
    const now = Date.now();
    const out = [];
    for (const [id, entry] of this.activeHubCoverage.entries()) {
      if (now - entry.updatedAt <= 20 * 60_000) {
        out.push({ id, lat: entry.lat, lon: entry.lon });
      }
    }
    return out;
  }

  _filterNearbyCached(lat, lon, distNm = 250) {
    const maxKm = Math.max(10, Math.min(250, distNm)) * 1.852;
    const deg2rad = Math.PI / 180;
    const snap = this._getHubSnapshot();
    const out = [];
    for (let i = 0; i < snap.length; i++) {
      const f = snap[i];
      const dLat = (f.lat - lat) * deg2rad;
      const dLon = (f.lon - lon) * deg2rad;
      const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(lat * deg2rad) * Math.cos(f.lat * deg2rad) * Math.sin(dLon / 2) ** 2;
      const km = 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
      if (km <= maxKm) out.push(f);
    }
    return out;
  }

  touchActivity() {
    this.lastClientActivityMs = Date.now();
    this._ensureHubHarvesterRunning();
  }

  _ensureHubHarvesterRunning() {
    if (this.serverless || this.harvesterTimer) return;
    // Dual-provider parallel sweep across 103 global cells (including oceanic gateways):
    // Strictly <= 0.7 req/s per provider when active, and throttles to ~0.35 req/s in 24/7 idle-cruise
    // so coastal departures continuously feed OceanicEstimator even between visitors!
    let idleSkipToggle = false;
    this.harvesterTimer = setInterval(async () => {
      const idle = Date.now() - this.lastClientActivityMs > 180_000 && this.scannedCells.size >= GLOBAL_LIVE_HUBS.length;
      if (idle) {
        idleSkipToggle = !idleSkipToggle;
        if (idleSkipToggle) return; // Half-speed gentle 24/7 oceanic anchor harvesting
      }
      if (this.harvesterBusy) return;
      this.harvesterBusy = true;
      try {
        await this._harvestOnePair();
      } finally {
        this.harvesterBusy = false;
      }
    }, 1450);
    if (typeof this.harvesterTimer.unref === 'function') {
      this.harvesterTimer.unref();
    }
  }

  async _harvestOnePair(focusCell = null) {
    const cellA = focusCell
      ? focusCell
      : (this.priorityQueue.length > 0
        ? this.priorityQueue.shift()
        : GLOBAL_LIVE_HUBS[this.hubCursor % GLOBAL_LIVE_HUBS.length]);
    if (!focusCell && !cellA._priority) {
      this.hubCursor = (this.hubCursor + 1) % GLOBAL_LIVE_HUBS.length;
    }

    const cellB = this.priorityQueue.length > 0
      ? this.priorityQueue.shift()
      : GLOBAL_LIVE_HUBS[this.hubCursor % GLOBAL_LIVE_HUBS.length];
    if (!cellB._priority) {
      this.hubCursor = (this.hubCursor + 1) % GLOBAL_LIVE_HUBS.length;
    }

    const [resFi, resLol] = await Promise.all([
      this.fetchAdsbFi(cellA.lat, cellA.lon, 250),
      this.fetchAdsbLol(cellB.lat, cellB.lon, 250)
    ]);
    const now = Date.now();
    let harvested = 0;
    if (resFi.ok) {
      this._mergeIntoHubCache(resFi.flights);
      harvested += resFi.flights.length;
      if (cellA.id) {
        this.scannedCells.add(cellA.id);
        if (resFi.flights.length >= 3) {
          this.activeHubCoverage.set(cellA.id, { lat: cellA.lat, lon: cellA.lon, count: resFi.flights.length, updatedAt: now });
        }
      }
    }
    if (resLol.ok) {
      this._mergeIntoHubCache(resLol.flights);
      harvested += resLol.flights.length;
      if (cellB.id) {
        this.scannedCells.add(cellB.id);
        if (resLol.flights.length >= 3) {
          this.activeHubCoverage.set(cellB.id, { lat: cellB.lat, lon: cellB.lon, count: resLol.flights.length, updatedAt: now });
        }
      }
    }
    return harvested;
  }

  /**
   * Bounded request-driven global ADS-B harvest for serverless runtimes (Vercel Fluid Compute).
   * Coalesces concurrent requests so visitor traffic never multiplies upstream API calls.
   */
  async harvestServerlessBatch({ lat = 37.46, lon = 126.44, pairs = 2, includeSpecial = false } = {}) {
    if (this.inFlightServerlessBatch) return this.inFlightServerlessBatch;
    const count = Math.max(1, Math.min(8, Number(pairs) || 1));

    this.inFlightServerlessBatch = (async () => {
      let totalHarvested = 0;
      let pairsCompleted = 0;
      const includeFocus = Number.isFinite(Number(lat)) && Number.isFinite(Number(lon)) &&
        (Date.now() - this.lastFocusQuery.at >= 12_000 ||
          this.lastFocusQuery.lat === null ||
          Math.abs(lat - this.lastFocusQuery.lat) > 2.5 ||
          Math.abs(lon - this.lastFocusQuery.lon) > 2.5);
      if (includeFocus) {
        this.lastFocusQuery = { lat: Number(lat), lon: Number(lon), at: Date.now() };
      }

      for (let i = 0; i < count; i++) {
        const focusCell = i === 0 && includeFocus ? { lat: Number(lat), lon: Number(lon), _priority: true } : null;
        totalHarvested += await this._harvestOnePair(focusCell);
        pairsCompleted++;
        if (i < count - 1) {
          await new Promise((r) => setTimeout(r, Math.max(250, Math.min(1250, this.minProviderIntervalMs))));
        }
      }

      if (includeSpecial) {
        await this.fetchGlobalSpecialFeeds().catch(() => {});
      }

      this.lastServerlessHarvestMs = Date.now();
      return { pairsCompleted, totalHarvested, hubCount: this.hubFlights.size };
    })().finally(() => {
      this.inFlightServerlessBatch = null;
    });

    return this.inFlightServerlessBatch;
  }

  _enqueueFocusAreaThrottled(lat, lon) {
    const now = Date.now();
    // Global throttle: at most 1 priority cell enqueue every 5s across ALL visitors
    if (now - this.lastFocusQuery.at < 5_000) return false;
    const prev = this.lastFocusQuery;
    const movedEnough = prev.lat === null || Math.abs(lat - prev.lat) > 2.5 || Math.abs(lon - prev.lon) > 2.5;
    if (!movedEnough && now - prev.at < 20_000) return false;

    this.lastFocusQuery = { lat, lon, at: now };
    if (this.priorityQueue.length < 4) {
      this.priorityQueue.push({ lat, lon, _priority: true });
    }
    return true;
  }

  async _runSharedColdBoot(lat, lon) {
    if (this.inFlightBoot) return this.inFlightBoot;
    this.inFlightBoot = (async () => {
      const [rFocus, rExtra] = await Promise.all([
        this.fetchAdsbFi(lat, lon, 250),
        this.fetchAdsbLol(50.5, 6.0, 250)
      ]);
      if (rFocus.ok) this._mergeIntoHubCache(rFocus.flights);
      if (rExtra.ok) this._mergeIntoHubCache(rExtra.flights);
    })().finally(() => {
      this.inFlightBoot = null;
    });
    return this.inFlightBoot;
  }

  async fetchLiveFlights({ provider = 'opensky', lat = 37.46, lon = 126.44, distNm = 250 } = {}) {
    this.lastClientActivityMs = Date.now();

    if (provider === 'adsbfi') {
      // Public-launch safe: serve immediately from shared cache + politely queue priority refresh
      this._ensureHubHarvesterRunning();
      this._enqueueFocusAreaThrottled(lat, lon);
      let nearby = this._filterNearbyCached(lat, lon, distNm);
      if (nearby.length === 0) {
        const [fi, lol] = await Promise.all([
          this.fetchAdsbFi(lat, lon, distNm),
          this.fetchAdsbLol(lat, lon, distNm)
        ]);
        if (lol.ok) this._mergeIntoHubCache(lol.flights);
        if (fi.ok) this._mergeIntoHubCache(fi.flights);
        nearby = this._filterNearbyCached(lat, lon, distNm);
      }

      if (nearby.length > 0 || this.hubFlights.size > 0) {
        return {
          ok: true,
          source: 'adsb-local',
          updatedAt: Date.now(),
          totalRaw: nearby.length,
          flights: nearby
        };
      }
      return {
        ok: false,
        source: 'adsbfi',
        error: `${this.diagnostics.adsbfi.error || 'adsb.fi 대기 중'} / ${this.diagnostics.adsblol.error || 'adsb.lol 대기 중'}`,
        flights: []
      };
    }

    // Global mode priority 1: FlyItalyADSB single-request global (~11,000 flights) if Pro key is configured
    if (this.flyItalyKey && this.flyItalyGlobal) {
      const fiGlobal = await this.fetchFlyItalyGlobal();
      if (fiGlobal.ok && fiGlobal.flights.length > 0) return fiGlobal;
    }

    // Global mode priority 2: OpenSky Network single-request global
    // Authenticated accounts fetch synchronously; anonymous cloud IPs refresh in background to avoid 7s timeout stalls!
    const hasOpenSkyAuth = Boolean((this.clientId && this.clientSecret) || (this.username && this.password));
    let globalRes = { ok: false, error: null, flights: [] };
    if (hasOpenSkyAuth || (this.cachedOpenSky.length > 0 && Date.now() - this.lastOpenSkySuccessMs < 90_000)) {
      globalRes = await this.fetchOpenSky();
      if (globalRes.ok && globalRes.flights.length > 0) {
        return globalRes;
      }
    } else if (!this.serverless && Date.now() >= this.openSkyBackoffUntilMs && !this.inFlightOpenSky) {
      this.fetchOpenSky().catch(() => {});
    }

    // Global mode priority 3: 103-cell shared planetary cache (ZERO per-visitor upstream spikes!)
    if (this.serverless) {
      if (this.hubFlights.size === 0) {
        await this.harvestServerlessBatch({ lat, lon, pairs: 3, includeSpecial: true });
      } else if (Date.now() - this.lastServerlessHarvestMs >= 9_000) {
        const wantSpecial = Date.now() - this.lastSpecialFeedMs >= 60_000;
        await this.harvestServerlessBatch({ lat, lon, pairs: 1, includeSpecial: wantSpecial });
      }
    } else {
      this._ensureHubHarvesterRunning();
      this._enqueueFocusAreaThrottled(lat, lon);
      if (this.hubFlights.size === 0) {
        await this._runSharedColdBoot(lat, lon);
      }
    }

    const hubList = this._getHubSnapshot();
    const scanProgress = {
      completed: this.scannedCells.size,
      total: GLOBAL_LIVE_HUBS.length
    };

    if (hubList.length > 0) {
      const done = scanProgress.completed >= scanProgress.total;
      return {
        ok: true,
        source: 'adsb-global',
        updatedAt: Date.now(),
        totalRaw: this.hubFlights.size,
        scanProgress,
        notice: done
          ? null
          : `전 세계 ${scanProgress.total}구역 실시간 스캔 중 (${scanProgress.completed}/${scanProgress.total}) — OpenSky 제한으로 adsb.fi+adsb.lol 통합 수신`,
        flights: hubList
      };
    }

    return {
      ok: false,
      source: 'opensky',
      scanProgress,
      error: `실시간 피드 수신 실패 — OpenSky: ${globalRes.error || '실패'} | adsb.fi: ${this.diagnostics.adsbfi.error || '0대'} | adsb.lol: ${this.diagnostics.adsblol.error || '0대'}`,
      flights: []
    };
  }

  /**
   * Export freshest live flights + active coverage hubs for 1-second cold-boot recovery.
   */
  exportLiveState(nowMs = Date.now()) {
    const flights = [];
    for (const [icao24, entry] of this.hubFlights.entries()) {
      if (nowMs - entry.fetchedAt > 300_000) continue;
      flights.push({ icao24, fetchedAt: entry.fetchedAt, flight: entry.flight });
    }
    if (flights.length > MAX_WARMSTART_FLIGHTS) {
      flights.sort((a, b) => b.fetchedAt - a.fetchedAt);
      flights.length = MAX_WARMSTART_FLIGHTS;
    }
    const hubs = [];
    for (const [id, entry] of this.activeHubCoverage.entries()) {
      if (nowMs - entry.updatedAt <= 20 * 60_000) {
        hubs.push({ id, ...entry });
      }
    }
    return {
      version: 1,
      savedAt: nowMs,
      scannedCells: Array.from(this.scannedCells),
      activeHubs: hubs,
      flights
    };
  }

  /**
   * Restore recent live flights & active terrestrial coverage hubs immediately on boot.
   */
  importLiveState(data, nowMs = Date.now()) {
    if (!data || !Array.isArray(data.flights)) return 0;
    let restored = 0;
    for (const item of data.flights) {
      if (!item?.icao24 || !item?.flight || typeof item.fetchedAt !== 'number') continue;
      const ageMs = nowMs - item.fetchedAt;
      if (ageMs < 0 || ageMs > 320_000) continue;
      if (!this.hubFlights.has(item.icao24)) {
        this.hubFlights.set(item.icao24, { flight: item.flight, fetchedAt: item.fetchedAt });
        restored++;
      }
    }
    if (Array.isArray(data.activeHubs)) {
      for (const h of data.activeHubs) {
        if (h?.id && typeof h.lat === 'number' && typeof h.lon === 'number' && !this.activeHubCoverage.has(h.id)) {
          this.activeHubCoverage.set(h.id, {
            lat: h.lat,
            lon: h.lon,
            count: h.count || 3,
            updatedAt: typeof h.updatedAt === 'number' ? h.updatedAt : nowMs
          });
        }
      }
    }
    if (Array.isArray(data.scannedCells) && restored > 0) {
      for (const id of data.scannedCells) {
        if (typeof id === 'string') this.scannedCells.add(id);
      }
    }
    this.warmRestoredCount = restored;
    return restored;
  }

  async loadWarmStartState() {
    if (this.upstashUrl && this.upstashToken) {
      try {
        const res = await fetch(`${this.upstashUrl.replace(/\/$/, '')}/get/${encodeURIComponent(UPSTASH_WARMSTART_KEY)}`, {
          headers: { Authorization: `Bearer ${this.upstashToken}` },
          signal: AbortSignal.timeout(5000)
        });
        if (res.ok) {
          const json = await res.json();
          if (typeof json?.result === 'string' && json.result.length > 2) {
            const n = this.importLiveState(JSON.parse(json.result));
            if (n > 0) return n;
          }
        }
      } catch {
        // Fallback to local warm-start file
      }
    }
    if (this.warmStartFile) {
      try {
        if (fs.existsSync(this.warmStartFile)) {
          const raw = fs.readFileSync(this.warmStartFile, 'utf8');
          return this.importLiveState(JSON.parse(raw));
        }
      } catch {
        // Ignore corrupt/missing file
      }
    }
    return 0;
  }

  async saveWarmStartState() {
    const payload = this.exportLiveState();
    if (payload.flights.length === 0) return false;
    const serialized = JSON.stringify(payload);
    let saved = false;

    if (this.warmStartFile) {
      try {
        const dir = path.dirname(this.warmStartFile);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${this.warmStartFile}.tmp`;
        fs.writeFileSync(tmp, serialized, 'utf8');
        fs.renameSync(tmp, this.warmStartFile);
        saved = true;
      } catch {
        // Non-fatal
      }
    }

    if (this.upstashUrl && this.upstashToken) {
      try {
        const res = await fetch(this.upstashUrl.replace(/\/$/, ''), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.upstashToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(['SET', UPSTASH_WARMSTART_KEY, serialized, 'EX', 300]),
          signal: AbortSignal.timeout(5000)
        });
        if (res.ok) saved = true;
      } catch {
        // Non-fatal
      }
    }

    if (saved) this.lastWarmPersistAt = new Date().toISOString();
    return saved;
  }

  _ensureWarmPersistRunning() {
    if (this.serverless || this.warmPersistTimer) return;
    if (!this.warmStartFile && !(this.upstashUrl && this.upstashToken)) return;
    this.warmPersistTimer = setInterval(() => {
      this.saveWarmStartState().catch(() => {});
    }, 90_000);
    if (typeof this.warmPersistTimer.unref === 'function') {
      this.warmPersistTimer.unref();
    }
  }

  async _fetchJsonWithFailover(pathSuffix, timeoutMs = 5500) {
    const now = Date.now();
    const candidates = [];
    if (now >= this.adsbLolBackoffUntilMs) {
      candidates.push({ provider: 'adsblol', url: `${ADSBLOL_BASE_URL}${pathSuffix}` });
    }
    if (now >= this.adsbFiBackoffUntilMs) {
      candidates.push({ provider: 'adsbfi', url: `${ADSBFI_V2_BASE_URL}${pathSuffix}` });
    }
    if (candidates.length === 0) {
      return { ok: false, skipped: true, error: 'All single/special providers backed off', data: null, provider: null };
    }

    let lastErr = 'upstream unavailable';
    for (const c of candidates) {
      if (c.provider === 'adsbfi') {
        const waitMs = this.minProviderIntervalMs - (Date.now() - this.lastAdsbFiCallMs);
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, Math.min(waitMs, 1200)));
        }
        this.lastAdsbFiCallMs = Date.now();
      }
      try {
        const res = await fetch(c.url, {
          headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!res.ok) {
          lastErr = `${c.provider} HTTP ${res.status}`;
          if (res.status === 429 || res.status === 403) {
            if (c.provider === 'adsblol') this.adsbLolBackoffUntilMs = Date.now() + 60_000;
            else this.adsbFiBackoffUntilMs = Date.now() + 60_000;
          }
          continue;
        }
        const data = await res.json();
        return { ok: true, provider: c.provider, data };
      } catch (err) {
        lastErr = err?.message || `${c.provider} fetch error`;
      }
    }
    return { ok: false, error: lastErr, data: null, provider: null };
  }

  /**
   * Dedicated 4-second high-frequency live tracking for a single selected/followed aircraft.
   * Uses adsb.lol /v2/icao/{hex} with automatic failover to adsb.fi /api/v2/icao/{hex}.
   * Globally cached (4s TTL) and deduplicated so concurrent viewers of the same plane share 1 upstream call.
   */
  async fetchSingleAircraftLive(icao24) {
    const hex = String(icao24 || '').trim().toLowerCase();
    if (!/^[0-9a-f]{4,8}$/.test(hex)) {
      return { ok: false, error: 'Invalid ICAO24 hex', flight: null };
    }
    const now = Date.now();
    const cached = this.singleAircraftCache.get(hex);
    if (cached && now - cached.at < 4000) {
      return { ok: Boolean(cached.flight), cached: true, flight: cached.flight };
    }
    if (this.singleAircraftInFlight.has(hex)) {
      return this.singleAircraftInFlight.get(hex);
    }

    const work = (async () => {
      this.upstreamCallCounts.singleIcao++;
      const res = await this._fetchJsonWithFailover(`/icao/${encodeURIComponent(hex)}`, 5500);
      if (!res.ok) {
        return { ok: false, skipped: Boolean(res.skipped), error: res.error, flight: null };
      }
      const data = res.data;
      const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      let parsed = null;
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, res.provider || 'adsblol');
        if (f) {
          parsed = f;
          break;
        }
      }
      this.singleAircraftCache.set(hex, { at: Date.now(), flight: parsed });
      if (this.singleAircraftCache.size > 400) {
        const oldest = this.singleAircraftCache.keys().next().value;
        if (oldest) this.singleAircraftCache.delete(oldest);
      }
      if (parsed && !parsed.onGround) {
        this._mergeIntoHubCache([parsed]);
      }
      return { ok: Boolean(parsed), cached: false, provider: res.provider, flight: parsed };
    })().finally(() => {
      this.singleAircraftInFlight.delete(hex);
    });

    this.singleAircraftInFlight.set(hex, work);
    return work;
  }

  /**
   * Fetch global military (/mil) and emergency squawk (/sqk/7700|7600|7500) aircraft worldwide
   * with automatic failover between adsb.lol v2 and adsb.fi v2 so Render shared-IP 429s never drop coverage.
   */
  async fetchGlobalSpecialFeeds() {
    const sqkList = ['7700', '7600', '7500'];
    const sqk = sqkList[this.specialFeedCycle % sqkList.length];
    this.specialFeedCycle++;

    const merged = [];
    let milCount = 0;
    let emergencyCount = 0;
    let usedProvider = null;

    this.upstreamCallCounts.special++;
    const milRes = await this._fetchJsonWithFailover('/mil', 6500);
    if (milRes.ok) {
      usedProvider = milRes.provider;
      const list = Array.isArray(milRes.data?.ac) ? milRes.data.ac : (Array.isArray(milRes.data?.aircraft) ? milRes.data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, milRes.provider || 'adsblol');
        if (f && !f.onGround) {
          f.isMilitary = true;
          merged.push(f);
          milCount++;
        }
      }
    }

    // Also poll emergency squawk (7700 on odd cycles, rotating 7600/7500 on even cycles)
    const sqkToCheck = this.specialFeedCycle % 2 === 1 ? '7700' : sqk;
    this.upstreamCallCounts.special++;
    const emRes = await this._fetchJsonWithFailover(`/sqk/${sqkToCheck}`, 5500);
    if (emRes.ok) {
      usedProvider = usedProvider || emRes.provider;
      const list = Array.isArray(emRes.data?.ac) ? emRes.data.ac : (Array.isArray(emRes.data?.aircraft) ? emRes.data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, emRes.provider || 'adsblol');
        if (f && !f.onGround) {
          merged.push(f);
          emergencyCount++;
        }
      }
    }

    if (merged.length > 0) {
      this._mergeIntoHubCache(merged);
    }
    this.lastSpecialFeedMs = Date.now();
    this.specialFeeds = {
      milCount,
      emergencyCount,
      provider: usedProvider,
      lastAt: new Date().toISOString()
    };
    return { ok: Boolean(milRes.ok || emRes.ok), provider: usedProvider, milCount, emergencyCount };
  }

  _ensureSpecialFeedRunning() {
    if (this.serverless || this.specialFeedTimer) return;
    // Initial gentle sweep 6s after boot so military & 7700 emergency traffic show up immediately
    const initial = setTimeout(() => {
      this.fetchGlobalSpecialFeeds().catch(() => {});
    }, 6000);
    if (typeof initial.unref === 'function') initial.unref();

    this.specialFeedTimer = setInterval(async () => {
      if (this.specialFeedBusy) return;
      this.specialFeedBusy = true;
      try {
        await this.fetchGlobalSpecialFeeds();
      } finally {
        this.specialFeedBusy = false;
      }
    }, 65_000);
    if (typeof this.specialFeedTimer.unref === 'function') {
      this.specialFeedTimer.unref();
    }
  }

  sampleEvenly(list, limit) {
    if (list.length <= limit) return list;
    const step = list.length / limit;
    const result = [];
    for (let i = 0; i < limit; i++) {
      result.push(list[Math.floor(i * step)]);
    }
    return result;
  }

  getStatus() {
    return {
      authenticated: Boolean((this.clientId && this.clientSecret) || (this.username && this.password)),
      flyItalyGlobalEnabled: Boolean(this.flyItalyKey && this.flyItalyGlobal),
      lastSuccessAt: this.lastOpenSkySuccessMs ? new Date(this.lastOpenSkySuccessMs).toISOString() : null,
      lastError: this.lastOpenSkyError,
      cachedOpenSkyCount: this.cachedOpenSky.length,
      hubAggregatedCount: this.hubFlights.size,
      activeCoverageHubsCount: this.activeHubCoverage.size,
      scanProgress: {
        completed: this.scannedCells.size,
        total: GLOBAL_LIVE_HUBS.length
      },
      specialFeeds: { ...this.specialFeeds },
      warmStart: {
        restoredOnBoot: this.warmRestoredCount,
        lastPersistAt: this.lastWarmPersistAt
      },
      upstreamCallCounts: { ...this.upstreamCallCounts },
      backoffActive: {
        opensky: Date.now() < this.openSkyBackoffUntilMs,
        adsbfi: Date.now() < this.adsbFiBackoffUntilMs,
        adsblol: Date.now() < this.adsbLolBackoffUntilMs
      },
      diagnostics: this.diagnostics
    };
  }
}

export { LiveAdsbClient as OpenSkyClient };

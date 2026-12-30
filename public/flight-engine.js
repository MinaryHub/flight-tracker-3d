// Browser-side 100% REAL-TIME ADS-B client (zero simulation).
// Primary: OpenSky Network global state vectors (https://opensky-network.org/api/states/all)
// Secondary: adsb.fi open data v3 regional real-time ADS-B (https://opendata.adsb.fi/api/v3/lat/{lat}/lon/{lon}/dist/250)

import { resolveAircraftCountry, decodeCallsign } from './aviation-meta.js';
import { t } from './i18n.js';

const OPENSKY_URL = 'https://opensky-network.org/api/states/all';
const ADSBFI_BASE_URL = 'https://opendata.adsb.fi/api/v3';

export const STATIC_AIRPORTS = [
  { iata: 'ICN', icao: 'RKSI', name: '인천국제공항', en: 'Incheon Intl', city: 'Seoul', lat: 37.4602, lon: 126.4407 },
  { iata: 'GMP', icao: 'RKSS', name: '김포국제공항', en: 'Gimpo Intl', city: 'Seoul', lat: 37.5583, lon: 126.7906 },
  { iata: 'CJU', icao: 'RKPC', name: '제주국제공항', en: 'Jeju Intl', city: 'Jeju', lat: 33.5113, lon: 126.4930 },
  { iata: 'PUS', icao: 'RKPK', name: '김해국제공항', en: 'Gimhae Intl', city: 'Busan', lat: 35.1796, lon: 128.9382 },
  { iata: 'NRT', icao: 'RJAA', name: '도쿄 나리타공항', en: 'Tokyo Narita', city: 'Tokyo', lat: 35.7720, lon: 140.3929 },
  { iata: 'HND', icao: 'RJTT', name: '도쿄 하네다공항', en: 'Tokyo Haneda', city: 'Tokyo', lat: 35.5494, lon: 139.7798 },
  { iata: 'KIX', icao: 'RJBB', name: '오사카 간사이공항', en: 'Osaka Kansai', city: 'Osaka', lat: 34.4347, lon: 135.2440 },
  { iata: 'PEK', icao: 'ZBAA', name: '베이징 수도공항', en: 'Beijing Capital', city: 'Beijing', lat: 40.0799, lon: 116.6031 },
  { iata: 'PVG', icao: 'ZSPD', name: '상하이 푸둥공항', en: 'Shanghai Pudong', city: 'Shanghai', lat: 31.1443, lon: 121.8083 },
  { iata: 'HKG', icao: 'VHHH', name: '홍콩국제공항', en: 'Hong Kong Intl', city: 'Hong Kong', lat: 22.3080, lon: 113.9185 },
  { iata: 'TPE', icao: 'RCTP', name: '타이베이 타오위안', en: 'Taipei Taoyuan', city: 'Taipei', lat: 25.0797, lon: 121.2342 },
  { iata: 'SIN', icao: 'WSSS', name: '싱가포르 창이공항', en: 'Singapore Changi', city: 'Singapore', lat: 1.3644, lon: 103.9915 },
  { iata: 'BKK', icao: 'VTBS', name: '방콕 수완나품공항', en: 'Bangkok Suvarnabhumi', city: 'Bangkok', lat: 13.6900, lon: 100.7501 },
  { iata: 'KUL', icao: 'WMKK', name: '쿠알라룸푸르공항', en: 'Kuala Lumpur Intl', city: 'Kuala Lumpur', lat: 2.7456, lon: 101.7072 },
  { iata: 'MNL', icao: 'RPLL', name: '마닐라공항', en: 'Manila Ninoy Aquino', city: 'Manila', lat: 14.5086, lon: 121.0194 },
  { iata: 'CGK', icao: 'WIII', name: '자카르타공항', en: 'Jakarta Soekarno-Hatta', city: 'Jakarta', lat: -6.1256, lon: 106.6559 },
  { iata: 'DEL', icao: 'VIDP', name: '델리공항', en: 'Delhi Indira Gandhi', city: 'New Delhi', lat: 28.5562, lon: 77.1000 },
  { iata: 'BOM', icao: 'VABB', name: '뭄바이공항', en: 'Mumbai Chhatrapati', city: 'Mumbai', lat: 19.0896, lon: 72.8656 },
  { iata: 'SYD', icao: 'YSSY', name: '시드니공항', en: 'Sydney Kingsford', city: 'Sydney', lat: -33.9399, lon: 151.1753 },
  { iata: 'MEL', icao: 'YMML', name: '멜버른공항', en: 'Melbourne Airport', city: 'Melbourne', lat: -37.6690, lon: 144.8410 },
  { iata: 'AKL', icao: 'NZAA', name: '오클랜드공항', en: 'Auckland Airport', city: 'Auckland', lat: -37.0082, lon: 174.7850 },
  { iata: 'DXB', icao: 'OMDB', name: '두바이국제공항', en: 'Dubai Intl', city: 'Dubai', lat: 25.2532, lon: 55.3657 },
  { iata: 'DOH', icao: 'OTHH', name: '도하 하마드공항', en: 'Doha Hamad Intl', city: 'Doha', lat: 25.2731, lon: 51.6081 },
  { iata: 'IST', icao: 'LTFM', name: '이스탄불공항', en: 'Istanbul Airport', city: 'Istanbul', lat: 41.2753, lon: 28.7519 },
  { iata: 'LHR', icao: 'EGLL', name: '런던 히드로공항', en: 'London Heathrow', city: 'London', lat: 51.4700, lon: -0.4543 },
  { iata: 'CDG', icao: 'LFPG', name: '파리 샤를드골공항', en: 'Paris Charles de Gaulle', city: 'Paris', lat: 49.0097, lon: 2.5479 },
  { iata: 'FRA', icao: 'EDDF', name: '프랑크푸르트공항', en: 'Frankfurt Airport', city: 'Frankfurt', lat: 50.0379, lon: 8.5622 },
  { iata: 'AMS', icao: 'EHAM', name: '암스테르담 스키폴', en: 'Amsterdam Schiphol', city: 'Amsterdam', lat: 52.3105, lon: 4.7683 },
  { iata: 'MAD', icao: 'LEMD', name: '마드리드공항', en: 'Madrid Barajas', city: 'Madrid', lat: 40.4983, lon: -3.5676 },
  { iata: 'FCO', icao: 'LIRF', name: '로마 피우미치노', en: 'Rome Fiumicino', city: 'Rome', lat: 41.8003, lon: 12.2389 },
  { iata: 'ZRH', icao: 'LSZH', name: '취리히공항', en: 'Zurich Airport', city: 'Zurich', lat: 47.4582, lon: 8.5555 },
  { iata: 'HEL', icao: 'EFHK', name: '헬싱키공항', en: 'Helsinki Vantaa', city: 'Helsinki', lat: 60.3172, lon: 24.9633 },
  { iata: 'JFK', icao: 'KJFK', name: '뉴욕 JFK 공항', en: 'New York JFK', city: 'New York', lat: 40.6413, lon: -73.7781 },
  { iata: 'LAX', icao: 'KLAX', name: '로스앤젤레스공항', en: 'Los Angeles Intl', city: 'Los Angeles', lat: 33.9416, lon: -118.4085 },
  { iata: 'SFO', icao: 'KSFO', name: '샌프란시스코공항', en: 'San Francisco Intl', city: 'San Francisco', lat: 37.6213, lon: -122.3790 },
  { iata: 'ORD', icao: 'KORD', name: '시카고 오헤어공항', en: "Chicago O'Hare", city: 'Chicago', lat: 41.9742, lon: -87.9073 },
  { iata: 'ATL', icao: 'KATL', name: '애틀랜타공항', en: 'Atlanta Hartsfield', city: 'Atlanta', lat: 33.6407, lon: -84.4277 },
  { iata: 'DFW', icao: 'KDFW', name: '댈러스공항', en: 'Dallas Fort Worth', city: 'Dallas', lat: 32.8998, lon: -97.0403 },
  { iata: 'SEA', icao: 'KSEA', name: '시애틀공항', en: 'Seattle-Tacoma', city: 'Seattle', lat: 47.4502, lon: -122.3088 },
  { iata: 'MIA', icao: 'KMIA', name: '마이애미공항', en: 'Miami Intl', city: 'Miami', lat: 25.7959, lon: -80.2870 },
  { iata: 'HNL', icao: 'PHNL', name: '호놀룰루공항', en: 'Honolulu Intl', city: 'Honolulu', lat: 21.3187, lon: -157.9225 },
  { iata: 'YYZ', icao: 'CYYZ', name: '토론토공항', en: 'Toronto Pearson', city: 'Toronto', lat: 43.6777, lon: -79.6248 },
  { iata: 'YVR', icao: 'CYVR', name: '밴쿠버공항', en: 'Vancouver Intl', city: 'Vancouver', lat: 49.1947, lon: -123.1792 },
  { iata: 'MEX', icao: 'MMMX', name: '멕시코시티공항', en: 'Mexico City Intl', city: 'Mexico City', lat: 19.4361, lon: -99.0719 },
  { iata: 'GRU', icao: 'SBGR', name: '상파울루공항', en: 'Sao Paulo Guarulhos', city: 'Sao Paulo', lat: -23.4356, lon: -46.4731 },
  { iata: 'EZE', icao: 'SAEZ', name: '부에노스아이레스', en: 'Buenos Aires Ezeiza', city: 'Buenos Aires', lat: -34.8222, lon: -58.5358 },
  { iata: 'SCL', icao: 'SCEL', name: '산티아고공항', en: 'Santiago Merino Benitez', city: 'Santiago', lat: -33.3930, lon: -70.7858 },
  { iata: 'CAI', icao: 'HECA', name: '카이로공항', en: 'Cairo Intl', city: 'Cairo', lat: 30.1219, lon: 31.4056 },
  { iata: 'ADD', icao: 'HAAB', name: '아디스아바바공항', en: 'Addis Ababa Bole', city: 'Addis Ababa', lat: 8.9779, lon: 38.7993 },
  { iata: 'JNB', icao: 'FAOR', name: '요하네스버그공항', en: 'Johannesburg OR Tambo', city: 'Johannesburg', lat: -26.1367, lon: 28.2411 }
];

function parseOpenSkyVector(v, nowSec) {
  if (!Array.isArray(v) || typeof v[5] !== 'number' || typeof v[6] !== 'number') return null;
  const spdKts = Math.round((typeof v[9] === 'number' ? v[9] : 0) * 1.94384);
  const vrFpm = Math.round((typeof v[11] === 'number' ? v[11] : 0) * 196.85);
  if (v[8] && !(spdKts >= 95 && vrFpm >= 250)) return null; // airborne & liftoff only
  const icao24 = String(v[0] || '').trim().toLowerCase();
  if (!icao24) return null;

  const callsign = String(v[1] || '').trim() || icao24.toUpperCase();
  const country = resolveAircraftCountry(icao24, '', v[2]);
  const csInfo = decodeCallsign(callsign);
  const altM = Math.max(0, Math.round(typeof v[7] === 'number' ? v[7] : (typeof v[13] === 'number' ? v[13] : 0)));
  const geomAltM = typeof v[13] === 'number' ? Math.max(0, Math.round(v[13])) : null;
  const altGeomFt = geomAltM !== null ? Math.round(geomAltM * 3.28084) : null;
  const velMs = typeof v[9] === 'number' ? v[9] : 0;
  const vrateMs = typeof v[11] === 'number' ? v[11] : 0;
  const posSourceMap = { 0: 'ADS-B', 1: 'ASTERIX', 2: 'MLAT', 3: 'FLARM' };
  const positionSource = typeof v[16] === 'number' ? (posSourceMap[v[16]] || 'ADS-B') : 'ADS-B';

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
    squawk: v[14] ? String(v[14]).trim() : '----',
    lat: Number(v[6].toFixed(4)),
    lon: Number(v[5].toFixed(4)),
    altitudeM: altM,
    altitudeFt: Math.round(altM * 3.28084),
    altGeomFt,
    speedMs: Number(velMs.toFixed(1)),
    speedKts: Math.round(velMs * 1.94384),
    speedKmh: Math.round(velMs * 3.6),
    heading: typeof v[10] === 'number' ? Number((((v[10] % 360) + 360) % 360).toFixed(1)) : 0,
    verticalRateMs: Number(vrateMs.toFixed(2)),
    verticalRateFpm: Math.round(vrateMs * 196.85),
    onGround: false,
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
    lastContact: typeof v[4] === 'number' ? v[4] : nowSec
  };
}

function parseAdsbFiItem(ac, nowSec) {
  if (!ac || typeof ac.lat !== 'number' || typeof ac.lon !== 'number') return null;
  if (ac.alt_baro === 'ground' || ac.alt_baro === 0) return null;
  const icao24 = String(ac.hex || '').trim().toLowerCase();
  if (!icao24) return null;

  const callsign = String(ac.flight || '').trim() || String(ac.r || '').trim() || icao24.toUpperCase();
  const registration = String(ac.r || icao24.toUpperCase()).trim();
  const country = resolveAircraftCountry(icao24, registration, '');
  const csInfo = decodeCallsign(callsign);
  const altFt = Math.max(0, Math.round(typeof ac.alt_baro === 'number' ? ac.alt_baro : (typeof ac.alt_geom === 'number' ? ac.alt_geom : 0)));
  const altGeomFt = typeof ac.alt_geom === 'number' ? Math.max(0, Math.round(ac.alt_geom)) : null;
  const speedKts = typeof ac.gs === 'number' ? Math.round(ac.gs) : 0;
  const vrateFpm = typeof ac.baro_rate === 'number'
    ? Math.round(ac.baro_rate)
    : (typeof ac.geom_rate === 'number' ? Math.round(ac.geom_rate) : 0);
  const seen = typeof ac.seen_pos === 'number'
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
    altitudeM: Math.round(altFt * 0.3048),
    altitudeFt: altFt,
    altGeomFt,
    speedMs: Number((speedKts * 0.514444).toFixed(1)),
    speedKts,
    speedKmh: Math.round(speedKts * 1.852),
    heading: typeof ac.track === 'number' ? Number((((ac.track % 360) + 360) % 360).toFixed(1)) : 0,
    verticalRateMs: Number((vrateFpm * 0.00508).toFixed(2)),
    verticalRateFpm: vrateFpm,
    onGround: false,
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
    source: 'adsbfi',
    lastContact: Math.max(0, nowSec - seen)
  };
}

/**
 * Probes an AeroGlobe backend `/api/health` endpoint and distinguishes between:
 *  - ok: backend is awake and healthy
 *  - definitiveAbsent: static host (HTTP 404/405 or HTML response) with no backend at this origin
 *  - transient/cold-start: timeout, network error, or HTTP 502/503/504 (e.g. Render free-tier waking up)
 */
export async function probeBackendHealth(baseUrl = '', timeoutMs = 6000, fetchImpl = globalThis.fetch) {
  try {
    const cleanBase = baseUrl ? baseUrl.replace(/\/$/, '') : '';
    const url = cleanBase ? `${cleanBase}/api/health` : './api/health';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url, { cache: 'no-store', signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const definitiveAbsent = res.status === 404 || res.status === 405;
      return { ok: false, status: res.status, definitiveAbsent };
    }
    const ct = res.headers?.get?.('content-type') || '';
    if (!ct.includes('application/json')) {
      return { ok: false, status: res.status, definitiveAbsent: true };
    }
    const data = await res.json();
    return { ok: data?.status === 'ok', status: res.status, definitiveAbsent: false };
  } catch {
    return { ok: false, status: 0, definitiveAbsent: false };
  }
}

/**
 * Detects whether a same-origin or configured remote AeroGlobe live backend is awake,
 * or currently waking from cold start (e.g. Render free-tier standby).
 * Never traps users in broken browser-direct mode while a real backend is booting.
 */
export async function detectBackendConnection({
  remoteBase = '',
  sameOriginTimeoutMs = 4000,
  remoteTimeoutMs = 8000,
  fetchImpl = globalThis.fetch
} = {}) {
  const cleanRemote = (remoteBase || '').trim().replace(/\/$/, '');
  const disabledRemote = cleanRemote === 'none' || cleanRemote === 'off' || cleanRemote === 'false';

  // 1) Probe same-origin backend (Render direct visit, self-hosted Node, or localhost)
  const sameProbe = await probeBackendHealth('', sameOriginTimeoutMs, fetchImpl);
  if (sameProbe.ok) {
    return { available: true, waking: false, apiBase: '' };
  }
  if (!sameProbe.definitiveAbsent) {
    // Same origin timed out or returned 502/503 (e.g. SW cached HTML loaded while Render boots)
    return { available: false, waking: true, apiBase: '' };
  }

  // 2) Same origin is static hosting (e.g. GitHub Pages 404) -> connect to configured remote backend
  if (cleanRemote && !disabledRemote) {
    const remoteProbe = await probeBackendHealth(cleanRemote, remoteTimeoutMs, fetchImpl);
    if (remoteProbe.ok) {
      return { available: true, waking: false, apiBase: cleanRemote };
    }
    if (!remoteProbe.definitiveAbsent) {
      return { available: false, waking: true, apiBase: cleanRemote };
    }
  }

  return { available: false, waking: false, apiBase: '' };
}

export class LiveBrowserAdsbClient {
  constructor() {
    this.maxFlights = 25000;
    this.openSkyBackoffUntil = 0;
    this.lastOpenSkyFetch = 0;
    this.lastOpenSkyError = null;
    this.lastAdsbFiFetch = 0;
    this.lastAdsbFiKey = '';
  }

  async fetchOpenSky(force = false) {
    const now = Date.now();
    if (!force && now < this.openSkyBackoffUntil) {
      const waitSec = Math.ceil((this.openSkyBackoffUntil - now) / 1000);
      return {
        ok: false,
        source: 'opensky',
        error: t('errOpenSkyRetry', {
          reason: this.lastOpenSkyError || t('errOpenSkyRateLimit'),
          sec: waitSec
        }),
        flights: []
      };
    }

    this.lastOpenSkyFetch = now;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const res = await fetch(OPENSKY_URL, { signal: controller.signal });
      clearTimeout(timer);

      if (res.status === 429) {
        this.lastOpenSkyError = t('errOpenSkyRateLimit');
        this.openSkyBackoffUntil = now + 60000;
        return { ok: false, source: 'opensky', error: this.lastOpenSkyError, flights: [] };
      }
      if (!res.ok) {
        this.lastOpenSkyError = t('errOpenSkyHttp', { status: res.status });
        this.openSkyBackoffUntil = now + 30000;
        return { ok: false, source: 'opensky', error: this.lastOpenSkyError, flights: [] };
      }

      const data = await res.json();
      const states = Array.isArray(data?.states) ? data.states : [];
      const nowSec = Math.floor(now / 1000);
      const parsed = [];
      for (const v of states) {
        const f = parseOpenSkyVector(v, nowSec);
        if (f) parsed.push(f);
      }

      const sampled = [];
      const step = parsed.length > this.maxFlights ? parsed.length / this.maxFlights : 1;
      for (let i = 0; i < Math.min(this.maxFlights, parsed.length); i++) {
        sampled.push(parsed[Math.floor(i * step)]);
      }

      this.lastOpenSkyError = null;
      this.openSkyBackoffUntil = 0;
      return {
        ok: true,
        source: 'opensky',
        totalRaw: parsed.length,
        updatedAt: Date.now(),
        flights: sampled
      };
    } catch (err) {
      this.lastOpenSkyError = err?.name === 'AbortError'
        ? t('errOpenSkyTimeout')
        : t('errOpenSkyConnect');
      this.openSkyBackoffUntil = now + 25000;
      return { ok: false, source: 'opensky', error: this.lastOpenSkyError, flights: [] };
    }
  }

  async fetchAdsbFi(lat = 37.46, lon = 126.44, distNm = 250) {
    const now = Date.now();
    const key = `${Math.round(lat)}:${Math.round(lon)}`;
    // Respect adsb.fi 1 req/s rate limit
    if (now - this.lastAdsbFiFetch < 2500 && key === this.lastAdsbFiKey) {
      return { ok: false, skipped: true, source: 'adsbfi', flights: [] };
    }
    this.lastAdsbFiFetch = now;
    this.lastAdsbFiKey = key;

    try {
      const clampedDist = Math.max(10, Math.min(250, Math.round(distNm)));
      const url = `${ADSBFI_BASE_URL}/lat/${Number(lat).toFixed(3)}/lon/${Number(lon).toFixed(3)}/dist/${clampedDist}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);

      if (res.status === 429) {
        return { ok: false, source: 'adsbfi', error: t('errAdsbFiRateLimit'), flights: [] };
      }
      if (!res.ok) {
        return { ok: false, source: 'adsbfi', error: t('errAdsbFiHttp', { status: res.status }), flights: [] };
      }

      const data = await res.json();
      const list = Array.isArray(data?.aircraft) ? data.aircraft : (Array.isArray(data?.ac) ? data.ac : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (const ac of list) {
        const f = parseAdsbFiItem(ac, nowSec);
        if (f) flights.push(f);
      }

      return {
        ok: true,
        source: 'adsbfi',
        totalRaw: flights.length,
        updatedAt: Date.now(),
        flights
      };
    } catch (err) {
      return {
        ok: false,
        source: 'adsbfi',
        error: err?.name === 'AbortError' ? t('errAdsbFiTimeout') : t('errAdsbFiConnect'),
        flights: []
      };
    }
  }

  async fetchLive({ provider = 'opensky', lat = 37.46, lon = 126.44, force = false } = {}) {
    if (provider === 'adsbfi') {
      const regional = await this.fetchAdsbFi(lat, lon, 250);
      return {
        ok: regional.ok,
        skipped: Boolean(regional.skipped),
        activeSource: 'adsbfi',
        notice: null,
        error: regional.ok ? null : (regional.error || null),
        updatedAt: regional.updatedAt || null,
        totalRaw: regional.totalRaw ?? regional.flights.length,
        flights: regional.flights || []
      };
    }

    const globalRes = await this.fetchOpenSky(force);
    if (globalRes.ok) {
      return {
        ok: true,
        activeSource: 'opensky',
        notice: null,
        error: null,
        updatedAt: globalRes.updatedAt,
        totalRaw: globalRes.totalRaw,
        flights: globalRes.flights
      };
    }

    // Automatic failover to another 100% real-time ADS-B network (adsb.fi) around current camera view
    const regionalRes = await this.fetchAdsbFi(lat, lon, 250);
    if (regionalRes.ok) {
      return {
        ok: true,
        activeSource: 'adsbfi',
        notice: t('noticeOpenSkyFailover'),
        error: null,
        updatedAt: regionalRes.updatedAt,
        totalRaw: regionalRes.totalRaw,
        flights: regionalRes.flights
      };
    }

    return {
      ok: false,
      activeSource: 'opensky',
      notice: null,
      error: globalRes.error || regionalRes.error || t('errDirectFeedUnavailable'),
      updatedAt: null,
      totalRaw: 0,
      flights: []
    };
  }
}

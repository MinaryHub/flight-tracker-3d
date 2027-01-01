import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOpenSkyStateVector,
  parseAdsbFiAircraft,
  parseAvioAdsbDatalinkPayload,
  haversineKm,
  LiveAdsbClient,
  GLOBAL_LIVE_HUBS,
  OCEANIC_CORRIDOR_HUBS,
  GLOBAL_FLEET_TYPE_GROUPS
} from '../src/opensky.js';
import { AircraftEnrichmentService, parseAdsbDbResponse, parseHexDbRoute } from '../src/enrichment.js';
import {
  resolveAircraftCountry,
  decodeCallsign,
  classifyAircraftIcon,
  matchesFlightQuery,
  matchAirportsQuery,
  encodeFlightCompactRow,
  decodeFlightCompactRow
} from '../public/aviation-meta.js';
import { I18N_DICTIONARY, getLang, setLang, t, applyDomTranslations } from '../public/i18n.js';
import { PLACE_LABELS } from '../public/places-data.js';
import { probeBackendHealth, detectBackendConnection, LiveBrowserAdsbClient, STATIC_AIRPORTS } from '../public/flight-engine.js';
import {
  createAppServer,
  createRequestHandler,
  createIpRateLimiter,
  parseMetarResponse,
  compactFlightForList,
  mergeCachedEnrichment
} from '../src/server.js';
import { normalizeVercelRequestUrl, getVercelWaitUntil } from '../api/index.js';
import {
  Globe3D,
  buildAircraftOccupancyGrid,
  countAircraftInBox,
  getPlaceZoomPolicy,
  selectPlaceLabelPlacement,
  screenToLatLon,
  computeZoomToCursorCamera,
  formatAtcTagLabel,
  projectFlightTangent
} from '../public/globe.js';

test('classifyAircraftIcon distinguishes aircraft by size and purpose', () => {
  assert.equal(classifyAircraftIcon({ aircraftType: 'A388', callsign: 'UAE322' }).kind, 'super_heavy');
  assert.equal(classifyAircraftIcon({ aircraftType: 'B77W', callsign: 'KAL081' }).kind, 'heavy');
  assert.equal(classifyAircraftIcon({ aircraftType: 'B77L', callsign: 'FDX501' }).kind, 'cargo');
  assert.equal(classifyAircraftIcon({ aircraftType: 'A321', callsign: 'AAR102' }).kind, 'narrowbody');
  assert.equal(classifyAircraftIcon({ aircraftType: 'GLEX', callsign: 'N650GA' }).kind, 'bizjet');
  assert.equal(classifyAircraftIcon({ aircraftType: 'C172', callsign: 'HL1234' }).kind, 'prop');
  assert.equal(classifyAircraftIcon({ aircraftType: 'H135', category: 'A7' }).kind, 'helicopter');
  assert.equal(classifyAircraftIcon({ aircraftType: 'F16', isMilitary: true }).kind, 'military_fighter');
  assert.equal(classifyAircraftIcon({ aircraftType: 'C17', callsign: 'RCH401' }).kind, 'military_heavy');
  assert.equal(classifyAircraftIcon({ aircraftType: 'RQ4', category: 'B6' }).kind, 'uav');
});

test('resolveAircraftCountry decodes ICAO24 hex & registration into Korean country + flag', () => {
  const kr = resolveAircraftCountry('71bf01', 'HL7701', '');
  assert.equal(kr.iso, 'KR');
  assert.equal(kr.nameKo, '대한민국');
  assert.equal(kr.flag, '🇰🇷');

  const hk = resolveAircraftCountry('780a01', 'B-KQA', '');
  assert.equal(hk.iso, 'HK');
  assert.equal(hk.nameKo, '홍콩');

  const us = resolveAircraftCountry('a12345', '', 'adsb.lol Live');
  assert.equal(us.iso, 'US');
  assert.equal(us.nameKo, '미국');
});

test('decodeCallsign converts ICAO callsign to IATA flight number & Korean airline name', () => {
  const ke = decodeCallsign('KAL081');
  assert.equal(ke.iataFlight, 'KE81');
  assert.equal(ke.airlineKo, '대한항공');

  const oz = decodeCallsign('AAR201');
  assert.equal(oz.iataFlight, 'OZ201');
  assert.equal(oz.airlineKo, '아시아나항공');

  const jl = decodeCallsign('JAL25');
  assert.equal(jl.iataFlight, 'JL25');
  assert.equal(jl.airlineKo, '일본항공 (JAL)');
});

test('parseHexDbRoute handles direct and multi-leg ICAO routes', () => {
  assert.deepEqual(parseHexDbRoute('RKSI-KJFK'), {
    originIcao: 'RKSI',
    destinationIcao: 'KJFK',
    via: []
  });
  assert.deepEqual(parseHexDbRoute('ZYHE-ZYHB-ZSPD'), {
    originIcao: 'ZYHE',
    destinationIcao: 'ZSPD',
    via: ['ZYHB']
  });
  assert.equal(parseHexDbRoute('INVALID'), null);
});

test('parseOpenSkyStateVector normalizes valid 17-element OpenSky state vector', () => {
  const raw = [
    '71be20', 'KAL081  ', 'Republic of Korea', 1700000000, 1700000001,
    126.4407, 37.4602, 10668, false, 245.5, 42.3, 2.5, null, 10900, '2415', false, 0
  ];
  const parsed = parseOpenSkyStateVector(raw, 1700000001);

  assert.ok(parsed);
  assert.equal(parsed.icao24, '71be20');
  assert.equal(parsed.callsign, 'KAL081');
  assert.equal(parsed.iataFlight, 'KE81');
  assert.equal(parsed.airlineName, '대한항공');
  assert.equal(parsed.originCountry, '대한민국');
  assert.equal(parsed.countryFlag, '🇰🇷');
  assert.equal(parsed.altitudeM, 10668);
  assert.ok(parsed.altitudeFt > 34900 && parsed.altitudeFt < 35100);
  assert.ok(parsed.altGeomFt > 35700 && parsed.altGeomFt < 35800);
  assert.ok(parsed.speedKts > 470 && parsed.speedKts < 485);
  assert.equal(parsed.squawk, '2415');
  assert.equal(parsed.positionSource, 'ADS-B');
  assert.equal(parsed.source, 'opensky');
});

test('parseOpenSkyStateVector rejects entries missing coordinates', () => {
  assert.equal(parseOpenSkyStateVector(['abc123', 'TEST', 'KR', 0, 0, null, 37.5]), null);
  assert.equal(parseOpenSkyStateVector([]), null);
});

test('parseAdsbFiAircraft normalizes adsb.fi v3 live aircraft object and extended avionics', () => {
  const ac = {
    hex: '71bf01',
    flight: 'AAR201  ',
    r: 'HL8382',
    t: 'A359',
    desc: 'AIRBUS A350-900',
    lat: 37.51,
    lon: 126.82,
    alt_baro: 35000,
    alt_geom: 35425,
    gs: 482,
    track: 85.4,
    baro_rate: 64,
    squawk: '2140',
    type: 'adsb_icao',
    category: 'A5',
    mach: 0.842,
    ias: 282,
    tas: 478,
    nav_altitude_mcp: 36000,
    nav_qnh: 1013.2,
    oat: -52,
    wd: 275,
    ws: 68,
    year: '2019',
    rssi: -14.6,
    messages: 4120,
    seen: 2
  };
  const parsed = parseAdsbFiAircraft(ac, 1700000000);

  assert.ok(parsed);
  assert.equal(parsed.icao24, '71bf01');
  assert.equal(parsed.callsign, 'AAR201');
  assert.equal(parsed.iataFlight, 'OZ201');
  assert.equal(parsed.airlineName, '아시아나항공');
  assert.equal(parsed.originCountry, '대한민국');
  assert.equal(parsed.countryFlag, '🇰🇷');
  assert.equal(parsed.registration, 'HL8382');
  assert.equal(parsed.aircraftType, 'A359');
  assert.equal(parsed.altitudeFt, 35000);
  assert.equal(parsed.altGeomFt, 35425);
  assert.equal(parsed.speedKts, 482);
  assert.equal(parsed.positionSource, 'ADSB');
  assert.equal(parsed.category, 'A5');
  assert.equal(parsed.mach, 0.842);
  assert.equal(parsed.ias, 282);
  assert.equal(parsed.tas, 478);
  assert.equal(parsed.navAltFt, 36000);
  assert.equal(parsed.navQnh, 1013.2);
  assert.equal(parsed.oat, -52);
  assert.equal(parsed.windDir, 275);
  assert.equal(parsed.windSpeedKts, 68);
  assert.equal(parsed.year, '2019');
  assert.equal(parsed.rssi, -14.6);
  assert.equal(parsed.messages, 4120);
  assert.equal(parsed.source, 'adsbfi');
  assert.equal(parsed.onGround, false);
});

test('parseAdsbFiAircraft flags ground aircraft accurately', () => {
  const ac = { hex: 'a00001', lat: 37.46, lon: 126.44, alt_baro: 'ground' };
  const parsed = parseAdsbFiAircraft(ac, 1700000000);
  assert.ok(parsed);
  assert.equal(parsed.onGround, true);
  assert.equal(parsed.altitudeFt, 0);
  assert.equal(parsed.originCountry, '미국');
});

test('parseAdsbDbResponse extracts aircraft metadata and origin/destination flightroute', () => {
  const raw = {
    response: {
      aircraft: {
        type: '777-3B5ER',
        icao_type: 'B77W',
        manufacturer: 'Boeing',
        registration: 'HL8008',
        registered_owner: 'Korean Air',
        registered_owner_country_name: 'Republic of Korea',
        registered_owner_country_iso_name: 'KR',
        url_photo: 'https://example.com/hl8008.jpg',
        url_photo_thumbnail: 'https://example.com/hl8008_thumb.jpg'
      },
      flightroute: {
        callsign_iata: 'KE081',
        airline: { name: 'Korean Air', iata: 'KE', icao: 'KAL', country: 'South Korea' },
        origin: {
          iata_code: 'ICN',
          icao_code: 'RKSI',
          name: 'Incheon International Airport',
          municipality: 'Seoul',
          country_name: 'South Korea',
          country_iso_name: 'KR',
          latitude: 37.4691,
          longitude: 126.4505
        },
        destination: {
          iata_code: 'JFK',
          icao_code: 'KJFK',
          name: 'John F Kennedy International Airport',
          municipality: 'New York',
          country_name: 'United States',
          country_iso_name: 'US',
          latitude: 40.6398,
          longitude: -73.7789
        }
      }
    }
  };

  const parsed = parseAdsbDbResponse(raw);
  assert.ok(parsed);
  assert.equal(parsed.aircraft.manufacturer, 'Boeing');
  assert.equal(parsed.aircraft.type, '777-3B5ER');
  assert.equal(parsed.aircraft.icaoType, 'B77W');
  assert.equal(parsed.aircraft.registration, 'HL8008');
  assert.equal(parsed.aircraft.owner, 'Korean Air');
  assert.equal(parsed.aircraft.photoUrl, 'https://example.com/hl8008.jpg');
  assert.equal(parsed.flightroute.callsignIata, 'KE081');
  assert.equal(parsed.flightroute.airline.name, 'Korean Air');
  assert.equal(parsed.flightroute.origin.iata, 'ICN');
  assert.equal(parsed.flightroute.origin.lat, 37.4691);
  assert.equal(parsed.flightroute.destination.iata, 'JFK');
  assert.equal(parsed.flightroute.destination.lon, -73.7789);
});

test('LiveAdsbClient._getHubSnapshot preserves exact unaltered transponder coordinates with zero dead-reckoning', () => {
  const client = new LiveAdsbClient({ serverless: true, hubRetentionMs: 600_000, oceanicRetentionMs: 25 * 60_000 });
  const now = Date.now();
  client.hubFlights.set('71be20', {
    fetchedAt: now - 120_000,
    flight: {
      icao24: '71be20',
      callsign: 'KAL081',
      lat: 37.1234,
      lon: 127.5678,
      altitudeM: 10000,
      altitudeFt: 32808,
      speedMs: 250,
      speedKts: 486,
      heading: 90,
      verticalRateMs: 5,
      verticalRateFpm: 984,
      onGround: false
    }
  });
  const snap = client._getHubSnapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0].lat, 37.1234);
  assert.equal(snap[0].lon, 127.5678);
  assert.equal(snap[0].altitudeFt, 32808);
  assert.equal(snap[0].altitudeM, 10000);
});

test('HTTP server serves live-only flights, detail, enrichment, search, airports, and never fabricates simulated data on feed outage', async () => {
  const mockLiveFlights = [
    {
      icao24: '71be20',
      callsign: 'KAL081',
      originCountry: 'Republic of Korea',
      aircraftType: 'B77W',
      aircraftLabel: 'Boeing 777-300ER',
      registration: 'HL8008',
      squawk: '2415',
      lat: 37.46,
      lon: 126.44,
      altitudeM: 10668,
      altitudeFt: 35000,
      speedMs: 250,
      speedKts: 486,
      speedKmh: 900,
      heading: 42,
      verticalRateMs: 0,
      verticalRateFpm: 0,
      onGround: false,
      source: 'opensky',
      lastContact: Math.floor(Date.now() / 1000)
    }
  ];

  let failFeed = false;
  const mockAdsbClient = {
    async fetchLiveFlights() {
      if (failFeed) {
        return { ok: false, source: 'opensky', error: 'HTTP 429', flights: [] };
      }
      return {
        ok: true,
        source: 'opensky',
        updatedAt: Date.now(),
        totalRaw: 1,
        flights: mockLiveFlights
      };
    },
    getStatus() {
      return { authenticated: false, lastSuccessAt: null, lastError: null, cachedCount: 1, backoffActive: false };
    }
  };

  const mockEnrichmentService = {
    async lookup(icao24, callsign) {
      return {
        ok: true,
        icao24,
        callsign,
        aircraft: { manufacturer: 'Boeing', type: '777-3B5ER', icaoType: 'B77W', owner: 'Korean Air' },
        flightroute: {
          callsignIata: 'KE081',
          origin: { iata: 'ICN', city: 'Seoul', lat: 37.4691, lon: 126.4505 },
          destination: { iata: 'JFK', city: 'New York', lat: 40.6398, lon: -73.7789 }
        },
        photo: { url: 'https://example.com/hl8008.jpg', credit: 'Planespotters.net' }
      };
    }
  };

  const server = createAppServer({ adsbClient: mockAdsbClient, enrichmentService: mockEnrichmentService });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.mode, 'live-only');

    const debugRes = await fetch(`${baseUrl}/api/debug`);
    assert.equal(debugRes.status, 200);
    const debugData = await debugRes.json();
    assert.equal(debugData.mode, 'live-only');
    assert.ok(debugData.upstream);

    const flightsRes = await fetch(`${baseUrl}/api/flights`);
    assert.equal(flightsRes.status, 200);
    const flightsData = await flightsRes.json();
    assert.equal(flightsData.ok, true);
    assert.equal(flightsData.activeSource, 'opensky');
    assert.equal(flightsData.count, 1);
    assert.equal(flightsData.flights[0].callsign, 'KAL081');

    const detailRes = await fetch(`${baseUrl}/api/flights/71be20`);
    assert.equal(detailRes.status, 200);
    const detailData = await detailRes.json();
    assert.equal(detailData.flight.icao24, '71be20');
    assert.ok(Array.isArray(detailData.track));

    const enrichRes = await fetch(`${baseUrl}/api/enrich/71be20?callsign=KAL081`);
    assert.equal(enrichRes.status, 200);
    const enrichData = await enrichRes.json();
    assert.equal(enrichData.ok, true);
    assert.equal(enrichData.aircraft.manufacturer, 'Boeing');
    assert.equal(enrichData.flightroute.origin.iata, 'ICN');
    assert.equal(enrichData.flightroute.destination.iata, 'JFK');
    assert.equal(enrichData.photo.url, 'https://example.com/hl8008.jpg');

    // When live feed fails, server MUST return 0 flights (zero simulated fallback)
    failFeed = true;
    const outageRes = await fetch(`${baseUrl}/api/flights`);
    assert.equal(outageRes.status, 200);
    const outageData = await outageRes.json();
    assert.equal(outageData.ok, false);
    assert.equal(outageData.count, 0);
    assert.deepEqual(outageData.flights, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Pure-live mode: OceanicEstimator is removed, /api/flights never emits estimated aircraft, and UI has no estimation toggles', async () => {
  const fs = await import('node:fs');
  assert.equal(fs.existsSync(new URL('../src/oceanic-estimator.js', import.meta.url)), false, 'src/oceanic-estimator.js must be deleted');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /toggle-estimated/);
  assert.doesNotMatch(html, /legend-estimated/);

  const liveFlight = {
    icao24: '71be20',
    callsign: 'KAL081',
    lat: 37.46,
    lon: 126.44,
    altitudeFt: 35000,
    speedKts: 480,
    speedKmh: 889,
    heading: 42,
    onGround: false,
    source: 'opensky'
  };
  const mockAdsbClient = {
    async fetchLiveFlights() {
      return { ok: true, source: 'opensky', updatedAt: Date.now(), totalRaw: 1, flights: [liveFlight] };
    },
    getStatus() {
      return { authenticated: false };
    }
  };

  const server = createAppServer({ adsbClient: mockAdsbClient });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const plain = await (await fetch(`${baseUrl}/api/flights`)).json();
    assert.equal(plain.liveCount, 1);
    assert.equal(plain.estimatedCount, 0);
    assert.equal(plain.flights.length, 1);
    assert.equal(plain.flights.some((f) => f.estimated), false);

    // Even if a legacy client passes ?estimated=1, server strictly returns pure-live flights only
    const legacyParam = await (await fetch(`${baseUrl}/api/flights?estimated=1`)).json();
    assert.equal(legacyParam.liveCount, 1);
    assert.equal(legacyParam.estimatedCount, 0);
    assert.equal(legacyParam.flights.length, 1);
    assert.equal(legacyParam.flights.some((f) => f.estimated), false);
    assert.equal(legacyParam.flights[0].lat, 37.46);
    assert.equal(legacyParam.flights[0].lon, 126.44);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('createIpRateLimiter enforces per-IP limits and resets after window', () => {
  const limit = createIpRateLimiter({ windowMs: 10_000, max: 2 });
  assert.equal(limit('1.2.3.4', 1000).allowed, true);
  assert.equal(limit('1.2.3.4', 2000).allowed, true);
  const blocked = limit('1.2.3.4', 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  // Different IP unaffected
  assert.equal(limit('5.6.7.8', 3000).allowed, true);
  // Resets cleanly after window elapses
  assert.equal(limit('1.2.3.4', 12000).allowed, true);
});

test('HTTP server coalesces concurrent /api/flights requests via snapshot cache, compresses with Gzip, and enforces per-IP rate limits', async () => {
  let upstreamCalls = 0;
  const bigFlights = Array.from({ length: 40 }, (_, i) => ({
    icao24: `71be${String(i).padStart(2, '0')}`,
    callsign: `KAL${100 + i}`,
    lat: 37.4 + i * 0.01,
    lon: 126.4 + i * 0.01,
    altitudeFt: 35000,
    speedKts: 480,
    heading: 90,
    onGround: false,
    source: 'adsblol'
  }));
  const mockAdsbClient = {
    async fetchLiveFlights() {
      upstreamCalls++;
      return { ok: true, source: 'adsb-global', updatedAt: Date.now(), totalRaw: bigFlights.length, flights: bigFlights };
    },
    getStatus() {
      return { authenticated: false };
    }
  };

  const server = createAppServer({
    adsbClient: mockAdsbClient,
    snapshotCacheMs: 3000,
    flightsRateLimitPerMin: 4,
    enrichRateLimitPerMin: 2
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 3 rapid requests from different IPs hit the shared 3s snapshot cache -> only 1 upstream call!
    const [r1, r2, r3] = await Promise.all([
      fetch(`${baseUrl}/api/flights?estimated=1`, { headers: { 'X-Forwarded-For': '10.0.0.1', 'Accept-Encoding': 'gzip' } }),
      fetch(`${baseUrl}/api/flights?estimated=1`, { headers: { 'X-Forwarded-For': '10.0.0.2', 'Accept-Encoding': 'gzip' } }),
      fetch(`${baseUrl}/api/flights?estimated=1`, { headers: { 'X-Forwarded-For': '10.0.0.3', 'Accept-Encoding': 'gzip' } })
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(r1.headers.get('content-encoding'), 'gzip');
    const j1 = await r1.json();
    assert.equal(j1.flights.length, 40);
    assert.equal(upstreamCalls, 1, 'Expected all concurrent/cached visitors to share 1 upstream call');

    // Per-IP rate limit triggers HTTP 429 on 5th request from same IP
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${baseUrl}/api/flights?estimated=1`, { headers: { 'X-Forwarded-For': '9.9.9.9' } });
      assert.equal(r.status, 200);
    }
    const blocked = await fetch(`${baseUrl}/api/flights?estimated=1`, { headers: { 'X-Forwarded-For': '9.9.9.9' } });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('HTTP server serves /api/weather/metar with IATA->ICAO resolution, caching, and CORS headers', async () => {
  let metarCalls = 0;
  const mockAdsbClient = {
    async fetchLiveFlights() {
      return { ok: true, source: 'opensky', updatedAt: Date.now(), totalRaw: 0, flights: [] };
    },
    getStatus() {
      return { activeSource: 'opensky' };
    }
  };
  const server = createAppServer({
    adsbClient: mockAdsbClient,
    async metarFetcher(icao) {
      metarCalls++;
      return parseMetarResponse({
        icaoId: icao,
        name: 'Incheon Intl',
        reportTime: '2026-11-24T12:00:00Z',
        temp: 9,
        dewp: 2,
        wdir: 310,
        wspd: 12,
        visib: '10+',
        altim: 1022.4,
        fltCat: 'VFR',
        rawOb: 'METAR RKSI 241200Z 31012KT 9999 FEW035 09/02 Q1022'
      }, icao);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const optRes = await fetch(`${baseUrl}/api/flights`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

    const m1 = await fetch(`${baseUrl}/api/weather/metar?iata=ICN`);
    assert.equal(m1.status, 200);
    assert.equal(m1.headers.get('access-control-allow-origin'), '*');
    const j1 = await m1.json();
    assert.equal(j1.ok, true);
    assert.equal(j1.cached, false);
    assert.equal(j1.metar.icao, 'RKSI');
    assert.equal(j1.metar.tempC, 9);
    assert.equal(j1.metar.altimHpa, 1022);
    assert.equal(j1.metar.fltCat, 'VFR');

    // Second request hits 10-minute cache
    const m2 = await fetch(`${baseUrl}/api/weather/metar?icao=RKSI`);
    const j2 = await m2.json();
    assert.equal(j2.ok, true);
    assert.equal(j2.cached, true);
    assert.equal(metarCalls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('i18n defaults to English, toggles cleanly between EN and KO, and keeps 100% dictionary & place label parity', () => {
  assert.equal(getLang(), 'en');
  assert.equal(t('modeGlobal'), 'Global');
  assert.equal(t('langButton'), '한국어');

  setLang('ko');
  assert.equal(getLang(), 'ko');
  assert.equal(t('modeGlobal'), '전세계');
  assert.equal(t('langButton'), 'EN');

  setLang('en');
  assert.equal(getLang(), 'en');

  const enKeys = Object.keys(I18N_DICTIONARY.en).sort();
  const koKeys = Object.keys(I18N_DICTIONARY.ko).sort();
  assert.deepEqual(enKeys, koKeys, 'EN and KO i18n dictionaries must contain identical keys');

  for (const pl of PLACE_LABELS) {
    assert.ok(pl.name && pl.en, `Place ${pl.name || pl.en} must have both Korean and English labels`);
  }

  const icon = classifyAircraftIcon({ aircraftType: 'B77W', callsign: 'KAL081' });
  assert.ok(icon.labelEn && icon.labelKo);
});

test('LiveAdsbClient exports and restores warm-start live flights and active coverage hubs cleanly on cold boot', () => {
  const t0 = 1_700_000_000_000;
  const clientA = new LiveAdsbClient();
  clientA.hubFlights.set('71be20', {
    fetchedAt: t0 - 20_000,
    flight: { icao24: '71be20', callsign: 'KAL081', lat: 37.46, lon: 126.44, altitudeFt: 35000, speedKts: 480, heading: 55 }
  });
  clientA.hubFlights.set('stale01', {
    fetchedAt: t0 - 400_000, // > 300s old -> must NOT be exported
    flight: { icao24: 'stale01', callsign: 'OLD01', lat: 35.0, lon: 129.0, altitudeFt: 30000, speedKts: 420, heading: 90 }
  });
  clientA.activeHubCoverage.set('KR-N', { lat: 37.5, lon: 126.9, count: 45, updatedAt: t0 - 10_000 });
  clientA.scannedCells.add('KR-N');

  const exported = clientA.exportLiveState(t0);
  assert.equal(exported.flights.length, 1);
  assert.equal(exported.activeHubs.length, 1);

  const clientB = new LiveAdsbClient();
  const restored = clientB.importLiveState(exported, t0 + 30_000);
  assert.equal(restored, 1);
  assert.equal(clientB.hubFlights.has('71be20'), true);
  assert.equal(clientB.hubFlights.has('stale01'), false);
  assert.equal(clientB.activeHubCoverage.has('KR-N'), true);
  assert.equal(clientB.scannedCells.has('KR-N'), true);
});

test('HTTP GET /api/flights/:icao24?live=1 uses high-frequency single-aircraft tracker and records track points', async () => {
  let singleCalls = 0;
  const mockAdsbClient = {
    async fetchLiveFlights() {
      return { ok: true, source: 'opensky', updatedAt: Date.now(), totalRaw: 0, flights: [] };
    },
    async fetchSingleAircraftLive(icao24) {
      singleCalls++;
      return {
        ok: true,
        cached: false,
        flight: {
          icao24,
          callsign: 'KAL081',
          lat: 37.5 + singleCalls * 0.02,
          lon: 126.5 + singleCalls * 0.02,
          altitudeFt: 35000,
          speedKts: 485,
          heading: 52,
          onGround: false,
          source: 'adsblol'
        }
      };
    },
    getStatus() {
      return { activeSource: 'adsb-global' };
    }
  };
  const server = createAppServer({ adsbClient: mockAdsbClient });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const r1 = await fetch(`${baseUrl}/api/flights/71be20?live=1`);
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.ok, true);
    assert.equal(j1.highFreq, true);
    assert.equal(j1.flight.callsign, 'KAL081');
    assert.equal(j1.track.length, 1);

    const r2 = await fetch(`${baseUrl}/api/flights/71be20?live=1`);
    const j2 = await r2.json();
    assert.equal(j2.track.length, 2);
    assert.equal(singleCalls, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('LiveAdsbClient automatically fails over to adsb.fi v2 for single-ICAO & special feeds when adsb.lol is in 429 backoff', async () => {
  const client = new LiveAdsbClient({ minProviderIntervalMs: 1 });
  client.adsbLolBackoffUntilMs = Date.now() + 60_000; // Simulate Render shared-IP 429 on adsb.lol

  const requestedUrls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).includes('/api/v2/icao/71be20')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ac: [{ hex: '71be20', flight: 'KAL081  ', lat: 37.5, lon: 126.5, alt_baro: 35000, gs: 480, track: 50 }] };
        }
      };
    }
    if (String(url).includes('/api/v2/mil')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ac: [{ hex: 'ae1234', flight: 'RCH401  ', lat: 36.0, lon: 128.0, alt_baro: 31000, gs: 450, track: 90, t: 'C17' }] };
        }
      };
    }
    return { ok: true, status: 200, async json() { return { ac: [] }; } };
  };

  try {
    const single = await client.fetchSingleAircraftLive('71be20');
    assert.equal(single.ok, true);
    assert.equal(single.provider, 'adsbfi');
    assert.equal(single.flight.callsign, 'KAL081');

    const special = await client.fetchGlobalSpecialFeeds();
    assert.equal(special.ok, true);
    assert.equal(special.provider, 'adsbfi');
    assert.equal(special.milCount, 1);
    assert.ok(requestedUrls.every((u) => u.startsWith('https://opendata.adsb.fi/api/v2/')));
  } finally {
    globalThis.fetch = origFetch;
    client.stop();
  }
});

test('detectBackendConnection enters waking mode during Render cold start instead of trapping in OpenSky direct fallback', async () => {
  // 1) GitHub Pages (./api/health -> 404) + Render sleeping (502 / timeout) -> waking: true on remoteBase
  const ghPagesColdBootFetch = async (url) => {
    if (String(url) === './api/health') {
      return { ok: false, status: 404, headers: new Headers({ 'content-type': 'text/html' }) };
    }
    return { ok: false, status: 502, headers: new Headers({ 'content-type': 'text/plain' }) };
  };
  const r1 = await detectBackendConnection({
    remoteBase: 'https://flight-tracker-3d.onrender.com',
    fetchImpl: ghPagesColdBootFetch
  });
  assert.deepEqual(r1, {
    available: false,
    waking: true,
    apiBase: 'https://flight-tracker-3d.onrender.com'
  });

  // 2) Render direct visit with SW-cached HTML while container boots (./api/health -> network error) -> same-origin waking: true
  const swCachedRenderFetch = async () => {
    throw new Error('Failed to fetch');
  };
  const r2 = await detectBackendConnection({
    remoteBase: 'https://flight-tracker-3d.onrender.com',
    fetchImpl: swCachedRenderFetch
  });
  assert.deepEqual(r2, {
    available: false,
    waking: true,
    apiBase: ''
  });

  // 3) Once Render finishes booting, follow-up probeBackendHealth succeeds
  const awakeProbe = await probeBackendHealth(
    'https://flight-tracker-3d.onrender.com',
    4000,
    async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      async json() { return { status: 'ok' }; }
    })
  );
  assert.deepEqual(awakeProbe, { ok: true, status: 200, definitiveAbsent: false });

  // 4) Explicitly disabling remote backend (?api=none) on static host falls back cleanly
  const r4 = await detectBackendConnection({
    remoteBase: 'none',
    fetchImpl: ghPagesColdBootFetch
  });
  assert.deepEqual(r4, { available: false, waking: false, apiBase: '' });

  // 5) LiveBrowserAdsbClient localizes error messages according to active EN/KO language
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    setLang('en');
    const client = new LiveBrowserAdsbClient();
    const enRes = await client.fetchOpenSky(true);
    assert.equal(enRes.ok, false);
    assert.equal(enRes.error, 'Unable to connect to OpenSky Network');

    setLang('ko');
    const koRes = await client.fetchOpenSky(true);
    assert.equal(koRes.ok, false);
    assert.equal(koRes.error, 'OpenSky Network에 연결할 수 없습니다');
  } finally {
    setLang('en');
    globalThis.fetch = origFetch;
  }
});

test('Vercel serverless handler normalizes rewrite URLs, hydrates once, and serves /api/cron/harvest without background timers', async () => {
  assert.equal(
    normalizeVercelRequestUrl('/api/index.js?__route=flights&estimated=1&provider=opensky'),
    '/api/flights?estimated=1&provider=opensky'
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/index.js?__route=flights/71be20&live=1'),
    '/api/flights/71be20?live=1'
  );
  assert.equal(normalizeVercelRequestUrl('/api/health'), '/api/health');

  let hydrateCalls = 0;
  let persistCalls = 0;
  let harvestPairsSeen = 0;
  const mockAdsbClient = {
    async loadWarmStartState() {
      hydrateCalls++;
      return 12;
    },
    async saveWarmStartState() {
      persistCalls++;
      return true;
    },
    async harvestServerlessBatch({ pairs }) {
      harvestPairsSeen = pairs;
      return { pairsCompleted: pairs, totalHarvested: 42, hubCount: 42 };
    },
    async fetchLiveFlights() {
      return { ok: true, source: 'adsb-global', updatedAt: Date.now(), totalRaw: 1, flights: [] };
    },
    getStatus() {
      return { activeSource: 'adsb-global' };
    }
  };

  const { handler, close } = createRequestHandler({
    serverless: true,
    adsbClient: mockAdsbClient
  });

  const invoke = (url) => new Promise((resolve) => {
    const chunks = [];
    const req = { method: 'GET', url, headers: { host: 'aeroglobe.vercel.app' }, socket: { remoteAddress: '127.0.0.1' } };
    const res = {
      status: 200,
      headers: {},
      writeHead(s, h) { this.status = s; this.headers = h || {}; },
      end(body) {
        if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
        resolve({ status: this.status, headers: this.headers, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      }
    };
    handler(req, res);
  });

  try {
    const health = await invoke(normalizeVercelRequestUrl('/api/index.js?__route=health'));
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.runtime, 'vercel-serverless');
    assert.equal(health.json.oceanicAnchors, undefined);
    assert.equal(hydrateCalls, 1);

    // Second call must NOT re-hydrate
    const cron = await invoke(normalizeVercelRequestUrl('/api/index.js?__route=cron/harvest&pairs=3'));
    assert.equal(cron.status, 200);
    assert.equal(cron.json.ok, true);
    assert.equal(cron.json.runtime, 'vercel-serverless');
    assert.equal(cron.json.pairsCompleted, 3);
    assert.equal(cron.json.persisted, true);
    assert.equal(hydrateCalls, 1);
    assert.equal(harvestPairsSeen, 3);
    assert.equal(persistCalls, 1);
  } finally {
    close();
  }
});

test('GLOBAL_LIVE_HUBS preserves 155 unique hubs and interleaves first 12 hubs across >= 5 continents', () => {
  assert.equal(GLOBAL_LIVE_HUBS.length, 155);
  const uniqueIds = new Set(GLOBAL_LIVE_HUBS.map((h) => h.id));
  assert.equal(uniqueIds.size, 155);

  const first12Prefixes = new Set(GLOBAL_LIVE_HUBS.slice(0, 12).map((h) => h.id.split('-')[0]));
  assert.ok(first12Prefixes.size >= 5, `Expected >=5 continental prefixes in first 12 hubs, got ${Array.from(first12Prefixes).join(',')}`);
  for (const expectedId of ['KR-N', 'UK-S', 'US-NE', 'SEA-MY', 'ME-AE', 'AU-SYD']) {
    assert.ok(
      GLOBAL_LIVE_HUBS.slice(0, 12).some((h) => h.id === expectedId),
      `Expected ${expectedId} in first 12 interleaved hubs`
    );
  }
});

test('LiveAdsbClient persists hubCursor and serves serverless cold start in 1 fast pair while dispatching batch to waitUntil', async () => {
  const clientA = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
  clientA.hubCursor = 37;
  const now = Date.now();
  clientA.hubFlights.set('71be20', {
    fetchedAt: now - 10_000,
    flight: { icao24: '71be20', callsign: 'KAL081', lat: 37.5, lon: 126.9, altitudeFt: 35000, speedMs: 240, heading: 90 }
  });
  const exported = clientA.exportLiveState(now);
  assert.equal(exported.hubCursor, 37);

  const clientB = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
  clientB.importLiveState(exported, now + 5_000);
  assert.equal(clientB.hubCursor, 37);

  const coldClient = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
  let fetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchCalls++;
    const s = String(url);
    if (s.includes('/mil') || s.includes('/sqk')) {
      return { ok: true, status: 200, async json() { return { ac: [] }; } };
    }
    const isFi = s.includes('adsb.fi');
    const hex = isFi ? `aaa${fetchCalls}` : `bbb${fetchCalls}`;
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          ac: [{ hex, flight: `TST${fetchCalls}  `, lat: 37.5, lon: 126.9, alt_baro: 34000, gs: 460, track: 90 }]
        };
      }
    };
  };

  const queuedTasks = [];

  try {
    const res = await coldClient.fetchLiveFlights({
      lat: 37.5,
      lon: 126.9,
      scheduleBackground: (fn) => queuedTasks.push(fn)
    });
    assert.equal(res.ok, true);
    assert.equal(res.backgroundScheduled, true);
    // Synchronous cold boot must have only made 1 pair (2 calls), not blocked on 5+ pairs
    assert.equal(fetchCalls, 2);
    assert.equal(queuedTasks.length, 1);

    await Promise.all(queuedTasks.map((fn) => fn()));
    assert.ok(fetchCalls >= 12, `Expected background batch to run 5 additional pairs + special feeds, got ${fetchCalls} calls`);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Verify getVercelWaitUntil reads Fluid Compute request-context symbol cleanly
  const sym = Symbol.for('@vercel/request-context');
  const prevSym = globalThis[sym];
  let captured = null;
  globalThis[sym] = { get: () => ({ waitUntil: (p) => { captured = p; } }) };
  try {
    const wu = getVercelWaitUntil();
    assert.equal(typeof wu, 'function');
    const marker = Promise.resolve('ok');
    wu(marker);
    assert.equal(captured, marker);
  } finally {
    globalThis[sym] = prevSym;
  }
});

test('Serverless Viewport-First focus=1 bypasses snapshotCache for uncovered continent and OpenSky OAuth2 shares compact Redis state', async () => {
  const client = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
  // Seed only East Asia and put serverless harvest on cooldown so uncovered London relies purely on focus=1
  const now = Date.now();
  client.hubFlights.set('71be20', {
    fetchedAt: now - 5_000,
    flight: { icao24: '71be20', callsign: 'KAL081', lat: 37.5, lon: 126.9, altitudeFt: 35000, speedMs: 240, heading: 90 }
  });
  client.lastServerlessHarvestMs = now;
  client.lastSpecialFeedMs = now;

  const requestedCoords = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    requestedCoords.push(s);
    if (s.includes('51.500') || s.includes('51.5')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ac: [
              { hex: '400a01', flight: 'BAW117  ', lat: 51.47, lon: -0.45, alt_baro: 36000, gs: 470, track: 280 },
              { hex: '400a02', flight: 'BAW118  ', lat: 51.55, lon: -0.35, alt_baro: 35000, gs: 465, track: 275 },
              { hex: '400a03', flight: 'BAW119  ', lat: 51.60, lon: -0.50, alt_baro: 34000, gs: 460, track: 270 }
            ]
          };
        }
      };
    }
    return { ok: true, status: 200, async json() { return { ac: [] }; } };
  };

  const { handler, close } = createRequestHandler({
    serverless: true,
    adsbClient: client,
    snapshotCacheMs: 3000
  });

  const invoke = (url) => new Promise((resolve) => {
    const chunks = [];
    const req = { method: 'GET', url, headers: { host: 'aeroglobe.vercel.app' }, socket: { remoteAddress: '127.0.0.1' } };
    const res = {
      status: 200,
      headers: {},
      writeHead(s, h) { this.status = s; this.headers = h || {}; },
      end(body) {
        if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
        resolve({ status: this.status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      }
    };
    handler(req, res, { waitUntil: () => {} });
  });

  try {
    // 1) Initial Seoul request populates 3s snapshotCache
    const asiaRes = await invoke('/api/flights?estimated=0&lat=37.5&lon=126.9&focus=1');
    assert.equal(asiaRes.json.ok, true);
    assert.equal(asiaRes.json.liveCount, 1);

    // 2) Immediate pan to London with focus=1 bypasses snapshotCache and loads BAW flights immediately!
    assert.equal(client.needsViewportFetch(51.5, -0.5), true);
    const euRes = await invoke('/api/flights?estimated=0&lat=51.5&lon=-0.5&focus=1');
    assert.equal(euRes.json.ok, true);
    assert.ok(euRes.json.flights.some((f) => f.callsign === 'BAW117'), 'Expected immediate London viewport flights');
    assert.equal(client.needsViewportFetch(51.5, -0.5), false);

    // 3) OpenSky OAuth2 Redis compact cache shares snapshot across serverless instances
    const redisStore = new Map();
    const osClient1 = new LiveAdsbClient({
      serverless: true,
      clientId: 'cid',
      clientSecret: 'csec',
      upstashUrl: 'https://fake.upstash.io',
      upstashToken: 'tok'
    });
    osClient1.hubFlights.set('400a01', {
      fetchedAt: Date.now(),
      flight: { icao24: '400a01', aircraftType: 'B77W', registration: 'G-VIIA' }
    });

    let openskyApiHits = 0;
    globalThis.fetch = async (url, opts) => {
      const s = String(url);
      if (s.includes('auth.opensky-network.org')) {
        return { ok: true, status: 200, async json() { return { access_token: 'jwt', expires_in: 1800 }; } };
      }
      if (s.includes('opensky-network.org/api/states/all')) {
        openskyApiHits++;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              states: [
                ['400a01', 'BAW117  ', 'United Kingdom', 1700000000, 1700000000, -0.45, 51.47, 10668, false, 240, 270, 0, null, 10700, '1234', false, 0]
              ]
            };
          }
        };
      }
      if (s.startsWith('https://fake.upstash.io')) {
        if (opts?.method === 'POST') {
          const [cmd, key, val] = JSON.parse(opts.body);
          if (cmd === 'SET') redisStore.set(key, val);
          return { ok: true, status: 200, async json() { return { result: 'OK' }; } };
        }
        const key = decodeURIComponent(s.split('/get/')[1]);
        return { ok: true, status: 200, async json() { return { result: redisStore.get(key) || null }; } };
      }
      return { ok: false, status: 404 };
    };

    const first = await osClient1.fetchOpenSky();
    assert.equal(first.ok, true);
    assert.equal(first.flights.length, 1);
    assert.equal(first.flights[0].aircraftType, 'B77W');
    assert.equal(openskyApiHits, 1);
    assert.equal(osClient1.pollIntervalMs, 60_000);

    // Cold instance osClient2 reads compact Redis snapshot without calling opensky-network.org!
    const osClient2 = new LiveAdsbClient({
      serverless: true,
      clientId: 'cid',
      clientSecret: 'csec',
      upstashUrl: 'https://fake.upstash.io',
      upstashToken: 'tok'
    });
    const second = await osClient2.fetchOpenSky();
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(second.flights[0].callsign, 'BAW117');
    assert.equal(openskyApiHits, 1, 'Expected cold instance to share Redis OpenSky snapshot without another API call');
  } finally {
    globalThis.fetch = origFetch;
    close();
  }
});

test('29. _harvestOnePair does not skip hubCursor during adsb.lol 429 backoff and re-queues 429 hub for adsb.fi', async () => {
  const origFetch = globalThis.fetch;
  try {
    const client = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
    client.adsbLolBackoffUntilMs = Date.now() + 60_000;
    client.hubCursor = 0;

    const fiQueries = [];
    let lolCalls = 0;
    const parsePointFromUrl = (urlStr) => {
      const fiMatch = urlStr.match(/\/lat\/(-?\d+(?:\.\d+)?)\/lon\/(-?\d+(?:\.\d+)?)/);
      if (fiMatch) return { lat: Number(fiMatch[1]), lon: Number(fiMatch[2]) };
      const lolMatch = urlStr.match(/\/point\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\//);
      if (lolMatch) return { lat: Number(lolMatch[1]), lon: Number(lolMatch[2]) };
      return null;
    };

    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('adsb.fi')) {
        fiQueries.push(parsePointFromUrl(s));
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [{ hex: '71be01', flight: 'KAL001 ', lat: 37.5, lon: 126.9, alt_baro: 32000, gs: 460, track: 90 }]
            };
          }
        };
      }
      if (s.includes('adsb.lol')) {
        lolCalls++;
        return { ok: false, status: 429, headers: new Headers(), async text() { return 'rate limited'; } };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    // Part A: already backed-off adsb.lol -> only 1 hub cursor consumed
    await client._harvestOnePair();
    assert.equal(lolCalls, 0, 'Expected backed-off adsb.lol not to be called');
    assert.equal(client.hubCursor, 1, 'Expected hubCursor to advance by 1 when adsb.lol is in backoff');
    assert.equal(client.hubFlights.has('71be01'), true);

    // Part B: fresh 429 from adsb.lol re-queues failed hub into priorityQueue and adsb.fi picks it up next
    client.adsbLolBackoffUntilMs = 0;
    client.lastAdsbFiCallMs = 0;
    client.lastAdsbLolCallMs = 0;
    client.hubCursor = 0;
    client.priorityQueue = [];
    fiQueries.length = 0;
    let lolTarget = null;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('adsb.fi')) {
        fiQueries.push(parsePointFromUrl(s));
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [{ hex: '71be02', flight: 'KAL002 ', lat: 35.1, lon: 129.0, alt_baro: 28000, gs: 430, track: 180 }]
            };
          }
        };
      }
      if (s.includes('adsb.lol')) {
        lolTarget = parsePointFromUrl(s);
        return { ok: false, status: 429, headers: new Headers(), async text() { return 'rate limited'; } };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    await client._harvestOnePair();
    assert.equal(client.hubCursor, 2);
    assert.equal(client.priorityQueue.length, 1);
    assert.equal(client.priorityQueue[0]._priority, true);
    assert.ok(lolTarget);
    assert.equal(Math.abs(client.priorityQueue[0].lat - lolTarget.lat) < 0.1, true);

    client.lastAdsbFiCallMs = 0;
    client.lastAdsbLolCallMs = 0;
    await client._harvestOnePair();
    assert.equal(client.hubCursor, 2, 'Expected priorityQueue retry not to advance hubCursor');
    assert.equal(client.priorityQueue.length, 0);
    assert.equal(fiQueries.length, 2);
    assert.equal(Math.abs(fiQueries[1].lat - lolTarget.lat) < 0.1, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('30. Serverless authenticated fetchLiveFlights with empty cachedOpenSky runs OpenSky in background and applies 5m->15m backoff', async () => {
  const origFetch = globalThis.fetch;
  try {
    const client = new LiveAdsbClient({
      serverless: true,
      clientId: 'cid',
      clientSecret: 'csec',
      minProviderIntervalMs: 1
    });

    let authCalls = 0;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('auth.opensky-network.org')) {
        authCalls++;
        await new Promise((r) => setTimeout(r, 150));
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      if (s.includes('adsb.fi')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [{ hex: '71be03', flight: 'KAL003 ', lat: 37.5, lon: 127.0, alt_baro: 31000, gs: 450, track: 90 }]
            };
          }
        };
      }
      if (s.includes('adsb.lol')) {
        return { ok: false, status: 429, headers: new Headers(), async text() { return 'rate limited'; } };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const scheduledPromises = [];
    const scheduleBackground = (fn) => {
      scheduledPromises.push(Promise.resolve().then(fn));
    };

    const t0 = Date.now();
    const res = await client.fetchLiveFlights({
      lat: 37.5,
      lon: 127.0,
      focusOnly: false,
      scheduleBackground
    });
    const elapsedMs = Date.now() - t0;

    assert.equal(elapsedMs < 110, true, `Expected non-blocking fast response, got ${elapsedMs}ms`);
    assert.equal(res.ok, true);
    assert.equal(res.flights.length >= 1, true);
    assert.equal(scheduledPromises.length >= 1, true, 'Expected background tasks to be scheduled');
    assert.equal(authCalls, 1, 'Expected OpenSky probe to start in background while fetchLiveFlights returned early');

    const beforeFirstBackoff = Date.now();
    await Promise.all(scheduledPromises);
    assert.equal(client.openSkyTimeoutCount, 1);
    assert.equal(client.openSkyBackoffUntilMs >= beforeFirstBackoff + 290_000, true, 'Expected ~5m first backoff');
    assert.equal(client.openSkyBackoffUntilMs <= beforeFirstBackoff + 315_000, true);

    // Simulate backoff expiry and second consecutive timeout -> 15m backoff
    client.openSkyBackoffUntilMs = 0;
    scheduledPromises.length = 0;
    await client.fetchLiveFlights({
      lat: 37.5,
      lon: 127.0,
      focusOnly: false,
      scheduleBackground
    });
    assert.equal(authCalls, 2);
    const beforeSecondBackoff = Date.now();
    await Promise.all(scheduledPromises);
    assert.equal(client.openSkyTimeoutCount, 2);
    assert.equal(client.openSkyBackoffUntilMs >= beforeSecondBackoff + 890_000, true, 'Expected ~15m consecutive backoff');
    assert.equal(client.openSkyBackoffUntilMs <= beforeSecondBackoff + 915_000, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('31. Multi-instance Redis distributed harvest lease blocks duplicate scans and follower syncs newer timestamps', async () => {
  const origFetch = globalThis.fetch;
  const redisStore = new Map();
  let adsbCalls = 0;

  try {
    globalThis.fetch = async (url, opts) => {
      const s = String(url);
      if (s.startsWith('https://fake.upstash.io')) {
        if (opts?.method === 'POST') {
          const cmdArr = JSON.parse(opts.body);
          const [cmd, key, val] = cmdArr;
          if (cmd === 'SET') {
            const hasNx = cmdArr.includes('NX');
            if (hasNx && redisStore.has(key)) {
              return { ok: true, status: 200, async json() { return { result: null }; } };
            }
            redisStore.set(key, val);
            return { ok: true, status: 200, async json() { return { result: 'OK' }; } };
          }
        }
        const key = decodeURIComponent(s.split('/get/')[1]);
        return { ok: true, status: 200, async json() { return { result: redisStore.get(key) || null }; } };
      }
      if (s.includes('adsb.fi') || s.includes('adsb.lol')) {
        adsbCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [{ hex: '71be50', flight: 'KAL050 ', lat: 37.9, lon: 127.1, alt_baro: 36000, gs: 480, track: 85 }]
            };
          }
        };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const clientA = new LiveAdsbClient({
      serverless: true,
      minProviderIntervalMs: 1,
      upstashUrl: 'https://fake.upstash.io',
      upstashToken: 'tok'
    });
    const resA = await clientA.harvestServerlessBatch({ pairs: 1, includeSpecial: false });
    assert.equal(resA.leasedByOther, false);
    assert.equal(clientA.distributedLeaseStats.acquired, 1);
    assert.equal(adsbCalls, 2);
    await clientA.saveWarmStartState();

    // Instance B has stale cached 71be50, fails NX lease, makes 0 ADS-B calls, and updates 71be50 from Redis
    const clientB = new LiveAdsbClient({
      serverless: true,
      minProviderIntervalMs: 1,
      upstashUrl: 'https://fake.upstash.io',
      upstashToken: 'tok'
    });
    clientB.hubFlights.set('71be50', {
      fetchedAt: Date.now() - 60_000,
      flight: { icao24: '71be50', callsign: 'KAL050', lat: 36.0, lon: 125.0, altitudeFt: 34000, speedKts: 470, heading: 80 }
    });

    const callsBeforeB = adsbCalls;
    const resB = await clientB.harvestServerlessBatch({ pairs: 1, includeSpecial: false });
    assert.equal(resB.leasedByOther, true);
    assert.equal(resB.pairsCompleted, 0);
    assert.equal(adsbCalls, callsBeforeB, 'Follower holding no lease must make 0 ADS-B calls');
    assert.equal(clientB.distributedLeaseStats.skipped, 1);
    assert.equal(clientB.distributedLeaseStats.followerSyncs, 1);

    const updated = clientB.hubFlights.get('71be50');
    assert.ok(updated);
    assert.equal(updated.flight.lat, 37.9, 'Expected newer-wins importLiveState to overwrite stale coordinates');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('32. Global single-ICAO budget, adsb.lol spacing, single-ICAO limiter, and filtered /api/flights snapshot reuse', async () => {
  const origFetch = globalThis.fetch;
  try {
    let singleUpstreamCalls = 0;
    const lolTimestamps = [];
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('api.adsb.lol')) {
        lolTimestamps.push(Date.now());
      }
      if (s.includes('/icao/')) {
        singleUpstreamCalls++;
        const hex = s.split('/icao/')[1];
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [{ hex, flight: 'KAL060 ', lat: 37.4, lon: 126.9, alt_baro: 35000, gs: 465, track: 90 }]
            };
          }
        };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const client = new LiveAdsbClient({
      serverless: true,
      minProviderIntervalMs: 1,
      singleIcaoMinIntervalMs: 1500
    });
    client.hubFlights.set('71be61', {
      fetchedAt: Date.now() - 2000,
      flight: { icao24: '71be61', callsign: 'KAL061', lat: 35.1, lon: 129.0, altitudeFt: 33000, speedKts: 450, heading: 180, speedMs: 230 }
    });

    const firstSingle = await client.fetchSingleAircraftLive('71be60');
    assert.equal(firstSingle.ok, true);
    assert.equal(singleUpstreamCalls, 1);

    // Different hex immediately within 1500ms budget -> serves hub dead-reckon without upstream spike
    const throttledSingle = await client.fetchSingleAircraftLive('71be61');
    assert.equal(throttledSingle.ok, true);
    assert.equal(throttledSingle.throttled, true);
    assert.equal(singleUpstreamCalls, 1);
    assert.equal(client.singleIcaoThrottledCount, 1);

    // Verify adsb.lol spacing in _fetchJsonWithFailover
    const spacingClient = new LiveAdsbClient({ minProviderIntervalMs: 40, singleIcaoMinIntervalMs: 0 });
    spacingClient.lastAdsbLolCallMs = Date.now();
    await spacingClient._fetchJsonWithFailover('/icao/71be62', 2000);
    assert.equal(lolTimestamps.length >= 1, true);
    assert.equal(spacingClient.lastAdsbLolCallMs > 0, true);

    // Verify /api/flights?q=... snapshot reuse + s-maxage headers + /api/flights/:icao24 rate limit
    globalThis.fetch = origFetch;
    let globalUpstreamCalls = 0;
    const mockFlights = [
      { icao24: '71be60', callsign: 'KAL060', lat: 37.4, lon: 126.9, altitudeFt: 35000, speedKts: 465, heading: 90, onGround: false },
      { icao24: '400b01', callsign: 'BAW010', lat: 51.5, lon: -0.4, altitudeFt: 36000, speedKts: 470, heading: 270, onGround: false }
    ];
    const mockAdsb = {
      async fetchLiveFlights() {
        globalUpstreamCalls++;
        return { ok: true, source: 'adsb-global', updatedAt: Date.now(), totalRaw: 2, flights: mockFlights };
      },
      async fetchSingleAircraftLive(hex) {
        return { ok: true, cached: false, flight: mockFlights[0] && hex === '71be60' ? mockFlights[0] : { ...mockFlights[0], icao24: hex } };
      },
      getStatus() {
        return { authenticated: false };
      }
    };

    const server = createAppServer({
      adsbClient: mockAdsb,
      snapshotCacheMs: 3000,
      flightsRateLimitPerMin: 20,
      singleIcaoRateLimitPerMin: 2
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const rAll = await fetch(`${baseUrl}/api/flights?estimated=1`);
      assert.equal(rAll.status, 200);
      assert.ok(rAll.headers.get('cache-control').includes('s-maxage=4'));

      const rSearch = await fetch(`${baseUrl}/api/flights?estimated=1&q=KAL`);
      assert.equal(rSearch.status, 200);
      assert.ok(rSearch.headers.get('cache-control').includes('s-maxage=4'));
      const jSearch = await rSearch.json();
      assert.equal(jSearch.count, 1);
      assert.equal(jSearch.totalCount, 2);
      assert.equal(globalUpstreamCalls, 1, 'Filtered /api/flights?q= must reuse snapshotCache cleanly');

      const s1 = await fetch(`${baseUrl}/api/flights/71be60?live=1`, { headers: { 'X-Forwarded-For': '7.7.7.7' } });
      assert.equal(s1.status, 200);
      assert.ok(s1.headers.get('cache-control').includes('s-maxage=5'));
      const s2 = await fetch(`${baseUrl}/api/flights/71be60?live=1`, { headers: { 'X-Forwarded-For': '7.7.7.7' } });
      assert.equal(s2.status, 200);
      const s3 = await fetch(`${baseUrl}/api/flights/71be60?live=1`, { headers: { 'X-Forwarded-For': '7.7.7.7' } });
      assert.equal(s3.status, 429);
      assert.ok(Number(s3.headers.get('retry-after')) >= 1);
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('33. Enrichment 429 per-provider backoff avoids caching rate-limited misses and METAR deduplicates parallel calls', async () => {
  const origFetch = globalThis.fetch;
  try {
    let adsbdbCalls = 0;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('adsbdb.com')) {
        adsbdbCalls++;
        return { ok: false, status: 429, headers: new Headers({ 'Retry-After': '45' }) };
      }
      return { ok: false, status: 404, headers: new Headers() };
    };

    const enrichmentService = new AircraftEnrichmentService();
    const miss1 = await enrichmentService.lookup('71be70', 'KAL070');
    assert.equal(miss1.ok, false);
    assert.equal(miss1.rateLimited, true);
    assert.equal(adsbdbCalls, 1);
    assert.equal(enrichmentService.getStats().backoffActive.adsbdb, true);

    // Subsequent lookup for different aircraft must skip backed-off adsbdb
    const miss2 = await enrichmentService.lookup('71be71', 'KAL071');
    assert.equal(miss2.ok, false);
    assert.equal(miss2.rateLimited, true);
    assert.equal(adsbdbCalls, 1, 'Expected backed-off adsbdb not to be called again');
    assert.equal(enrichmentService.getStats().backoffSkips >= 1, true);

    // Rate-limited miss was not cached -> resetting backoff allows normal lookup & positive caching
    enrichmentService.providerBackoffUntil.adsbdb = 0;
    globalThis.fetch = async (url, opts) => {
      const s = String(url);
      if (s.startsWith('http://127.0.0.1')) {
        return origFetch(url, opts);
      }
      if (s.includes('adsbdb.com')) {
        adsbdbCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              response: {
                aircraft: { icao_type: 'B789', registration: 'HL8080', type: 'Boeing 787-9', manufacturer: 'Boeing' },
                flightroute: null
              }
            };
          }
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    };

    let metarCalls = 0;
    const mockMetarFetcher = async (icao) => {
      metarCalls++;
      await new Promise((r) => setTimeout(r, 25));
      return { icao, name: 'Incheon Intl', obsTime: '2026-12-18T00:00:00Z', tempC: 5, fltCat: 'VFR', rawOb: 'RKSI 000000Z' };
    };

    const mockAdsb = {
      async fetchLiveFlights() { return { ok: true, source: 'opensky', updatedAt: Date.now(), flights: [] }; },
      getStatus() { return { authenticated: false }; }
    };
    const server = createAppServer({
      adsbClient: mockAdsb,
      enrichmentService,
      metarFetcher: mockMetarFetcher,
      metarRateLimitPerMin: 20
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      // Positive enrich hit gets s-maxage=3600
      const eOk = await fetch(`${baseUrl}/api/enrich/71be70?callsign=KAL070`);
      assert.equal(eOk.status, 200);
      assert.ok(eOk.headers.get('cache-control').includes('s-maxage=3600'));

      // Rate-limited enrich gets no-store
      enrichmentService.providerBackoffUntil = {
        adsbdb: Date.now() + 60_000,
        hexdb: Date.now() + 60_000,
        planespotters: Date.now() + 60_000
      };
      const eRl = await fetch(`${baseUrl}/api/enrich/71be79?callsign=KAL079`);
      assert.equal(eRl.status, 200);
      assert.equal(eRl.headers.get('cache-control'), 'no-store');

      // Concurrent METAR requests coalesce into 1 upstream fetch and carry s-maxage=600
      const metarResponses = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          fetch(`${baseUrl}/api/weather/metar?icao=RKSI`, { headers: { 'X-Forwarded-For': `10.1.0.${i}` } })
        )
      );
      assert.equal(metarCalls, 1, 'Expected 5 parallel METAR requests to deduplicate into 1 upstream fetch');
      for (const mr of metarResponses) {
        assert.equal(mr.status, 200);
        assert.ok(mr.headers.get('cache-control').includes('s-maxage=600'));
      }
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('34. fetchViewportImmediate uses primary-with-failover and enforces global viewportCooldownMs', async () => {
  const origFetch = globalThis.fetch;
  try {
    let fiCalls = 0;
    let lolCalls = 0;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('adsb.fi')) {
        fiCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return { ac: [{ hex: '400c01', flight: 'BAW100 ', lat: 51.5, lon: -0.4, alt_baro: 35000, gs: 460, track: 270 }] };
          }
        };
      }
      if (s.includes('adsb.lol')) {
        lolCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return { ac: [{ hex: 'a00c02', flight: 'DAL200 ', lat: 40.7, lon: -74.0, alt_baro: 32000, gs: 440, track: 250 }] };
          }
        };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const client = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1, viewportCooldownMs: 4000 });
    // Part A: adsb.fi succeeds -> 0 calls to adsb.lol
    const countA = await client.fetchViewportImmediate(51.5, -0.5);
    assert.equal(countA, 1);
    assert.equal(fiCalls, 1);
    assert.equal(lolCalls, 0, 'Expected adsb.lol not to be called when adsb.fi succeeds');

    // Part C: global viewportCooldownMs blocks rapid storm across continents
    assert.equal(client.needsViewportFetch(-33.9, 151.2), false, 'Expected global viewportCooldownMs to pause rapid cross-region focus storms');

    // Part B: when adsb.fi returns 429, fetchViewportImmediate fails over cleanly to adsb.lol
    fiCalls = 0;
    lolCalls = 0;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('adsb.fi')) {
        fiCalls++;
        return { ok: false, status: 429, headers: new Headers(), async text() { return 'rate limited'; } };
      }
      if (s.includes('adsb.lol')) {
        lolCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return { ac: [{ hex: 'a00c02', flight: 'DAL200 ', lat: 40.7, lon: -74.0, alt_baro: 32000, gs: 440, track: 250 }] };
          }
        };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const countB = await client.fetchViewportImmediate(40.7, -74.0);
    assert.equal(countB, 1);
    assert.equal(fiCalls, 1);
    assert.equal(lolCalls, 1, 'Expected automatic failover to adsb.lol on adsb.fi 429');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('36. /api/cron/harvest enforces CRON_SECRET auth, per-IP rate limit, and unauthenticated global cooldown', async () => {
  const mockAdsb = {
    async fetchLiveFlights() { return { ok: true, source: 'adsb-global', updatedAt: Date.now(), flights: [] }; },
    async harvestServerlessBatch() { return { pairsCompleted: 1, totalHarvested: 10, hubCount: 10, leasedByOther: false }; },
    getStatus() { return { authenticated: false }; }
  };

  // Part A: CRON_SECRET enforced
  const appAuth = createRequestHandler({
    serverless: true,
    adsbClient: mockAdsb,
    cronSecret: 'super-secret-token',
    cronRateLimitPerMin: 5
  });
  const callRoute = (handler, url, headers = {}, ip = '1.2.3.4') => new Promise((resolve) => {
    const chunks = [];
    const req = { method: 'GET', url, headers: { host: 'aeroglobe.vercel.app', ...headers }, socket: { remoteAddress: ip } };
    const res = {
      status: 200,
      headers: {},
      writeHead(s, h) { this.status = s; this.headers = h || {}; },
      end(body) {
        if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
        resolve({ status: this.status, headers: this.headers, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      }
    };
    handler(req, res, { waitUntil: () => {} });
  });

  try {
    const unauth = await callRoute(appAuth.handler, '/api/cron/harvest?pairs=2');
    assert.equal(unauth.status, 401);

    const bearerOk = await callRoute(appAuth.handler, '/api/cron/harvest?pairs=2', { authorization: 'Bearer super-secret-token' });
    assert.equal(bearerOk.status, 200);
    assert.equal(bearerOk.json.ok, true);

    const queryOk = await callRoute(appAuth.handler, '/api/cron/harvest?pairs=2&key=super-secret-token');
    assert.equal(queryOk.status, 200);
    assert.equal(queryOk.json.ok, true);
  } finally {
    appAuth.close();
  }

  // Part B: Unauthenticated global cooldown + per-IP limit
  const appCd = createRequestHandler({
    serverless: true,
    adsbClient: mockAdsb,
    cronSecret: '',
    cronMinIntervalMs: 30_000,
    cronRateLimitPerMin: 2
  });
  try {
    const first = await callRoute(appCd.handler, '/api/cron/harvest?pairs=2', {}, '2.2.2.2');
    assert.equal(first.status, 200);
    const secondDiffIp = await callRoute(appCd.handler, '/api/cron/harvest?pairs=2', {}, '3.3.3.3');
    assert.equal(secondDiffIp.status, 429);
    assert.ok(Number(secondDiffIp.headers['Retry-After']) >= 1);
  } finally {
    appCd.close();
  }
});

test('37. compactFlightForList slims /api/flights payloads while search and single detail fallback keep full avionics', async () => {
  const fullFlight = {
    icao24: '71be88',
    callsign: 'KAL088',
    iataFlight: 'KE88',
    airlineName: 'Korean Air',
    originCountry: '대한민국',
    countryFlag: '🇰🇷',
    countryIso: 'KR',
    aircraftType: 'B77W',
    aircraftLabel: 'BOEING 777-300ER',
    registration: 'HL8008',
    squawk: '----',
    lat: 37.46,
    lon: 126.45,
    altitudeM: 10668,
    altitudeFt: 35000,
    altGeomFt: 35125,
    speedMs: 246.9,
    speedKts: 480,
    speedKmh: 889,
    heading: 62.5,
    verticalRateMs: 0,
    verticalRateFpm: 0,
    onGround: false,
    positionSource: 'ADSB',
    category: 'A5',
    mach: 0.84,
    ias: 280,
    tas: 480,
    navAltFt: 35000,
    navQnh: 1013.2,
    oat: -52,
    windDir: 270,
    windSpeedKts: 85,
    emergency: null,
    isMilitary: false,
    year: '2019',
    rssi: -14.2,
    messages: 12345,
    source: 'adsbfi',
    lastContact: 1700000000
  };

  const compact = compactFlightForList(fullFlight);
  assert.equal(compact.icao24, '71be88');
  assert.equal(compact.callsign, 'KAL088');
  assert.equal(compact.altitudeFt, 35000);
  assert.equal(compact.speedKts, 480);
  assert.equal(compact.registration, 'HL8008');
  assert.equal('altitudeM' in compact, false);
  assert.equal('speedKmh' in compact, false);
  assert.equal('speedMs' in compact, false);
  assert.equal('verticalRateFpm' in compact, false);
  assert.equal('squawk' in compact, false);
  assert.equal('onGround' in compact, false);
  assert.equal('countryFlag' in compact, false);
  assert.equal('originCountry' in compact, false);
  assert.equal('mach' in compact, false);
  assert.equal('rssi' in compact, false);
  assert.equal('messages' in compact, false);

  const rawSize = JSON.stringify(fullFlight).length;
  const compactSize = JSON.stringify(compact).length;
  assert.ok(compactSize < rawSize * 0.5, `Expected compact flight <50% of full size (${compactSize} vs ${rawSize})`);

  // Verify HTTP /api/flights returns compact, while /api/flights/:icao24 fallback keeps full avionics
  const mockAdsb = {
    async fetchLiveFlights() {
      return { ok: true, source: 'adsb-global', updatedAt: Date.now(), totalRaw: 1, flights: [fullFlight] };
    },
    getStatus() { return { authenticated: false }; }
  };
  const server = createAppServer({ adsbClient: mockAdsb, snapshotCacheMs: 3000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const listJson = await (await fetch(`${baseUrl}/api/flights?estimated=0`)).json();
    assert.equal('mach' in listJson.flights[0], false);
    assert.equal(listJson.flights[0].callsign, 'KAL088');

    const detailJson = await (await fetch(`${baseUrl}/api/flights/71be88`)).json();
    assert.equal(detailJson.ok, true);
    assert.equal(detailJson.flight.mach, 0.84, 'Single-aircraft detail fallback must preserve full avionics');
    assert.equal(detailJson.flight.windSpeedKts, 85);
    assert.equal(detailJson.flight.rssi, -14.2);

    // Search by originCountry (fullPayload-only field) still matches!
    const searchJson = await (await fetch(`${baseUrl}/api/flights?estimated=0&q=${encodeURIComponent('대한민국')}`)).json();
    assert.equal(searchJson.count, 1);
    assert.equal(searchJson.flights[0].icao24, '71be88');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('38. #refresh-live-btn uses inline SVG (no U+21BB glyph) and applyDomTranslations localizes data-i18n-aria-label', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const btnMatch = html.match(/<button[^>]*id="refresh-live-btn"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(btnMatch, 'Expected #refresh-live-btn button in public/index.html');
  assert.equal(btnMatch[0].includes('\u21bb'), false, 'Expected no broken U+21BB glyph in #refresh-live-btn');
  assert.match(btnMatch[1], /<svg[^>]*class="refresh-icon"[^>]*>/, 'Expected inline SVG icon inside #refresh-live-btn');
  assert.match(btnMatch[0], /data-i18n-aria-label="refreshAriaLabel"/, 'Expected data-i18n-aria-label on #refresh-live-btn');

  // Verify applyDomTranslations updates aria-label in Korean & English
  const origDocument = globalThis.document;
  const origLang = getLang();
  const attrs = { 'data-i18n-aria-label': 'refreshAriaLabel', 'aria-label': 'Refresh live ADS-B' };
  const mockEl = {
    getAttribute: (k) => attrs[k] ?? null,
    setAttribute: (k, v) => { attrs[k] = v; }
  };
  globalThis.document = {
    documentElement: { lang: 'en' },
    title: '',
    querySelectorAll: (sel) => (sel === '[data-i18n-aria-label]' ? [mockEl] : [])
  };
  try {
    applyDomTranslations('ko');
    assert.equal(attrs['aria-label'], '실시간 ADS-B 새로고침');
    applyDomTranslations('en');
    assert.equal(attrs['aria-label'], 'Refresh live ADS-B');
  } finally {
    globalThis.document = origDocument;
    setLang(origLang);
  }
});

test('39. Desktop CSS shifts bottom-right legend clear of open side panel without colliding with bottom-left bar at 1280px', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /@media\s*\(min-width:\s*781px\)[\s\S]*body\.sheet-open\s+\.hud-bottom-right\s*\{[\s\S]*right:\s*372px;/);
  assert.match(css, /@media\s*\(min-width:\s*1121px\)\s+and\s+\(max-width:\s*1480px\)[\s\S]*body\.sheet-open\s+\.hud-bottom-left\s*\{[\s\S]*max-width:/);
  assert.match(css, /@media\s*\(min-width:\s*1121px\)\s+and\s+\(max-width:\s*1480px\)[\s\S]*body\.sheet-open\s+\.hud-bottom-right\s*\{[\s\S]*max-width:/);
  assert.match(css, /\.refresh-icon\s*\{/);
});

test('40. Place label collision avoidance dodges aircraft icons and enforces zoom-level filtering', () => {
  // Zoom policy: Riyadh (city1, priority 8) hidden at wide overview zoom, shown closer in
  const riyadh = { name: '리야드', en: 'Riyadh', type: 'city1', minZoom: 2.0, priority: 8 };
  const seoul = { name: '서울', en: 'Seoul', type: 'city1', minZoom: 1.2, priority: 10 };
  const secondaryHub = { name: 'TestHub', en: 'TestHub', type: 'city1', minZoom: 1.2, priority: 7 };

  assert.equal(getPlaceZoomPolicy(riyadh, 1.5).visible, false);
  assert.equal(getPlaceZoomPolicy(riyadh, 2.0).visible, true);
  assert.equal(getPlaceZoomPolicy(secondaryHub, 1.55).visible, false);
  assert.equal(getPlaceZoomPolicy(secondaryHub, 1.95).visible, true);
  assert.equal(getPlaceZoomPolicy(seoul, 1.55).visible, true);
  assert.equal(getPlaceZoomPolicy(seoul, 1.55).maxAircraftHits, 0);
  assert.equal(getPlaceZoomPolicy(seoul, 4.5).maxAircraftHits, 2);

  // Aircraft sitting on Seoul's preferred right-side label position -> picks alternate clear candidate
  const candidates = [
    { drawX: 205.5, drawY: 200, textAlign: 'left', box: [197, 190, 240, 210], offsetPenalty: 0 },
    { drawX: 194.5, drawY: 200, textAlign: 'right', box: [160, 190, 203, 210], offsetPenalty: 1 },
    { drawX: 200, drawY: 188, textAlign: 'center', box: [178, 178, 222, 195], offsetPenalty: 2 }
  ];
  const rightBlockedGrid = buildAircraftOccupancyGrid([{ x: 222, y: 200 }], 24);
  assert.equal(countAircraftInBox(rightBlockedGrid, 197, 190, 240, 210), 1);

  const dodged = selectPlaceLabelPlacement(candidates, [], rightBlockedGrid, 0, { minX: 12, minY: 12, maxX: 800, maxY: 600 });
  assert.ok(dodged, 'Expected alternate clear candidate to be chosen');
  assert.equal(dodged.hits, 0);
  assert.equal(dodged.textAlign, 'right', 'Expected left-side fallback candidate when right side has an aircraft');

  // All candidates crowded at low zoom (maxAircraftHits = 0) -> returns null instead of overlapping
  const crowdedGrid = buildAircraftOccupancyGrid([
    { x: 222, y: 200 },
    { x: 180, y: 200 },
    { x: 200, y: 176 }
  ], 24);
  const suppressed = selectPlaceLabelPlacement(candidates, [], crowdedGrid, 0, { minX: 12, minY: 12, maxX: 800, maxY: 600 });
  assert.equal(suppressed, null, 'Expected label to be suppressed when every candidate overlaps aircraft at low zoom');

  // Higher zoom (maxAircraftHits = 1) permits placing with softened fallback
  const allowed = selectPlaceLabelPlacement(candidates, [], crowdedGrid, 1, { minX: 12, minY: 12, maxX: 800, maxY: 600 });
  assert.ok(allowed);
  assert.equal(allowed.hits, 1);
});

test('41. Unified bilingual search matches EN/KO nationality, ISO, EN/KO airlines, and ranked airports', async () => {
  const flight = {
    icao24: '71be81',
    callsign: 'KAL081',
    registration: 'HL8208',
    originCountry: '대한민국',
    aircraftType: 'B77W'
  };

  assert.equal(matchesFlightQuery(flight, 'korea'), true, 'Expected English country search to match Korean aircraft');
  assert.equal(matchesFlightQuery(flight, 'South Korea'), true);
  assert.equal(matchesFlightQuery(flight, '대한민국'), true);
  assert.equal(matchesFlightQuery(flight, 'kr'), true, 'Expected 2-letter ISO search to match');
  assert.equal(matchesFlightQuery(flight, 'Korean Air'), true, 'Expected English airline search to match');
  assert.equal(matchesFlightQuery(flight, '대한항공'), true, 'Expected Korean airline search to match');
  assert.equal(matchesFlightQuery(flight, 'KE81'), true, 'Expected decoded IATA flight number to match');
  assert.equal(matchesFlightQuery(flight, 'Lufthansa'), false);

  const byIata = matchAirportsQuery(STATIC_AIRPORTS, 'ICN');
  assert.equal(byIata[0]?.iata, 'ICN');
  const byIcao = matchAirportsQuery(STATIC_AIRPORTS, 'RKSI');
  assert.equal(byIcao[0]?.iata, 'ICN');
  const byKo = matchAirportsQuery(STATIC_AIRPORTS, '인천');
  assert.equal(byKo[0]?.iata, 'ICN');
  const byEn = matchAirportsQuery(STATIC_AIRPORTS, 'Heathrow');
  assert.equal(byEn[0]?.iata, 'LHR');
  const byCity = matchAirportsQuery(STATIC_AIRPORTS, 'Seoul');
  assert.equal(byCity.some((a) => a.iata === 'ICN') && byCity.some((a) => a.iata === 'GMP'), true);

  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<button[^>]*id="detail-origin-btn"[^>]*>/);
  assert.match(html, /<button[^>]*id="detail-dest-btn"[^>]*>/);
});

test('42. Zoom-to-cursor camera solver locks geographic point under pointer and formatAtcTagLabel formats FL trends', () => {
  const cx = 640;
  const cy = 400;
  const baseRadius = 280;
  const camLat = 36.0;
  const camLon = 127.5;
  const currentZoom = 1.55;
  const nextZoom = 6.2;
  const px = 712;
  const py = 338;

  const anchor = screenToLatLon(px, py, cx, cy, baseRadius * currentZoom, camLat, camLon);
  assert.ok(anchor, 'Expected cursor on globe disc to resolve geographic coordinates');

  const solved = computeZoomToCursorCamera({
    px,
    py,
    cx,
    cy,
    baseRadius,
    camLat,
    camLon,
    currentZoom,
    nextZoom
  });
  assert.equal(solved.zoom, nextZoom);

  // Re-check where the exact same pixel (px, py) maps after moving camera to solved (lat, lon, nextZoom)
  const after = screenToLatLon(px, py, cx, cy, baseRadius * nextZoom, solved.lat, solved.lon);
  assert.ok(after);
  assert.ok(Math.abs(after.lat - anchor.lat) < 1e-4, `Expected cursor lat locked (${after.lat} vs ${anchor.lat})`);
  assert.ok(Math.abs(after.lon - anchor.lon) < 1e-4, `Expected cursor lon locked (${after.lon} vs ${anchor.lon})`);

  // Off-planet cursor falls back to center zoom without NaN
  const offDisc = computeZoomToCursorCamera({
    px: 10,
    py: 10,
    cx,
    cy,
    baseRadius,
    camLat,
    camLon,
    currentZoom: 1.0,
    nextZoom: 2.0
  });
  assert.equal(offDisc.lat, camLat);
  assert.equal(offDisc.lon, camLon);

  // ATC Tag formatting
  assert.equal(
    formatAtcTagLabel({ callsign: 'KAL081', iataFlight: 'KE81', altitudeFt: 35000, verticalRateFpm: 900 }, 5.0),
    'KE81 · FL350↑'
  );
  assert.equal(
    formatAtcTagLabel({ callsign: 'AAR102', altitudeFt: 8400, verticalRateFpm: -750 }, 6.0),
    'AAR102 · 8.4k↓'
  );
  assert.equal(
    formatAtcTagLabel({ callsign: 'KAL081', iataFlight: 'KE81', altitudeFt: 35000 }, 3.5),
    'KE81'
  );
  assert.equal(
    formatAtcTagLabel({ callsign: 'UAL901', squawk: '7700', altitudeFt: 18000 }, 3.5),
    '🚨 7700 UAL901'
  );
});

test('43. AircraftEnrichmentService shares Upstash Redis cache across instances and /api/flights merges cached routes at zero upstream cost', async () => {
  const origFetch = globalThis.fetch;
  const redisStore = new Map();
  let adsbdbCalls = 0;

  try {
    globalThis.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes('127.0.0.1') || s.includes('localhost')) {
        return origFetch(url, opts);
      }
      if (s.startsWith('https://fake-upstash.test')) {
        if (s.includes('/get/')) {
          const key = decodeURIComponent(s.split('/get/')[1]);
          return {
            ok: true,
            status: 200,
            async json() { return { result: redisStore.get(key) || null }; }
          };
        }
        const cmd = JSON.parse(opts.body || '[]');
        if (cmd[0] === 'SET') {
          redisStore.set(cmd[1], cmd[2]);
        }
        return { ok: true, status: 200, async json() { return { result: 'OK' }; } };
      }
      if (s.includes('api.adsbdb.com')) {
        adsbdbCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              response: {
                aircraft: {
                  type: '777-3B5ER',
                  icao_type: 'B77W',
                  manufacturer: 'Boeing',
                  registration: 'HL8008',
                  url_photo_thumbnail: 'https://img.test/hl8008.jpg'
                },
                flightroute: {
                  callsign_iata: 'KE81',
                  airline: { name: 'Korean Air', iata: 'KE', icao: 'KAL' },
                  origin: { iata_code: 'ICN', icao_code: 'RKSI', name: 'Incheon Intl', municipality: 'Seoul', latitude: 37.46, longitude: 126.44 },
                  destination: { iata_code: 'JFK', icao_code: 'KJFK', name: 'John F Kennedy', municipality: 'New York', latitude: 40.64, longitude: -73.78 }
                }
              }
            };
          }
        };
      }
      return { ok: false, status: 404, async json() { return {}; } };
    };

    const instanceA = new AircraftEnrichmentService({
      upstashUrl: 'https://fake-upstash.test',
      upstashToken: 'tok'
    });
    const resA = await instanceA.lookup('71be88', 'KAL081');
    assert.equal(resA.ok, true);
    assert.equal(adsbdbCalls, 1);
    assert.equal(instanceA.getStats().redisWrites, 1);

    // Separate cold serverless instance B hits shared Redis -> 0 new adsbdb calls!
    const instanceB = new AircraftEnrichmentService({
      upstashUrl: 'https://fake-upstash.test',
      upstashToken: 'tok'
    });
    const resB = await instanceB.lookup('71be88', 'KAL081');
    assert.equal(resB.ok, true);
    assert.equal(resB.redisCached, true);
    assert.equal(adsbdbCalls, 1, 'Expected cold instance B to reuse Redis cache with 0 upstream calls');
    assert.equal(instanceB.getStats().redisHits, 1);

    // Zero-cost merge into /api/flights snapshot + bilingual ?q=Korea search
    const rawFlight = {
      icao24: '71be88',
      callsign: 'KAL081',
      lat: 38.0,
      lon: 140.0,
      altitudeFt: 35000,
      speedKts: 490,
      heading: 65,
      aircraftType: 'ADS-B',
      registration: '71BE88',
      originCountry: '대한민국',
      source: 'adsbfi',
      lastContact: 1700000000
    };
    const merged = mergeCachedEnrichment(rawFlight, instanceB);
    assert.equal(merged.origin, 'ICN');
    assert.equal(merged.destination, 'JFK');
    assert.equal(merged.aircraftType, 'B77W');
    assert.equal(merged.registration, 'HL8008');
    assert.equal(merged.iataFlight, 'KE81');

    const mockAdsb = {
      async fetchLiveFlights() {
        return { ok: true, source: 'adsb-global', updatedAt: Date.now(), totalRaw: 1, flights: [rawFlight] };
      },
      getStatus() { return { authenticated: false }; }
    };
    const server = createAppServer({ adsbClient: mockAdsb, enrichmentService: instanceB, snapshotCacheMs: 0 });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    try {
      const snap = await (await fetch(`http://127.0.0.1:${port}/api/flights?q=Korea`)).json();
      assert.equal(snap.count, 1, 'Expected server /api/flights?q=Korea to match Korean aircraft');
      assert.equal(snap.flights[0].origin, 'ICN');
      assert.equal(snap.flights[0].destination, 'JFK');
      assert.equal(snap.flights[0].aircraftType, 'B77W');
      assert.equal(adsbdbCalls, 1, 'Expected snapshot merge to perform 0 extra upstream enrichment calls');
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('44. Mobile filter & altitude legend drawer and touch swipe-dismiss CSS are wired cleanly', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

  assert.match(html, /id="mobile-filter-legend"/);
  assert.match(html, /class="legend-clear-btn mobile-clear-filter-btn hidden"/);
  assert.match(css, /\.mobile-filter-legend\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\.hud-bottom-left\.layers-open\s+\.mobile-filter-legend\s*\{\s*display:\s*flex;/);
  assert.match(css, /\.sheet-handle-bar\s*\{[\s\S]*touch-action:\s*none;/);
});

test('45. Airport share deep-links, two-way breadcrumbs, and prefers-reduced-motion accessibility are present', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const swJs = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

  assert.match(html, /id="share-airport-btn"/);
  assert.match(html, /id="back-to-airport-btn"/);
  assert.match(html, /id="back-to-flight-btn"/);
  assert.match(appJs, /pendingDeepLinkAirport/);
  assert.match(appJs, /shareParams\.set\('airport'/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(swJs, /aeroglobe-static-v15/);
});

test('46. OCEANIC_CORRIDOR_HUBS interleaving and 25-min Satcom ADS-C/HFDL pure-live retention preserve exact transponder coordinates', async () => {
  assert.equal(OCEANIC_CORRIDOR_HUBS.length, 22);
  const corridorIds = new Set(OCEANIC_CORRIDOR_HUBS.map((h) => h.id));
  assert.equal(corridorIds.size, 22);
  assert.ok(OCEANIC_CORRIDOR_HUBS.every((h) => h.oceanicCorridor === true));

  // Verify Satcom ADS-C & HFDL tagging and 25-minute live retention vs terrestrial expiry
  const satPlane = parseAdsbFiAircraft({
    hex: '71bf77',
    flight: 'KAL011  ',
    t: 'B748',
    lat: 47.2,
    lon: 176.4,
    alt_baro: 35000,
    gs: 495,
    track: 68,
    type: 'adsc',
    seen_pos: 240
  }, 1_700_000_500);
  assert.equal(satPlane.positionSource, 'ADSC');
  assert.equal(satPlane.oceanicContact, true);
  assert.equal(satPlane.seenPosSec, 240);

  const client = new LiveAdsbClient({
    serverless: true,
    minProviderIntervalMs: 1,
    hubRetentionMs: 300_000,
    oceanicRetentionMs: 25 * 60_000
  });
  const now = Date.now();
  client.hubFlights.set('71bf77', { flight: satPlane, fetchedAt: now - 14 * 60_000 }); // 14 min ago (>5m terrestrial TTL, <25m oceanic TTL)
  client.hubFlights.set('a00111', {
    flight: { icao24: 'a00111', callsign: 'DAL100', lat: 34.0, lon: -84.4, altitudeM: 9000, altitudeFt: 29500, speedMs: 230, heading: 90, onGround: false },
    fetchedAt: now - 14 * 60_000
  });

  const snap = client._getHubSnapshot();
  assert.equal(snap.some((f) => f.icao24 === '71bf77'), true, 'Satcom ADS-C aircraft must remain alive across 10-20m ping intervals');
  assert.equal(snap.some((f) => f.icao24 === 'a00111'), false, 'Stale inland terrestrial contact must expire at hubRetentionMs');
  const rawSat = snap.find((f) => f.icao24 === '71bf77');
  assert.equal(rawSat.lat, satPlane.lat, 'Satcom ADS-C contact must preserve exact received latitude without dead-reckoning');
  assert.equal(rawSat.lon, satPlane.lon, 'Satcom ADS-C contact must preserve exact received longitude without dead-reckoning');

  // Verify 6th scheduled harvest cell pulls from OCEANIC_CORRIDOR_HUBS without polluting activeHubCoverage
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          ac: [
            { hex: 'c01001', flight: 'ACA003 ', lat: 46.0, lon: 156.2, alt_baro: 36000, gs: 480, track: 250 },
            { hex: 'c01002', flight: 'ACA005 ', lat: 46.2, lon: 156.5, alt_baro: 34000, gs: 475, track: 250 },
            { hex: 'c01003', flight: 'ACA007 ', lat: 46.4, lon: 156.8, alt_baro: 38000, gs: 485, track: 250 }
          ]
        };
      }
    });
    // 3 pairs = 6 cell pulls -> 6th pull hits OCEANIC_CORRIDOR_HUBS[0] ('OCN-NPAC-W')
    for (let p = 0; p < 3; p++) {
      client.lastAdsbFiCallMs = 0;
      client.lastAdsbLolCallMs = 0;
      await client._harvestOnePair();
    }
    assert.equal(client.scannedOceanicCorridors.has('OCN-NPAC-W'), true);
    assert.equal(client.scannedCells.has('OCN-NPAC-W'), false, 'Oceanic corridors must not inflate terrestrial hub counter');
    assert.equal(client.activeHubCoverage.has('OCN-NPAC-W'), false, 'Mid-ocean corridor must never pollute terrestrial activeHubCoverage');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('48. High-speed runway takeoff roll / liftoff capture and zero-allocation projectFlightTangent accuracy', () => {
  // Parked / slow taxi -> onGround: true
  const taxi = parseAdsbFiAircraft({ hex: '71c001', lat: 37.46, lon: 126.44, alt_baro: 'ground', gs: 18, track: 330 }, 1700000000);
  assert.equal(taxi.onGround, true);

  // High-speed takeoff roll (138 kts before WOW squat switch flips) -> onGround: false so takeoff renders smoothly!
  const roll = parseAdsbFiAircraft({ hex: '71c002', lat: 37.46, lon: 126.44, alt_baro: 'ground', gs: 138, track: 330 }, 1700000000);
  assert.equal(roll.onGround, false);

  // Initial rotation (+650 fpm climb with alt_baro still reporting 0) -> onGround: false
  const rotate = parseAdsbFiAircraft({ hex: '71c003', lat: 37.46, lon: 126.44, alt_baro: 0, gs: 78, baro_rate: 650, track: 330 }, 1700000000);
  assert.equal(rotate.onGround, false);

  // Verify projectFlightTangent screen position & heading angle match finite-difference projection and cull back-hemisphere
  const camLat = 35;
  const camLon = 128;
  const cosCamLat = Math.cos((camLat * Math.PI) / 180);
  const sinCamLat = Math.sin((camLat * Math.PI) / 180);
  const cx = 640;
  const cy = 400;
  const R = 320;
  const out = {};
  const backRad = (2.0 * Math.PI) / 180;

  // Front-hemisphere flight over Seoul heading NE (45 deg)
  const vis = projectFlightTangent(
    out, 37.5, 127.0, 45, camLon, cosCamLat, sinCamLat, cx, cy, R, 1.02,
    -90, -90, 1370, 890, false, Math.cos(backRad), Math.sin(backRad), true, true
  );
  assert.equal(vis, true);
  assert.equal(out.hasTail, true);
  assert.equal(out.hasSurface, true);
  // Heading 45 deg (NE) near center of screen must point up-right (cosA > 0, sinA < 0)
  assert.ok(out.cosA > 0.5 && out.sinA < -0.5, `Expected NE heading vector up-right, got cosA=${out.cosA}, sinA=${out.sinA}`);

  // Antipodal back-hemisphere flight (-35, -52) must be culled immediately
  const culled = projectFlightTangent(
    out, -35.0, -52.0, 90, camLon, cosCamLat, sinCamLat, cx, cy, R, 1.02,
    -90, -90, 1370, 890, false, 1, 0, false, false
  );
  assert.equal(culled, false);
});

test('49. Compact tuple wire codec (encodeFlightCompactRow / decodeFlightCompactRow) & /api/flights?format=compact cut payload >55% losslessly', async () => {
  const samples = [
    {
      icao24: '71be20',
      callsign: 'KAL081',
      iataFlight: 'KE81',
      airlineName: '대한항공',
      aircraftType: 'B77W',
      registration: 'HL8008',
      squawk: '2415',
      lat: 37.4602,
      lon: 126.4407,
      altitudeFt: 35000,
      speedKts: 485,
      heading: 42.3,
      verticalRateFpm: 0,
      source: 'adsb-global',
      lastContact: 1700000000,
      origin: 'ICN',
      destination: 'JFK',
      originCoords: [37.4691, 126.4505],
      destCoords: [40.6398, -73.7789],
      progress: 0.142
    },
    {
      icao24: '86d5e0',
      callsign: 'JAL062',
      aircraftType: 'B789',
      lat: 42.15,
      lon: 165.4,
      altitudeFt: 37000,
      speedKts: 505,
      heading: 68.5,
      origin: 'NRT',
      destination: 'LAX',
      source: 'adsbfi'
    },
    {
      icao24: 'ae0123',
      callsign: 'RCH401',
      aircraftType: 'C17',
      lat: 51.2,
      lon: -28.4,
      altitudeFt: 34000,
      speedKts: 450,
      heading: 265,
      verticalRateFpm: 650,
      navAltFt: 36000,
      squawk: '7700',
      emergency: 'general',
      isMilitary: true,
      oceanicContact: true,
      positionSource: 'ADSC',
      source: 'adsblol'
    }
  ];

  for (const s of samples) {
    const row = encodeFlightCompactRow(s);
    assert.ok(Array.isArray(row));
    const decoded = decodeFlightCompactRow(row);
    assert.equal(decoded.icao24, s.icao24);
    assert.equal(decoded.callsign, s.callsign);
    assert.equal(decoded.lat, s.lat);
    assert.equal(decoded.lon, s.lon);
    assert.equal(decoded.altitudeFt, s.altitudeFt);
    assert.equal(decoded.speedKts, s.speedKts);
    assert.equal(decoded.source, s.source);
    if (s.origin) assert.equal(decoded.origin, s.origin);
    if (s.destination) assert.equal(decoded.destination, s.destination);
    if (s.isMilitary) assert.equal(decoded.isMilitary, true);
    if (s.oceanicContact) assert.equal(decoded.oceanicContact, true);
    if (s.positionSource) assert.equal(decoded.positionSource, 'ADSC');
    if (s.navAltFt) assert.equal(decoded.navAltFt, 36000);
  }

  // Verify >55% JSON payload size savings on a 1,000-flight realistic global batch
  const batch1000 = Array.from({ length: 1000 }, (_, i) => ({
    icao24: (0x710000 + i).toString(16),
    callsign: `KAL${100 + (i % 800)}`,
    lat: Number((35 + (i % 50) * 0.4).toFixed(4)),
    lon: Number((120 + (i % 80) * 0.6).toFixed(4)),
    altitudeFt: 34000,
    speedKts: 475,
    heading: 85,
    aircraftType: i % 2 === 0 ? 'B77W' : 'ADS-B',
    source: 'adsb-global',
    lastContact: 1700000000
  }));
  const objBytes = JSON.stringify(batch1000.map(compactFlightForList)).length;
  const tupleBytes = JSON.stringify(batch1000.map(encodeFlightCompactRow)).length;
  assert.ok(tupleBytes < objBytes * 0.48, `Expected compact tuple rows <48% of object JSON (${tupleBytes} vs ${objBytes})`);

  // Verify HTTP /api/flights?format=compact returns compact-v1 rows while default returns objects
  const mockAdsb = {
    async fetchLiveFlights() {
      return { ok: true, source: 'adsb-global', updatedAt: Date.now(), totalRaw: samples.length, flights: samples };
    },
    getStatus() { return { authenticated: false }; }
  };
  const server = createAppServer({ adsbClient: mockAdsb, snapshotCacheMs: 3000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const compactRes = await (await fetch(`http://127.0.0.1:${port}/api/flights?format=compact`)).json();
    assert.equal(compactRes.ok, true);
    assert.equal(compactRes.format, 'compact-v1');
    assert.equal(compactRes.rows.length, 3);
    assert.equal('flights' in compactRes, false);
    assert.equal(decodeFlightCompactRow(compactRes.rows[0]).callsign, 'KAL081');

    const stdRes = await (await fetch(`http://127.0.0.1:${port}/api/flights`)).json();
    assert.equal(Array.isArray(stdRes.flights), true);
    assert.equal(stdRes.flights.length, 3);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('50. 15,000-flight compact v2 Redis warm-start persists and restores 12,000 global & oceanic flights under 880 KB', async () => {
  const origFetch = globalThis.fetch;
  try {
    const redisKv = new Map();
    let savedBytes = 0;
    globalThis.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes('upstash.mock')) {
        if (opts.method === 'POST') {
          const cmd = JSON.parse(opts.body);
          if (cmd[0] === 'SET') {
            savedBytes = String(cmd[2]).length;
            redisKv.set(cmd[1], cmd[2]);
            return { ok: true, status: 200, async json() { return { result: 'OK' }; } };
          }
        }
        const m = s.match(/\/get\/([^/?]+)/);
        if (m) {
          const key = decodeURIComponent(m[1]);
          return { ok: true, status: 200, async json() { return { result: redisKv.get(key) ?? null }; } };
        }
      }
      return origFetch(url, opts);
    };

    const now = Date.now();
    const writer = new LiveAdsbClient({
      serverless: true,
      upstashUrl: 'https://upstash.mock',
      upstashToken: 'tok'
    });
    writer.hubCursor = 64;
    writer.oceanicCursor = 11;
    for (let i = 0; i < 12000; i++) {
      const hex = (0x400000 + i).toString(16);
      const isOceanic = i % 20 === 0;
      writer.hubFlights.set(hex, {
        fetchedAt: now - (i % 120) * 1000,
        flight: {
          icao24: hex,
          callsign: `BAW${100 + (i % 900)}`,
          lat: Number(((i % 140) - 70 + 0.1234).toFixed(4)),
          lon: Number(((i % 340) - 170 + 0.5678).toFixed(4)),
          altitudeFt: 36000,
          altitudeM: 10973,
          speedKts: 482,
          speedMs: 248,
          heading: (i * 7) % 360,
          verticalRateFpm: 0,
          aircraftType: i % 3 === 0 ? 'A35K' : 'ADS-B',
          registration: hex.toUpperCase(),
          squawk: '----',
          positionSource: isOceanic ? 'ADSC' : 'ADS-B',
          oceanicContact: isOceanic
        }
      });
    }

    const ok = await writer.saveWarmStartState();
    assert.equal(ok, true);
    assert.ok(savedBytes > 10_000 && savedBytes <= 880_000, `Expected 12,000-flight compact gz Redis payload <=880KB, got ${savedBytes} bytes`);

    const reader = new LiveAdsbClient({
      serverless: true,
      upstashUrl: 'https://upstash.mock',
      upstashToken: 'tok'
    });
    const restored = await reader.loadWarmStartState();
    assert.equal(restored, 12000, `Expected all 12,000 flights restored on cold boot, got ${restored}`);
    assert.equal(reader.hubCursor, 64);
    assert.equal(reader.oceanicCursor, 11);
    assert.equal(reader.hubFlights.get('400000').flight.oceanicContact, true);
    assert.equal(reader.hubFlights.get('400000').flight.positionSource, 'ADSC');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('51. Post-response provider spacing & 50/50 split special feeds (/mil on adsb.lol, /sqk on adsb.fi) prevent back-to-back HTTP 429 bursts', async () => {
  const origFetch = globalThis.fetch;
  try {
    const events = [];
    globalThis.fetch = async (url) => {
      const s = String(url);
      const startMs = Date.now();
      // Simulate slow 85ms response transfer on adsb.lol
      if (s.includes('adsb.lol')) {
        await new Promise((r) => setTimeout(r, 85));
      }
      const endMs = Date.now();
      events.push({ url: s, startMs, endMs });
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ac: [{ hex: 'ae5501', flight: 'RCH501 ', lat: 36.2, lon: 127.8, alt_baro: 33000, gs: 440, track: 90 }]
          };
        }
      };
    };

    const client = new LiveAdsbClient({
      serverless: true,
      minProviderIntervalMs: 110
    });

    // 1) Split special feeds: /mil hits adsb.lol while /sqk hits adsb.fi without back-to-back adsb.lol collision
    const sp = await client.fetchGlobalSpecialFeeds();
    assert.equal(sp.ok, true);
    assert.equal(events.length, 2);
    assert.ok(events[0].url.includes('api.adsb.lol/v2/mil'), `Expected /mil on adsb.lol, got ${events[0].url}`);
    assert.ok(events[1].url.includes('opendata.adsb.fi/api/v2/sqk/'), `Expected /sqk on adsb.fi, got ${events[1].url}`);

    // 2) Next pair harvest must wait >= 110ms AFTER adsb.lol finished transferring (post-response spacing), not from startMs!
    const prevLolEndMs = events[0].endMs;
    await client._harvestOnePair();
    const nextLol = events.find((e, idx) => idx >= 2 && e.url.includes('api.adsb.lol'));
    assert.ok(nextLol, 'Expected adsb.lol hub request in next pair without jitter skip');
    assert.ok(
      nextLol.startMs - prevLolEndMs >= 105,
      `Expected post-response spacing >=105ms after previous body end, got ${nextLol.startMs - prevLolEndMs}ms`
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('52. Incremental Redis checkpoints, lease renewal, open-water cold-boot snapping, idle-gap cruise seed, and 40-user stampede coalescing', async () => {
  const origFetch = globalThis.fetch;
  try {
    const redisKv = new Map();
    let leaseRenewals = 0;
    let warmStartSaves = 0;
    let adsbUpstreamCalls = 0;

    globalThis.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes('upstash.stampede')) {
        if (opts.method === 'POST') {
          const cmd = JSON.parse(opts.body);
          if (cmd[0] === 'SET') {
            const key = cmd[1];
            const val = cmd[2];
            const isNx = cmd.includes('NX');
            const isXx = cmd.includes('XX');
            if (isNx && redisKv.has(key)) {
              return { ok: true, status: 200, async json() { return { result: null }; } };
            }
            if (isXx) {
              if (!redisKv.has(key)) {
                return { ok: true, status: 200, async json() { return { result: null }; } };
              }
              leaseRenewals++;
            }
            if (key.includes('live_warmstart')) warmStartSaves++;
            redisKv.set(key, val);
            return { ok: true, status: 200, async json() { return { result: 'OK' }; } };
          }
        }
        const m = s.match(/\/get\/([^/?]+)/);
        if (m) {
          const key = decodeURIComponent(m[1]);
          return { ok: true, status: 200, async json() { return { result: redisKv.get(key) ?? null }; } };
        }
      }
      if (s.includes('adsb.fi') || s.includes('adsb.lol')) {
        adsbUpstreamCalls++;
        const idHex = (0x710000 + adsbUpstreamCalls).toString(16);
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [
                { hex: idHex, flight: `KAL${100 + adsbUpstreamCalls} `, lat: 37.45, lon: 126.45, alt_baro: 35000, gs: 480, track: 75 },
                { hex: `${idHex}a`, flight: `AAR${100 + adsbUpstreamCalls} `, lat: 35.1, lon: 129.0, alt_baro: 34000, gs: 470, track: 80 },
                { hex: `${idHex}b`, flight: `JJA${100 + adsbUpstreamCalls} `, lat: 33.5, lon: 126.5, alt_baro: 31000, gs: 440, track: 185 }
              ]
            };
          }
        };
      }
      if (s.startsWith('http://127.0.0.1:')) {
        return origFetch(url, opts);
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const leader = new LiveAdsbClient({
      serverless: true,
      minProviderIntervalMs: 1,
      upstashUrl: 'https://upstash.stampede',
      upstashToken: 'tok'
    });

    // 1) Open-water default camera (32, 124 Yellow Sea) snaps to nearest dense continental hub on cold boot
    const snapped = leader._resolveColdBootFocusCell(32.0, 124.0);
    assert.ok(snapped && snapped.id, 'Expected open-water (32, 124) to snap to nearest dense continental hub');

    // 2) Multi-pair harvest (8 pairs) performs mid-batch Redis checkpoint & XX lease renewal at pair 4
    const batch = await leader.harvestServerlessBatch({ pairs: 8, includeSpecial: false });
    assert.equal(batch.pairsCompleted, 8);
    assert.equal(leaseRenewals, 1, 'Expected 1 mid-batch XX lease renewal at pair 4 of 8');
    assert.equal(warmStartSaves, 1, 'Expected 1 mid-batch incremental Redis warm-start save at pair 4 of 8');
    await leader.saveWarmStartState();

    // 3) 40 simultaneous visitors hitting /api/flights coalesce cleanly with ZERO extra upstream calls while warm
    const callsBeforeStampede = adsbUpstreamCalls;
    const server = createAppServer({
      serverless: true,
      adsbClient: leader,
      snapshotCacheMs: 3000,
      flightsRateLimitPerMin: 200
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    try {
      leader.lastServerlessHarvestMs = Date.now();
      const responses = await Promise.all(
        Array.from({ length: 40 }, (_, idx) =>
          fetch(`http://127.0.0.1:${port}/api/flights?provider=opensky&estimated=1&format=compact`, {
            headers: { 'X-Forwarded-For': `10.0.0.${(idx % 30) + 1}` }
          })
        )
      );
      assert.equal(responses.every((r) => r.status === 200), true);
      assert.ok(responses[0].headers.get('cache-control').includes('stale-while-revalidate=60'));
      assert.equal(adsbUpstreamCalls, callsBeforeStampede, '40 concurrent visitors must trigger 0 synchronous upstream calls');
    } finally {
      await new Promise((r) => server.close(r));
    }

    // 4) Expired warm-start snapshot (45-minute cron delay): restores 0 stale positions (no dead-reckoning) + flags needsImmediateRefresh
    const nowMs = Date.now();
    const coldAfterGap = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
    const gapSeedCount = coldAfterGap.importLiveState({
      version: 1,
      savedAt: nowMs - 45 * 60_000,
      flights: [
        {
          icao24: '71cc99',
          fetchedAt: nowMs - 45 * 60_000,
          flight: { icao24: '71cc99', callsign: 'KAL011', lat: 41.0, lon: 148.0, altitudeFt: 36000, speedKts: 490, speedMs: 252, heading: 65, onGround: false }
        },
        {
          icao24: '71cc10',
          fetchedAt: nowMs - 45 * 60_000,
          flight: { icao24: '71cc10', callsign: 'LOW01', lat: 37.5, lon: 126.8, altitudeFt: 4500, speedKts: 180, speedMs: 92, heading: 270, onGround: false }
        }
      ]
    }, nowMs);
    assert.equal(gapSeedCount, 0, 'Expired 45m snapshot must not fabricate dead-reckoned flights');
    assert.equal(coldAfterGap.needsImmediateRefresh, true, 'Expired snapshot must still trigger immediate background refresh');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('53. Zero-waterfall <head> __aeroglobeBootPromise prefetch, modulepreload, Edge-cached bootstrap, and multi-wave keepalive workflow', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const keepaliveYml = fs.readFileSync(new URL('../.github/workflows/keepalive.yml', import.meta.url), 'utf8');

  assert.match(html, /rel="modulepreload"\s+href="\.\/app\.js"/);
  assert.match(html, /window\.__aeroglobeBootPromise\s*=\s*fetch\(/);
  assert.match(html, /\/api\/flights\?provider=opensky&format=compact/);
  assert.match(appJs, /window\.__aeroglobeBootPromise/);
  assert.match(appJs, /fetchBackendOnce\(\{\s*focus:\s*false,\s*isBootstrap:\s*true\s*\}\)/);
  assert.match(keepaliveYml, /harvest_wave\s+14/);
  assert.match(keepaliveYml, /warm_edge/);
});

test('54. GLOBAL_FLEET_TYPE_GROUPS (~180+ types), fetchGlobalFleetTypesBatch + /ladd+/pia, and interleaved harvestServerlessBatch', async () => {
  assert.equal(GLOBAL_FLEET_TYPE_GROUPS.length, 7);
  const allTypes = new Set(GLOBAL_FLEET_TYPE_GROUPS.flatMap((csv) => csv.split(',').map((s) => s.trim()).filter(Boolean)));
  assert.ok(allTypes.size >= 180, `Expected >=180 unique ICAO types across 7 groups, got ${allTypes.size}`);

  const origFetch = globalThis.fetch;
  try {
    const calledUrls = [];
    globalThis.fetch = async (url) => {
      const s = String(url);
      calledUrls.push(s);
      if (s.includes('/v2/type/')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [
                { hex: '71f001', flight: 'KAL901 ', t: 'B77W', lat: 56.2, lon: 84.5, alt_baro: 36000, gs: 490, track: 300 },
                { hex: '71f002', flight: 'AFR264 ', t: 'A359', lat: 43.1, lon: 68.4, alt_baro: 38000, gs: 505, track: 88 }
              ]
            };
          }
        };
      }
      if (s.includes('/v2/ladd')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ac: [{ hex: 'a90001', flight: 'N900LX ', t: 'GLF6', lat: 39.2, lon: -104.5, alt_baro: 43000, gs: 485, track: 95 }] };
          }
        };
      }
      if (s.includes('/v2/pia')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ac: [{ hex: 'a90002', flight: 'PIA001 ', t: 'GLEX', lat: 34.0, lon: -85.0, alt_baro: 41000, gs: 470, track: 270 }] };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return { ac: [{ hex: '71f003', flight: 'AAR102 ', t: 'A321', lat: 37.5, lon: 126.9, alt_baro: 28000, gs: 430, track: 180 }] };
        }
      };
    };

    const client = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
    const batch = await client.fetchGlobalFleetTypesBatch({ groups: 3, includeLaddPia: true });
    assert.equal(batch.ok, true);
    assert.equal(batch.groupsCompleted, 3);
    assert.equal(batch.laddPiaCount, 2);
    assert.equal(client.fleetTypeCursor, 3);
    assert.equal(client.hubFlights.has('71f001'), true);
    assert.equal(client.hubFlights.has('a90001'), true);
    assert.equal(client.hubFlights.has('a90002'), true);

    // Interleaved harvestServerlessBatch with includeFleetTypes: true runs adsb.fi geographic hubs + adsb.lol /v2/type/*
    calledUrls.length = 0;
    const interleaved = await client.harvestServerlessBatch({ pairs: 2, includeSpecial: false, includeFleetTypes: true });
    assert.equal(interleaved.pairsCompleted, 2);
    assert.equal(interleaved.fleetGroupsCompleted, 2);
    assert.ok(calledUrls.some((u) => u.includes('opendata.adsb.fi/api/v3/lat/')), 'Expected geographic adsb.fi query in parallel');
    assert.ok(calledUrls.some((u) => u.includes('api.adsb.lol/v2/type/')), 'Expected global fleet-type adsb.lol query in parallel');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('55. Geometric global coverage audit verifies all 155 hubs eliminate previously blind continental & corridor gaps (<=463km)', () => {
  const corridors = [
    ['Moscow', 55.75, 37.62],
    ['Baku/Caucasus', 40.4, 49.9],
    ['Almaty', 43.2, 76.9],
    ['Tashkent', 41.3, 69.2],
    ['Tehran', 35.7, 51.4],
    ['Baghdad', 33.3, 44.4],
    ['Jeddah', 21.5, 39.2],
    ['Urumqi', 43.8, 87.6],
    ['Kunming', 25.0, 102.7],
    ['Novosibirsk', 55.0, 82.9],
    ['Borneo', 5.9, 116.1],
    ['Cairns', -16.9, 145.8],
    ['Manaus', -3.1, -60.0],
    ['Recife', -8.0, -34.9],
    ['Halifax', 44.6, -63.6],
    ['Dakar', 14.7, -17.4],
    ['Luanda', -8.8, 13.2]
  ];
  for (const [name, lat, lon] of corridors) {
    let minKm = Infinity;
    for (let i = 0; i < GLOBAL_LIVE_HUBS.length; i++) {
      const d = haversineKm(lat, lon, GLOBAL_LIVE_HUBS[i].lat, GLOBAL_LIVE_HUBS[i].lon);
      if (d < minKm) minKm = d;
    }
    assert.ok(minKm <= 463, `Expected ${name} (${lat},${lon}) within 250NM (463km) of a hub, nearest is ${Math.round(minKm)}km`);
  }
});

test('56. 3-network union ingestOpenSkyStates & POST /api/cron/harvest security (401 without secret, 200 gzipped Bearer ingest preserving rich metadata)', async () => {
  const zlib = await import('node:zlib');
  const client = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1 });
  const nowSec = Math.floor(Date.now() / 1000);
  // Pre-seed rich adsb.fi aircraft metadata that OpenSky union must NOT clobber
  client.hubFlights.set('71be88', {
    fetchedAt: Date.now() - 40_000,
    flight: {
      icao24: '71be88',
      callsign: 'KAL088',
      aircraftType: 'B77W',
      aircraftLabel: 'BOEING 777-300ER',
      registration: 'HL8008',
      lat: 37.4,
      lon: 126.4,
      altitudeFt: 34000,
      speedKts: 470,
      heading: 75,
      lastContact: nowSec - 40,
      onGround: false
    }
  });

  const sampleVectors = [
    // Overlapping aircraft with newer position -> updates kinematics but preserves B77W + HL8008!
    ['71be88', 'KAL088  ', 'Republic of Korea', nowSec, nowSec, 127.2, 37.6, 10668, false, 245, 78, 0, null, 10700, '2415', false, 0],
    // OpenSky-exclusive aircraft in remote airspace -> added to union!
    ['4b1801', 'SWR188  ', 'Switzerland', nowSec, nowSec, 72.4, 42.1, 11278, false, 250, 92, 0, null, 11300, '1000', false, 0]
  ];

  // Part A: Without CRON_SECRET, POST /api/cron/harvest must return 401
  const noSecretApp = createRequestHandler({ serverless: true, adsbClient: client, cronSecret: '' });
  const invokePost = (handler, url, headers = {}, rawBody = Buffer.alloc(0)) => new Promise((resolve) => {
    const chunks = [];
    const req = {
      method: 'POST',
      url,
      headers: { host: 'aeroglobe.vercel.app', ...headers },
      socket: { remoteAddress: '4.4.4.4' },
      body: rawBody
    };
    const res = {
      status: 200,
      headers: {},
      writeHead(s, h) { this.status = s; this.headers = h || {}; },
      end(body) {
        if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
        resolve({ status: this.status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      }
    };
    handler(req, res, { waitUntil: () => {} });
  });

  try {
    const denied = await invokePost(noSecretApp.handler, '/api/cron/harvest?pairs=1&fleet=0');
    assert.equal(denied.status, 401);
  } finally {
    noSecretApp.close();
  }

  // Part B: With CRON_SECRET + gzipped OpenSky payload, POST ingests cleanly & preserves rich metadata
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, status: 200, async json() { return { ac: [] }; } });
    const authApp = createRequestHandler({
      serverless: true,
      adsbClient: client,
      cronSecret: 'union-secret-123',
      cronRateLimitPerMin: 10
    });
    try {
      const gzBody = zlib.gzipSync(Buffer.from(JSON.stringify({ updatedAt: Date.now(), openskyStates: sampleVectors }), 'utf8'));
      const okRes = await invokePost(
        authApp.handler,
        '/api/cron/harvest?pairs=1&fleet=0',
        { authorization: 'Bearer union-secret-123', 'content-encoding': 'gzip', 'content-type': 'application/json' },
        gzBody
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.json.openSkyRefreshed, true);
      assert.equal(okRes.json.openSkyIngested, 2);

      const mergedKal = client.hubFlights.get('71be88')?.flight;
      assert.equal(mergedKal.aircraftType, 'B77W', 'OpenSky union must preserve rich adsb.fi aircraftType');
      assert.equal(mergedKal.registration, 'HL8008', 'OpenSky union must preserve rich adsb.fi registration');
      assert.equal(mergedKal.lon, 127.2, 'OpenSky union should update newer coordinates');
      assert.equal(client.hubFlights.has('4b1801'), true, 'OpenSky-exclusive flight must be added to global union');
    } finally {
      authApp.close();
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('57. 25,000-flight gz: Gzip-Base64 Redis persistence in LiveAdsbClient (20k flights <500KB) + plain JSON compat', async () => {
  const origFetch = globalThis.fetch;
  try {
    const redisKv = new Map();
    const savedSizes = new Map();
    globalThis.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes('upstash.gztest')) {
        if (opts.method === 'POST') {
          const cmd = JSON.parse(opts.body);
          if (cmd[0] === 'SET') {
            redisKv.set(cmd[1], cmd[2]);
            savedSizes.set(cmd[1], String(cmd[2]).length);
            return { ok: true, status: 200, async json() { return { result: 'OK' }; } };
          }
        }
        const m = s.match(/\/get\/([^/?]+)/);
        if (m) {
          const key = decodeURIComponent(m[1]);
          return { ok: true, status: 200, async json() { return { result: redisKv.get(key) ?? null }; } };
        }
      }
      return origFetch(url, opts);
    };

    const now = Date.now();
    // Part A: 20,000 flights in LiveAdsbClient compressed under 500 KB
    const writer = new LiveAdsbClient({ serverless: true, upstashUrl: 'https://upstash.gztest', upstashToken: 'tok' });
    writer.fleetTypeCursor = 5;
    for (let i = 0; i < 20000; i++) {
      const hex = (0x500000 + i).toString(16);
      writer.hubFlights.set(hex, {
        fetchedAt: now - (i % 180) * 1000,
        flight: {
          icao24: hex,
          callsign: `DLH${100 + (i % 900)}`,
          lat: Number(((i % 140) - 70 + 0.1234).toFixed(4)),
          lon: Number(((i % 340) - 170 + 0.5678).toFixed(4)),
          altitudeFt: 35000,
          altitudeM: 10668,
          speedKts: 478,
          speedMs: 246,
          heading: (i * 11) % 360,
          verticalRateFpm: 0,
          aircraftType: i % 2 === 0 ? 'A359' : 'B789',
          registration: hex.toUpperCase(),
          squawk: '----',
          positionSource: 'ADS-B'
        }
      });
    }
    assert.equal(await writer.saveWarmStartState(), true);
    const warmKey = 'aeroglobe:live_warmstart:v1';
    assert.ok(String(redisKv.get(warmKey)).startsWith('gz:'), 'Expected gz: prefix for compressed warm-start');
    assert.ok(savedSizes.get(warmKey) < 500_000, `Expected 20,000 flights gz payload <500KB, got ${savedSizes.get(warmKey)}B`);

    const reader = new LiveAdsbClient({ serverless: true, upstashUrl: 'https://upstash.gztest', upstashToken: 'tok' });
    const restoredFlights = await reader.loadWarmStartState();
    assert.equal(restoredFlights, 20000);
    assert.equal(reader.fleetTypeCursor, 5);

    // Part B: Backward compatibility with legacy plain-JSON Redis values
    redisKv.set(warmKey, JSON.stringify({
      version: 1,
      savedAt: now,
      flights: [{ icao24: '71legacy', fetchedAt: now - 5000, flight: { icao24: '71legacy', callsign: 'KAL001', lat: 37.5, lon: 126.9, altitudeFt: 35000, speedKts: 480, heading: 90 } }]
    }));
    const legacyReader = new LiveAdsbClient({ serverless: true, upstashUrl: 'https://upstash.gztest', upstashToken: 'tok' });
    assert.equal(await legacyReader.loadWarmStartState(), 1);
    assert.equal(legacyReader.hubFlights.has('71legacy'), true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('58. AvioADSB oceanic datalink parser & harvester (ADS-C + HFDL/SATCOM, zero estimation, fresher ADS-B preservation, compact round-trip & attribution)', async () => {
  const fs = await import('node:fs');
  const nowSec = 1_750_000_000;

  // Part A: Parse /v1/adsc reports[] with earth_ref, air_ref.mach, meteo
  const adscParsed = parseAvioAdsbDatalinkPayload({
    reports: [
      {
        hex: '71bf01',
        tail: 'HL7644',
        t: 'B748',
        desc: 'BOEING 747-8',
        flight: 'KAL011',
        received: nowSec - 120,
        adsc: {
          lat: 48.2512,
          lon: -165.4123,
          alt_ft: 36000,
          timestamp: nowSec - 120,
          flight_id: 'KAL011',
          earth_ref: { true_track: 71.4, ground_speed_kt: 512, vertical_rate_fpm: 0 },
          air_ref: { true_heading: 69.0, mach: 0.855 },
          meteo: { wind_speed_kt: 92, wind_dir: 265, temp_c: -54.2 }
        }
      },
      // Stale (>25m) report must be skipped
      {
        hex: '71bf02',
        flight: 'KAL999',
        adsc: { lat: 45.0, lon: -160.0, alt_ft: 35000, timestamp: nowSec - 2000 }
      }
    ]
  }, nowSec);

  assert.equal(adscParsed.length, 1);
  assert.equal(adscParsed[0].icao24, '71bf01');
  assert.equal(adscParsed[0].source, 'avioadsb');
  assert.equal(adscParsed[0].positionSource, 'ADSC');
  assert.equal(adscParsed[0].oceanicContact, true);
  assert.equal(adscParsed[0].lat, 48.2512);
  assert.equal(adscParsed[0].lon, -165.4123);
  assert.equal(adscParsed[0].mach, 0.855);
  assert.equal(adscParsed[0].windSpeedKts, 92);
  assert.equal(adscParsed[0].oat, -54.2);

  // Part B: Parse /v1/acars?type=hfdl,satcom messages[] with hex + callsign-to-ICAO resolution & skipping unknown hexless entries
  const csMap = new Map([['CCA142', '780a12']]);
  const acarsParsed = parseAvioAdsbDatalinkPayload({
    messages: [
      { type: 'satcom', hex: '4077aa', flight: 'BAW117', lat: 53.12, lon: -35.88, alt: 37000, timestamp: nowSec - 180 },
      { type: 'hfdl', flight: 'CCA142', lat: 44.5, lon: 168.2, alt: 35000, timestamp: nowSec - 90 },
      { type: 'hfdl', flight: 'UNKNOWN9', lat: 41.0, lon: 170.0, alt: 34000, timestamp: nowSec - 60 }
    ]
  }, nowSec, csMap);

  assert.equal(acarsParsed.length, 2, 'Should keep hex entry + resolved callsign entry, skipping unresolved hexless entry');
  assert.equal(acarsParsed.find((f) => f.icao24 === '4077aa')?.positionSource, 'SATCOM');
  assert.equal(acarsParsed.find((f) => f.icao24 === '780a12')?.positionSource, 'HFDL');

  // Part C: fetchAvioAdsbDatalink merges oceanic contacts without overwriting fresher ADS-B contact & zero dead-reckoning
  const origFetch = globalThis.fetch;
  try {
    const called = [];
    globalThis.fetch = async (url) => {
      const s = String(url);
      called.push(s);
      const liveNowSec = Math.floor(Date.now() / 1000);
      if (s.includes('/v1/adsc')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              reports: [
                {
                  hex: '71bf01',
                  tail: 'HL7644',
                  t: 'B748',
                  flight: 'KAL011',
                  adsc: { lat: 48.2512, lon: -165.4123, alt_ft: 36000, timestamp: liveNowSec - 120, earth_ref: { ground_speed_kt: 512, true_track: 71 } }
                },
                {
                  hex: 'a12345',
                  flight: 'UAL001',
                  adsc: { lat: 37.1, lon: -122.5, alt_ft: 35000, timestamp: liveNowSec - 300 }
                }
              ]
            };
          }
        };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const client = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1, enableAvioAdsb: true });
    const liveNowSec = Math.floor(Date.now() / 1000);
    // Pre-seed fresher ADS-B contact for a12345 (10s ago vs 300s ago ADS-C)
    client.hubFlights.set('a12345', {
      fetchedAt: Date.now() - 10_000,
      flight: { icao24: 'a12345', callsign: 'UAL001', lat: 37.62, lon: -122.38, altitudeFt: 35000, speedKts: 470, heading: 280, source: 'adsbfi', positionSource: 'ADS-B', lastContact: liveNowSec - 10 }
    });

    const avioRes = await client.fetchAvioAdsbDatalink({ force: true });
    assert.equal(avioRes.ok, true);
    assert.equal(avioRes.endpoint, 'adsc');
    assert.equal(avioRes.count, 2);
    assert.equal(avioRes.mergedCount, 1, 'Should merge new oceanic aircraft without overwriting fresher ADS-B contact');
    assert.ok(called[0].includes('avioadsb.org/v1/adsc'));
    assert.equal(client.hubFlights.get('a12345').flight.lat, 37.62, 'Fresher ADS-B position must be preserved');

    const snap = client._getHubSnapshot();
    const oceanic = snap.find((f) => f.icao24 === '71bf01');
    assert.ok(oceanic);
    assert.equal(oceanic.lat, 48.2512, 'Exact received ADS-C latitude preserved with zero dead-reckoning');
    assert.equal(oceanic.lon, -165.4123, 'Exact received ADS-C longitude preserved with zero dead-reckoning');

    // Part D: Compact tuple round-trip for source: 'avioadsb' + CC BY-NC 4.0 attribution in public/index.html
    const row = encodeFlightCompactRow(oceanic);
    const decoded = decodeFlightCompactRow(row);
    assert.equal(decoded.source, 'avioadsb');
    assert.equal(decoded.positionSource, 'ADSC');
    assert.equal(decoded.oceanicContact, true);

    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    assert.match(html, /https:\/\/avioadsb\.org/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('59. Keyless adsb.lol quota conservation (<500/day), optional ADSBLOL_API_KEY header injection, and cold-boot fleet Group 0 parallel seed', async () => {
  const origFetch = globalThis.fetch;
  try {
    const calls = [];
    globalThis.fetch = async (url, opts = {}) => {
      const s = String(url);
      calls.push({ url: s, headers: opts.headers || {} });
      if (s.includes('api.adsb.lol/v2/type/')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ac: [
                { hex: '71e001', flight: 'KAL001 ', t: 'B77W', lat: 37.5, lon: 126.9, alt_baro: 35000, gs: 490, track: 85 },
                { hex: '40e002', flight: 'BAW002 ', t: 'A359', lat: 51.5, lon: -0.4, alt_baro: 37000, gs: 500, track: 270 }
              ]
            };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ac: [{ hex: '71e003', flight: 'AAR201 ', t: 'A321', lat: 37.46, lon: 126.44, alt_baro: 28000, gs: 430, track: 180 }]
          };
        }
      };
    };

    // Part A: Cold-boot fetchLiveFlights runs adsb.fi local seed + adsb.lol global fleet Group 0 in 2 parallel calls
    const cold = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1, enableAvioAdsb: false });
    const coldRes = await cold.fetchLiveFlights({ lat: 37.5, lon: 126.9, scheduleBackground: () => {} });
    assert.equal(coldRes.ok, true);
    assert.equal(calls.length, 2, 'Cold boot must execute exact 2 synchronous calls');
    assert.ok(calls.some((c) => c.url.includes('opendata.adsb.fi/api/v3/lat/')), 'Expected adsb.fi local hub seed');
    assert.ok(calls.some((c) => c.url.includes('api.adsb.lol/v2/type/')), 'Expected adsb.lol planet-wide fleet Group 0 seed');

    // Part B: Warm keyless client (>=2500 hubs) caps fleet sweeps to 2 per batch & routes remaining cells to adsb.fi (0 adsb.lol /point/ calls)
    calls.length = 0;
    const warmKeyless = new LiveAdsbClient({
      serverless: true,
      minProviderIntervalMs: 100,
      minAdsbLolIntervalMs: 100,
      enableAvioAdsb: false
    });
    const now = Date.now();
    for (let i = 0; i < 2600; i++) {
      const hex = (0x600000 + i).toString(16);
      warmKeyless.hubFlights.set(hex, {
        fetchedAt: now,
        flight: { icao24: hex, callsign: `TST${i}`, lat: 37.5, lon: 126.9, altitudeFt: 35000, speedKts: 470, heading: 90 }
      });
    }
    const batch = await warmKeyless.harvestServerlessBatch({ pairs: 4, includeFleetTypes: true, includeSpecial: false });
    assert.equal(batch.pairsCompleted, 4);
    assert.equal(batch.fleetGroupsCompleted, 2, 'Warm keyless batch must cap adsb.lol fleet calls to 2 to stay under 500/day');
    const lolTypeCalls = calls.filter((c) => c.url.includes('api.adsb.lol/v2/type/')).length;
    const lolPointCalls = calls.filter((c) => c.url.includes('api.adsb.lol/v2/point/')).length;
    const fiPointCalls = calls.filter((c) => c.url.includes('opendata.adsb.fi/api/v3/lat/')).length;
    assert.equal(lolTypeCalls, 2);
    assert.equal(lolPointCalls, 0, 'Keyless mode must spend 0 adsb.lol calls on 250NM point queries');
    assert.equal(fiPointCalls, 4, 'All 4 geographic hubs must be routed to adsb.fi (86,400/day)');

    // Part C: ADSBLOL_API_KEY injects x-api-key header on adsb.lol requests
    calls.length = 0;
    const keyed = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1, adsbLolApiKey: 'test-lol-key-99', enableAvioAdsb: false });
    await keyed.fetchOneFleetTypeGroup();
    keyed.lastAdsbLolCallMs = 0;
    await keyed.fetchAdsbLol(37.5, 126.9, 250);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].headers['x-api-key'], 'test-lol-key-99');
    assert.equal(calls[1].headers['x-api-key'], 'test-lol-key-99');
    assert.equal(keyed.getStatus().adsbLolKeyConfigured, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('60. Plug-and-play whole-world feeder snapshot adapter (fetchFeederGlobalSnapshot), parallel browser OpenSky union, and non-overlapping 10m keepalive cron', async () => {
  const fs = await import('node:fs');
  const origFetch = globalThis.fetch;
  try {
    let snapCalls = 0;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('opendata.adsb.fi/api/v2/snapshot')) {
        snapCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              aircraft: [
                { hex: '71fa01', flight: 'KAL081 ', t: 'A388', lat: 37.5, lon: 126.9, alt_baro: 38000, gs: 510, track: 65 },
                { hex: 'a0fa02', flight: 'DAL100 ', t: 'B763', lat: 40.7, lon: -74.0, alt_baro: 34000, gs: 460, track: 250 }
              ]
            };
          }
        };
      }
      return { ok: false, status: 404, async text() { return ''; } };
    };

    const client = new LiveAdsbClient({
      serverless: true,
      adsbFiFeederSnapshot: true,
      feederSnapshotIntervalMs: 32_000,
      enableAvioAdsb: false
    });
    assert.equal(client.hasFeederGlobalSnapshot(), true);
    assert.equal(client.getStatus().feederGlobalEnabled, true);

    const first = await client.fetchLiveFlights({ provider: 'opensky' });
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);
    assert.equal(first.flights.length, 2);
    assert.equal(first.scanProgress.completed, GLOBAL_LIVE_HUBS.length);
    assert.equal(snapCalls, 1);

    // Second call within 32s returns cached whole-world snapshot with 0 extra upstream requests
    const second = await client.fetchLiveFlights({ provider: 'opensky' });
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(snapCalls, 1);

    // harvestServerlessBatch short-circuits via feeder snapshot in 1 step
    const hBatch = await client.harvestServerlessBatch({ pairs: 10, includeFleetTypes: true, includeSpecial: true });
    assert.equal(hBatch.feederGlobal, true);
    assert.equal(hBatch.pairsCompleted, 1);
    assert.equal(snapCalls, 1);

    // Verify browser parallel OpenSky union bootstrap & non-overlapping 10m keepalive cron
    const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    const keepaliveYml = fs.readFileSync(new URL('../.github/workflows/keepalive.yml', import.meta.url), 'utf8');
    const unionCallIdx = appJs.indexOf('scheduleOpenSkyUnionSupplement({ immediate: true })');
    const bootCallIdx = appJs.indexOf('fetchBackendOnce({ focus: false, isBootstrap: true })');
    assert.ok(unionCallIdx > 0 && bootCallIdx > 0 && unionCallIdx < bootCallIdx, 'Expected browser OpenSky union to start in parallel before Edge bootstrap');
    assert.match(appJs, /OPENSKY_UNION_TRY_KEY/);
    assert.match(keepaliveYml, /cron:\s*'\*\/10 \* \* \* \*'/);
    assert.match(keepaliveYml, /timeout-minutes:\s*6/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('61. Turnkey whole-world feeder push ingestion (POST /api/cron/harvest?pairs=0 adsbAircraft) & scripts/feeder-relay.mjs 403 safety + OpenSky relay', async () => {
  const zlib = await import('node:zlib');
  const { createFeederRelay, slimReadsbAircraftForRelay } = await import('../scripts/feeder-relay.mjs');

  // Part A: POST /api/cron/harvest?pairs=0 ingests gzipped whole-world adsbAircraft with 0 upstream Vercel calls & marks 155/155 hubs scanned
  const origFetch = globalThis.fetch;
  try {
    let unexpectedUpstream = 0;
    globalThis.fetch = async () => {
      unexpectedUpstream++;
      return { ok: true, status: 200, async json() { return { ac: [] }; } };
    };

    const client = new LiveAdsbClient({ serverless: true, minProviderIntervalMs: 1, enableAvioAdsb: false });
    const app = createRequestHandler({
      serverless: true,
      adsbClient: client,
      cronSecret: 'feeder-push-secret'
    });
    const invokePost = (url, headers = {}, rawBody = Buffer.alloc(0)) => new Promise((resolve) => {
      const chunks = [];
      const req = {
        method: 'POST',
        url,
        headers: { host: 'aeroglobe.vercel.app', ...headers },
        socket: { remoteAddress: '5.5.5.5' },
        body: rawBody
      };
      const res = {
        status: 200,
        headers: {},
        writeHead(s, h) { this.status = s; this.headers = h || {}; },
        end(body) {
          if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
          resolve({ status: this.status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        }
      };
      app.handler(req, res, { waitUntil: () => {} });
    });

    try {
      const rawAc = [
        { hex: '71fa10', flight: 'KAL085 ', r: 'HL8359', t: 'A359', lat: 37.46, lon: 126.44, alt_baro: 36000, gs: 495, track: 62 },
        { hex: '40fa11', flight: 'BAW007 ', r: 'G-XLEB', t: 'A388', lat: 51.47, lon: -0.45, alt_baro: 38000, gs: 505, track: 88 },
        { hex: '71fa99', flight: 'TAXI01 ', lat: 37.46, lon: 126.44, alt_baro: 'ground', gs: 12, track: 90 }
      ];
      const slim = slimReadsbAircraftForRelay(rawAc);
      assert.equal(slim.length, 2, 'slimReadsbAircraftForRelay must strip parked/taxiing ground aircraft');

      const gzPayload = zlib.gzipSync(Buffer.from(JSON.stringify({
        updatedAt: Date.now(),
        source: 'adsbfi',
        adsbAircraft: slim
      }), 'utf8'));

      const pushRes = await invokePost(
        '/api/cron/harvest?pairs=0',
        { authorization: 'Bearer feeder-push-secret', 'content-encoding': 'gzip', 'content-type': 'application/json' },
        gzPayload
      );
      assert.equal(pushRes.status, 200);
      assert.equal(pushRes.json.ok, true);
      assert.equal(pushRes.json.adsbSnapshotIngested, 2);
      assert.equal(pushRes.json.pairsCompleted, 0, 'Push-only pairs=0 must skip redundant serverless hub harvest');
      assert.equal(unexpectedUpstream, 0, 'Push-only pairs=0 must perform 0 upstream API calls from Vercel');
      assert.equal(client.scannedCells.size, GLOBAL_LIVE_HUBS.length, 'Whole-world push must mark all 155 hubs scanned');
      assert.equal(client.hubFlights.get('71fa10')?.flight.aircraftType, 'A359');
      assert.equal(client.hubFlights.get('71fa10')?.flight.registration, 'HL8359');
      assert.equal(client.getStatus().feederRelay.lastIngestedCount, 2);
      assert.equal(client.getStatus().feederRelay.lastSource, 'adsbfi');
    } finally {
      app.close();
    }

    // Part B: createFeederRelay permanently disables 403 feeder endpoint on 1st tick (0 repeat 403 spam) and gzips unlocked snapshot
    let lolCalls = 0;
    let fiCalls = 0;
    const pushedBodies = [];
    const mockFetchA = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes('re-api.adsb.lol')) {
        lolCalls++;
        return { ok: false, status: 403, headers: new Headers(), async text() { return 'feeder only'; } };
      }
      if (s.includes('opendata.adsb.fi/api/v2/snapshot')) {
        fiCalls++;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              aircraft: [
                { hex: 'a10001', flight: 'UAL901 ', t: 'B77W', lat: 37.6, lon: -122.4, alt_baro: 35000, gs: 490, track: 310 }
              ]
            };
          }
        };
      }
      if (s.includes('/api/cron/harvest?pairs=0')) {
        assert.equal(opts.headers['Content-Encoding'], 'gzip');
        assert.equal(opts.headers.Authorization, 'Bearer test-sec');
        pushedBodies.push(JSON.parse(zlib.gunzipSync(opts.body).toString('utf8')));
        return { ok: true, status: 200, async json() { return { ok: true, hubCount: 1 }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    };

    const relayA = createFeederRelay({
      targetBaseUrl: 'https://aeroglobe.example',
      cronSecret: 'test-sec',
      enableOpenSky: false,
      fetchImpl: mockFetchA
    });
    const tick1 = await relayA.runOnce();
    assert.equal(tick1.ok, true);
    assert.equal(tick1.source, 'adsbfi');
    assert.equal(tick1.adsbCount, 1);
    assert.equal(lolCalls, 1);
    assert.equal(fiCalls, 1);
    assert.equal(pushedBodies[0].adsbAircraft.length, 1);

    // Second tick must NOT re-call the 403-disabled re-api.adsb.lol endpoint
    const tick2 = await relayA.runOnce();
    assert.equal(tick2.ok, true);
    assert.equal(lolCalls, 1, 'Disabled 403 feeder endpoint must never be called again in session');
    assert.equal(fiCalls, 2);

    // Part C: When both feeder snapshot endpoints return 403 (no hardware antenna), relay cleanly pushes residential OpenSky states
    const pushedB = [];
    const mockFetchB = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes('re-api.adsb.lol') || s.includes('opendata.adsb.fi/api/v2/snapshot')) {
        return { ok: false, status: 403, headers: new Headers(), async text() { return 'feeder only'; } };
      }
      if (s.includes('opensky-network.org/api/states/all')) {
        const nowSec = Math.floor(Date.now() / 1000);
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              states: [
                ['71be99', 'KAL099  ', 'Republic of Korea', nowSec, nowSec, 127.0, 37.5, 10600, false, 240, 80, 0, null, 10700, '1000', false, 0]
              ]
            };
          }
        };
      }
      if (s.includes('/api/cron/harvest?pairs=0')) {
        pushedB.push(JSON.parse(zlib.gunzipSync(opts.body).toString('utf8')));
        return { ok: true, status: 200, async json() { return { ok: true, openSkyIngested: 1, hubCount: 1 }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    };

    const relayB = createFeederRelay({
      targetBaseUrl: 'https://aeroglobe.example',
      cronSecret: 'test-sec',
      enableOpenSky: true,
      fetchImpl: mockFetchB
    });
    const resB = await relayB.runOnce({ forceOpenSky: true });
    assert.equal(resB.ok, true);
    assert.equal(resB.adsbCount, 0);
    assert.equal(resB.openSkyCount, 1);
    assert.deepEqual(resB.disabledCandidates.sort(), ['adsbfi', 'adsblol']);
    assert.equal(pushedB[0].openskyStates.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('62. Globe3D.render() executes full multi-aircraft dense frame across all icon kinds, selected/hovered/emergency states with zero isEstimated ReferenceError', async () => {
  const fs = await import('node:fs');
  const globeSrc = fs.readFileSync(new URL('../public/globe.js', import.meta.url), 'utf8');
  const appSrc = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.equal(/\bisEstimated\b/.test(globeSrc), false, 'public/globe.js must contain zero undeclared isEstimated references');
  const animMatch = appSrc.match(/function animate\(now\)\s*\{([\s\S]*?)\n\}\n\nasync function init/);
  assert.ok(animMatch, 'Expected animate(now) function in public/app.js');
  const animBody = animMatch[1];
  const rafIdx = animBody.indexOf('requestAnimationFrame(animate)');
  const renderIdx = animBody.indexOf('globe.render(now)');
  assert.ok(rafIdx >= 0 && renderIdx > rafIdx, 'requestAnimationFrame(animate) must be scheduled before globe.render(now)');
  assert.match(animBody, /try\s*\{[\s\S]*globe\.render\(now\)[\s\S]*\}\s*catch\s*\(/, 'animate() must catch render exceptions so loop never dies');

  // Construct minimal Canvas 2D mock to exercise full Globe3D.render() path including dense >700 flights & all icon kinds
  const makeGrad = () => ({ addColorStop() {} });
  const mockCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    scale() {},
    translate() {},
    rotate() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    roundRect() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    createRadialGradient: makeGrad,
    createLinearGradient: makeGrad,
    measureText: (txt) => ({ width: String(txt || '').length * 6 }),
    fillText() {},
    strokeText() {}
  };
  const mockCanvas = {
    width: 390,
    height: 844,
    style: {},
    parentElement: { getBoundingClientRect: () => ({ width: 390, height: 844 }) },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
    getContext: () => mockCtx,
    addEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {}
  };

  const globe = new Globe3D(mockCanvas, {
    initialLat: 37.5,
    initialLon: 127.0,
    initialZoom: 3.5,
    autoRotate: false,
    dayNight: true,
    showTrails: true,
    showAirports: true,
    showPlaces: true
  });
  globe.setAirports(STATIC_AIRPORTS);

  // Build 750 flights covering every aircraft icon kind + selected + hovered + emergency squawk 7700 + takeoff climb
  const sampleTypes = [
    { aircraftType: 'A320', category: 'A3' },
    { aircraftType: 'B77W', category: 'A5' },
    { aircraftType: 'A388', category: 'A5' },
    { aircraftType: 'B744', callsign: 'FDX101', category: 'A5' },
    { aircraftType: 'C172', category: 'A1' },
    { aircraftType: 'EC35', category: 'A7' },
    { aircraftType: 'GLF6', category: 'A2' },
    { aircraftType: 'F16', isMilitary: true },
    { aircraftType: 'C17', isMilitary: true },
    { aircraftType: 'MQ9', category: 'B6' },
    { aircraftType: 'BALL', category: 'B2' }
  ];

  const flights = [];
  for (let i = 0; i < 750; i++) {
    const spec = sampleTypes[i % sampleTypes.length];
    const hex = (0x710000 + i).toString(16);
    flights.push({
      icao24: hex,
      callsign: spec.callsign || `KAL${100 + i}`,
      lat: 33.0 + (i % 45) * 0.22,
      lon: 122.0 + Math.floor(i / 45) * 0.65,
      altitudeFt: i === 2 ? 900 : (18000 + (i % 5) * 5000),
      speedKts: i === 2 ? 145 : 460,
      heading: (i * 23) % 360,
      verticalRateFpm: i === 2 ? 1200 : 0,
      squawk: i === 3 ? '7700' : '1234',
      onGround: false,
      aircraftType: spec.aircraftType,
      category: spec.category || null,
      isMilitary: Boolean(spec.isMilitary)
    });
  }

  globe.setFlights(flights);
  globe.selectedIcao = flights[0].icao24;
  globe.hoveredIcao = flights[1].icao24;

  // Render two frames (including Path2D-absent fallback & dense >700 branch) without throwing
  globe.render(1000);
  globe.render(1016);
  assert.ok(globe.screenFlights.length > 0, 'Expected visible projected flights rendered on mobile viewport');
});

test('63. Free radar & oceanic coverage limitation badge, detail card, contextual oceanic hint, and EN/KO i18n are wired cleanly', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

  // 1) Markup & inline SVG icons inside header#hud-top
  assert.match(html, /id="coverage-info-btn"/);
  assert.match(html, /aria-controls="coverage-limit-card"/);
  assert.match(html, /class="coverage-info-icon"/);
  assert.match(html, /id="coverage-limit-card"/);
  assert.match(html, /id="close-coverage-btn"/);
  assert.match(html, /id="oceanic-limit-hint"/);
  assert.match(html, /id="oceanic-hint-more-btn"/);
  assert.match(html, /id="close-oceanic-hint-btn"/);

  // 2) EN & KO bilingual translations exist, are non-empty, and cover ground horizon, satellite fees, and zero estimation
  const coverageKeys = [
    'coverageBtn',
    'coverageBtnTitle',
    'coverageBtnAria',
    'coverageCardTitle',
    'coverageTagVhf',
    'coveragePointVhf',
    'coverageTagSat',
    'coveragePointSat',
    'coverageTagPure',
    'coveragePointPure',
    'oceanicHintText',
    'oceanicHintMore'
  ];
  for (const key of coverageKeys) {
    assert.ok(typeof I18N_DICTIONARY.en[key] === 'string' && I18N_DICTIONARY.en[key].trim().length > 0, `Missing EN key: ${key}`);
    assert.ok(typeof I18N_DICTIONARY.ko[key] === 'string' && I18N_DICTIONARY.ko[key].trim().length > 0, `Missing KO key: ${key}`);
  }
  assert.match(t('coveragePointVhf', null, 'en'), /250 NM|450 km/i);
  assert.match(t('coveragePointSat', null, 'en'), /ADS-C|HFDL/i);
  assert.match(t('coveragePointPure', null, 'en'), /Zero Position Estimation|dead-reckoning/i);
  assert.match(t('coveragePointVhf', null, 'ko'), /450 km|250 NM/);
  assert.match(t('coveragePointSat', null, 'ko'), /ADS-C|HFDL/);
  assert.match(t('coveragePointPure', null, 'ko'), /위치 추정/);

  // 3) Dark, light, and mobile responsive CSS rules are present
  assert.match(css, /\.coverage-info-btn\s*\{/);
  assert.match(css, /\.coverage-limit-card\s*\{/);
  assert.match(css, /\.oceanic-limit-hint\s*\{/);
  assert.match(css, /body\.light-theme\s+\.coverage-limit-card\s*\{/);
  assert.match(css, /body\.light-theme\s+\.oceanic-limit-hint\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*780px\)[\s\S]*\.coverage-limit-card\s*\{/);

  // 4) Interactive toggle & context-aware oceanic detection are wired in app.js
  assert.match(appJs, /function setCoverageCardOpen\(/);
  assert.match(appJs, /function updateOceanicCoverageHint\(/);
  assert.match(appJs, /function countLiveFlightsNearCamera\(/);
  assert.match(appJs, /presetAtlantic.*presetPacific|presetPacific.*presetAtlantic/);
});

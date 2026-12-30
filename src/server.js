import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { AIRPORTS } from './airports.js';
import { LiveAdsbClient } from './opensky.js';
import { AircraftEnrichmentService } from './enrichment.js';
import { OceanicEstimator } from './oceanic-estimator.js';
import { matchesFlightQuery, encodeFlightCompactRow, decodeFlightCompactRow } from '../public/aviation-meta.js';

export { encodeFlightCompactRow, decodeFlightCompactRow };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.svg']);

function loadDotEnv(envPath) {
  try {
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore optional .env errors
  }
}

loadDotEnv(path.resolve(__dirname, '../.env'));

function clientAcceptsGzip(req) {
  const enc = String(req?.headers?.['accept-encoding'] || '');
  return /\bgzip\b/i.test(enc);
}

async function readRequestJsonBody(req, maxBytes = 5 * 1024 * 1024, maxInflatedBytes = 12 * 1024 * 1024) {
  let rawBuf;
  if (Buffer.isBuffer(req.body)) {
    rawBuf = req.body;
  } else if (typeof req.body === 'string') {
    rawBuf = Buffer.from(req.body, 'utf8');
  } else if (req.body && typeof req.body === 'object') {
    return req.body;
  } else if (typeof req.on === 'function') {
    const chunks = [];
    let total = 0;
    rawBuf = await new Promise((resolve, reject) => {
      req.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          reject(new Error('Request body too large'));
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  } else {
    return null;
  }
  if (!rawBuf || rawBuf.length === 0) return null;
  if (rawBuf.length > maxBytes) throw new Error('Request body too large');
  const enc = String(req.headers?.['content-encoding'] || '').toLowerCase();
  const decodedBuf = enc.includes('gzip')
    ? zlib.gunzipSync(rawBuf, { maxOutputLength: maxInflatedBytes })
    : rawBuf;
  if (decodedBuf.length > maxInflatedBytes) throw new Error('Decoded body too large');
  return JSON.parse(decodedBuf.toString('utf8'));
}

function getClientIp(req) {
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req?.socket?.remoteAddress || 'unknown';
}

/**
 * Lightweight in-memory fixed-window per-IP rate limiter (zero external dependencies).
 */
export function createIpRateLimiter({ windowMs = 60_000, max = 60 } = {}) {
  const buckets = new Map();
  let lastPrune = Date.now();

  return function check(ip, nowMs = Date.now()) {
    if (nowMs - lastPrune > windowMs * 2) {
      for (const [k, v] of buckets.entries()) {
        if (nowMs - v.start >= windowMs) buckets.delete(k);
      }
      lastPrune = nowMs;
    }

    let b = buckets.get(ip);
    if (!b || nowMs - b.start >= windowMs) {
      b = { start: nowMs, count: 1 };
      buckets.set(ip, b);
      return { allowed: true, remaining: Math.max(0, max - 1) };
    }
    b.count++;
    if (b.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (nowMs - b.start)) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    return { allowed: true, remaining: Math.max(0, max - b.count) };
  };
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

export function parseMetarResponse(entry, icaoFallback = '') {
  if (!entry || typeof entry !== 'object') return null;
  const wdir = entry.wdir === 'VRB' ? 'VRB' : (Number.isFinite(Number(entry.wdir)) ? Number(entry.wdir) : null);
  const wspd = Number.isFinite(Number(entry.wspd)) ? Number(entry.wspd) : null;
  const wgst = Number.isFinite(Number(entry.wgst)) ? Number(entry.wgst) : null;
  const tempC = Number.isFinite(Number(entry.temp)) ? Number(entry.temp) : null;
  const dewpC = Number.isFinite(Number(entry.dewp)) ? Number(entry.dewp) : null;
  const altimHpa = Number.isFinite(Number(entry.altim)) ? Math.round(Number(entry.altim)) : null;
  const visib = entry.visib != null ? String(entry.visib) : null;
  const fltCat = entry.fltCat ? String(entry.fltCat).toUpperCase() : null;
  const clouds = Array.isArray(entry.clouds)
    ? entry.clouds.map((c) => `${c.cover || ''}${c.base != null ? ` ${c.base}ft` : ''}`.trim()).filter(Boolean)
    : [];
  return {
    icao: String(entry.icaoId || icaoFallback).toUpperCase(),
    name: entry.name || null,
    obsTime: entry.reportTime || (entry.obsTime ? new Date(entry.obsTime * 1000).toISOString() : null),
    tempC,
    dewpC,
    wdir,
    wspd,
    wgst,
    visib,
    altimHpa,
    fltCat,
    clouds,
    rawOb: entry.rawOb || ''
  };
}

function sendJson(req, res, status, payload, extraHeaders = {}) {
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    ...CORS_HEADERS,
    ...extraHeaders
  };

  if (jsonBuf.length >= 1024 && clientAcceptsGzip(req)) {
    const gz = zlib.gzipSync(jsonBuf, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }

  headers['Content-Length'] = jsonBuf.length;
  res.writeHead(status, headers);
  res.end(jsonBuf);
}

function sendPreEncoded(req, res, status, entry, { compact = false } = {}) {
  const jsonTarget = (compact && entry.compactJsonBuf) ? entry.compactJsonBuf : entry.jsonBuf;
  const gzipTarget = (compact && entry.compactJsonBuf) ? entry.compactGzipBuf : entry.gzipBuf;
  const useGzip = gzipTarget && clientAcceptsGzip(req);
  const body = useGzip ? gzipTarget : jsonTarget;
  const cacheControl = entry.payload?.ok
    ? 'public, max-age=2, s-maxage=4, stale-while-revalidate=60'
    : 'no-store';
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    Vary: 'Accept-Encoding',
    ...CORS_HEADERS,
    'Content-Length': body.length
  };
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(status, headers);
  res.end(body);
}

function filterFlights(flights, searchQuery) {
  if (!searchQuery) return flights;
  const q = searchQuery.trim();
  if (!q) return flights;
  return flights.filter((f) => matchesFlightQuery(f, q));
}

/**
 * Zero-upstream-cost merge of already-cached route & aircraft metadata into live snapshot flights.
 */
export function mergeCachedEnrichment(f, enrichmentService) {
  if (!f || !f.icao24 || !enrichmentService || typeof enrichmentService.peekCached !== 'function') {
    return f;
  }
  const hit = enrichmentService.peekCached(f.icao24, f.callsign);
  if (!hit || !hit.ok) return f;

  const ac = hit.aircraft;
  const fr = hit.flightroute;
  let changed = false;
  const next = { ...f };

  if (ac) {
    if ((!next.aircraftType || next.aircraftType === 'ADS-B') && ac.icaoType) {
      next.aircraftType = ac.icaoType;
      changed = true;
    }
    if ((!next.registration || next.registration.toUpperCase() === String(next.icao24).toUpperCase()) && ac.registration) {
      next.registration = ac.registration;
      changed = true;
    }
  }

  if (fr) {
    if (!next.iataFlight && fr.callsignIata) {
      next.iataFlight = fr.callsignIata;
      changed = true;
    }
    if (!next.airlineName && fr.airline?.name) {
      next.airlineName = fr.airline.name;
      changed = true;
    }
    const origCode = fr.origin?.iata || fr.origin?.icao || null;
    const destCode = fr.destination?.iata || fr.destination?.icao || null;
    if (!next.origin && origCode) {
      next.origin = origCode;
      changed = true;
    }
    if (!next.destination && destCode) {
      next.destination = destCode;
      changed = true;
    }
    if (!next.originCoords && typeof fr.origin?.lat === 'number' && typeof fr.origin?.lon === 'number') {
      next.originCoords = [fr.origin.lat, fr.origin.lon];
      changed = true;
    }
    if (!next.destCoords && typeof fr.destination?.lat === 'number' && typeof fr.destination?.lon === 'number') {
      next.destCoords = [fr.destination.lat, fr.destination.lon];
      changed = true;
    }
  }

  return changed ? next : f;
}

/**
 * Strip null/false, client-derivable duplicate units, and detail-only avionics from /api/flights list payloads.
 * Full fields remain cached in snapshotCache for search and /api/flights/:icao24 detail fallback.
 */
export function compactFlightForList(f) {
  if (!f || typeof f !== 'object') return f;
  const out = {};
  const icao = f.icao24 != null ? String(f.icao24) : null;
  if (icao !== null) out.icao24 = icao;
  if (f.callsign != null) out.callsign = f.callsign;
  if (f.lat != null) out.lat = f.lat;
  if (f.lon != null) out.lon = f.lon;
  if (f.altitudeFt != null) out.altitudeFt = f.altitudeFt;
  if (f.speedKts != null) out.speedKts = f.speedKts;
  if (f.heading != null) out.heading = f.heading;
  if (f.source != null) out.source = f.source;
  if (f.lastContact != null) out.lastContact = f.lastContact;

  if (f.iataFlight) out.iataFlight = f.iataFlight;
  if (f.airlineName) out.airlineName = f.airlineName;
  if (f.aircraftType && f.aircraftType !== 'ADS-B') out.aircraftType = f.aircraftType;
  if (f.registration && (!icao || f.registration.toUpperCase() !== icao.toUpperCase())) {
    out.registration = f.registration;
  }
  if (f.squawk && f.squawk !== '----') out.squawk = f.squawk;
  if (f.verticalRateFpm) out.verticalRateFpm = f.verticalRateFpm;
  if (f.onGround === true) out.onGround = true;
  if (f.category) out.category = f.category;
  if (f.emergency) out.emergency = f.emergency;
  if (f.isMilitary === true) out.isMilitary = true;
  if (f.oceanicContact === true) out.oceanicContact = true;
  if (f.source === 'opensky' && f.originCountry) out.originCountry = f.originCountry;

  if (f.estimated === true) {
    out.estimated = true;
    if (f.estimateBasis) out.estimateBasis = f.estimateBasis;
    if (f.estimatedAgeSec != null) out.estimatedAgeSec = f.estimatedAgeSec;
    if (f.lastLiveLat != null) out.lastLiveLat = f.lastLiveLat;
    if (f.lastLiveLon != null) out.lastLiveLon = f.lastLiveLon;
    if (f.lastLiveAt != null) out.lastLiveAt = f.lastLiveAt;
  }
  if (f.origin) out.origin = f.origin;
  if (f.destination) out.destination = f.destination;
  if (f.originCoords) out.originCoords = f.originCoords;
  if (f.destCoords) out.destCoords = f.destCoords;
  if (f.progress != null) out.progress = f.progress;

  return out;
}

function buildSnapshotEntry(payload) {
  const flights = Array.isArray(payload.flights) ? payload.flights : [];
  const listPayload = {
    ...payload,
    flights: flights.map(compactFlightForList)
  };
  const jsonBuf = Buffer.from(JSON.stringify(listPayload), 'utf8');
  const gzipBuf = jsonBuf.length >= 1024 ? zlib.gzipSync(jsonBuf, { level: 5 }) : null;

  const { flights: _omit, ...meta } = payload;
  const rows = [];
  for (let i = 0; i < flights.length; i++) {
    const row = encodeFlightCompactRow(flights[i]);
    if (row) rows.push(row);
  }
  const compactPayload = {
    ...meta,
    format: 'compact-v1',
    rows
  };
  const compactJsonBuf = Buffer.from(JSON.stringify(compactPayload), 'utf8');
  const compactGzipBuf = compactJsonBuf.length >= 1024 ? zlib.gzipSync(compactJsonBuf, { level: 5 }) : null;

  return {
    at: Date.now(),
    payload: listPayload,
    compactPayload,
    fullPayload: payload,
    jsonBuf,
    gzipBuf,
    compactJsonBuf,
    compactGzipBuf
  };
}

export function createRequestHandler(options = {}) {
  const serverless = Boolean(options.serverless ?? (process.env.VERCEL === '1'));
  const adsbClient = options.adsbClient || new LiveAdsbClient({ serverless });
  const enrichmentService = options.enrichmentService || new AircraftEnrichmentService();
  const oceanicEstimator = options.oceanicEstimator || new OceanicEstimator({ enrichmentService, serverless });
  const trackHistory = new Map();

  // Production-grade caching & per-IP rate limits (configurable for tests)
  const snapshotCacheMs = options.snapshotCacheMs ?? (options.adsbClient ? 0 : 2500);
  const flightsLimiter = createIpRateLimiter({
    windowMs: 60_000,
    max: options.flightsRateLimitPerMin ?? 60
  });
  const enrichLimiter = createIpRateLimiter({
    windowMs: 60_000,
    max: options.enrichRateLimitPerMin ?? 30
  });
  const singleIcaoLimiter = createIpRateLimiter({
    windowMs: 60_000,
    max: options.singleIcaoRateLimitPerMin ?? 40
  });
  const metarLimiter = createIpRateLimiter({
    windowMs: 60_000,
    max: options.metarRateLimitPerMin ?? 40
  });
  const cronSecret = String(options.cronSecret ?? process.env.CRON_SECRET ?? '').trim();
  const cronLimiter = createIpRateLimiter({
    windowMs: 60_000,
    max: options.cronRateLimitPerMin ?? 2
  });
  const cronMinIntervalMs = Number(options.cronMinIntervalMs ?? (options.adsbClient ? 0 : 20_000));
  let lastCronHarvestMs = 0;

  // Pre-serialized + pre-gzipped response cache for /api/flights (eliminates redundant JSON.stringify + gzip under load)
  const snapshotCache = new Map(); // cacheKey -> { at, payload, jsonBuf, gzipBuf }
  const inFlightSnapshots = new Map(); // cacheKey -> Promise
  const staticGzipCache = new Map(); // fullPath -> { mtimeMs, gzBuf }
  const metarCache = new Map(); // icao -> { at, data }
  const metarInFlight = new Map(); // icao -> Promise
  let metarBackoffUntilMs = 0;
  const metarFetcher = options.metarFetcher || null;
  const serverStats = { flightsRequests: 0, snapshotCacheHits: 0, rateLimitedCount: 0 };

  let hydratedOnce = false;
  let hydrationPromise = null;
  let lastWarmPersistMs = 0;
  let lastOceanicPersistMs = 0;

  async function ensureHydrated() {
    if (!serverless || hydratedOnce) return;
    if (!hydrationPromise) {
      hydrationPromise = Promise.allSettled([
        typeof oceanicEstimator.loadPersistedState === 'function' ? oceanicEstimator.loadPersistedState() : null,
        typeof adsbClient.loadWarmStartState === 'function' ? adsbClient.loadWarmStartState() : null
      ]).finally(() => {
        hydratedOnce = true;
        hydrationPromise = null;
      });
    }
    await hydrationPromise;
  }

  async function persistServerlessState(force = false) {
    if (!serverless) return false;
    const now = Date.now();
    const wantWarm = (force || now - lastWarmPersistMs >= 25_000) && typeof adsbClient.saveWarmStartState === 'function';
    const wantOceanic = (force || now - lastOceanicPersistMs >= 60_000) && typeof oceanicEstimator.savePersistedState === 'function';
    if (!wantWarm && !wantOceanic) return false;
    if (wantWarm) lastWarmPersistMs = now;
    if (wantOceanic) lastOceanicPersistMs = now;
    const tasks = [];
    if (wantWarm) tasks.push(adsbClient.saveWarmStartState());
    if (wantOceanic) tasks.push(oceanicEstimator.savePersistedState());
    const results = await Promise.allSettled(tasks);
    return results.some((r) => r.status === 'fulfilled' && Boolean(r.value));
  }

  // Feed background harvester contacts directly into the oceanic anchor tracker
  if (adsbClient && typeof adsbClient === 'object') {
    adsbClient.onFlightsObserved = (flights, nowMs) => oceanicEstimator.observeLiveFlights(flights, nowMs);
  }

  function recordTracks(flights) {
    const now = Math.floor(Date.now() / 1000);
    for (const f of flights) {
      let hist = trackHistory.get(f.icao24);
      if (!hist) {
        hist = [];
        trackHistory.set(f.icao24, hist);
      }
      const last = hist[hist.length - 1];
      if (!last || Math.abs(last.lat - f.lat) > 0.005 || Math.abs(last.lon - f.lon) > 0.005) {
        hist.push({ lat: f.lat, lon: f.lon, altFt: f.altitudeFt, ts: now });
        if (hist.length > 60) hist.shift();
      }
    }
    if (trackHistory.size > 4000) {
      for (const [k, v] of trackHistory.entries()) {
        if (!v.length || now - v[v.length - 1].ts > 900) {
          trackHistory.delete(k);
        }
      }
    }
  }

  async function resolveLiveFlights(params = {}, scheduleBackground = null) {
    await ensureHydrated();
    const provider = params.provider === 'adsbfi' ? 'adsbfi' : 'opensky';
    const lat = Number.isFinite(Number(params.lat)) ? Number(params.lat) : 37.46;
    const lon = Number.isFinite(Number(params.lon)) ? Number(params.lon) : 126.44;
    const distNm = Number.isFinite(Number(params.dist)) ? Number(params.dist) : 250;
    const includeEstimated = Boolean(params.includeEstimated);
    const focus = Boolean(params.focus);

    const result = await adsbClient.fetchLiveFlights({
      provider,
      lat,
      lon,
      distNm,
      focus,
      scheduleBackground
    });
    let combinedFlights = result.flights;
    let estimatedCount = 0;

    if (result.ok) {
      recordTracks(result.flights);
      oceanicEstimator.observeLiveFlights(result.flights);

      if (includeEstimated && provider !== 'adsbfi') {
        const liveSet = new Set(result.flights.map((f) => f.icao24));
        const activeHubs = typeof adsbClient.getCoverageMaskHubs === 'function'
          ? adsbClient.getCoverageMaskHubs()
          : (typeof adsbClient.getActiveCoverageHubs === 'function'
            ? adsbClient.getActiveCoverageHubs()
            : null);
        const estimated = oceanicEstimator.getEstimatedFlights(liveSet, Date.now(), activeHubs, { maxHeadingEstimates: 2500 });
        estimatedCount = estimated.length;
        if (estimatedCount > 0) {
          combinedFlights = [...result.flights, ...estimated];
        }
      }

      if (enrichmentService && typeof enrichmentService.peekCached === 'function' && combinedFlights.length > 0) {
        combinedFlights = combinedFlights.map((f) => mergeCachedEnrichment(f, enrichmentService));
      }

      if (serverless) {
        const persistAfterHarvest = async () => {
          let batchRes = null;
          if (adsbClient.inFlightServerlessBatch) {
            batchRes = await adsbClient.inFlightServerlessBatch.catch(() => null);
          }
          if (batchRes?.leasedByOther) return;
          if (typeof oceanicEstimator.flushLookupsBatch === 'function' &&
            Date.now() - (oceanicEstimator.lastBackgroundLookupMs || 0) >= 12_000) {
            oceanicEstimator.lastBackgroundLookupMs = Date.now();
            await oceanicEstimator.flushLookupsBatch(10).catch(() => {});
          }
          await persistServerlessState(false);
        };
        if (typeof scheduleBackground === 'function') {
          scheduleBackground(persistAfterHarvest);
        } else {
          persistAfterHarvest().catch(() => {});
        }
      }
    }

    return {
      ok: result.ok,
      activeSource: result.source,
      notice: result.notice || null,
      error: result.ok ? null : (result.error || '실시간 ADS-B 데이터를 수신할 수 없습니다'),
      timestamp: Date.now(),
      updatedAt: result.updatedAt || null,
      totalRaw: result.totalRaw ?? result.flights.length,
      scanProgress: result.scanProgress || null,
      liveCount: result.flights.length,
      estimatedCount,
      count: combinedFlights.length,
      totalCount: combinedFlights.length,
      flights: combinedFlights
    };
  }

  async function fetchAirportMetar(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    let icao = code;
    if (code.length === 3) {
      const found = AIRPORTS.find((a) => a.iata === code);
      if (found?.icao) icao = found.icao;
    }
    if (!/^[A-Z0-9]{4}$/.test(icao)) {
      return { ok: false, error: '유효한 공항 ICAO 코드가 아닙니다' };
    }
    const cached = metarCache.get(icao);
    if (cached && Date.now() - cached.at < 10 * 60_000) {
      return { ok: true, cached: true, metar: cached.data };
    }
    if (metarInFlight.has(icao)) {
      return metarInFlight.get(icao);
    }
    if (Date.now() < metarBackoffUntilMs) {
      return { ok: false, icao, rateLimited: true, error: 'METAR 기상 서버 요청 제한 대기 중' };
    }

    const work = (async () => {
      try {
        let parsed = null;
        if (typeof metarFetcher === 'function') {
          parsed = await metarFetcher(icao);
        } else {
          const res = await fetch(
            `https://aviationweather.gov/api/data/metar?ids=${encodeURIComponent(icao)}&format=json`,
            {
              headers: { Accept: 'application/json', 'User-Agent': 'AeroGlobe3D/1.0' },
              signal: AbortSignal.timeout(6000)
            }
          );
          if (res.status === 429 || res.status === 403) {
            metarBackoffUntilMs = Date.now() + 60_000;
            return { ok: false, icao, rateLimited: true, error: 'METAR 기상 서버 요청 제한 대기 중' };
          }
          if (res.ok) {
            const arr = await res.json();
            if (Array.isArray(arr) && arr.length > 0) {
              parsed = parseMetarResponse(arr[0], icao);
            }
          }
        }
        if (!parsed) {
          return { ok: false, icao, error: '현재 METAR 기상 정보를 수신할 수 없습니다' };
        }
        metarCache.set(icao, { at: Date.now(), data: parsed });
        if (metarCache.size > 300) {
          const oldest = metarCache.keys().next().value;
          if (oldest) metarCache.delete(oldest);
        }
        return { ok: true, cached: false, metar: parsed };
      } catch {
        return { ok: false, icao, error: 'METAR 기상 서버 연결 시간 초과' };
      }
    })().finally(() => {
      metarInFlight.delete(icao);
    });

    metarInFlight.set(icao, work);
    return work;
  }

  async function getCachedGlobalSnapshot(params, scheduleBackground = null) {
    const cacheKey = `${params.provider}:${params.includeEstimated ? 1 : 0}`;
    const now = Date.now();
    const parsedLat = Number(params.lat);
    const parsedLon = Number(params.lon);
    const focusBypass = Boolean(
      params.focus &&
      typeof adsbClient.needsViewportFetch === 'function' &&
      Number.isFinite(parsedLat) &&
      Number.isFinite(parsedLon) &&
      adsbClient.needsViewportFetch(parsedLat, parsedLon)
    );

    const hit = snapshotCache.get(cacheKey);
    if (!focusBypass && snapshotCacheMs > 0 && hit && now - hit.at < snapshotCacheMs) {
      serverStats.snapshotCacheHits++;
      if (
        serverless &&
        typeof scheduleBackground === 'function' &&
        typeof adsbClient.harvestServerlessBatch === 'function' &&
        !adsbClient.inFlightServerlessBatch &&
        Date.now() - (adsbClient.lastServerlessHarvestMs || 0) >= 8_000
      ) {
        const latVal = params.focus && Number.isFinite(parsedLat) ? parsedLat : null;
        const lonVal = params.focus && Number.isFinite(parsedLon) ? parsedLon : null;
        const totalHubs = adsbClient.getStatus?.()?.scanProgress?.total || 155;
        const sweepPairs = adsbClient.scannedCells && adsbClient.scannedCells.size < totalHubs ? 8 : 5;
        scheduleBackground(async () => {
          const wantSpecial = Date.now() - (adsbClient.lastSpecialFeedMs || 0) >= 60_000;
          const hRes = await adsbClient.harvestServerlessBatch({
            lat: latVal,
            lon: lonVal,
            pairs: sweepPairs,
            includeSpecial: wantSpecial,
            includeFleetTypes: Boolean(adsbClient.minProviderIntervalMs >= 100)
          });
          if (!hRes?.leasedByOther) {
            if (typeof oceanicEstimator.flushLookupsBatch === 'function' &&
              Date.now() - (oceanicEstimator.lastBackgroundLookupMs || 0) >= 12_000) {
              oceanicEstimator.lastBackgroundLookupMs = Date.now();
              await oceanicEstimator.flushLookupsBatch(10).catch(() => {});
            }
            await persistServerlessState(false);
          }
        });
      }
      return hit;
    }

    if (!focusBypass && inFlightSnapshots.has(cacheKey)) {
      serverStats.snapshotCacheHits++;
      return inFlightSnapshots.get(cacheKey);
    }

    const work = (async () => {
      const payload = await resolveLiveFlights(params, scheduleBackground);
      const entry = buildSnapshotEntry(payload);
      // Only cache healthy snapshots so outage states & recovery stay instantaneous
      if (snapshotCacheMs > 0 && payload.ok) {
        snapshotCache.set(cacheKey, entry);
      }
      return entry;
    })().finally(() => {
      if (!focusBypass) inFlightSnapshots.delete(cacheKey);
    });

    if (!focusBypass) inFlightSnapshots.set(cacheKey, work);
    return work;
  }

  async function getCachedLocalSnapshot(params, scheduleBackground = null) {
    const rawLat = Number(params.lat);
    const rawLon = Number(params.lon);
    const rawDist = Number(params.dist);
    const latQ = Number.isFinite(rawLat) ? Math.round(rawLat / 2) * 2 : 38;
    const lonQ = Number.isFinite(rawLon) ? Math.round(rawLon / 2) * 2 : 126;
    const distQ = Number.isFinite(rawDist) ? Math.max(50, Math.min(250, Math.round(rawDist / 50) * 50)) : 250;
    const cacheKey = `adsbfi:${latQ}:${lonQ}:${distQ}`;
    const now = Date.now();

    const hit = snapshotCache.get(cacheKey);
    if (snapshotCacheMs > 0 && hit && now - hit.at < snapshotCacheMs) {
      serverStats.snapshotCacheHits++;
      return hit;
    }
    if (inFlightSnapshots.has(cacheKey)) {
      serverStats.snapshotCacheHits++;
      return inFlightSnapshots.get(cacheKey);
    }

    const work = (async () => {
      const payload = await resolveLiveFlights(
        { provider: 'adsbfi', lat: latQ, lon: lonQ, dist: distQ, includeEstimated: false, focus: Boolean(params.focus) },
        scheduleBackground
      );
      const entry = buildSnapshotEntry(payload);
      if (snapshotCacheMs > 0 && payload.ok) {
        if (snapshotCache.size >= 40) {
          const oldest = snapshotCache.keys().next().value;
          if (oldest) snapshotCache.delete(oldest);
        }
        snapshotCache.set(cacheKey, entry);
      }
      return entry;
    })().finally(() => {
      inFlightSnapshots.delete(cacheKey);
    });

    inFlightSnapshots.set(cacheKey, work);
    return work;
  }

  const sseClients = new Set();

  async function handler(req, res, ctx = {}) {
    const scheduleBackground = (work) => {
      try {
        const p = Promise.resolve(typeof work === 'function' ? work() : work).catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(p);
        }
        return p;
      } catch {
        return Promise.resolve();
      }
    };

    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = reqUrl.pathname;
      const ip = getClientIp(req);

      if (pathname === '/api/health') {
        await ensureHydrated();
        if (typeof adsbClient.touchActivity === 'function') adsbClient.touchActivity();
        return sendJson(req, res, 200, {
          status: 'ok',
          mode: 'live-only',
          runtime: serverless ? 'vercel-serverless' : 'node-server',
          uptimeSec: Math.round(process.uptime()),
          oceanicAnchors: oceanicEstimator.getStats().trackedAnchors
        });
      }

      if (pathname === '/api/status' || pathname === '/api/debug') {
        await ensureHydrated();
        return sendJson(req, res, 200, {
          mode: 'live-only',
          runtime: serverless ? 'vercel-serverless' : 'node-server',
          nodeVersion: process.version,
          upstream: adsbClient.getStatus(),
          oceanic: oceanicEstimator.getStats(),
          enrichment: typeof enrichmentService.getStats === 'function' ? enrichmentService.getStats() : null,
          server: { ...serverStats, snapshotCacheMs },
          airportsCount: AIRPORTS.length,
          serverTimeUtc: new Date().toISOString()
        });
      }

      if (pathname === '/api/cron/harvest') {
        const authHeader = String(req.headers?.authorization || '');
        const keyParam = String(reqUrl.searchParams.get('key') || '');
        const authMatches = Boolean(cronSecret && (authHeader === `Bearer ${cronSecret}` || keyParam === cronSecret));
        if (req.method === 'POST') {
          if (!cronSecret || !authMatches) {
            return sendJson(req, res, 401, { ok: false, error: 'CRON_SECRET required for POST ingestion' });
          }
        } else if (cronSecret && !authMatches) {
          return sendJson(req, res, 401, { ok: false, error: 'Unauthorized cron request' });
        }
        const rl = cronLimiter(ip);
        if (!rl.allowed) {
          serverStats.rateLimitedCount++;
          return sendJson(
            req,
            res,
            429,
            { ok: false, rateLimited: true, error: 'Cron harvest rate limit exceeded' },
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }
        const nowCron = Date.now();
        if (!cronSecret && cronMinIntervalMs > 0 && lastCronHarvestMs > 0 && nowCron - lastCronHarvestMs < cronMinIntervalMs) {
          const retryAfterSec = Math.max(1, Math.ceil((cronMinIntervalMs - (nowCron - lastCronHarvestMs)) / 1000));
          return sendJson(
            req,
            res,
            429,
            { ok: false, rateLimited: true, error: 'Cron harvest cooldown active' },
            { 'Retry-After': String(retryAfterSec) }
          );
        }
        lastCronHarvestMs = nowCron;

        await ensureHydrated();
        let openSkyIngested = 0;
        if (req.method === 'POST') {
          try {
            const body = await readRequestJsonBody(req);
            if (Array.isArray(body?.openskyStates) && typeof adsbClient.ingestOpenSkyStates === 'function') {
              const ingestRes = adsbClient.ingestOpenSkyStates(body.openskyStates, body.updatedAt || Date.now());
              openSkyIngested = ingestRes?.ingested || 0;
            }
          } catch {
            return sendJson(req, res, 400, { ok: false, error: 'Invalid POST ingestion payload' });
          }
        }

        const pairs = Math.max(1, Math.min(24, Number(reqUrl.searchParams.get('pairs') || 16)));
        const includeFleetTypes = reqUrl.searchParams.get('fleet') !== '0' &&
          (Boolean(adsbClient.minProviderIntervalMs >= 100) || reqUrl.searchParams.get('fleet') === '1');
        let openSkyRefreshed = openSkyIngested > 0;
        let harvestResult = { pairsCompleted: 0, totalHarvested: 0, hubCount: 0, leasedByOther: false };

        const hasOpenSkyAuth = Boolean((adsbClient.clientId && adsbClient.clientSecret) || (adsbClient.username && adsbClient.password));
        const openSkyTask = (!openSkyIngested && hasOpenSkyAuth && Date.now() >= (adsbClient.openSkyBackoffUntilMs || 0) && typeof adsbClient.fetchOpenSky === 'function')
          ? adsbClient.fetchOpenSky().catch(() => null)
          : Promise.resolve(null);
        const hubBatchTask = typeof adsbClient.harvestServerlessBatch === 'function'
          ? adsbClient.harvestServerlessBatch({ pairs, includeSpecial: true, includeFleetTypes, bypassLease: false })
          : Promise.resolve(harvestResult);

        const [osRes, batchRes] = await Promise.all([openSkyTask, hubBatchTask]);
        if (batchRes) {
          harvestResult = batchRes;
        }
        if (osRes?.ok && Array.isArray(osRes.flights) && osRes.flights.length > 0) {
          openSkyRefreshed = true;
          if (typeof adsbClient.ingestOpenSkyStates === 'function') {
            const mergedOs = adsbClient.ingestOpenSkyStates(osRes.flights, osRes.updatedAt || Date.now());
            openSkyIngested += mergedOs?.ingested || 0;
          } else {
            oceanicEstimator.observeLiveFlights(osRes.flights);
          }
          if (!harvestResult.totalHarvested) {
            harvestResult.totalHarvested = osRes.flights.length;
            harvestResult.hubCount = osRes.flights.length;
          }
        }

        let routesResolved = 0;
        if (!harvestResult?.leasedByOther && typeof oceanicEstimator.flushLookupsBatch === 'function') {
          routesResolved = await oceanicEstimator.flushLookupsBatch(16);
        }
        const persisted = (!harvestResult?.leasedByOther || openSkyIngested > 0)
          ? await persistServerlessState(true)
          : false;
        snapshotCache.clear();
        return sendJson(req, res, 200, {
          ok: true,
          runtime: serverless ? 'vercel-serverless' : 'node-server',
          openSkyRefreshed,
          openSkyIngested,
          ...harvestResult,
          routesResolved,
          oceanicAnchors: oceanicEstimator.getStats().trackedAnchors,
          persisted
        });
      }

      if (pathname === '/api/airports') {
        return sendJson(req, res, 200, { count: AIRPORTS.length, airports: AIRPORTS }, {
          'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400'
        });
      }

      if (pathname === '/api/weather/metar') {
        const rl = metarLimiter(ip);
        if (!rl.allowed) {
          serverStats.rateLimitedCount++;
          return sendJson(
            req,
            res,
            429,
            { ok: false, rateLimited: true, error: '기상 조회 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }
        const code = reqUrl.searchParams.get('icao') || reqUrl.searchParams.get('iata') || '';
        const metarResult = await fetchAirportMetar(code);
        return sendJson(req, res, 200, metarResult, {
          'Cache-Control': metarResult.ok ? 'public, max-age=300, s-maxage=600, stale-while-revalidate=600' : 'no-store'
        });
      }

      if (pathname === '/api/flights') {
        serverStats.flightsRequests++;
        const rl = flightsLimiter(ip);
        if (!rl.allowed) {
          serverStats.rateLimitedCount++;
          return sendJson(
            req,
            res,
            429,
            { ok: false, error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.', count: 0, flights: [] },
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }

        const provider = reqUrl.searchParams.get('provider') || 'opensky';
        const lat = reqUrl.searchParams.get('lat');
        const lon = reqUrl.searchParams.get('lon');
        const dist = reqUrl.searchParams.get('dist');
        const q = reqUrl.searchParams.get('q') || '';
        const estParam = reqUrl.searchParams.get('estimated');
        const includeEstimated = estParam === '1' || estParam === 'true';
        const focusParam = reqUrl.searchParams.get('focus');
        const focus = focusParam === '1' || focusParam === 'true';
        const wantCompact = reqUrl.searchParams.get('format') === 'compact';

        // Fast path: pre-serialized + pre-gzipped global/local snapshot shared across all concurrent visitors!
        const entry = provider === 'adsbfi'
          ? await getCachedLocalSnapshot({ lat, lon, dist, focus }, scheduleBackground)
          : await getCachedGlobalSnapshot({ provider, lat, lon, dist, includeEstimated, focus }, scheduleBackground);

        if (!q) {
          return sendPreEncoded(req, res, 200, entry, { compact: wantCompact });
        }

        const sourcePayload = entry.fullPayload || entry.payload;
        const matched = filterFlights(sourcePayload.flights, q);
        if (wantCompact) {
          const { flights: _omit, ...meta } = entry.payload;
          const rows = matched.map(encodeFlightCompactRow).filter(Boolean);
          return sendJson(req, res, 200, {
            ...meta,
            format: 'compact-v1',
            count: rows.length,
            totalCount: sourcePayload.flights.length,
            rows
          }, {
            'Cache-Control': sourcePayload.ok ? 'public, max-age=2, s-maxage=4, stale-while-revalidate=60' : 'no-store'
          });
        }

        const filtered = matched.map(compactFlightForList);
        return sendJson(req, res, 200, {
          ...entry.payload,
          count: filtered.length,
          totalCount: sourcePayload.flights.length,
          flights: filtered
        }, {
          'Cache-Control': sourcePayload.ok ? 'public, max-age=2, s-maxage=4, stale-while-revalidate=60' : 'no-store'
        });
      }

      if (pathname.startsWith('/api/flights/')) {
        const rl = singleIcaoLimiter(ip);
        if (!rl.allowed) {
          serverStats.rateLimitedCount++;
          return sendJson(
            req,
            res,
            429,
            { ok: false, rateLimited: true, error: '개별 항공기 조회 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }

        const icao24 = decodeURIComponent(pathname.slice('/api/flights/'.length)).toLowerCase();
        const provider = reqUrl.searchParams.get('provider') || 'opensky';
        const wantLive = reqUrl.searchParams.get('live') === '1' || reqUrl.searchParams.get('live') === 'true';

        if (wantLive && typeof adsbClient.fetchSingleAircraftLive === 'function') {
          const liveRes = await adsbClient.fetchSingleAircraftLive(icao24);
          if (liveRes?.ok && liveRes.flight) {
            recordTracks([liveRes.flight]);
            oceanicEstimator.observeLiveFlights([liveRes.flight]);
            return sendJson(req, res, 200, {
              ok: true,
              highFreq: true,
              cached: Boolean(liveRes.cached),
              flight: liveRes.flight,
              track: trackHistory.get(icao24) || []
            }, { 'Cache-Control': 'public, max-age=3, s-maxage=5, stale-while-revalidate=10' });
          }
        }

        const snapEntry = await getCachedGlobalSnapshot({ provider, includeEstimated: true }, scheduleBackground);
        const payload = snapEntry.fullPayload || snapEntry.payload;
        const flight = payload.flights.find((f) => f.icao24 === icao24);
        if (!flight) {
          return sendJson(req, res, 404, { error: 'Flight not found', icao24 });
        }
        return sendJson(req, res, 200, {
          ok: true,
          highFreq: false,
          flight,
          track: trackHistory.get(icao24) || []
        }, { 'Cache-Control': 'public, max-age=3, s-maxage=5, stale-while-revalidate=10' });
      }

      if (pathname.startsWith('/api/enrich/')) {
        const rl = enrichLimiter(ip);
        if (!rl.allowed) {
          serverStats.rateLimitedCount++;
          return sendJson(
            req,
            res,
            429,
            { ok: false, rateLimited: true, error: '상세 조회 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }
        const icao24 = decodeURIComponent(pathname.slice('/api/enrich/'.length)).toLowerCase();
        const callsign = reqUrl.searchParams.get('callsign') || '';
        const info = await enrichmentService.lookup(icao24, callsign);
        const cacheHeader = info.ok
          ? 'public, max-age=600, s-maxage=3600, stale-while-revalidate=86400'
          : (info.rateLimited ? 'no-store' : 'public, max-age=60, s-maxage=120');
        return sendJson(req, res, 200, info, { 'Cache-Control': cacheHeader });
      }

      if (pathname === '/api/stream') {
        const rl = flightsLimiter(ip);
        if (!rl.allowed) {
          serverStats.rateLimitedCount++;
          return sendJson(
            req,
            res,
            429,
            { ok: false, error: '스트림 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }
        if (serverless) {
          return sendJson(req, res, 503, { ok: false, error: 'SSE stream disabled on serverless; use /api/flights' });
        }
        if (sseClients.size >= 100) {
          return sendJson(req, res, 503, { ok: false, error: 'Too many active stream clients' });
        }

        const provider = reqUrl.searchParams.get('provider') || 'opensky';
        const lat = reqUrl.searchParams.get('lat');
        const lon = reqUrl.searchParams.get('lon');
        const dist = reqUrl.searchParams.get('dist');
        const estParam = reqUrl.searchParams.get('estimated');
        const includeEstimated = estParam === '1' || estParam === 'true';

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          ...CORS_HEADERS
        });
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        res.write(': connected\n\n');

        const client = { res, provider, lat, lon, dist, includeEstimated };
        sseClients.add(client);

        const pushUpdate = async () => {
          if (res.writableEnded) return;
          try {
            const snapEntry = await getCachedGlobalSnapshot({
              provider: client.provider,
              lat: client.lat,
              lon: client.lon,
              dist: client.dist,
              includeEstimated: client.includeEstimated
            });
            res.write(`event: flights\ndata: ${JSON.stringify(snapEntry.payload)}\n\n`);
          } catch {
            // Ignore transient write errors
          }
        };

        await pushUpdate();
        const timer = setInterval(pushUpdate, 6000);

        req.on('close', () => {
          clearInterval(timer);
          sseClients.delete(client);
        });
        return;
      }

      // Static file server from public/ (with in-memory Gzip cache for JS/CSS/HTML/world-geo.json)
      const relPath = pathname === '/' ? '/index.html' : pathname;
      const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
      const fullPath = path.join(PUBLIC_DIR, safePath);

      if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not Found');
      }

      const ext = path.extname(fullPath).toLowerCase();
      const cacheHeader = ext === '.html'
        ? 'no-cache'
        : (safePath === '/world-geo.json' ? 'public, max-age=86400' : 'public, max-age=300');

      if (COMPRESSIBLE_EXTS.has(ext) && clientAcceptsGzip(req)) {
        const stat = fs.statSync(fullPath);
        let cached = staticGzipCache.get(fullPath);
        if (!cached || cached.mtimeMs !== stat.mtimeMs) {
          const raw = fs.readFileSync(fullPath);
          const gzBuf = zlib.gzipSync(raw, { level: 6 });
          cached = { mtimeMs: stat.mtimeMs, gzBuf };
          staticGzipCache.set(fullPath, cached);
        }
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Encoding': 'gzip',
          'Content-Length': cached.gzBuf.length,
          Vary: 'Accept-Encoding',
          'Cache-Control': cacheHeader
        });
        return res.end(cached.gzBuf);
      }

      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        Vary: 'Accept-Encoding',
        'Cache-Control': cacheHeader
      });
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      sendJson(req, res, 500, { error: 'Internal server error', message: err.message });
    }
  }

  function close() {
    if (typeof adsbClient.stop === 'function') adsbClient.stop();
    if (typeof oceanicEstimator.stop === 'function') oceanicEstimator.stop();
    for (const c of sseClients) {
      if (!c.res.writableEnded) c.res.end();
    }
    sseClients.clear();
  }

  return { handler, close, ensureHydrated, adsbClient, enrichmentService, oceanicEstimator };
}

export function createAppServer(options = {}) {
  const { handler, close } = createRequestHandler(options);
  const server = http.createServer(handler);
  server.on('close', close);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = process.env.HOST || '0.0.0.0';
  const warmStartFile = process.env.LIVE_WARMSTART_FILE || path.resolve(__dirname, '../data/live-warmstart.json');
  const adsbClient = new LiveAdsbClient({ warmStartFile });
  const enrichmentService = new AircraftEnrichmentService();
  const stateFile = process.env.OCEANIC_STATE_FILE || path.resolve(__dirname, '../data/oceanic-anchors.json');
  const oceanicEstimator = new OceanicEstimator({ enrichmentService, stateFile });
  const server = createAppServer({ adsbClient, enrichmentService, oceanicEstimator, snapshotCacheMs: 3000 });

  server.listen(PORT, HOST, () => {
    console.log(`[AeroGlobe3D] Public-ready Live ADS-B server listening on http://${HOST}:${PORT}`);
    // Restore persisted oceanic anchors + recent live warm-start snapshot immediately
    oceanicEstimator.startPersistence();
    adsbClient.startWarmup();
  });

  const gracefulShutdown = async () => {
    try {
      await Promise.allSettled([
        oceanicEstimator.savePersistedState(),
        adsbClient.saveWarmStartState()
      ]);
    } catch {
      // Ignore
    }
    server.close(() => process.exit(0));
  };
  process.once('SIGTERM', gracefulShutdown);
  process.once('SIGINT', gracefulShutdown);
}

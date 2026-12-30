// Flightradar24-style Real-Anchor Oceanic & Blind-Spot Flight Estimator (100% Free).
// Never invents fake flights: ONLY projects genuinely received live ADS-B cruise aircraft
// along their real adsbdb/hexdb Great Circle route (or short conservative track) after
// they fly beyond coastal/terrestrial ADS-B receiver coverage.
// Supports zero-dependency persistence to local JSON file and optional free Upstash Redis REST.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { WORLD_POLYGONS } from '../public/world-data.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371.0088;

const LONG_HAUL_TYPES = new Set([
  'A388', 'A380', 'B744', 'B748', 'B772', 'B773', 'B77W', 'B77L', 'B778', 'B779',
  'B788', 'B789', 'B78X', 'A359', 'A35K', 'A332', 'A333', 'A338', 'A339',
  'A342', 'A343', 'A345', 'A346', 'B762', 'B763', 'B764', 'MD11', 'DC10',
  'A321', 'A21N', 'A20N', 'B752', 'B753', 'B738', 'B739', 'B38M', 'B39M',
  'GLEX', 'GL7T', 'GL5T', 'G650', 'GA6C', 'FA7X', 'FA8X', 'F2TH', 'CL60', 'C17', 'IL76'
]);

// Coastal & island oceanic gateway cells whose land/island ADS-B footprint over open water is ~150km (~80NM)
// rather than full 370km continental interior overlap, eliminating the 25-min coastal exit blind zone.
export const OCEANIC_GATEWAY_HUB_IDS = new Set([
  'PAC-HI', 'ATL-IS', 'PAC-GU', 'ATL-AZ', 'IO-MV',
  'PAC-CA-W', 'ATL-NL', 'PAC-JP-E', 'ATL-BM', 'PAC-AK-W',
  'ATL-GL', 'IO-MU', 'ATL-CV', 'PAC-FJ', 'PAC-PF', 'ES-S'
]);

const LAND_POLYGON_INDEX = WORLD_POLYGONS
  .map((ring) => {
    let minLat = 90;
    let maxLat = -90;
    let minLon = 180;
    let maxLon = -180;
    for (let i = 0; i < ring.length; i++) {
      const lat = ring[i][0];
      const lon = ring[i][1];
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    return { ring, minLat, maxLat, minLon, maxLon };
  })
  .filter((item) => (item.maxLon - item.minLon) <= 300); // Exclude antimeridian-wrapping Antarctic ring

/**
 * Fast AABB + ray-casting land/ocean check (<0.2us) using simplified Natural Earth continents & major islands.
 * Returns true when (lat, lon) lies over open sea/ocean rather than continental landmass.
 */
export function isOverOpenOcean(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat <= -65) return false; // Antarctic continent
  let normLon = lon;
  if (normLon > 180) normLon = ((((normLon + 180) % 360) + 360) % 360) - 180;
  if (normLon < -180) normLon = ((((normLon + 180) % 360) + 360) % 360) - 180;

  for (let p = 0; p < LAND_POLYGON_INDEX.length; p++) {
    const poly = LAND_POLYGON_INDEX[p];
    if (lat < poly.minLat || lat > poly.maxLat || normLon < poly.minLon || normLon > poly.maxLon) {
      continue;
    }
    const ring = poly.ring;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const yi = ring[i][0];
      const xi = ring[i][1];
      const yj = ring[j][0];
      const xj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) &&
        (normLon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    if (inside) return false;
  }
  return true;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function initialBearingDeg(lat1, lon1, lat2, lon2) {
  const phi1 = lat1 * DEG2RAD;
  const phi2 = lat2 * DEG2RAD;
  const dLam = (lon2 - lon1) * DEG2RAD;
  const y = Math.sin(dLam) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
  return ((Math.atan2(y, x) * RAD2DEG) + 360) % 360;
}

export function angularDiffDeg(a, b) {
  const diff = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return diff;
}

/**
 * Advance a point (lat1, lon1) by distKm along the Great Circle directly toward (lat2, lon2).
 * Returns new coordinates, true forward heading along the Great Circle, remaining distance, and arrival flag.
 */
export function advanceAlongGreatCircle(lat1, lon1, lat2, lon2, distKm) {
  const totalKm = haversineKm(lat1, lon1, lat2, lon2);
  if (totalKm < 1 || distKm >= totalKm - 15) {
    return {
      lat: Number(lat2.toFixed(4)),
      lon: Number(lon2.toFixed(4)),
      heading: Number(initialBearingDeg(lat1, lon1, lat2, lon2).toFixed(1)),
      remainingKm: 0,
      arrived: true
    };
  }

  const frac = Math.max(0, Math.min(1, distKm / totalKm));
  const delta = totalKm / EARTH_RADIUS_KM;
  const sinD = Math.sin(delta);
  if (sinD < 1e-6) {
    return {
      lat: Number((lat1 + (lat2 - lat1) * frac).toFixed(4)),
      lon: Number((lon1 + (lon2 - lon1) * frac).toFixed(4)),
      heading: Number(initialBearingDeg(lat1, lon1, lat2, lon2).toFixed(1)),
      remainingKm: Math.max(0, totalKm - distKm),
      arrived: false
    };
  }

  const phi1 = lat1 * DEG2RAD;
  const lam1 = lon1 * DEG2RAD;
  const phi2 = lat2 * DEG2RAD;
  const lam2 = lon2 * DEG2RAD;

  const A = Math.sin((1 - frac) * delta) / sinD;
  const B = Math.sin(frac * delta) / sinD;

  const x = A * Math.cos(phi1) * Math.cos(lam1) + B * Math.cos(phi2) * Math.cos(lam2);
  const y = A * Math.cos(phi1) * Math.sin(lam1) + B * Math.cos(phi2) * Math.sin(lam2);
  const z = A * Math.sin(phi1) + B * Math.sin(phi2);

  const nextLat = Math.atan2(z, Math.hypot(x, y)) * RAD2DEG;
  const nextLon = Math.atan2(y, x) * RAD2DEG;
  const nextHeading = initialBearingDeg(nextLat, nextLon, lat2, lon2);

  return {
    lat: Number(nextLat.toFixed(4)),
    lon: Number(nextLon.toFixed(4)),
    heading: Number(nextHeading.toFixed(1)),
    remainingKm: Math.max(0, totalKm - distKm),
    arrived: false
  };
}

/**
 * Advance a point (lat, lon) by distKm along a Great Circle starting with initial headingDeg.
 */
export function advanceByHeading(lat, lon, headingDeg, distKm) {
  const delta = distKm / EARTH_RADIUS_KM;
  const theta = headingDeg * DEG2RAD;
  const phi1 = lat * DEG2RAD;
  const lam1 = lon * DEG2RAD;

  const sinPhi2 = Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const lam2 = lam1 + Math.atan2(
    Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
    Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2)
  );

  const nextLat = phi2 * RAD2DEG;
  const nextLon = ((((lam2 * RAD2DEG) + 540) % 360) - 180);
  const backBearing = initialBearingDeg(nextLat, nextLon, lat, lon);
  const nextHeading = (backBearing + 180) % 360;

  return {
    lat: Number(nextLat.toFixed(4)),
    lon: Number(nextLon.toFixed(4)),
    heading: Number(nextHeading.toFixed(1))
  };
}

const MAX_ROUTE_ESTIMATE_MS = 10 * 60 * 60 * 1000; // Up to 10 hours for ultra-long-haul transpacific routes
const MAX_OCEANIC_HEADING_ESTIMATE_MS = 8 * 60 * 60 * 1000; // Up to 8h for verified open-ocean cruise when route DB lacks entry
const MAX_HEADING_ESTIMATE_MS = 50 * 60 * 1000; // Conservative 50 min cap over landmass when route is unknown
const MIN_SILENCE_FOR_ESTIMATE_MS = 35 * 1000; // Wait 35s after leaving live set before estimating
const MAX_STORED_ANCHORS = 16000;
const MAX_PERSISTED_ANCHORS = 10000;
const TERRESTRIAL_COVERAGE_RADIUS_KM = 370; // ~200 NM mainland ADS-B receiver radius
const OCEANIC_GATEWAY_MASK_RADIUS_KM = 150; // ~80 NM island/coastal oceanic gateway receiver radius
const UPSTASH_KEY = 'aeroglobe:oceanic_anchors:v1';

export function isInsideCoverage(lat, lon, hubs, radiusKm) {
  if (!Array.isArray(hubs) || hubs.length === 0) return false;
  const explicitRadius = Number.isFinite(radiusKm) ? radiusKm : null;
  const maxMarginDeg = (explicitRadius || TERRESTRIAL_COVERAGE_RADIUS_KM) / 111.0;
  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    if (h.oceanicCorridor) continue; // Mid-ocean satellite corridor cells never suppress oceanic estimates
    if (Math.abs(lat - h.lat) > maxMarginDeg) continue;
    const effRadius = explicitRadius !== null
      ? explicitRadius
      : (typeof h.radiusKm === 'number' && h.radiusKm > 0
        ? h.radiusKm
        : (OCEANIC_GATEWAY_HUB_IDS.has(h.id) ? OCEANIC_GATEWAY_MASK_RADIUS_KM : TERRESTRIAL_COVERAGE_RADIUS_KM));
    if (haversineKm(lat, lon, h.lat, h.lon) <= effRadius) return true;
  }
  return false;
}

export class OceanicEstimator {
  constructor(options = {}) {
    this.serverless = Boolean(options.serverless ?? (process.env.VERCEL === '1'));
    this.enrichmentService = options.enrichmentService || null;
    this.stateFile = this.serverless
      ? (options.stateFile ?? null)
      : (options.stateFile ?? process.env.OCEANIC_STATE_FILE ?? null);
    this.upstashUrl = options.upstashUrl ?? process.env.UPSTASH_REDIS_REST_URL ?? '';
    this.upstashToken = options.upstashToken ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? '';
    this.persistIntervalMs = Number(options.persistIntervalMs || 60_000);

    this.anchors = new Map(); // icao24 -> { flight, observedAtMs, routeState, route, routeCheckedAt }
    this.lookupQueue = [];
    this.lookupQueuedSet = new Set();
    this.lookupTimer = null;
    this.lookupBusy = false;
    this.persistTimer = null;
    this.lastPersistAt = null;
    this.lastBackgroundLookupMs = 0;
    this.restoredCount = 0;
  }

  _anchorEnteredOceanWindow(f) {
    if (!f) return false;
    if (f.oceanicContact || isOverOpenOcean(f.lat, f.lon)) return true;
    const coastalExit = advanceByHeading(f.lat, f.lon, f.heading || 0, 420);
    return isOverOpenOcean(coastalExit.lat, coastalExit.lon);
  }

  _isOpenOceanCruiseAnchor(f, ageMs = 0) {
    if (!f || (f.altitudeFt || 0) < 25000 || (f.speedKts || 0) < 300) {
      return Boolean(f?.oceanicContact);
    }
    if (f.oceanicContact) return true;
    if (!this._anchorEnteredOceanWindow(f)) return false;
    const speedKmh = f.speedKmh || Math.round((f.speedKts || 450) * 1.852);
    const distKm = ageMs > 0 ? (speedKmh * (ageMs / 1000)) / 3600 : 0;
    const pos = distKm > 20 ? advanceByHeading(f.lat, f.lon, f.heading || 0, distKm) : f;
    return isOverOpenOcean(pos.lat, pos.lon);
  }

  /**
   * Export active anchors for free local disk or Upstash Redis persistence.
   * Prioritizes resolved-route, open-ocean, & long-haul anchors so transoceanic flights are never evicted.
   */
  exportState(nowMs = Date.now()) {
    const entries = [];
    for (const [icao24, entry] of this.anchors.entries()) {
      const ageMs = nowMs - entry.observedAtMs;
      if (ageMs > MAX_ROUTE_ESTIMATE_MS) continue;
      if (entry.routeState !== 'resolved') {
        const maxUnroutedMs = this._isOpenOceanCruiseAnchor(entry.flight, ageMs)
          ? MAX_OCEANIC_HEADING_ESTIMATE_MS
          : MAX_HEADING_ESTIMATE_MS;
        if (ageMs > maxUnroutedMs) continue;
      }
      entries.push({
        icao24,
        flight: entry.flight,
        observedAtMs: entry.observedAtMs,
        routeState: entry.routeState === 'pending' ? 'idle' : entry.routeState,
        route: entry.route || null,
        routeCheckedAt: entry.routeCheckedAt || 0
      });
    }
    if (entries.length > MAX_PERSISTED_ANCHORS) {
      entries.sort((a, b) => {
        const aScore = (a.routeState === 'resolved' ? 4 : 0) +
          (a.flight?.oceanicContact || isOverOpenOcean(a.flight?.lat, a.flight?.lon) ? 3 : 0) +
          (LONG_HAUL_TYPES.has(String(a.flight?.aircraftType || '').toUpperCase()) ? 2 : 0);
        const bScore = (b.routeState === 'resolved' ? 4 : 0) +
          (b.flight?.oceanicContact || isOverOpenOcean(b.flight?.lat, b.flight?.lon) ? 3 : 0) +
          (LONG_HAUL_TYPES.has(String(b.flight?.aircraftType || '').toUpperCase()) ? 2 : 0);
        if (bScore !== aScore) return bScore - aScore;
        return b.observedAtMs - a.observedAtMs;
      });
      entries.length = MAX_PERSISTED_ANCHORS;
    }
    return { version: 1, savedAt: nowMs, entries };
  }

  /**
   * Restore previously persisted anchors after server restart or serverless wake-up.
   */
  importState(data, nowMs = Date.now()) {
    if (!data || !Array.isArray(data.entries)) return 0;
    let restored = 0;
    for (const item of data.entries) {
      if (!item?.icao24 || !item?.flight || typeof item.observedAtMs !== 'number') continue;
      const ageMs = nowMs - item.observedAtMs;
      if (ageMs < 0 || ageMs > MAX_ROUTE_ESTIMATE_MS) continue;
      if (item.routeState !== 'resolved') {
        const maxUnroutedMs = this._isOpenOceanCruiseAnchor(item.flight, ageMs)
          ? MAX_OCEANIC_HEADING_ESTIMATE_MS
          : MAX_HEADING_ESTIMATE_MS;
        if (ageMs > maxUnroutedMs) continue;
      }
      if (this.anchors.has(item.icao24)) continue;
      this.anchors.set(item.icao24, {
        flight: item.flight,
        observedAtMs: item.observedAtMs,
        routeState: item.routeState === 'resolved' && item.route ? 'resolved' : 'idle',
        route: item.route || null,
        routeCheckedAt: item.routeCheckedAt || 0
      });
      restored++;
      if (this.anchors.size >= MAX_STORED_ANCHORS) break;
    }
    this.restoredCount = restored;
    return restored;
  }

  async loadPersistedState() {
    // 1) Try free Upstash Redis REST if configured (survives ephemeral disk resets!)
    if (this.upstashUrl && this.upstashToken) {
      try {
        const res = await fetch(`${this.upstashUrl.replace(/\/$/, '')}/get/${encodeURIComponent(UPSTASH_KEY)}`, {
          headers: { Authorization: `Bearer ${this.upstashToken}` },
          signal: AbortSignal.timeout(5000)
        });
        if (res.ok) {
          const json = await res.json();
          if (typeof json?.result === 'string' && json.result.length > 2) {
            const rawJson = json.result.startsWith('gz:')
              ? zlib.gunzipSync(Buffer.from(json.result.slice(3), 'base64')).toString('utf8')
              : json.result;
            const parsed = JSON.parse(rawJson);
            const n = this.importState(parsed);
            if (n > 0) return n;
          }
        }
      } catch {
        // Fallback to local state file
      }
    }

    // 2) Try local JSON file (zero-cost disk persistence across process restarts)
    if (this.stateFile) {
      try {
        if (fs.existsSync(this.stateFile)) {
          const raw = fs.readFileSync(this.stateFile, 'utf8');
          const parsed = JSON.parse(raw);
          return this.importState(parsed);
        }
      } catch {
        // Ignore corrupt/missing file
      }
    }
    return 0;
  }

  async savePersistedState() {
    const payload = this.exportState();
    if (payload.entries.length === 0) return false;
    let saved = false;

    if (this.stateFile) {
      try {
        const serializedFile = JSON.stringify(payload);
        const dir = path.dirname(this.stateFile);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${this.stateFile}.tmp`;
        fs.writeFileSync(tmp, serializedFile, 'utf8');
        fs.renameSync(tmp, this.stateFile);
        saved = true;
      } catch {
        // Non-fatal
      }
    }

    if (this.upstashUrl && this.upstashToken) {
      try {
        const compactEntries = payload.entries.map((item) => {
          const cf = {};
          for (const [k, v] of Object.entries(item.flight || {})) {
            if (v !== null && v !== undefined && v !== false) cf[k] = v;
          }
          return { ...item, flight: cf };
        });
        const encodeGz = (list) => `gz:${zlib.gzipSync(Buffer.from(JSON.stringify({ ...payload, entries: list }), 'utf8'), { level: 6 }).toString('base64')}`;
        let redisValue = encodeGz(compactEntries);
        if (redisValue.length > 880_000) {
          const target = Math.max(400, Math.floor((compactEntries.length * 800_000) / redisValue.length));
          redisValue = encodeGz(compactEntries.slice(0, target));
        }
        const res = await fetch(this.upstashUrl.replace(/\/$/, ''), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.upstashToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(['SET', UPSTASH_KEY, redisValue, 'EX', 36000]),
          signal: AbortSignal.timeout(5000)
        });
        if (res.ok) saved = true;
      } catch {
        // Non-fatal
      }
    }

    if (saved) this.lastPersistAt = new Date().toISOString();
    return saved;
  }

  startPersistence() {
    if (!this.stateFile && !(this.upstashUrl && this.upstashToken)) return;
    this.loadPersistedState().catch(() => {});
    if (this.serverless || this.persistTimer) return;
    this.persistTimer = setInterval(() => {
      this.savePersistedState().catch(() => {});
    }, this.persistIntervalMs);
    if (typeof this.persistTimer.unref === 'function') {
      this.persistTimer.unref();
    }
  }

  _evictLowestPriorityAnchor() {
    let victimKey = null;
    let victimRank = Infinity;
    let victimTime = Infinity;
    let checked = 0;
    for (const [k, entry] of this.anchors.entries()) {
      const isResolved = entry.routeState === 'resolved' ? 3 : 0;
      const isOcean = (entry.flight?.oceanicContact || isOverOpenOcean(entry.flight?.lat, entry.flight?.lon)) ? 2 : 0;
      const isLongHaul = LONG_HAUL_TYPES.has(String(entry.flight?.aircraftType || '').toUpperCase()) ? 1 : 0;
      const rank = isResolved + isOcean + isLongHaul;
      if (rank < victimRank || (rank === victimRank && entry.observedAtMs < victimTime)) {
        victimKey = k;
        victimRank = rank;
        victimTime = entry.observedAtMs;
        if (rank === 0) break;
      }
      if (++checked >= 500) break;
    }
    if (victimKey) this.anchors.delete(victimKey);
  }

  _tryResolveFromMemoryCache(entry, icao24, callsign) {
    if (!this.enrichmentService || typeof this.enrichmentService.peekCached !== 'function') return false;
    const hit = this.enrichmentService.peekCached(icao24, callsign);
    if (!hit) return false;
    const fr = hit.flightroute;
    if (fr?.origin && fr?.destination &&
      typeof fr.origin.lat === 'number' && typeof fr.destination.lat === 'number') {
      entry.route = fr;
      entry.routeState = 'resolved';
      entry.routeCheckedAt = Date.now();
      return true;
    }
    if (hit.ok === true) {
      entry.routeState = 'none';
      entry.routeCheckedAt = Date.now();
      return true;
    }
    return false;
  }

  /**
   * Record currently received live airborne flights as real last-seen anchors.
   * Proactively pre-warms routes for ALL aircraft flying over or heading toward open ocean
   * (including OpenSky 'ADS-B' aircraft, narrowbodies, cargo, and bizjets) so coastal exits are seamless!
   */
  observeLiveFlights(flights, nowMs = Date.now()) {
    if (!Array.isArray(flights)) return;
    for (let i = 0; i < flights.length; i++) {
      const f = flights[i];
      if (!f || !f.icao24 || f.onGround || f.estimated) continue;
      const altFt = f.altitudeFt || 0;
      const spdKts = f.speedKts || 0;
      if (!f.oceanicContact && (altFt < 15000 || spdKts < 210)) continue;

      // For satellite ADS-C / HFDL contacts whose actual position ping was several minutes ago,
      // anchor at their genuine position timestamp when within a 25-minute window.
      let observedAtMs = nowMs;
      if (f.oceanicContact && typeof f.seenPosSec === 'number' && f.seenPosSec > 10 && f.seenPosSec <= 1500) {
        observedAtMs = nowMs - f.seenPosSec * 1000;
      }

      let entry = this.anchors.get(f.icao24);
      if (entry) {
        if (observedAtMs + 5000 < entry.observedAtMs) continue;
        const callChanged = entry.flight.callsign !== f.callsign;
        entry.flight = f;
        entry.observedAtMs = observedAtMs;
        if (callChanged) {
          entry.routeState = 'idle';
          entry.route = null;
        }
      } else {
        if (this.anchors.size >= MAX_STORED_ANCHORS) {
          this._evictLowestPriorityAnchor();
        }
        entry = {
          flight: f,
          observedAtMs,
          routeState: 'idle', // 'idle' | 'pending' | 'resolved' | 'none'
          route: null,
          routeCheckedAt: 0
        };
        this.anchors.set(f.icao24, entry);
      }

      if (entry.routeState === 'idle') {
        if (this._tryResolveFromMemoryCache(entry, f.icao24, f.callsign)) {
          continue;
        }

        // Priority 1: Already over ocean/sea or received via oceanic/satellite gateway
        const currentlyOverOcean = Boolean(f.oceanicContact) || isOverOpenOcean(f.lat, f.lon);
        if (currentlyOverOcean && this.lookupQueue.length < 420) {
          this._enqueueRouteLookup(f.icao24, f.callsign, true);
          continue;
        }

        // Priority 2: Coastal-exit trajectory — any airliner/jet (including OpenSky 'ADS-B' & narrowbodies)
        // whose 300km (~22 min) forward vector points over open ocean
        if (altFt >= 18000 && spdKts >= 250 && this.lookupQueue.length < 340) {
          const ahead = advanceByHeading(f.lat, f.lon, f.heading || 0, 300);
          if (isOverOpenOcean(ahead.lat, ahead.lon)) {
            this._enqueueRouteLookup(f.icao24, f.callsign, false);
            continue;
          }
        }

        // Priority 3: High-altitude commercial jets anywhere (covers inland deserts, Siberia, Amazon, Tibet blind spots)
        if (this.lookupQueue.length < 200 &&
          altFt >= 27000 &&
          spdKts >= 350) {
          this._enqueueRouteLookup(f.icao24, f.callsign, false);
        }
      }
    }
  }

  _enqueueRouteLookup(icao24, callsign, highPriority = true) {
    if (!this.enrichmentService) return;
    const cleanCall = String(callsign || '').trim().toUpperCase();
    if (!cleanCall || cleanCall === icao24.toUpperCase() || !/^[A-Z]{2,3}\d/.test(cleanCall)) {
      const entry = this.anchors.get(icao24);
      if (entry) entry.routeState = 'none';
      return;
    }
    const entry = this.anchors.get(icao24);
    if (!entry || entry.routeState !== 'idle') return;
    if (this._tryResolveFromMemoryCache(entry, icao24, cleanCall)) return;

    if (this.lookupQueuedSet.has(icao24)) return;
    if (this.lookupQueue.length >= 500) return;

    entry.routeState = 'pending';
    this.lookupQueuedSet.add(icao24);
    if (highPriority) {
      this.lookupQueue.unshift({ icao24, callsign: cleanCall });
    } else {
      this.lookupQueue.push({ icao24, callsign: cleanCall });
    }
    this._ensureLookupWorker();
  }

  async _lookupQueueItem(item) {
    if (!item || !this.enrichmentService) return false;
    const entry = this.anchors.get(item.icao24);
    if (entry && this._tryResolveFromMemoryCache(entry, item.icao24, item.callsign)) {
      return true;
    }
    try {
      const res = await this.enrichmentService.lookup(item.icao24, item.callsign);
      const target = this.anchors.get(item.icao24);
      if (target) {
        const fr = res?.flightroute;
        if (fr?.origin && fr?.destination &&
          typeof fr.origin.lat === 'number' && typeof fr.destination.lat === 'number') {
          target.route = fr;
          target.routeState = 'resolved';
        } else {
          target.routeState = 'none';
        }
        target.routeCheckedAt = Date.now();
      }
      return true;
    } catch {
      const target = this.anchors.get(item.icao24);
      if (target) target.routeState = 'none';
      return false;
    }
  }

  async _processOneLookup() {
    if (!this.enrichmentService || this.lookupQueue.length === 0 || this.lookupBusy) return false;
    this.lookupBusy = true;
    const item = this.lookupQueue.shift();
    this.lookupQueuedSet.delete(item.icao24);
    try {
      return await this._lookupQueueItem(item);
    } finally {
      this.lookupBusy = false;
    }
  }

  /**
   * Resolve up to `limit` queued oceanic/blind-spot routes synchronously within a serverless invocation.
   * Uses bounded concurrency of 4 and leverages shared Upstash Redis 4h route cache.
   */
  async flushLookupsBatch(limit = 10) {
    if (!this.enrichmentService || this.lookupQueue.length === 0) return 0;
    const maxItems = Math.max(0, Math.min(32, Number(limit) || 0));
    if (maxItems === 0) return 0;

    let processed = 0;
    while (processed < maxItems && this.lookupQueue.length > 0) {
      const batchSize = Math.min(4, maxItems - processed, this.lookupQueue.length);
      const batch = [];
      for (let i = 0; i < batchSize; i++) {
        const item = this.lookupQueue.shift();
        if (item) {
          this.lookupQueuedSet.delete(item.icao24);
          batch.push(item);
        }
      }
      if (batch.length === 0) break;
      const results = await Promise.all(batch.map((item) => this._lookupQueueItem(item)));
      const succeeded = results.filter(Boolean).length;
      processed += succeeded;
      if (succeeded === 0) break;
    }
    return processed;
  }

  _ensureLookupWorker() {
    if (this.serverless || this.lookupTimer || !this.enrichmentService) return;
    // Polite 750ms interval (~1.3 req/s max, with memory/Redis cache hits costing 0 upstream calls)
    this.lookupTimer = setInterval(async () => {
      if (this.lookupQueue.length === 0) {
        clearInterval(this.lookupTimer);
        this.lookupTimer = null;
        return;
      }
      await this._processOneLookup();
    }, 750);
    if (typeof this.lookupTimer.unref === 'function') {
      this.lookupTimer.unref();
    }
  }

  /**
   * Compute currently active Estimated positions for real aircraft that have flown out of live ADS-B range.
   * Suppresses inland false positives inside active terrestrial receivers while tracking ALL open-ocean aircraft
   * (both route-resolved and unrouted cargo/charter/transoceanic tracks across international waters).
   */
  getEstimatedFlights(liveIcaoSet, nowMs = Date.now(), activeCoverageHubs = null, options = {}) {
    const routeEstimated = [];
    const headingEstimated = [];
    const maxHeadingEstimates = Number.isFinite(options?.maxHeadingEstimates)
      ? Math.max(0, options.maxHeadingEstimates)
      : 800;
    const hasCoverageMask = Array.isArray(activeCoverageHubs) && activeCoverageHubs.length > 0;

    for (const [icao24, entry] of this.anchors.entries()) {
      if (liveIcaoSet && liveIcaoSet.has(icao24)) {
        continue; // Live ADS-B signal is active — never emit duplicate estimate
      }

      const elapsedMs = nowMs - entry.observedAtMs;
      if (elapsedMs < MIN_SILENCE_FOR_ESTIMATE_MS) continue;

      const f = entry.flight;
      const elapsedSec = elapsedMs / 1000;
      const speedKmh = f.speedKmh || Math.round((f.speedKts || 450) * 1.852);
      const distKm = (speedKmh * elapsedSec) / 3600;

      if (entry.routeState === 'resolved' && entry.route) {
        if (elapsedMs > MAX_ROUTE_ESTIMATE_MS) {
          this.anchors.delete(icao24);
          continue;
        }
        const orig = entry.route.origin;
        const dest = entry.route.destination;
        const bearingToDest = initialBearingDeg(f.lat, f.lon, dest.lat, dest.lon);
        const headingMismatch = angularDiffDeg(f.heading || 0, bearingToDest);
        const initialRemainKm = haversineKm(f.lat, f.lon, dest.lat, dest.lon);

        // Verify the plane was actually flying toward this destination (guards against return-leg callsigns)
        if (initialRemainKm > 35 && headingMismatch <= 85) {
          const step = advanceAlongGreatCircle(f.lat, f.lon, dest.lat, dest.lon, distKm);
          if (step.arrived) {
            this.anchors.delete(icao24);
            continue;
          }

          if (hasCoverageMask && isInsideCoverage(step.lat, step.lon, activeCoverageHubs)) {
            continue;
          }

          const totalRouteKm = Math.max(1, haversineKm(orig.lat, orig.lon, dest.lat, dest.lon));
          const flownKm = haversineKm(orig.lat, orig.lon, step.lat, step.lon);
          const progress = Math.max(0.02, Math.min(0.98, flownKm / (flownKm + step.remainingKm || totalRouteKm)));

          routeEstimated.push({
            ...f,
            lat: step.lat,
            lon: step.lon,
            heading: step.heading,
            verticalRateMs: 0,
            verticalRateFpm: 0,
            estimated: true,
            estimateBasis: 'route',
            estimatedAgeSec: Math.round(elapsedSec),
            lastLiveLat: f.lat,
            lastLiveLon: f.lon,
            lastLiveAt: Math.floor(entry.observedAtMs / 1000),
            origin: orig.iata || orig.icao,
            destination: dest.iata || dest.icao,
            originCoords: [orig.lat, orig.lon],
            destCoords: [dest.lat, dest.lon],
            progress,
            iataFlight: entry.route.callsignIata || f.iataFlight || null,
            airlineName: f.airlineName || entry.route.airline?.name || null,
            source: 'estimated-route'
          });
          continue;
        }
      }

      // Great-Circle heading continuation when route is pending or unavailable:
      // - Over landmass: conservative 50-min cap (MAX_HEADING_ESTIMATE_MS)
      // - Over verified open ocean (high-altitude cruise or Satcom contact): up to 8h until reaching land or terrestrial ADS-B
      if ((f.altitudeFt || 0) >= 24000 && (f.speedKts || 0) >= 280 && elapsedMs <= MAX_OCEANIC_HEADING_ESTIMATE_MS) {
        const step = advanceByHeading(f.lat, f.lon, f.heading || 0, distKm);
        const overOpenOcean = isOverOpenOcean(step.lat, step.lon);
        const highOceanCruise = overOpenOcean &&
          this._anchorEnteredOceanWindow(f) &&
          (((f.altitudeFt || 0) >= 26000 && (f.speedKts || 0) >= 320) || Boolean(f.oceanicContact));
        const maxAllowedMs = highOceanCruise ? MAX_OCEANIC_HEADING_ESTIMATE_MS : MAX_HEADING_ESTIMATE_MS;

        if (elapsedMs <= maxAllowedMs) {
          if (hasCoverageMask && isInsideCoverage(step.lat, step.lon, activeCoverageHubs)) {
            continue;
          }
          if (entry.routeState === 'idle') {
            this._enqueueRouteLookup(icao24, f.callsign, true);
          }
          headingEstimated.push({
            ...f,
            lat: step.lat,
            lon: step.lon,
            heading: step.heading,
            verticalRateMs: 0,
            verticalRateFpm: 0,
            estimated: true,
            estimateBasis: 'heading',
            overOpenOcean,
            estimatedAgeSec: Math.round(elapsedSec),
            lastLiveLat: f.lat,
            lastLiveLon: f.lon,
            lastLiveAt: Math.floor(entry.observedAtMs / 1000),
            source: 'estimated-track'
          });
          continue;
        }
      }

      if (elapsedMs > MAX_HEADING_ESTIMATE_MS && entry.routeState !== 'pending') {
        const keepForOcean = this._isOpenOceanCruiseAnchor(f, elapsedMs) && elapsedMs <= MAX_OCEANIC_HEADING_ESTIMATE_MS;
        if (!keepForOcean) {
          this.anchors.delete(icao24);
        }
      }
    }

    if (headingEstimated.length > maxHeadingEstimates) {
      headingEstimated.sort((a, b) => {
        const oceanDiff = (b.overOpenOcean ? 1 : 0) - (a.overOpenOcean ? 1 : 0);
        if (oceanDiff !== 0) return oceanDiff;
        return (a.estimatedAgeSec || 0) - (b.estimatedAgeSec || 0);
      });
      headingEstimated.length = maxHeadingEstimates;
    }

    return routeEstimated.concat(headingEstimated);
  }

  getStats() {
    let resolved = 0;
    let overOceanAnchors = 0;
    for (const entry of this.anchors.values()) {
      if (entry.routeState === 'resolved') resolved++;
      if (entry.flight?.oceanicContact || isOverOpenOcean(entry.flight?.lat, entry.flight?.lon)) {
        overOceanAnchors++;
      }
    }
    return {
      trackedAnchors: this.anchors.size,
      overOceanAnchors,
      resolvedRoutes: resolved,
      pendingRouteLookups: this.lookupQueue.length,
      restoredOnBoot: this.restoredCount,
      persistenceMode: (this.upstashUrl && this.upstashToken)
        ? 'upstash-redis'
        : (this.stateFile ? 'local-file' : 'memory-only'),
      lastPersistAt: this.lastPersistAt
    };
  }

  stop() {
    if (this.lookupTimer) {
      clearInterval(this.lookupTimer);
      this.lookupTimer = null;
    }
    if (this.persistTimer) {
      clearInterval(this.persistTimer);
      this.persistTimer = null;
    }
  }
}

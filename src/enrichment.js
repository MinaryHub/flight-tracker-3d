const ADSBDB_BASE = 'https://api.adsbdb.com/v0';
const HEXDB_BASE = 'https://hexdb.io/api/v1';
const PLANESPOTTERS_BASE = 'https://api.planespotters.net/pub/photos/hex';
const USER_AGENT = 'AeroGlobe3D/1.5 (+https://github.com/knoxxr/flight-tracker-3d)';

const CACHE_TTL_MS = 60 * 60 * 1000; // 60 minutes positive cache
const NEGATIVE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes negative cache
const MAX_CACHE_ENTRIES = 10000;
const MAX_CONCURRENT_LOOKUPS = 4;
const MIN_LOOKUP_SPACING_MS = 220;
const MAX_PENDING_QUEUE = 80;

/**
 * Normalize an adsbdb.com /v0/aircraft/{hex}?callsign={callsign} response into a clean enrichment object.
 */
export function parseAdsbDbResponse(data) {
  const resp = data?.response;
  if (!resp || typeof resp !== 'object') return null;

  const ac = resp.aircraft && typeof resp.aircraft === 'object' ? resp.aircraft : null;
  const route = resp.flightroute && typeof resp.flightroute === 'object' ? resp.flightroute : null;

  const aircraft = ac ? {
    type: ac.type || null,
    icaoType: ac.icao_type || null,
    manufacturer: ac.manufacturer || null,
    registration: ac.registration || null,
    owner: ac.registered_owner || null,
    ownerCountry: ac.registered_owner_country_name || null,
    ownerCountryIso: ac.registered_owner_country_iso_name || null,
    photoUrl: ac.url_photo || null,
    photoThumbUrl: ac.url_photo_thumbnail || null
  } : null;

  const origin = route?.origin && typeof route.origin === 'object' ? {
    iata: route.origin.iata_code || route.origin.icao_code || null,
    icao: route.origin.icao_code || null,
    name: route.origin.name || null,
    city: route.origin.municipality || null,
    country: route.origin.country_name || null,
    countryIso: route.origin.country_iso_name || null,
    lat: typeof route.origin.latitude === 'number' ? route.origin.latitude : null,
    lon: typeof route.origin.longitude === 'number' ? route.origin.longitude : null
  } : null;

  const destination = route?.destination && typeof route.destination === 'object' ? {
    iata: route.destination.iata_code || route.destination.icao_code || null,
    icao: route.destination.icao_code || null,
    name: route.destination.name || null,
    city: route.destination.municipality || null,
    country: route.destination.country_name || null,
    countryIso: route.destination.country_iso_name || null,
    lat: typeof route.destination.latitude === 'number' ? route.destination.latitude : null,
    lon: typeof route.destination.longitude === 'number' ? route.destination.longitude : null
  } : null;

  const airline = route?.airline && typeof route.airline === 'object' ? {
    name: route.airline.name || null,
    iata: route.airline.iata || null,
    icao: route.airline.icao || null,
    country: route.airline.country || null
  } : null;

  return {
    aircraft,
    flightroute: (origin || destination || airline) ? {
      callsignIata: route.callsign_iata || null,
      airline,
      origin,
      destination
    } : null
  };
}

/**
 * Parse a hexdb.io route string like "RKSI-KJFK" or multi-leg "ZYHE-ZYHB-ZSPD".
 */
export function parseHexDbRoute(routeStr) {
  if (!routeStr || typeof routeStr !== 'string') return null;
  const legs = routeStr.trim().toUpperCase().split('-').map((s) => s.trim()).filter((s) => /^[A-Z0-9]{3,4}$/.test(s));
  if (legs.length < 2) return null;
  return {
    originIcao: legs[0],
    destinationIcao: legs[legs.length - 1],
    via: legs.length > 2 ? legs.slice(1, -1) : []
  };
}

export class AircraftEnrichmentService {
  constructor(options = {}) {
    this.cache = new Map();
    this.hexAircraftIndex = new Map(); // cleanHex -> latest positive aircraft record
    this.airportCache = new Map();
    this.inFlight = new Map(); // cacheKey -> Promise
    this.activeLookups = 0;
    this.waitQueue = [];
    this.lastUpstreamAt = 0;
    this.upstashUrl = options.upstashUrl ?? process.env.UPSTASH_REDIS_REST_URL ?? '';
    this.upstashToken = options.upstashToken ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? '';
    this.redisTtlSec = Number(options.redisTtlSec || 14_400); // 4 hours shared route/aircraft cache
    this.providerBackoffUntil = { adsbdb: 0, hexdb: 0, planespotters: 0 };
    this.stats = {
      cacheHits: 0,
      redisHits: 0,
      redisWrites: 0,
      dedupHits: 0,
      upstreamCalls: 0,
      droppedOverload: 0,
      backoffSkips: 0
    };
  }

  getStats() {
    const now = Date.now();
    return {
      cacheSize: this.cache.size,
      airportCacheSize: this.airportCache.size,
      activeLookups: this.activeLookups,
      queuedLookups: this.waitQueue.length,
      redisEnabled: Boolean(this.upstashUrl && this.upstashToken),
      ...this.stats,
      backoffActive: {
        adsbdb: now < this.providerBackoffUntil.adsbdb,
        hexdb: now < this.providerBackoffUntil.hexdb,
        planespotters: now < this.providerBackoffUntil.planespotters
      }
    };
  }

  _markProviderBackoff(provider, res) {
    const raw = res?.headers?.get?.('retry-after');
    const sec = Number(raw);
    const backoffMs = (Number.isFinite(sec) && sec > 0)
      ? Math.max(30_000, Math.min(300_000, Math.round(sec * 1000)))
      : 60_000;
    this.providerBackoffUntil[provider] = Date.now() + backoffMs;
  }

  _acquireSlot() {
    if (this.activeLookups < MAX_CONCURRENT_LOOKUPS) {
      this.activeLookups++;
      return Promise.resolve(true);
    }
    if (this.waitQueue.length >= MAX_PENDING_QUEUE) {
      this.stats.droppedOverload++;
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      this.waitQueue.push(resolve);
    });
  }

  _releaseSlot() {
    if (this.waitQueue.length > 0) {
      const next = this.waitQueue.shift();
      next(true);
    } else {
      this.activeLookups = Math.max(0, this.activeLookups - 1);
    }
  }

  _getCached(key) {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > (hit.ttlMs || CACHE_TTL_MS)) {
      this.cache.delete(key);
      return null;
    }
    return hit.value;
  }

  _setCached(key, value, ttlMs = CACHE_TTL_MS) {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    const now = Date.now();
    this.cache.set(key, { value, at: now, ttlMs });
    if (value?.ok && value.aircraft && value.icao24) {
      const cleanHex = String(value.icao24).toUpperCase();
      if (this.hexAircraftIndex.size >= MAX_CACHE_ENTRIES && !this.hexAircraftIndex.has(cleanHex)) {
        const oldestHex = this.hexAircraftIndex.keys().next().value;
        if (oldestHex) this.hexAircraftIndex.delete(oldestHex);
      }
      this.hexAircraftIndex.set(cleanHex, { aircraft: value.aircraft, at: now, ttlMs });
    }
  }

  /**
   * Zero-network-cost synchronous lookup of already-resolved route/aircraft metadata in memory.
   */
  peekCached(icao24, callsign = '') {
    const cleanHex = String(icao24 || '').trim().toUpperCase();
    if (!cleanHex) return null;
    const cleanCall = String(callsign || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const exact = this._getCached(`${cleanHex}:${cleanCall}`);
    if (exact && exact.ok) return exact;
    if (cleanCall) {
      const hexOnly = this._getCached(`${cleanHex}:`);
      if (hexOnly && hexOnly.ok) return hexOnly;
    }
    const acEntry = this.hexAircraftIndex.get(cleanHex);
    if (acEntry && Date.now() - acEntry.at <= (acEntry.ttlMs || CACHE_TTL_MS)) {
      return { ok: true, icao24: cleanHex.toLowerCase(), aircraft: acEntry.aircraft, flightroute: null, photo: null };
    }
    return null;
  }

  async _readRedisCache(cacheKey) {
    if (!this.upstashUrl || !this.upstashToken) return null;
    const redisKey = `aeroglobe:enrich:v1:${cacheKey}`;
    try {
      const res = await fetch(`${this.upstashUrl.replace(/\/$/, '')}/get/${encodeURIComponent(redisKey)}`, {
        headers: { Authorization: `Bearer ${this.upstashToken}` },
        signal: AbortSignal.timeout(2500)
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (typeof json?.result !== 'string' || json.result.length < 4) return null;
      const parsed = JSON.parse(json.result);
      if (parsed && typeof parsed === 'object' && parsed.ok) {
        return parsed;
      }
    } catch {
      // Redis errors are non-fatal
    }
    return null;
  }

  async _writeRedisCache(cacheKey, result) {
    if (!this.upstashUrl || !this.upstashToken || !result?.ok) return false;
    const redisKey = `aeroglobe:enrich:v1:${cacheKey}`;
    try {
      const res = await fetch(this.upstashUrl.replace(/\/$/, ''), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.upstashToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(['SET', redisKey, JSON.stringify(result), 'EX', this.redisTtlSec]),
        signal: AbortSignal.timeout(1800)
      });
      if (res.ok) {
        this.stats.redisWrites++;
        return true;
      }
    } catch {
      // Non-fatal
    }
    return false;
  }

  async _lookupHexDbAirport(icao) {
    const code = String(icao || '').trim().toUpperCase();
    if (!code) return null;
    if (this.airportCache.has(code)) return this.airportCache.get(code);
    if (Date.now() < this.providerBackoffUntil.hexdb) {
      this.stats.backoffSkips++;
      return { iata: code, icao: code, name: code, city: null, country: null, countryIso: null, lat: null, lon: null };
    }
    try {
      const res = await fetch(`${HEXDB_BASE}/airport/icao/${encodeURIComponent(code)}`, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(4000)
      });
      if (!res.ok) {
        if (res.status === 429 || res.status === 403) this._markProviderBackoff('hexdb', res);
        return { iata: code, icao: code, name: code, city: null, country: null, countryIso: null, lat: null, lon: null };
      }
      const ap = await res.json();
      const normalized = {
        iata: ap.iata || ap.icao || code,
        icao: ap.icao || code,
        name: ap.airport || code,
        city: ap.region_name || ap.airport || null,
        country: ap.country_code || null,
        countryIso: ap.country_code || null,
        lat: typeof ap.latitude === 'number' ? ap.latitude : null,
        lon: typeof ap.longitude === 'number' ? ap.longitude : null
      };
      if (this.airportCache.size < 2500) this.airportCache.set(code, normalized);
      return normalized;
    } catch {
      return { iata: code, icao: code, name: code, city: null, country: null, countryIso: null, lat: null, lon: null };
    }
  }

  async lookup(icao24, callsign = '') {
    const cleanHex = String(icao24 || '').trim().toUpperCase();
    const cleanCall = String(callsign || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleanHex) {
      return { ok: false, aircraft: null, flightroute: null, photo: null };
    }

    const cacheKey = `${cleanHex}:${cleanCall}`;
    const cached = this._getCached(cacheKey);
    if (cached) {
      this.stats.cacheHits++;
      return { ...cached, cached: true };
    }

    if (this.inFlight.has(cacheKey)) {
      this.stats.dedupHits++;
      return this.inFlight.get(cacheKey);
    }

    const task = this._performLookup(cleanHex, cleanCall, cacheKey).finally(() => {
      this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, task);
    return task;
  }

  async _performLookup(cleanHex, cleanCall, cacheKey) {
    // Shared Upstash Redis check BEFORE acquiring upstream rate-limit slot
    const redisHit = await this._readRedisCache(cacheKey);
    if (redisHit) {
      this.stats.redisHits++;
      this._setCached(cacheKey, redisHit, CACHE_TTL_MS);
      return { ...redisHit, cached: true, redisCached: true };
    }

    const acquired = await this._acquireSlot();
    if (!acquired) {
      return { ok: false, rateLimited: true, icao24: cleanHex.toLowerCase(), aircraft: null, flightroute: null, photo: null };
    }

    try {
      // Polite spacing between upstream enrichment requests under load
      const gap = Date.now() - this.lastUpstreamAt;
      if (gap < MIN_LOOKUP_SPACING_MS) {
        await new Promise((r) => setTimeout(r, MIN_LOOKUP_SPACING_MS - gap));
      }
      this.lastUpstreamAt = Date.now();
      this.stats.upstreamCalls++;

      let aircraft = null;
      let flightroute = null;
      let photo = null;
      let hitBackoff = false;

      // 1) Primary: adsbdb.com for aircraft specs, owner, photo, AND live callsign route
      if (Date.now() < this.providerBackoffUntil.adsbdb) {
        this.stats.backoffSkips++;
        hitBackoff = true;
      } else {
        try {
          const url = cleanCall && cleanCall !== cleanHex
            ? `${ADSBDB_BASE}/aircraft/${encodeURIComponent(cleanHex)}?callsign=${encodeURIComponent(cleanCall)}`
            : `${ADSBDB_BASE}/aircraft/${encodeURIComponent(cleanHex)}`;

          const res = await fetch(url, {
            headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(5500)
          });
          if (res.ok) {
            const json = await res.json();
            const parsed = parseAdsbDbResponse(json);
            if (parsed) {
              aircraft = parsed.aircraft;
              flightroute = parsed.flightroute;
              if (aircraft?.photoUrl || aircraft?.photoThumbUrl) {
                photo = {
                  url: aircraft.photoUrl || aircraft.photoThumbUrl,
                  thumbnailUrl: aircraft.photoThumbUrl || aircraft.photoUrl,
                  credit: 'adsbdb / PlaneBase',
                  link: null
                };
              }
            }
          } else if (res.status === 429 || res.status === 403) {
            this._markProviderBackoff('adsbdb', res);
            hitBackoff = true;
          }
        } catch {
          // Optional enrichment failure is non-fatal
        }
      }

      // 2) Fallback route lookup on adsbdb /callsign endpoint
      if (!flightroute && cleanCall && cleanCall !== cleanHex) {
        if (Date.now() < this.providerBackoffUntil.adsbdb) {
          this.stats.backoffSkips++;
          hitBackoff = true;
        } else {
          try {
            const res = await fetch(`${ADSBDB_BASE}/callsign/${encodeURIComponent(cleanCall)}`, {
              headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(4500)
            });
            if (res.ok) {
              const json = await res.json();
              const parsed = parseAdsbDbResponse(json);
              if (parsed?.flightroute) flightroute = parsed.flightroute;
            } else if (res.status === 429 || res.status === 403) {
              this._markProviderBackoff('adsbdb', res);
              hitBackoff = true;
            }
          } catch {
            // Ignore
          }
        }
      }

      // 3) Secondary fallback: hexdb.io route + airport coordinates (catches flights missing from adsbdb)
      if (!flightroute && cleanCall && cleanCall !== cleanHex) {
        if (Date.now() < this.providerBackoffUntil.hexdb) {
          this.stats.backoffSkips++;
          hitBackoff = true;
        } else {
          try {
            const candidates = [cleanCall];
            // Also try unpadded numeric suffix (e.g. KAL081 -> KAL81)
            const unpadded = cleanCall.replace(/^([A-Z]{3})0+(\d+)/, '$1$2');
            if (unpadded !== cleanCall) candidates.push(unpadded);

            for (const cand of candidates) {
              const res = await fetch(`${HEXDB_BASE}/route/icao/${encodeURIComponent(cand)}`, {
                headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
                signal: AbortSignal.timeout(4500)
              });
              if (res.ok) {
                const json = await res.json();
                const parsedRoute = parseHexDbRoute(json?.route);
                if (parsedRoute) {
                  const [origin, destination] = await Promise.all([
                    this._lookupHexDbAirport(parsedRoute.originIcao),
                    this._lookupHexDbAirport(parsedRoute.destinationIcao)
                  ]);
                  flightroute = {
                    callsignIata: null,
                    airline: null,
                    origin,
                    destination,
                    source: 'hexdb'
                  };
                  break;
                }
              } else if (res.status === 429 || res.status === 403) {
                this._markProviderBackoff('hexdb', res);
                hitBackoff = true;
                break;
              }
            }
          } catch {
            // Ignore
          }
        }
      }

      // 4) Secondary fallback: hexdb.io aircraft registry when adsbdb lacks the hex
      if (!aircraft) {
        if (Date.now() < this.providerBackoffUntil.hexdb) {
          this.stats.backoffSkips++;
          hitBackoff = true;
        } else {
          try {
            const res = await fetch(`${HEXDB_BASE}/aircraft/${encodeURIComponent(cleanHex)}`, {
              headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(4500)
            });
            if (res.ok) {
              const ac = await res.json();
              if (ac && (ac.Type || ac.Manufacturer || ac.RegisteredOwners || ac.Registration)) {
                aircraft = {
                  type: ac.Type || null,
                  icaoType: ac.ICAOTypeCode || null,
                  manufacturer: ac.Manufacturer || null,
                  registration: ac.Registration || null,
                  owner: ac.RegisteredOwners || null,
                  ownerCountry: null,
                  ownerCountryIso: null,
                  photoUrl: null,
                  photoThumbUrl: null
                };
              }
            } else if (res.status === 429 || res.status === 403) {
              this._markProviderBackoff('hexdb', res);
              hitBackoff = true;
            }
          } catch {
            // Ignore
          }
        }
      }

      // 5) Planespotters.net public photo API for real aircraft photo + photographer credit
      if (!photo) {
        if (Date.now() < this.providerBackoffUntil.planespotters) {
          this.stats.backoffSkips++;
          hitBackoff = true;
        } else {
          try {
            const res = await fetch(`${PLANESPOTTERS_BASE}/${encodeURIComponent(cleanHex.toLowerCase())}`, {
              headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(5000)
            });
            if (res.ok) {
              const json = await res.json();
              const p = Array.isArray(json?.photos) ? json.photos[0] : null;
              if (p && (p.thumbnail_large?.src || p.thumbnail?.src)) {
                photo = {
                  url: p.thumbnail_large?.src || p.thumbnail.src,
                  thumbnailUrl: p.thumbnail?.src || p.thumbnail_large.src,
                  credit: p.photographer ? `Photo: ${p.photographer} (Planespotters.net)` : 'Planespotters.net',
                  link: p.link || null
                };
              }
            } else if (res.status === 429 || res.status === 403) {
              this._markProviderBackoff('planespotters', res);
              hitBackoff = true;
            }
          } catch {
            // Ignore
          }
        }
      }

      const result = {
        ok: Boolean(aircraft || flightroute || photo),
        icao24: cleanHex.toLowerCase(),
        callsign: cleanCall || null,
        aircraft,
        flightroute,
        photo
      };

      if (result.ok) {
        this._setCached(cacheKey, result, CACHE_TTL_MS);
        await this._writeRedisCache(cacheKey, result);
        return result;
      }
      if (hitBackoff) {
        // Do not cache transient rate-limit misses so subsequent lookups recover immediately once backoff expires
        return { ...result, rateLimited: true };
      }
      this._setCached(cacheKey, result, NEGATIVE_CACHE_TTL_MS);
      return result;
    } finally {
      this._releaseSlot();
    }
  }
}

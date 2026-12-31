#!/usr/bin/env node
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const USER_AGENT = 'AeroGlobe3D-FeederRelay/1.0 (+https://github.com/MinaryHub/flight-tracker-3d)';
const DEFAULT_TARGET_URL = 'https://flight-tracker-3d-psi.vercel.app';
const DEFAULT_ADSBLOL_SNAPSHOT_URL = 'https://re-api.adsb.lol/?all_with_pos';
const DEFAULT_ADSBFI_SNAPSHOT_URL = 'https://opendata.adsb.fi/api/v2/snapshot';
const DEFAULT_AVIOADSB_GLOBAL_URL = 'https://avioadsb.org/v1/aircraft';
const DEFAULT_OPENSKY_STATES_URL = 'https://opensky-network.org/api/states/all';

const COMPACT_READSB_KEYS = [
  'hex',
  'flight',
  'r',
  't',
  'desc',
  'lat',
  'lon',
  'alt_baro',
  'alt_geom',
  'gs',
  'track',
  'baro_rate',
  'squawk',
  'category',
  'type',
  'dbFlags',
  'seen_pos',
  'seen',
  'mach',
  'ias',
  'tas',
  'oat',
  'wd',
  'ws',
  'nav_altitude_mcp',
  'emergency'
];

/**
 * Strip non-essential readsb keys and grounded/positionless aircraft so 15,000+ global
 * aircraft gzip down to ~250-400 KB for fast, low-bandwidth push into Vercel/Upstash Redis.
 */
export function slimReadsbAircraftForRelay(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const ac = list[i];
    if (!ac || typeof ac !== 'object') continue;
    const hex = String(ac.hex || '').trim().toLowerCase().replace(/^~/, '');
    if (!hex) continue;
    const lat = Number(ac.lat);
    const lon = Number(ac.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    if (ac.alt_baro === 'ground') {
      const gs = Number(ac.gs) || 0;
      const vr = Number(ac.baro_rate) || 0;
      if (gs < 65 && vr < 250) continue;
    }

    const slim = {};
    for (let k = 0; k < COMPACT_READSB_KEYS.length; k++) {
      const key = COMPACT_READSB_KEYS[k];
      const val = ac[key];
      if (val !== undefined && val !== null && val !== '') {
        slim[key] = val;
      }
    }
    slim.hex = hex;
    out.push(slim);
  }
  return out;
}

function parseRetryAfterMs(res, fallbackMs = 60_000) {
  const raw = res?.headers?.get?.('retry-after');
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.max(60_000, Math.min(600_000, Math.round(sec * 1000)));
  }
  return fallbackMs;
}

/**
 * Turnkey whole-world feeder & residential snapshot relay.
 * - Auto-probes feeder IP/key global snapshots (adsb.lol re-api, adsb.fi /v2/snapshot, AvioADSB /v1/aircraft)
 *   and permanently disables any endpoint that returns 401/403/404 so unauthorized IPs never spam upstream.
 * - Merges optional local readsb/tar1090 receiver JSON (LOCAL_READSB_URL).
 * - Optionally relays residential-IP OpenSky /api/states/all every >=64s (0 Vercel quota).
 * - Pushes gzipped JSON to POST /api/cron/harvest?pairs=0 with Bearer CRON_SECRET and pre-warms Edge CDN.
 */
export function createFeederRelay(options = {}) {
  const targetBaseUrl = String(options.targetBaseUrl || process.env.VERCEL_APP_URL || DEFAULT_TARGET_URL).replace(/\/$/, '');
  const cronSecret = String(options.cronSecret ?? process.env.CRON_SECRET ?? '').trim();
  const intervalMs = Math.max(30_000, Number(options.intervalMs || process.env.FEEDER_RELAY_INTERVAL_MS || 32_000));
  const openSkyIntervalMs = Math.max(60_000, Number(options.openSkyIntervalMs || process.env.OPENSKY_RELAY_INTERVAL_MS || 64_000));
  const adsbLolApiKey = String(options.adsbLolApiKey ?? process.env.ADSBLOL_API_KEY ?? '').trim();
  const avioAdsbKey = String(options.avioAdsbKey ?? process.env.AVIOADSB_API_KEY ?? '').trim();
  const localReadsbUrl = String(options.localReadsbUrl ?? process.env.LOCAL_READSB_URL ?? '').trim();
  const autoProbeFeeder = options.autoProbeFeeder !== false;
  const enableOpenSky = options.enableOpenSky ?? (String(process.env.RELAY_OPENSKY ?? 'true').toLowerCase() !== 'false');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const log = typeof options.log === 'function' ? options.log : (msg) => console.log(msg);

  const candidates = [];
  const lolUrl = String(options.adsbLolSnapshotUrl ?? process.env.ADSBLOL_SNAPSHOT_URL ?? (autoProbeFeeder ? DEFAULT_ADSBLOL_SNAPSHOT_URL : '')).trim();
  if (lolUrl) {
    const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT };
    if (adsbLolApiKey) headers['x-api-key'] = adsbLolApiKey;
    candidates.push({ id: 'adsblol', url: lolUrl, headers, disabled: false, backoffUntilMs: 0, lastStatus: null });
  }
  const fiUrl = String(options.adsbFiSnapshotUrl ?? process.env.ADSBFI_SNAPSHOT_URL ?? (autoProbeFeeder ? DEFAULT_ADSBFI_SNAPSHOT_URL : '')).trim();
  if (fiUrl) {
    candidates.push({
      id: 'adsbfi',
      url: fiUrl,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      disabled: false,
      backoffUntilMs: 0,
      lastStatus: null
    });
  }
  if (avioAdsbKey) {
    candidates.push({
      id: 'avioadsb',
      url: String(options.avioAdsbGlobalUrl || DEFAULT_AVIOADSB_GLOBAL_URL),
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, 'X-API-Key': avioAdsbKey },
      disabled: false,
      backoffUntilMs: 0,
      lastStatus: null
    });
  }

  let lastOpenSkyMs = 0;
  let openSkyBackoffUntilMs = 0;
  let timer = null;

  async function pullBestGlobalAdsbSnapshot(nowMs) {
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (cand.disabled || nowMs < cand.backoffUntilMs) continue;
      try {
        const res = await fetchImpl(cand.url, {
          headers: cand.headers,
          signal: AbortSignal.timeout(15_000)
        });
        cand.lastStatus = res.status;
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          // Permanently disable unauthorized/non-feeder endpoints for this session (respects fair-use rules)
          cand.disabled = true;
          continue;
        }
        if (res.status === 429) {
          cand.backoffUntilMs = Date.now() + parseRetryAfterMs(res, 90_000);
          continue;
        }
        if (!res.ok) continue;
        const data = await res.json();
        const rawList = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
        const slim = slimReadsbAircraftForRelay(rawList);
        if (slim.length > 0) {
          return { source: cand.id, aircraft: slim, rawCount: rawList.length };
        }
      } catch {
        // Non-fatal network error; try next candidate
      }
    }
    return { source: null, aircraft: [], rawCount: 0 };
  }

  async function pullLocalReadsb() {
    if (!localReadsbUrl) return [];
    try {
      const res = await fetchImpl(localReadsbUrl, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return [];
      const data = await res.json();
      const rawList = Array.isArray(data?.aircraft) ? data.aircraft : (Array.isArray(data?.ac) ? data.ac : []);
      return slimReadsbAircraftForRelay(rawList);
    } catch {
      return [];
    }
  }

  async function pullOpenSkyStates(nowMs, force = false) {
    if (!enableOpenSky) return [];
    if (nowMs < openSkyBackoffUntilMs) return [];
    if (!force && lastOpenSkyMs > 0 && nowMs - lastOpenSkyMs < openSkyIntervalMs) return [];
    lastOpenSkyMs = nowMs;
    try {
      const res = await fetchImpl(DEFAULT_OPENSKY_STATES_URL, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(12_000)
      });
      if (!res.ok) {
        openSkyBackoffUntilMs = Date.now() + (res.status === 429 ? parseRetryAfterMs(res, 300_000) : 300_000);
        return [];
      }
      const data = await res.json();
      return Array.isArray(data?.states) ? data.states : [];
    } catch {
      openSkyBackoffUntilMs = Date.now() + 300_000;
      return [];
    }
  }

  async function probeOnly() {
    const nowMs = Date.now();
    const results = [];
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      try {
        const res = await fetchImpl(cand.url, {
          headers: cand.headers,
          signal: AbortSignal.timeout(12_000)
        });
        let count = 0;
        if (res.ok) {
          const data = await res.json();
          const rawList = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
          count = slimReadsbAircraftForRelay(rawList).length;
        }
        results.push({ id: cand.id, url: cand.url, status: res.status, unlocked: res.ok && count > 0, count });
      } catch (err) {
        results.push({ id: cand.id, url: cand.url, status: 0, unlocked: false, count: 0, error: err?.message || 'error' });
      }
    }
    const osStates = await pullOpenSkyStates(nowMs, true);
    results.push({
      id: 'opensky',
      url: DEFAULT_OPENSKY_STATES_URL,
      status: osStates.length > 0 ? 200 : 0,
      unlocked: osStates.length > 0,
      count: osStates.length
    });
    return results;
  }

  async function runOnce({ forceOpenSky = false } = {}) {
    const nowMs = Date.now();
    const [globalSnap, localAc, osStates] = await Promise.all([
      pullBestGlobalAdsbSnapshot(nowMs),
      pullLocalReadsb(),
      pullOpenSkyStates(nowMs, forceOpenSky)
    ]);

    let adsbAircraft = globalSnap.aircraft;
    let source = globalSnap.source || 'adsb-global';
    if (localAc.length > 0) {
      if (adsbAircraft.length === 0) {
        adsbAircraft = localAc;
        source = 'adsb-local';
      } else {
        const seen = new Set(adsbAircraft.map((a) => a.hex));
        for (let i = 0; i < localAc.length; i++) {
          if (!seen.has(localAc[i].hex)) adsbAircraft.push(localAc[i]);
        }
      }
    }

    if (adsbAircraft.length === 0 && osStates.length === 0) {
      return {
        ok: false,
        skipped: true,
        reason: 'No unlocked feeder snapshot or OpenSky states available in this tick',
        adsbCount: 0,
        openSkyCount: 0,
        disabledCandidates: candidates.filter((c) => c.disabled).map((c) => c.id)
      };
    }

    if (!cronSecret) {
      return {
        ok: false,
        error: 'CRON_SECRET is required to push snapshots to /api/cron/harvest',
        adsbCount: adsbAircraft.length,
        openSkyCount: osStates.length
      };
    }

    const payload = {
      updatedAt: Date.now(),
      source,
      markFullGlobal: globalSnap.aircraft.length > 0
    };
    if (adsbAircraft.length > 0) payload.adsbAircraft = adsbAircraft;
    if (osStates.length > 0) payload.openskyStates = osStates;

    const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 6 });
    const postRes = await fetchImpl(`${targetBaseUrl}/api/cron/harvest?pairs=0`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cronSecret}`,
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'User-Agent': USER_AGENT
      },
      body: gzBuf,
      signal: AbortSignal.timeout(25_000)
    });

    if (!postRes.ok) {
      const errText = await postRes.text().catch(() => '');
      return {
        ok: false,
        status: postRes.status,
        error: `Push HTTP ${postRes.status}: ${errText.slice(0, 160)}`,
        adsbCount: adsbAircraft.length,
        openSkyCount: osStates.length,
        bytesSent: gzBuf.length
      };
    }

    const json = await postRes.json().catch(() => ({ ok: true }));
    // Pre-warm Vercel Edge CDN right after Redis persist
    await fetchImpl(`${targetBaseUrl}/api/flights?provider=opensky&format=compact`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(12_000)
    }).catch(() => {});

    return {
      ok: true,
      status: postRes.status,
      source,
      adsbCount: adsbAircraft.length,
      openSkyCount: osStates.length,
      bytesSent: gzBuf.length,
      serverResponse: json,
      disabledCandidates: candidates.filter((c) => c.disabled).map((c) => c.id)
    };
  }

  function startLoop() {
    if (timer) return;
    const tick = async () => {
      const res = await runOnce();
      const ts = new Date().toISOString();
      if (res.ok) {
        log(
          `[${ts}] Relayed source=${res.source} adsb=${res.adsbCount} opensky=${res.openSkyCount} ` +
          `(${Math.round(res.bytesSent / 1024)} KB gz) -> hubCount=${res.serverResponse?.hubCount ?? '?'}`
        );
      } else {
        log(`[${ts}] Relay skipped/error: ${res.error || res.reason}`);
      }
    };
    tick().catch((err) => log(`[relay error] ${err?.message || err}`));
    timer = setInterval(() => {
      tick().catch((err) => log(`[relay error] ${err?.message || err}`));
    }, intervalMs);
    return () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }

  return {
    candidates,
    probeOnly,
    runOnce,
    startLoop,
    stop: () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }
  };
}

function parseCliArgs(argv) {
  const args = { once: false, probeOnly: false, url: null, secret: null, intervalSec: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--once') args.once = true;
    else if (a === '--probe-only') args.probeOnly = true;
    else if (a.startsWith('--url=')) args.url = a.slice(6);
    else if (a.startsWith('--secret=')) args.secret = a.slice(9);
    else if (a.startsWith('--interval=')) args.intervalSec = Number(a.slice(11));
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cli = parseCliArgs(process.argv.slice(2));
  const relay = createFeederRelay({
    targetBaseUrl: cli.url || undefined,
    cronSecret: cli.secret ?? undefined,
    intervalMs: cli.intervalSec ? cli.intervalSec * 1000 : undefined
  });

  if (cli.probeOnly) {
    const report = await relay.probeOnly();
    console.log('AeroGlobe 3D Global Snapshot Feed Probe:');
    for (const r of report) {
      const flag = r.unlocked ? 'UNLOCKED' : `LOCKED (HTTP ${r.status})`;
      console.log(`  - ${r.id.padEnd(9)} ${flag.padEnd(19)} count=${r.count} (${r.url})`);
    }
    process.exit(0);
  }

  const secretPresent = Boolean(cli.secret || process.env.CRON_SECRET);
  if (!secretPresent) {
    console.error(
      'CRON_SECRET 환경변수가 필요합니다. Vercel 프로젝트 환경변수(CRON_SECRET)와 동일한 값을 지정하세요.\n' +
      '예시: CRON_SECRET=your_secret npm run feeder:relay\n' +
      '현재 IP/키에서 열린 피드만 점검하려면: npm run feeder:probe'
    );
    process.exit(1);
  }

  if (cli.once) {
    const res = await relay.runOnce({ forceOpenSky: true });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  } else {
    relay.startLoop();
  }
}

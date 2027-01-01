import { Globe3D } from './globe.js';
import { LiveBrowserAdsbClient, STATIC_AIRPORTS, probeBackendHealth, detectBackendConnection } from './flight-engine.js';
import { resolveAircraftCountry, decodeCallsign, classifyAircraftIcon, matchesFlightQuery, matchAirportsQuery, decodeFlightCompactRow } from './aviation-meta.js';
import { t, getLang, setLang, applyDomTranslations, formatDurationI18n, formatAgeI18n } from './i18n.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const DEFAULT_REMOTE_API_BASE = 'https://flight-tracker-3d-psi.vercel.app';
const CLIENT_SNAPSHOT_KEY = 'aeroglobe_last_snapshot_v1';
const EMERGENCY_SQUAWK_CODES = new Set(['7700', '7600', '7500']);
const liveClient = new LiveBrowserAdsbClient();
const urlParams = new URLSearchParams(window.location.search);

function isMobileDevice() {
  return window.innerWidth <= 820 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
}

function runWhenIdle(fn, timeoutMs = 1500) {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(fn, { timeout: timeoutMs });
  } else {
    setTimeout(fn, 120);
  }
}

function locCountry(country) {
  if (!country) return getLang() === 'ko' ? '미상' : 'Unknown';
  return getLang() === 'ko' ? (country.nameKo || country.nameEn || '미상') : (country.nameEn || country.nameKo || 'Unknown');
}

function locAirline(csInfo) {
  if (!csInfo) return null;
  return getLang() === 'ko' ? (csInfo.airlineKo || csInfo.airlineEn || null) : (csInfo.airlineEn || csInfo.airlineKo || null);
}

function locIconLabel(iconMeta) {
  if (!iconMeta) return '';
  return getLang() === 'ko' ? (iconMeta.labelKo || iconMeta.labelEn || '') : (iconMeta.labelEn || iconMeta.labelKo || '');
}

function locAirportName(apt) {
  if (!apt) return '';
  return getLang() === 'ko' ? (apt.name || apt.en || apt.iata) : (apt.en || apt.name || apt.iata);
}

const state = {
  provider: 'opensky', // 'opensky' (global live) | 'adsbfi' (250NM around current view)
  activeSource: 'opensky',
  lastScanProgress: null,
  backendAvailable: false,
  backendWaking: false,
  backendReconnectTimer: null,
  backendWakeAttempts: 0,
  apiBase: '', // '' for same-origin, or DEFAULT_REMOTE_API_BASE when hosted on static GitHub Pages
  categoryFilter: urlParams.get('filter') || null,
  liveCount: 0,
  rawFlights: [],
  flights: [],
  airports: [...STATIC_AIRPORTS],
  matchingAirports: [],
  trackHistory: new Map(),
  enrichmentCache: new Map(),
  enrichmentPending: new Set(),
  metarCache: new Map(),
  searchQuery: '',
  selectedIcao: null,
  selectedAirport: null,
  previousAirport: null,
  previousFlightIcao: null,
  routeOriginAirport: null,
  routeDestAirport: null,
  lastFocusBeforePanel: null,
  pendingDeepLinkFlight: (urlParams.get('flight') || '').trim().toUpperCase() || null,
  pendingDeepLinkAirport: (urlParams.get('airport') || '').trim().toUpperCase() || null,
  followSelected: false,
  panelMode: 'none',
  lastSyncMs: performance.now(),
  lastUpdatedAt: null,
  renderedPos: new Map(),
  blends: new Map(),
  selectedTrackTimer: null,
  eventSource: null,
  pollTimer: null,
  rateLimitUntilMs: 0,
  singleTrackRateLimitUntilMs: 0,
  lastCameraFocusMs: 0,
  lastLocalBucket: null,
  listSort: 'nearest',
  altFilter: 'all',
  watchOnly: false,
  airportDirFilter: 'all',
  watchlist: new Set(),
  openSkySupplement: new Map(),
  openSkySupplementSyncedAt: 0,
  coverageCardOpen: false,
  oceanicHintDismissed: false,
  oceanicPresetActive: false,
  frameScratch: new Map(),
  frameList: []
};

const WATCHLIST_STORAGE_KEY = 'aeroglobe_watchlist';
try {
  const savedWatch = JSON.parse(window.localStorage?.getItem(WATCHLIST_STORAGE_KEY) || '[]');
  if (Array.isArray(savedWatch)) {
    savedWatch.slice(0, 24).forEach((v) => {
      if (typeof v === 'string' && v.trim()) state.watchlist.add(v.trim().toUpperCase());
    });
  }
} catch {
  // Ignore storage access errors
}

function saveWatchlist() {
  try {
    window.localStorage?.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(Array.from(state.watchlist).slice(0, 24)));
  } catch {
    // Ignore storage access errors
  }
}

function getFlightWatchKey(f) {
  if (!f) return '';
  const cs = String(f.callsign || '').trim().toUpperCase();
  if (cs && cs !== String(f.icao24 || '').toUpperCase()) return cs;
  return String(f.icao24 || '').trim().toUpperCase();
}

function isFlightWatched(f) {
  if (!f || state.watchlist.size === 0) return false;
  const icao = String(f.icao24 || '').trim().toUpperCase();
  const cs = String(f.callsign || '').trim().toUpperCase();
  const iata = String(f.iataFlight || '').trim().toUpperCase();
  return (cs && state.watchlist.has(cs)) || (icao && state.watchlist.has(icao)) || (iata && state.watchlist.has(iata));
}

function toggleWatchFlight(f) {
  if (!f) return false;
  const key = getFlightWatchKey(f);
  if (!key) return false;
  if (isFlightWatched(f)) {
    state.watchlist.delete(key);
    state.watchlist.delete(String(f.icao24 || '').trim().toUpperCase());
    state.watchlist.delete(String(f.callsign || '').trim().toUpperCase());
    state.watchlist.delete(String(f.iataFlight || '').trim().toUpperCase());
  } else {
    if (state.watchlist.size >= 24) {
      const oldest = state.watchlist.values().next().value;
      if (oldest) state.watchlist.delete(oldest);
    }
    state.watchlist.add(key);
  }
  saveWatchlist();
  return isFlightWatched(f);
}

function apiUrl(path) {
  if (state.apiBase) {
    return `${state.apiBase.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
  }
  return path.startsWith('/') ? `.${path}` : path;
}

// DOM References
const canvas = document.getElementById('globe-canvas');
const utcClockEl = document.getElementById('utc-clock');
const statusDotEl = document.getElementById('status-dot');
const sourceLabelEl = document.getElementById('source-label');
const flightCountEl = document.getElementById('flight-count');
const liveNoticeEl = document.getElementById('live-notice');
const emergencyBannerEl = document.getElementById('emergency-banner');
const searchInputEl = document.getElementById('flight-search');
const toggleListBtn = document.getElementById('toggle-list-btn');
const sidePanelEl = document.getElementById('side-panel');
const listViewEl = document.getElementById('flight-list-view');
const detailViewEl = document.getElementById('flight-detail-view');
const airportViewEl = document.getElementById('airport-detail-view');
const listContainerEl = document.getElementById('flight-list-container');
const listSubtitleEl = document.getElementById('list-subtitle');
const tooltipEl = document.getElementById('hover-tooltip');
const followBtn = document.getElementById('follow-flight-btn');
const centerBtn = document.getElementById('center-flight-btn');
const shareBtn = document.getElementById('share-flight-btn');
const refreshBtn = document.getElementById('refresh-live-btn');
const langToggleBtn = document.getElementById('lang-toggle-btn');
const themeToggleBtn = document.getElementById('theme-toggle-btn');
const coverageInfoBtn = document.getElementById('coverage-info-btn');
const coverageLimitCardEl = document.getElementById('coverage-limit-card');
const closeCoverageBtn = document.getElementById('close-coverage-btn');
const oceanicLimitHintEl = document.getElementById('oceanic-limit-hint');
const oceanicHintMoreBtn = document.getElementById('oceanic-hint-more-btn');
const closeOceanicHintBtn = document.getElementById('close-oceanic-hint-btn');

let cameraFetchTimer = null;
let payloadTickCount = 0;
let flightsRequestSeq = 0;
let lastClientSnapshotSaveMs = 0;

function readInitialTheme() {
  try {
    const param = urlParams.get('theme');
    if (param === 'light' || param === 'dark') return param === 'light';
    return window.localStorage?.getItem('aeroglobe_theme') === 'light';
  } catch {
    return false;
  }
}

state.isLight = readInitialTheme();

const initLat = Number.isFinite(Number(urlParams.get('lat'))) && urlParams.has('lat') ? Number(urlParams.get('lat')) : 36;
const initLon = Number.isFinite(Number(urlParams.get('lon'))) && urlParams.has('lon') ? Number(urlParams.get('lon')) : 128;
const initZoom = Number.isFinite(Number(urlParams.get('zoom'))) && urlParams.has('zoom')
  ? Math.max(0.85, Math.min(150, Number(urlParams.get('zoom'))))
  : 1.55;

function hasLocalCoverageInState(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(state.rawFlights)) return false;
  let nearby = 0;
  for (let i = 0; i < state.rawFlights.length; i++) {
    const f = state.rawFlights[i];
    if (!f) continue;
    if (Math.abs(f.lat - lat) <= 4.5 && Math.abs(f.lon - lon) <= 5.5) {
      if (++nearby >= 3) return true;
    }
  }
  return false;
}

function countLiveFlightsNearCamera(lat, lon, radiusKm = 500, limit = 3) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(state.rawFlights)) return 0;
  const normLon = ((((lon + 180) % 360) + 360) % 360) - 180;
  let count = 0;
  for (let i = 0; i < state.rawFlights.length; i++) {
    const f = state.rawFlights[i];
    if (!f || !Number.isFinite(f.lat) || !Number.isFinite(f.lon)) continue;
    if (Math.abs(f.lat - lat) > 4.7) continue;
    if (haversineKm(lat, normLon, f.lat, f.lon) <= radiusKm) {
      if (++count >= limit) return count;
    }
  }
  return count;
}

function updateOceanicCoverageHint() {
  if (!oceanicLimitHintEl) return;
  const feedLoaded =
    (state.provider === 'opensky' && state.rawFlights.length >= 50) ||
    (state.provider === 'adsbfi' && state.lastUpdatedAt !== null);
  if (!feedLoaded) {
    oceanicLimitHintEl.classList.add('hidden');
    return;
  }
  if (globe.targetZoom < 1.15 && !state.oceanicPresetActive) {
    oceanicLimitHintEl.classList.add('hidden');
    return;
  }
  const nearby = countLiveFlightsNearCamera(globe.targetLat, globe.targetLon, 500, 3);
  const inRadarBlindOrOceanicZone = state.oceanicPresetActive || nearby < 3;
  if (!inRadarBlindOrOceanicZone) {
    state.oceanicHintDismissed = false;
    oceanicLimitHintEl.classList.add('hidden');
    return;
  }
  if (state.coverageCardOpen || state.oceanicHintDismissed) {
    oceanicLimitHintEl.classList.add('hidden');
    return;
  }
  oceanicLimitHintEl.classList.remove('hidden');
}

function setCoverageCardOpen(open) {
  state.coverageCardOpen = Boolean(open);
  if (coverageLimitCardEl) {
    coverageLimitCardEl.classList.toggle('hidden', !state.coverageCardOpen);
  }
  if (coverageInfoBtn) {
    coverageInfoBtn.classList.toggle('active', state.coverageCardOpen);
    coverageInfoBtn.setAttribute('aria-expanded', state.coverageCardOpen ? 'true' : 'false');
  }
  updateOceanicCoverageHint();
}

const globe = new Globe3D(canvas, {
  initialLat: initLat,
  initialLon: initLon,
  initialZoom: initZoom,
  autoRotate: false,
  dayNight: true,
  showTrails: true,
  showAirports: true,
  isLight: state.isLight,
  lang: getLang(),
  onCameraSettled: () => {
    if (state.oceanicPresetActive && countLiveFlightsNearCamera(globe.targetLat, globe.targetLon, 500, 3) >= 3) {
      state.oceanicPresetActive = false;
    }
    updateOceanicCoverageHint();
    if (!state.backendAvailable) return;
    if (Date.now() < state.rateLimitUntilMs) return;
    clearTimeout(cameraFetchTimer);
    if (state.provider === 'adsbfi') {
      const normLon = ((((globe.targetLon + 180) % 360) + 360) % 360) - 180;
      const bucket = `${Math.round(globe.targetLat)}:${Math.round(normLon)}`;
      if (bucket === state.lastLocalBucket) return;
      state.lastLocalBucket = bucket;
      cameraFetchTimer = setTimeout(() => fetchBackendOnce({ focus: true }), 450);
      return;
    }
    const sp = state.lastScanProgress;
    const scanComplete = Boolean(sp && sp.completed >= sp.total);
    if (scanComplete || hasLocalCoverageInState(globe.targetLat, globe.targetLon)) {
      return;
    }
    if (Date.now() - state.lastCameraFocusMs < 3000) return;
    cameraFetchTimer = setTimeout(() => fetchBackendOnce({ focus: true }), 500);
  },
  onSelectFlight: (flight) => {
    if (flight) {
      selectFlight(flight.icao24, false);
    } else {
      state.selectedIcao = null;
      state.selectedAirport = null;
      state.followSelected = false;
      stopSelectedTracker();
      if (state.panelMode === 'detail' || state.panelMode === 'airport') {
        setPanelMode('none');
      }
    }
  },
  onSelectAirport: (airport) => {
    if (airport) {
      selectAirport(airport, false);
    }
  },
  onHoverFlight: (flight, pos) => {
    if (!flight) {
      tooltipEl.classList.add('hidden');
      return;
    }
    const country = resolveAircraftCountry(flight.icao24, flight.registration, flight.originCountry);
    const csInfo = decodeCallsign(flight.callsign);
    const iconMeta = classifyAircraftIcon(flight);
    const enriched = state.enrichmentCache.get(flight.icao24);
    const iataCode = enriched?.flightroute?.callsignIata || flight.iataFlight || csInfo?.iataFlight;
    const titleStr = iataCode && iataCode !== flight.callsign
      ? `${country.flag} ${iataCode} (${flight.callsign})`
      : `${country.flag} ${flight.callsign}`;
    const route = enriched?.flightroute;
    const routeStr = route?.origin && route?.destination
      ? `${route.origin.iata || route.origin.icao} → ${route.destination.iata || route.destination.icao}`
      : (flight.origin && flight.destination
        ? `${flight.origin} → ${flight.destination}`
        : (locAirline(csInfo) || flight.airlineName || locCountry(country)));
    const iconLabel = locIconLabel(iconMeta);
    const typeMeta = flight.aircraftType && flight.aircraftType !== 'ADS-B'
      ? ` · ${flight.aircraftType} (${iconLabel})`
      : ` · ${iconLabel}`;
    tooltipEl.innerHTML = `
      <div><span class="tooltip-callsign">${escapeHtml(titleStr)}</span><span>${escapeHtml(typeMeta)}</span></div>
      <div class="tooltip-meta">${escapeHtml(routeStr)} · ${formatNumber(flight.altitudeFt)} ft · ${flight.speedKts} kts</div>
    `;
    tooltipEl.style.left = `${Math.min(window.innerWidth - 280, pos.x + 14)}px`;
    tooltipEl.style.top = `${Math.max(12, pos.y - 44)}px`;
    tooltipEl.classList.remove('hidden');
  }
});

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function formatAge(epochSec) {
  return formatAgeI18n(epochSec);
}

function hydrateFlight(f, prevFlight = null) {
  if (!f || typeof f !== 'object') return f;
  const icao = String(f.icao24 || '').trim().toLowerCase();
  const altFt = typeof f.altitudeFt === 'number' ? f.altitudeFt : 0;
  const spdKts = typeof f.speedKts === 'number' ? f.speedKts : 0;
  const vrFpm = typeof f.verticalRateFpm === 'number' ? f.verticalRateFpm : 0;
  const hdg = typeof f.heading === 'number' ? f.heading : 0;
  const lat = typeof f.lat === 'number' ? f.lat : 0;
  const reg = f.registration || (icao ? icao.toUpperCase() : '---');
  const acType = f.aircraftType || 'ADS-B';
  const canReusePrev = Boolean(
    prevFlight &&
    prevFlight.icao24 === icao &&
    prevFlight.registration === reg &&
    prevFlight._resolvedCountry &&
    (!f.originCountry || f.originCountry === prevFlight.originCountry)
  );
  const c = canReusePrev
    ? prevFlight._resolvedCountry
    : resolveAircraftCountry(icao, reg, f.originCountry || '');
  const originCountry = f.originCountry || c.nameKo;
  const countryNameEn = f.countryNameEn || c.nameEn;
  const countryFlag = f.countryFlag || c.flag;
  const countryIso = f.countryIso || c.iso;
  const hdgRad = hdg * DEG2RAD;
  const out = {
    ...f,
    icao24: icao || f.icao24,
    aircraftType: acType,
    registration: reg,
    squawk: f.squawk || '----',
    onGround: Boolean(f.onGround),
    altitudeFt: altFt,
    altitudeM: typeof f.altitudeM === 'number' ? f.altitudeM : Math.round(altFt * 0.3048),
    speedKts: spdKts,
    speedMs: typeof f.speedMs === 'number' ? f.speedMs : Number((spdKts * 0.514444).toFixed(1)),
    speedKmh: typeof f.speedKmh === 'number' ? f.speedKmh : Math.round(spdKts * 1.852),
    verticalRateFpm: vrFpm,
    verticalRateMs: typeof f.verticalRateMs === 'number' ? f.verticalRateMs : Number((vrFpm * 0.00508).toFixed(2)),
    positionSource: f.positionSource || 'ADS-B',
    originCountry,
    countryNameEn,
    countryFlag,
    countryIso,
    _resolvedCountry: c,
    _cosLat: Math.max(0.05, Math.cos(lat * DEG2RAD)),
    _sinHdg: Math.sin(hdgRad),
    _cosHdg: Math.cos(hdgRad)
  };
  if (canReusePrev && prevFlight._iconMeta && prevFlight.aircraftType === acType && prevFlight.category === f.category && prevFlight.isMilitary === f.isMilitary) {
    out._iconMeta = prevFlight._iconMeta;
  }
  return out;
}

function updateFrameFlightInPlace(out, src, nowMs) {
  if (out._srcRef !== src) {
    Object.assign(out, src);
    out._srcRef = src;
  }
  let lat = src.lat;
  let lon = src.lon;
  let heading = src.heading || 0;
  let altFt = src.altitudeFt || 0;

  if (state.blends.size > 0) {
    const b = state.blends.get(src.icao24);
    if (b) {
      const u = (nowMs - b.startMs) / b.durationMs;
      if (u >= 1) {
        state.blends.delete(src.icao24);
      } else {
        const rem = (1 - Math.max(0, u)) ** 3;
        lat += b.offLat * rem;
        lon += b.offLon * rem;
        if (lon > 180) lon -= 360;
        if (lon < -180) lon += 360;
        heading = (((heading + b.offHdg * rem) % 360) + 360) % 360;
        if (b.offAlt) {
          altFt = Math.max(0, altFt + b.offAlt * rem);
        }
      }
    }
  }

  out.lat = lat;
  out.lon = lon;
  out.heading = heading;
  out.altitudeFt = Math.round(altFt);
  return out;
}

function shortestAngleDelta(fromDeg, toDeg) {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

function captureSmoothBlends(incomingFlights, nowMs = performance.now()) {
  if (!Array.isArray(incomingFlights)) return;
  for (let i = 0; i < incomingFlights.length; i++) {
    const f = incomingFlights[i];
    if (!f || !f.icao24) continue;
    const prev = state.renderedPos.get(f.icao24);
    if (!prev) continue;
    const dLat = f.lat - prev.lat;
    const dLon = ((((f.lon - prev.lon) % 360) + 540) % 360) - 180;
    const dHdg = shortestAngleDelta(prev.heading || 0, f.heading || 0);
    const dAlt = (f.altitudeFt || 0) - (prev.altitudeFt ?? (f.altitudeFt || 0));
    const hasAltShift = Math.abs(dAlt) > 15 && Math.abs(dAlt) < 4500;
    if (Math.abs(dLat) < 2.5 && Math.abs(dLon) < 2.5 &&
        (Math.abs(dLat) > 0.0004 || Math.abs(dLon) > 0.0004 || Math.abs(dHdg) > 1.2 || hasAltShift)) {
      state.blends.set(f.icao24, {
        offLat: -dLat,
        offLon: -dLon,
        offHdg: -dHdg,
        offAlt: hasAltShift ? -dAlt : 0,
        startMs: nowMs,
        durationMs: 1200
      });
    }
  }
}

function applySmoothBlend(flight, nowMs) {
  const b = state.blends.get(flight.icao24);
  if (!b) return flight;
  const u = (nowMs - b.startMs) / b.durationMs;
  if (u >= 1) {
    state.blends.delete(flight.icao24);
    return flight;
  }
  const rem = (1 - Math.max(0, u)) ** 3; // Cubic ease-out decay 1 -> 0
  let lon = flight.lon + b.offLon * rem;
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;
  const heading = (((flight.heading || 0) + b.offHdg * rem) % 360 + 360) % 360;
  return {
    ...flight,
    lat: flight.lat + b.offLat * rem,
    lon,
    heading,
    altitudeFt: b.offAlt ? Math.max(0, Math.round((flight.altitudeFt || 0) + b.offAlt * rem)) : flight.altitudeFt
  };
}

function recordTrackPoints(flights) {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const f of flights) {
    let hist = state.trackHistory.get(f.icao24);
    if (!hist) {
      hist = [];
      state.trackHistory.set(f.icao24, hist);
    }
    const last = hist[hist.length - 1];
    if (!last || Math.abs(last.lat - f.lat) > 0.004 || Math.abs(last.lon - f.lon) > 0.004) {
      hist.push({ lat: f.lat, lon: f.lon, altFt: f.altitudeFt, ts: nowSec });
      if (hist.length > 50) hist.shift();
    }
    f.track = hist;
  }
}

function matchesCategoryFilter(f, filter) {
  if (!filter) return true;
  const icon = f._iconMeta || (f._iconMeta = classifyAircraftIcon(f));
  if (filter === 'heavy') return icon.kind === 'super_heavy' || icon.kind === 'heavy';
  if (filter === 'cargo') return icon.kind === 'cargo';
  if (filter === 'prop') return icon.kind === 'prop';
  if (filter === 'heli') return icon.kind === 'helicopter';
  if (filter === 'military') return icon.kind === 'military_fighter' || icon.kind === 'military_heavy';
  return true;
}

function updateCategoryFilterUI() {
  document.querySelectorAll('.legend-filter-btn[data-filter]').forEach((btn) => {
    btn.classList.toggle('active', state.categoryFilter === btn.dataset.filter);
  });
  const clearBtn = document.getElementById('clear-filter-btn');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !state.categoryFilter);
  }
  document.querySelectorAll('.mobile-clear-filter-btn').forEach((btn) => {
    btn.classList.toggle('hidden', !state.categoryFilter);
  });
  const mobileLayersBtn = document.getElementById('mobile-layers-btn');
  if (mobileLayersBtn) {
    mobileLayersBtn.classList.toggle('has-filter', Boolean(state.categoryFilter));
  }
}

function renderEmergencyBanner() {
  if (!emergencyBannerEl) return;
  const emergencies = state.rawFlights.filter(
    (f) => f.squawk && EMERGENCY_SQUAWK_CODES.has(f.squawk)
  );
  if (emergencies.length === 0) {
    emergencyBannerEl.classList.add('hidden');
    emergencyBannerEl.innerHTML = '';
    return;
  }
  const chips = emergencies.slice(0, 4).map((f) => {
    const label = t(`emergencyShort${f.squawk}`);
    return `<button type="button" class="emergency-chip" data-icao="${escapeHtml(f.icao24)}">🚨 ${escapeHtml(f.squawk)} ${escapeHtml(f.callsign || f.icao24)} (${escapeHtml(label)})</button>`;
  }).join('');
  emergencyBannerEl.innerHTML = `<span>${escapeHtml(t('emergencyBannerTitle'))}</span>${chips}`;
  emergencyBannerEl.classList.remove('hidden');
  emergencyBannerEl.querySelectorAll('.emergency-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectFlight(btn.dataset.icao, true);
    });
  });
}

function matchesAltitudeFilter(f, altFilter) {
  if (!altFilter || altFilter === 'all') return true;
  const alt = f.altitudeFt || 0;
  if (altFilter === 'low') return alt < 15000;
  if (altFilter === 'mid') return alt >= 15000 && alt < 28000;
  if (altFilter === 'high') return alt >= 28000;
  if (altFilter === 'vertical') return Math.abs(f.verticalRateFpm || 0) >= 350;
  return true;
}

function applySearchFilter() {
  const q = state.searchQuery.trim();
  let base = state.rawFlights;

  if (state.categoryFilter) {
    base = base.filter((f) => matchesCategoryFilter(f, state.categoryFilter));
  }
  if (state.altFilter && state.altFilter !== 'all') {
    base = base.filter((f) => matchesAltitudeFilter(f, state.altFilter));
  }
  if (state.watchOnly) {
    base = base.filter((f) => isFlightWatched(f));
  }

  if (!q) {
    state.flights = base;
    state.matchingAirports = [];
  } else {
    state.flights = base.filter((f) => matchesFlightQuery(f, q));
    state.matchingAirports = matchAirportsQuery(state.airports, q, 4);
  }
  flightCountEl.textContent = formatNumber(state.flights.length);
  renderEmergencyBanner();
  if (state.panelMode === 'list') renderFlightList();
  if (state.panelMode === 'detail' && state.selectedIcao) renderFlightDetail();
  if (state.panelMode === 'airport' && state.selectedAirport) renderAirportDetail();
}

function setPanelMode(mode, { restoreFocus = false } = {}) {
  const prevMode = state.panelMode;
  state.panelMode = mode;
  const mobileListBtn = document.getElementById('mobile-list-btn');
  if (sidePanelEl) {
    sidePanelEl.style.transform = '';
    sidePanelEl.style.transition = '';
  }
  if (mode === 'none') {
    document.body.classList.remove('sheet-open');
    sidePanelEl.classList.add('hidden');
    listViewEl.classList.add('hidden');
    detailViewEl.classList.add('hidden');
    if (airportViewEl) airportViewEl.classList.add('hidden');
    if (mobileListBtn) mobileListBtn.classList.remove('active');
    if (restoreFocus && state.lastFocusBeforePanel && typeof state.lastFocusBeforePanel.focus === 'function') {
      const target = state.lastFocusBeforePanel;
      state.lastFocusBeforePanel = null;
      if (target.isConnected && target !== document.body && target.offsetParent !== null) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          // Ignore focus errors
        }
      }
    }
    return;
  }
  if (prevMode === 'none') {
    const active = document.activeElement;
    if (active && active !== document.body && active !== canvas) {
      state.lastFocusBeforePanel = active;
    }
  }
  document.body.classList.add('sheet-open');
  sidePanelEl.classList.remove('hidden');
  listViewEl.classList.toggle('hidden', mode !== 'list');
  detailViewEl.classList.toggle('hidden', mode !== 'detail');
  if (airportViewEl) airportViewEl.classList.toggle('hidden', mode !== 'airport');
  if (mobileListBtn) mobileListBtn.classList.toggle('active', mode === 'list');
  if (mode === 'list') renderFlightList();
  if (mode === 'detail') renderFlightDetail();
  if (mode === 'airport') renderAirportDetail();
}

function stopSelectedTracker() {
  if (state.selectedTrackTimer) {
    clearInterval(state.selectedTrackTimer);
    state.selectedTrackTimer = null;
  }
}

async function pollSelectedFlightHighFreq(icao24) {
  if (!state.backendAvailable || document.hidden || state.selectedIcao !== icao24) return;
  if (Date.now() < state.singleTrackRateLimitUntilMs) return;
  try {
    const res = await fetch(apiUrl(`/api/flights/${encodeURIComponent(icao24)}?live=1`));
    if (res.status === 429) {
      const retrySec = Math.max(5, Number(res.headers?.get?.('retry-after')) || 20);
      state.singleTrackRateLimitUntilMs = Date.now() + retrySec * 1000;
      return;
    }
    if (!res.ok || state.selectedIcao !== icao24) return;
    const data = await res.json();
    const fresh = data?.flight;
    if (!fresh || fresh.icao24 !== icao24) return;

    const nowMs = performance.now();
    fresh._syncMs = nowMs;
    if (Array.isArray(data.track) && data.track.length > 0) {
      const existing = state.trackHistory.get(icao24) || [];
      if (data.track.length > existing.length) {
        state.trackHistory.set(icao24, data.track.slice(-60));
      }
    }
    recordTrackPoints([fresh]);
    captureSmoothBlends([fresh], nowMs);

    const rawIdx = state.rawFlights.findIndex((item) => item.icao24 === icao24);
    if (rawIdx >= 0) {
      state.rawFlights[rawIdx] = { ...state.rawFlights[rawIdx], ...fresh };
    }
    const visIdx = state.flights.findIndex((item) => item.icao24 === icao24);
    if (visIdx >= 0) {
      state.flights[visIdx] = { ...state.flights[visIdx], ...fresh };
    }
    if (state.panelMode === 'detail' && state.selectedIcao === icao24) {
      renderFlightDetail();
    }
  } catch {
    // Non-fatal; 6s global feed remains active
  }
}

function startSelectedTracker(icao24) {
  stopSelectedTracker();
  if (!icao24 || !state.backendAvailable) return;
  pollSelectedFlightHighFreq(icao24);
  const jitterMs = Math.round(5500 + Math.random() * 1000);
  state.selectedTrackTimer = setInterval(() => {
    pollSelectedFlightHighFreq(icao24);
  }, jitterMs);
}

function resolveAirportRecord(endpoint, codeFallback = '') {
  const candidates = [
    endpoint?.iata,
    endpoint?.icao,
    codeFallback
  ]
    .map((c) => String(c || '').trim().toUpperCase())
    .filter((c) => /^[A-Z0-9]{3,4}$/.test(c));

  for (const code of candidates) {
    const known = state.airports.find(
      (a) => String(a.iata || '').toUpperCase() === code || String(a.icao || '').toUpperCase() === code
    );
    if (known) return known;
  }

  if (endpoint && typeof endpoint.lat === 'number' && typeof endpoint.lon === 'number') {
    const primaryCode = candidates[0] || '---';
    const icaoCode = candidates.find((c) => c.length === 4) || endpoint.icao || primaryCode;
    return {
      iata: endpoint.iata || primaryCode,
      icao: icaoCode,
      name: endpoint.name || endpoint.city || primaryCode,
      en: endpoint.name || endpoint.city || primaryCode,
      city: endpoint.city || null,
      lat: endpoint.lat,
      lon: endpoint.lon
    };
  }
  return null;
}

function selectFlight(icao24, fly = true, { fromAirport = null } = {}) {
  state.previousAirport = fromAirport || null;
  state.previousFlightIcao = null;
  state.selectedAirport = null;
  globe.selectedAirportIata = null;
  state.selectedIcao = icao24;
  globe.setSelectedFlight(icao24, fly);
  setPanelMode('detail');
  renderFlightDetail();
  const f = state.rawFlights.find((item) => item.icao24 === icao24);
  if (f) fetchFlightEnrichment(f);
  startSelectedTracker(icao24);
}

async function fetchAirportMetarClient(airport) {
  const code = (airport.icao || airport.iata || '').toUpperCase();
  if (!code) return;
  const cached = state.metarCache.get(code);
  if (cached && Date.now() - cached.at < 5 * 60_000) {
    renderAirportDetail();
    return;
  }
  state.metarCache.set(code, { at: Date.now(), loading: true, metar: null, error: null });
  renderAirportDetail();
  try {
    let data = null;
    if (state.backendAvailable) {
      const res = await fetch(apiUrl(`/api/weather/metar?icao=${encodeURIComponent(code)}`));
      if (res.ok) data = await res.json();
    }
    if (data?.ok && data.metar) {
      state.metarCache.set(code, { at: Date.now(), loading: false, metar: data.metar, error: null });
    } else {
      state.metarCache.set(code, { at: Date.now(), loading: false, metar: null, errorKey: 'metarNoInfo', error: null });
    }
  } catch {
    state.metarCache.set(code, { at: Date.now(), loading: false, metar: null, errorKey: 'metarConnectErr', error: null });
  }
  if (state.panelMode === 'airport' && state.selectedAirport?.iata === airport.iata) {
    renderAirportDetail();
  }
}

function selectAirport(airport, fly = true, { fromFlightIcao = null } = {}) {
  if (!airport) return;
  state.previousFlightIcao = fromFlightIcao || null;
  state.previousAirport = null;
  state.selectedIcao = null;
  state.followSelected = false;
  stopSelectedTracker();
  globe.setSelectedFlight(null, false);
  globe.selectedAirportIata = airport.iata;
  state.selectedAirport = airport;
  if (fly && typeof airport.lat === 'number' && typeof airport.lon === 'number') {
    globe.flyTo(airport.lat, airport.lon, Math.max(globe.targetZoom, 3.2));
  }
  setPanelMode('airport');
  fetchAirportMetarClient(airport);
}

function renderAirportDetail() {
  const apt = state.selectedAirport;
  if (!apt || !airportViewEl) return;

  const backFlightBtn = document.getElementById('back-to-flight-btn');
  if (backFlightBtn) {
    const prevFlight = state.previousFlightIcao
      ? state.rawFlights.find((item) => item.icao24 === state.previousFlightIcao)
      : null;
    if (prevFlight) {
      backFlightBtn.textContent = t('backToFlight', { callsign: prevFlight.iataFlight || prevFlight.callsign || prevFlight.icao24.toUpperCase() });
      backFlightBtn.classList.remove('hidden');
    } else {
      backFlightBtn.classList.add('hidden');
    }
  }

  document.getElementById('airport-code').textContent = apt.iata || '---';
  document.getElementById('airport-icao').textContent = apt.icao || '----';
  document.getElementById('airport-name').textContent = `${locAirportName(apt)}${apt.city && apt.city !== locAirportName(apt) ? ` · ${apt.city}` : ''}`;

  const code = (apt.icao || apt.iata || '').toUpperCase();
  const mState = state.metarCache.get(code);
  const fltCatEl = document.getElementById('airport-fltcat');
  const obsTimeEl = document.getElementById('metar-obs-time');
  const tempEl = document.getElementById('metar-temp');
  const windEl = document.getElementById('metar-wind');
  const visEl = document.getElementById('metar-vis');
  const qnhEl = document.getElementById('metar-qnh');
  const rawEl = document.getElementById('metar-raw');

  if (!mState || mState.loading) {
    fltCatEl.textContent = 'METAR';
    fltCatEl.className = 'phase-tag';
    obsTimeEl.textContent = t('statusLookingUp');
    tempEl.textContent = '--';
    windEl.textContent = '--';
    visEl.textContent = '--';
    qnhEl.textContent = '--';
    rawEl.textContent = t('metarLoading');
  } else if (mState.metar) {
    const m = mState.metar;
    fltCatEl.textContent = m.fltCat || 'METAR';
    fltCatEl.className = `phase-tag ${m.fltCat === 'VFR' ? 'climbing' : (m.fltCat === 'IFR' || m.fltCat === 'LIFR' ? 'emergency' : '')}`;
    obsTimeEl.textContent = m.obsTime ? `${String(m.obsTime).slice(11, 16)} UTC` : t('metarLatest');
    tempEl.textContent = m.tempC != null
      ? `${m.tempC}°C${m.dewpC != null ? ` / ${m.dewpC}°C` : ''}`
      : '--';
    windEl.textContent = m.wspd != null
      ? `${m.wdir != null ? `${m.wdir}° ` : ''}${m.wspd}kt${m.wgst ? ` G${m.wgst}` : ''}`
      : t('metarCalm');
    visEl.textContent = m.visib ? `${m.visib} SM` : '--';
    qnhEl.textContent = m.altimHpa != null ? `${m.altimHpa} hPa` : '--';
    rawEl.textContent = m.rawOb || t('metarNoRaw');
  } else {
    fltCatEl.textContent = 'METAR';
    fltCatEl.className = 'phase-tag';
    obsTimeEl.textContent = t('metarUnavailable');
    tempEl.textContent = '--';
    windEl.textContent = '--';
    visEl.textContent = '--';
    qnhEl.textContent = '--';
    rawEl.textContent = mState.errorKey ? t(mState.errorKey) : (mState.error || t('metarNoInfo'));
  }

  // Gather route-matched flights + nearby live flights within 180 km
  const iata = (apt.iata || '').toUpperCase();
  const icao = (apt.icao || '').toUpperCase();
  const matched = [];
  for (let i = 0; i < state.rawFlights.length; i++) {
    const f = state.rawFlights[i];
    const distKm = haversineKm(apt.lat, apt.lon, f.lat, f.lon);
    const orig = String(f.origin || '').toUpperCase();
    const dest = String(f.destination || '').toUpperCase();
    const isArr = (iata && dest === iata) || (icao && dest === icao);
    const isDep = (iata && orig === iata) || (icao && orig === icao);
    if (isArr || isDep || distKm <= 180) {
      matched.push({ f, distKm, role: isArr ? 'arr' : (isDep ? 'dep' : 'near') });
    }
  }
  matched.sort((a, b) => {
    const pA = a.role === 'near' ? 1 : 0;
    const pB = b.role === 'near' ? 1 : 0;
    if (pA !== pB) return pA - pB;
    return a.distKm - b.distKm;
  });

  const dirFilter = state.airportDirFilter || 'all';
  const filteredMatched = dirFilter === 'all' ? matched : matched.filter((m) => m.role === dirFilter);
  document.querySelectorAll('.apt-filter-btn[data-apt-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.aptFilter === dirFilter);
  });

  document.getElementById('airport-flights-count').textContent = t('airportFlightsCount', { n: filteredMatched.length });
  const listEl = document.getElementById('airport-flights-list');
  if (filteredMatched.length === 0) {
    listEl.innerHTML = `<div class="empty-state">${t('airportFlightsEmpty')}</div>`;
    return;
  }
  listEl.innerHTML = filteredMatched.slice(0, 60).map(({ f, distKm, role }) => {
    const country = resolveAircraftCountry(f.icao24, f.registration, f.originCountry);
    const csInfo = decodeCallsign(f.callsign);
    const title = csInfo?.iataFlight && csInfo.iataFlight !== f.callsign
      ? `${country.flag} ${csInfo.iataFlight} (${f.callsign})`
      : `${country.flag} ${f.callsign || f.icao24}`;
    const pill = role === 'arr'
      ? `<span class="apt-dir-pill arr">${escapeHtml(t('aptArrival'))}</span>`
      : (role === 'dep'
        ? `<span class="apt-dir-pill dep">${escapeHtml(t('aptDeparture'))}</span>`
        : `<span class="apt-dir-pill near">${Math.round(distKm)}km</span>`);
    const sub = f.origin && f.destination
      ? `${f.origin} → ${f.destination} · ${f.aircraftType || 'ADS-B'}`
      : `${locAirline(csInfo) || locCountry(country)} · ${f.aircraftType || 'ADS-B'}`;
    return `
      <button type="button" class="flight-row" data-icao="${escapeHtml(f.icao24)}">
        <div class="flight-row-main">
          <div class="flight-row-callsign">${escapeHtml(title)}${pill}</div>
          <div class="flight-row-route">${escapeHtml(sub)}</div>
        </div>
        <div class="flight-row-meta">
          <strong>${formatNumber(f.altitudeFt)} ft</strong>
          <span>${f.speedKts} kts</span>
        </div>
      </button>
    `;
  }).join('');

  listEl.querySelectorAll('.flight-row').forEach((row) => {
    row.addEventListener('click', () => {
      selectFlight(row.dataset.icao, true, { fromAirport: apt });
    });
  });
}

function getCategoryLabel(cat) {
  if (!cat) return null;
  const key = `cat${cat}`;
  const translated = t(key);
  return translated !== key ? translated : cat;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function compassDir(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function getFlightPhase(f) {
  if (f.squawk === '7700' || f.emergency === 'general') return { label: t('phaseEmergency7700'), cls: 'emergency' };
  if (f.squawk === '7600') return { label: t('phaseEmergency7600'), cls: 'emergency' };
  if (f.squawk === '7500') return { label: t('phaseEmergency7500'), cls: 'emergency' };
  if (f.onGround) return { label: t('phaseGround'), cls: '' };
  const vr = f.verticalRateFpm || 0;
  const alt = f.altitudeFt || 0;
  if (vr > 350) return { label: alt < 10000 ? t('phaseTakeoff') : t('phaseClimbing'), cls: 'climbing' };
  if (vr < -350) return { label: alt < 10000 ? t('phaseApproach') : t('phaseDescending'), cls: 'descending' };
  if (alt >= 18000) return { label: t('phaseCruise', { fl: Math.round(alt / 100) }), cls: '' };
  return { label: t('phaseAirborne'), cls: '' };
}

function formatSquawkText(sqk, emergency) {
  if (!sqk || sqk === '----') return 'SQK ----';
  if (sqk === '7700') return t('sqk7700');
  if (sqk === '7600') return t('sqk7600');
  if (sqk === '7500') return t('sqk7500');
  if (emergency) return `SQK ${sqk} · ${emergency}`;
  return `SQK ${sqk}`;
}

function formatDurationLocal(minutes) {
  return formatDurationI18n(minutes);
}

function applyEnrichmentToFlight(f) {
  const info = state.enrichmentCache.get(f.icao24);
  if (!info || !info.flightroute) return f;
  const orig = info.flightroute.origin;
  const dest = info.flightroute.destination;
  if (orig && dest && typeof orig.lat === 'number' && typeof dest.lat === 'number') {
    const totalKm = Math.max(1, haversineKm(orig.lat, orig.lon, dest.lat, dest.lon));
    const flownKm = haversineKm(orig.lat, orig.lon, f.lat, f.lon);
    const remainKm = haversineKm(f.lat, f.lon, dest.lat, dest.lon);
    const progress = Math.max(0.02, Math.min(0.98, flownKm / (flownKm + remainKm || totalKm)));
    return {
      ...f,
      origin: orig.iata || orig.icao,
      destination: dest.iata || dest.icao,
      originCoords: [orig.lat, orig.lon],
      destCoords: [dest.lat, dest.lon],
      progress
    };
  }
  return f;
}

async function fetchHexDbAirportClient(icao) {
  try {
    const res = await fetch(`https://hexdb.io/api/v1/airport/icao/${encodeURIComponent(icao)}`);
    if (!res.ok) return { iata: icao, icao, name: icao, city: null, lat: null, lon: null };
    const ap = await res.json();
    return {
      iata: ap.iata || ap.icao || icao,
      icao: ap.icao || icao,
      name: ap.airport || icao,
      city: ap.region_name || ap.airport || null,
      lat: typeof ap.latitude === 'number' ? ap.latitude : null,
      lon: typeof ap.longitude === 'number' ? ap.longitude : null
    };
  } catch {
    return { iata: icao, icao, name: icao, city: null, lat: null, lon: null };
  }
}

async function fetchFlightEnrichment(flight) {
  const icao = flight.icao24;
  if (!icao || state.enrichmentCache.has(icao) || state.enrichmentPending.has(icao)) return;
  state.enrichmentPending.add(icao);
  if (state.selectedIcao === icao && state.panelMode === 'detail') {
    renderFlightDetail();
  }

  try {
    let data = null;
    if (state.backendAvailable) {
      const cleanCall = String(flight.callsign || '').trim().toUpperCase();
      const enrichPath = cleanCall
        ? `/api/enrich/${encodeURIComponent(icao)}?callsign=${encodeURIComponent(cleanCall)}`
        : `/api/enrich/${encodeURIComponent(icao)}`;
      const res = await fetch(apiUrl(enrichPath));
      if (res.ok) data = await res.json();
    } else {
      // Static GitHub Pages fallback: query CORS-open adsbdb.com + hexdb.io directly
      const call = (flight.callsign || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
      let aircraft = null;
      let flightroute = null;
      let photo = null;

      try {
        const url = call && call.toLowerCase() !== icao
          ? `https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(icao.toUpperCase())}?callsign=${encodeURIComponent(call)}`
          : `https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(icao.toUpperCase())}`;
        const res = await fetch(url);
        if (res.ok) {
          const raw = await res.json();
          const r = raw?.response || {};
          const ac = r.aircraft && typeof r.aircraft === 'object' ? r.aircraft : null;
          const fr = r.flightroute && typeof r.flightroute === 'object' ? r.flightroute : null;
          if (ac) {
            aircraft = {
              type: ac.type,
              icaoType: ac.icao_type,
              manufacturer: ac.manufacturer,
              registration: ac.registration,
              owner: ac.registered_owner,
              ownerCountry: ac.registered_owner_country_name
            };
            if (ac.url_photo || ac.url_photo_thumbnail) {
              photo = { url: ac.url_photo || ac.url_photo_thumbnail, credit: 'adsbdb' };
            }
          }
          if (fr) {
            flightroute = {
              callsignIata: fr.callsign_iata,
              airline: fr.airline,
              origin: fr.origin ? {
                iata: fr.origin.iata_code || fr.origin.icao_code,
                icao: fr.origin.icao_code,
                name: fr.origin.name,
                city: fr.origin.municipality,
                lat: fr.origin.latitude,
                lon: fr.origin.longitude
              } : null,
              destination: fr.destination ? {
                iata: fr.destination.iata_code || fr.destination.icao_code,
                icao: fr.destination.icao_code,
                name: fr.destination.name,
                city: fr.destination.municipality,
                lat: fr.destination.latitude,
                lon: fr.destination.longitude
              } : null
            };
          }
        }
      } catch {
        // Fallback to hexdb below
      }

      if (!flightroute && call && call.toLowerCase() !== icao) {
        try {
          const rHex = await fetch(`https://hexdb.io/api/v1/route/icao/${encodeURIComponent(call)}`);
          if (rHex.ok) {
            const jHex = await rHex.json();
            const legs = String(jHex?.route || '').split('-').map((s) => s.trim().toUpperCase()).filter(Boolean);
            if (legs.length >= 2) {
              const [origin, destination] = await Promise.all([
                fetchHexDbAirportClient(legs[0]),
                fetchHexDbAirportClient(legs[legs.length - 1])
              ]);
              flightroute = { callsignIata: null, airline: null, origin, destination };
            }
          }
        } catch {
          // Ignore
        }
      }

      data = { ok: Boolean(aircraft || flightroute || photo), aircraft, flightroute, photo };
    }

    state.enrichmentCache.set(icao, data || { ok: false, aircraft: null, flightroute: null, photo: null });
  } catch {
    state.enrichmentCache.set(icao, { ok: false, aircraft: null, flightroute: null, photo: null });
  } finally {
    state.enrichmentPending.delete(icao);
    if (state.selectedIcao === icao && state.panelMode === 'detail') {
      renderFlightDetail();
    }
    if (state.panelMode === 'list') {
      renderFlightList();
    }
  }
}

function renderFlightList() {
  const cLat = globe.camLat;
  const cLon = ((((globe.camLon + 180) % 360) + 360) % 360) - 180;
  const sortMode = state.listSort || 'nearest';
  const sorted = [...state.flights].sort((a, b) => {
    const wa = isFlightWatched(a) ? 1 : 0;
    const wb = isFlightWatched(b) ? 1 : 0;
    if (wb !== wa) return wb - wa;
    if (sortMode === 'alt_desc') return (b.altitudeFt || 0) - (a.altitudeFt || 0);
    if (sortMode === 'speed_desc') return (b.speedKts || 0) - (a.speedKts || 0);
    if (sortMode === 'callsign') return String(a.callsign || a.icao24).localeCompare(String(b.callsign || b.icao24));
    const da = (a.lat - cLat) ** 2 + (a.lon - cLon) ** 2;
    const db = (b.lat - cLat) ** 2 + (b.lon - cLon) ** 2;
    return da - db;
  });
  const topFlights = sorted.slice(0, 150);
  const matchedAirports = state.searchQuery.trim() ? state.matchingAirports : [];

  if (state.flights.length === 0 && matchedAirports.length === 0) {
    listSubtitleEl.textContent = t('listEmptySub');
    listContainerEl.innerHTML = `<p class="panel-subtitle">${escapeHtml(t('listEmptyBody'))}</p>`;
    return;
  }

  if (matchedAirports.length > 0 && state.flights.length > 0) {
    listSubtitleEl.textContent = t('listAirportAndFlightsSummary', {
      airports: matchedAirports.length,
      shown: topFlights.length,
      total: formatNumber(state.flights.length)
    });
  } else if (matchedAirports.length > 0) {
    listSubtitleEl.textContent = t('listAirportsOnlySummary', { airports: matchedAirports.length });
  } else {
    listSubtitleEl.textContent = state.searchQuery
      ? t('listSearchSummary', { total: formatNumber(state.flights.length), shown: topFlights.length })
      : t('listLiveSummary', { total: formatNumber(state.flights.length), shown: topFlights.length });
  }

  const airportRowsHtml = matchedAirports
    .map((apt) => {
      const codePair = apt.icao && apt.icao !== apt.iata ? `${apt.iata} · ${apt.icao}` : apt.iata;
      const locName = locAirportName(apt);
      const subStr = apt.city && apt.city !== locName ? `${locName} · ${apt.city}` : locName;
      return `
        <button type="button" class="airport-search-row" data-apt-iata="${escapeHtml(apt.iata)}">
          <div class="flight-row-main">
            <span class="flight-row-callsign"><span class="airport-badge">${escapeHtml(t('airportSearchBadge'))}</span>${escapeHtml(codePair)}</span>
            <span class="flight-row-sub">${escapeHtml(subStr)}</span>
          </div>
          <span class="airport-board-action">${escapeHtml(t('airportBoardAction'))}</span>
        </button>
      `;
    })
    .join('');

  const flightRowsHtml = topFlights
    .map((f) => {
      const selectedClass = f.icao24 === state.selectedIcao ? ' selected' : '';
      const country = resolveAircraftCountry(f.icao24, f.registration, f.originCountry);
      const csInfo = decodeCallsign(f.callsign);
      const enriched = state.enrichmentCache.get(f.icao24);
      const iataCode = enriched?.flightroute?.callsignIata || f.iataFlight || csInfo?.iataFlight;
      const callLabel = iataCode && iataCode !== f.callsign ? `${iataCode} · ${f.callsign}` : f.callsign;
      const route = enriched?.flightroute;
      const routeStr = route?.origin && route?.destination
        ? `${route.origin.iata || route.origin.icao} → ${route.destination.iata || route.destination.icao}`
        : (f.origin && f.destination ? `${f.origin} → ${f.destination}` : null);
      const airlineStr = locAirline(csInfo) || enriched?.flightroute?.airline?.name || f.airlineName || null;
      const subParts = [routeStr, airlineStr, locCountry(country)].filter(Boolean);
      const watchBadge = isFlightWatched(f) ? '<span class="watch-star-badge" aria-label="Watched">★</span>' : '';
      return `
        <button type="button" class="flight-row${selectedClass}" data-icao="${escapeHtml(f.icao24)}">
          <div class="flight-row-main">
            <span class="flight-row-callsign">${country.flag} ${escapeHtml(callLabel)}${watchBadge} <span class="muted">${escapeHtml(f.aircraftType)}</span></span>
            <span class="flight-row-sub">${escapeHtml(subParts.join(' · '))}</span>
          </div>
          <div class="flight-row-metrics">
            <div>${formatNumber(f.altitudeFt)} ft</div>
            <div class="muted">${f.speedKts} kts</div>
          </div>
        </button>
      `;
    })
    .join('');

  listContainerEl.innerHTML = airportRowsHtml + flightRowsHtml;

  listContainerEl.querySelectorAll('.airport-search-row').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.aptIata;
      const apt = state.airports.find((a) => a.iata === code);
      if (apt) selectAirport(apt, true);
    });
  });

  listContainerEl.querySelectorAll('.flight-row').forEach((btn) => {
    btn.addEventListener('click', () => selectFlight(btn.dataset.icao, true));
  });
}

function renderLiveAltitudeChart(flight) {
  const svg = document.getElementById('altitude-profile-svg');
  const track = state.trackHistory.get(flight.icao24) || [{ altFt: flight.altitudeFt }];
  const maxAlt = Math.max(42000, ...track.map((p) => p.altFt || 0));

  if (track.length === 1) {
    const y = 52 - Math.min(1, (flight.altitudeFt || 0) / maxAlt) * 40;
    svg.innerHTML = `
      <line x1="14" y1="52" x2="266" y2="52" stroke="rgba(148,184,218,0.22)" stroke-width="1"/>
      <line x1="14" y1="${y.toFixed(1)}" x2="266" y2="${y.toFixed(1)}" stroke="rgba(56,189,248,0.45)" stroke-dasharray="3 3" stroke-width="1.2"/>
      <circle cx="258" cy="${y.toFixed(1)}" r="4" fill="#fbbf24" stroke="#091322" stroke-width="1.5"/>
      <text x="16" y="14" fill="#6c859e" font-size="10" font-family="ui-monospace, monospace">${escapeHtml(t('profileAccumulating'))}</text>
    `;
    return;
  }

  const pts = track.map((pt, idx) => {
    const x = 14 + (idx / (track.length - 1)) * 252;
    const y = 52 - Math.min(1, Math.max(0, (pt.altFt || 0) / maxAlt)) * 40;
    return [x, y];
  });
  const lineD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L ${pts[pts.length - 1][0].toFixed(1)} 52 L 14 52 Z`;
  const last = pts[pts.length - 1];

  svg.innerHTML = `
    <defs>
      <linearGradient id="liveAltGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.34"/>
        <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02"/>
      </linearGradient>
    </defs>
    <line x1="14" y1="52" x2="266" y2="52" stroke="rgba(148,184,218,0.22)" stroke-width="1"/>
    <path d="${areaD}" fill="url(#liveAltGrad)"/>
    <path d="${lineD}" fill="none" stroke="#38bdf8" stroke-width="1.8"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4" fill="#fbbf24" stroke="#091322" stroke-width="1.5"/>
  `;
}

function renderFlightDetail() {
  const f = state.rawFlights.find((item) => item.icao24 === state.selectedIcao);
  if (!f) return;

  const backAptBtn = document.getElementById('back-to-airport-btn');
  if (backAptBtn) {
    if (state.previousAirport) {
      backAptBtn.textContent = t('backToAirport', { code: state.previousAirport.iata || state.previousAirport.icao });
      backAptBtn.classList.remove('hidden');
    } else {
      backAptBtn.classList.add('hidden');
    }
  }

  const enriched = state.enrichmentCache.get(f.icao24);
  const isPending = state.enrichmentPending.has(f.icao24);
  const acInfo = enriched?.aircraft;
  const routeInfo = enriched?.flightroute;
  const photoInfo = enriched?.photo;
  const csInfo = decodeCallsign(f.callsign);

  const icaoType = acInfo?.icaoType || f.aircraftType || 'ADS-B';
  const regDisplay = acInfo?.registration || f.registration || '---';
  const country = resolveAircraftCountry(
    f.icao24,
    regDisplay,
    acInfo?.ownerCountry || routeInfo?.airline?.country || f.originCountry
  );
  const iataFlight = routeInfo?.callsignIata || f.iataFlight || csInfo?.iataFlight;
  const airlineDisplay = locAirline(csInfo)
    || routeInfo?.airline?.name
    || acInfo?.owner
    || f.airlineName
    || t('civilianAircraft');
  const countryDisplay = `${country.flag} ${locCountry(country)}`;

  document.getElementById('detail-callsign').textContent = iataFlight && iataFlight !== f.callsign
    ? `${iataFlight} · ${f.callsign}`
    : f.callsign;
  document.getElementById('detail-aircraft-type').textContent = icaoType;
  document.getElementById('detail-country-pill').textContent = countryDisplay;
  document.getElementById('detail-airline').textContent = airlineDisplay;

  // Flight Phase Badge
  const phase = getFlightPhase(f);
  const phaseEl = document.getElementById('detail-phase');
  phaseEl.textContent = phase.label;
  phaseEl.className = `phase-tag${phase.cls ? ' ' + phase.cls : ''}`;

  // Real Origin -> Destination Route Card (always visible, clickable endpoints)
  const routeCardEl = document.getElementById('detail-route-card');
  const originBtnEl = document.getElementById('detail-origin-btn');
  const destBtnEl = document.getElementById('detail-dest-btn');
  const effectiveOrigin = routeInfo?.origin || (f.origin && f.originCoords ? { iata: f.origin, city: t('routeOriginFallback'), lat: f.originCoords[0], lon: f.originCoords[1] } : (f.origin ? { iata: f.origin } : null));
  const effectiveDest = routeInfo?.destination || (f.destination && f.destCoords ? { iata: f.destination, city: t('routeDestFallback'), lat: f.destCoords[0], lon: f.destCoords[1] } : (f.destination ? { iata: f.destination } : null));

  state.routeOriginAirport = effectiveOrigin ? resolveAirportRecord(effectiveOrigin, f.origin) : null;
  state.routeDestAirport = effectiveDest ? resolveAirportRecord(effectiveDest, f.destination) : null;
  if (originBtnEl) originBtnEl.disabled = !state.routeOriginAirport;
  if (destBtnEl) destBtnEl.disabled = !state.routeDestAirport;

  if (effectiveOrigin && effectiveDest) {
    const o = effectiveOrigin;
    const d = effectiveDest;
    routeCardEl.classList.remove('unavailable');
    document.getElementById('detail-origin-iata').textContent = o.iata || o.icao || '---';
    document.getElementById('detail-origin-city').textContent = o.city || o.name || (state.routeOriginAirport ? locAirportName(state.routeOriginAirport) : t('routeOriginFallback'));
    document.getElementById('detail-dest-iata').textContent = d.iata || d.icao || '---';
    document.getElementById('detail-dest-city').textContent = d.city || d.name || (state.routeDestAirport ? locAirportName(state.routeDestAirport) : t('routeDestFallback'));

    const oLat = typeof o.lat === 'number' ? o.lat : state.routeOriginAirport?.lat;
    const oLon = typeof o.lon === 'number' ? o.lon : state.routeOriginAirport?.lon;
    const dLat = typeof d.lat === 'number' ? d.lat : state.routeDestAirport?.lat;
    const dLon = typeof d.lon === 'number' ? d.lon : state.routeDestAirport?.lon;

    if (typeof oLat === 'number' && typeof dLat === 'number') {
      const totalKm = Math.max(1, haversineKm(oLat, oLon, dLat, dLon));
      const flownKm = haversineKm(oLat, oLon, f.lat, f.lon);
      const remainKm = Math.round(haversineKm(f.lat, f.lon, dLat, dLon));
      const pct = Math.max(2, Math.min(98, Math.round((flownKm / (flownKm + remainKm || totalKm)) * 100)));
      const etaMin = f.speedKmh > 120 ? Math.round((remainKm / f.speedKmh) * 60) : 0;
      document.getElementById('detail-route-progress').style.width = `${pct}%`;
      document.getElementById('detail-route-eta').textContent = etaMin > 0
        ? t('routeRemain', { km: formatNumber(remainKm), dur: formatDurationLocal(etaMin) })
        : t('routeTotal', { km: formatNumber(Math.round(totalKm)) });
    } else {
      document.getElementById('detail-route-progress').style.width = '50%';
      document.getElementById('detail-route-eta').textContent = t('routeActive');
    }
  } else if (isPending || !enriched) {
    routeCardEl.classList.remove('unavailable');
    document.getElementById('detail-origin-iata').textContent = '...';
    document.getElementById('detail-origin-city').textContent = t('routeLookupShort');
    document.getElementById('detail-dest-iata').textContent = '...';
    document.getElementById('detail-dest-city').textContent = t('routeLookupShort');
    document.getElementById('detail-route-progress').style.width = '30%';
    document.getElementById('detail-route-eta').textContent = t('routeLookupLong');
  } else {
    routeCardEl.classList.add('unavailable');
    document.getElementById('detail-origin-iata').textContent = t('routeUnavailableCode');
    document.getElementById('detail-origin-city').textContent = t('routeUnavailableOrigin');
    document.getElementById('detail-dest-iata').textContent = t('routeUnavailableCode');
    document.getElementById('detail-dest-city').textContent = t('routeUnavailableDest');
    document.getElementById('detail-route-progress').style.width = '0%';
    document.getElementById('detail-route-eta').textContent = t('routeUnavailableNote');
  }

  // Aircraft Photo Card
  const photoCardEl = document.getElementById('detail-photo-card');
  const photoImgEl = document.getElementById('detail-photo-img');
  if (photoInfo?.url) {
    if (photoImgEl.dataset.src !== photoInfo.url) {
      photoImgEl.dataset.src = photoInfo.url;
      photoImgEl.dataset.failed = '';
      photoImgEl.src = photoInfo.url;
      photoImgEl.onerror = () => {
        photoImgEl.dataset.failed = '1';
        photoCardEl.classList.add('hidden');
      };
    }
    const fullModel = [acInfo?.manufacturer, acInfo?.type].filter(Boolean).join(' ') || f.aircraftLabel || icaoType;
    document.getElementById('detail-photo-model').textContent = `${fullModel} · ${regDisplay}`;
    document.getElementById('detail-photo-credit').textContent = photoInfo.credit || '';
    if (photoImgEl.dataset.failed === '1') {
      photoCardEl.classList.add('hidden');
    } else {
      photoCardEl.classList.remove('hidden');
    }
  } else {
    photoCardEl.classList.add('hidden');
  }

  // Source & Signal Age
  document.getElementById('detail-source').textContent = f.source === 'adsblol'
    ? 'adsb.lol Live ADS-B'
    : (f.source === 'adsbfi'
      ? 'adsb.fi Open Data'
      : (f.source === 'avioadsb'
        ? 'AvioADSB Oceanic Datalink'
        : (f.source === 'flyitaly' ? 'FlyItalyADSB' : 'OpenSky Network')));
  document.getElementById('detail-contact-age').textContent = formatAge(f.lastContact);

  // Core Telemetry Grid
  const altSub = f.altGeomFt && Math.abs(f.altGeomFt - f.altitudeFt) > 150
    ? `${formatNumber(f.altitudeM)} m · GPS ${formatNumber(f.altGeomFt)} ft`
    : `${formatNumber(f.altitudeM)} m`;
  document.getElementById('detail-alt-ft').textContent = `${formatNumber(f.altitudeFt)} ft`;
  document.getElementById('detail-alt-m').textContent = altSub;

  document.getElementById('detail-speed-kts').textContent = `${f.speedKts} kts`;
  document.getElementById('detail-speed-kmh').textContent = f.mach
    ? `${f.speedKmh} km/h · M ${f.mach.toFixed(2)}`
    : `${f.speedKmh} km/h`;

  document.getElementById('detail-heading').textContent = `${Math.round(f.heading)}° ${compassDir(f.heading)}`;
  const vrate = f.verticalRateFpm || 0;
  const vSign = vrate > 30 ? '▲ +' : vrate < -30 ? '▼ ' : '● ';
  document.getElementById('detail-vrate').textContent = `${vSign}${vrate} fpm`;

  document.getElementById('detail-coords').textContent = `${f.lat.toFixed(3)}°, ${f.lon.toFixed(3)}°`;
  document.getElementById('detail-squawk').textContent = formatSquawkText(f.squawk, f.emergency);

  // Extended Aircraft Specs, Avionics & Weather
  const enrichStatusEl = document.getElementById('detail-enrich-status');
  if (state.enrichmentPending.has(f.icao24)) {
    enrichStatusEl.textContent = t('statusLookingUp');
  } else if (enriched?.ok) {
    enrichStatusEl.textContent = t('statusDbReady');
  } else {
    enrichStatusEl.textContent = t('statusAdsbLive');
  }

  const noDataLabel = t('noData');
  const fullModelStr = [acInfo?.manufacturer, acInfo?.type].filter(Boolean).join(' ')
    || (f.aircraftLabel && f.aircraftLabel !== 'Live Transponder' ? f.aircraftLabel : noDataLabel);
  document.getElementById('spec-model').textContent = fullModelStr;
  document.getElementById('spec-owner').textContent = acInfo?.owner || routeInfo?.airline?.name || locAirline(csInfo) || f.airlineName || noDataLabel;

  const iconMeta = classifyAircraftIcon(f);
  const catLabel = getCategoryLabel(f.category);
  const yearLabel = f.year ? t('builtYear', { year: f.year }) : null;
  document.getElementById('spec-category').textContent = [locIconLabel(iconMeta), catLabel, yearLabel].filter(Boolean).join(' · ') || noDataLabel;

  const airspeedParts = [];
  if (f.mach) airspeedParts.push(`Mach ${f.mach.toFixed(2)}`);
  if (f.ias) airspeedParts.push(`IAS ${f.ias}kt`);
  if (f.tas) airspeedParts.push(`TAS ${f.tas}kt`);
  document.getElementById('spec-airspeed').textContent = airspeedParts.join(' · ') || t('notReceived');

  const navParts = [];
  if (f.navAltFt) navParts.push(`MCP ${formatNumber(f.navAltFt)} ft`);
  if (f.navQnh) navParts.push(`QNH ${f.navQnh} hPa`);
  document.getElementById('spec-nav').textContent = navParts.join(' · ') || t('notReceived');

  const weatherParts = [];
  if (f.windDir !== null && f.windDir !== undefined && f.windSpeedKts !== null && f.windSpeedKts !== undefined) {
    weatherParts.push(`${f.windDir}° / ${f.windSpeedKts} kts`);
  }
  if (f.oat !== null && f.oat !== undefined) weatherParts.push(`${f.oat}°C`);
  document.getElementById('spec-weather').textContent = weatherParts.join(' · ') || t('notReceived');

  const sigParts = [f.positionSource || 'ADS-B'];
  if (f.rssi !== null && f.rssi !== undefined) sigParts.push(`${f.rssi} dBFS`);
  if (f.messages) sigParts.push(`${formatNumber(f.messages)} pkt`);
  document.getElementById('spec-signal').textContent = sigParts.join(' · ');

  // Footer & Chart
  document.getElementById('detail-aircraft-label').textContent = fullModelStr !== noDataLabel ? fullModelStr : (f.aircraftLabel || 'Live Transponder');
  document.getElementById('detail-icao').textContent = f.icao24.toUpperCase();
  document.getElementById('detail-reg').textContent = regDisplay;
  document.getElementById('detail-country').textContent = countryDisplay;

  followBtn.classList.toggle('active', state.followSelected);
  followBtn.textContent = state.followSelected ? t('unfollowBtn') : t('followBtn');
  const watchBtn = document.getElementById('watch-flight-btn');
  if (watchBtn) {
    const watched = isFlightWatched(f);
    watchBtn.classList.toggle('watch-active', watched);
    watchBtn.textContent = watched ? t('watchingBtn') : t('watchBtn');
  }
  renderLiveAltitudeChart(f);
}

function formatSourceTitle(src, scanProgress) {
  if (src === 'opensky') return t('srcOpenSky');
  if (src === 'flyitaly') return t('srcFlyItaly');
  if (src === 'adsb-global') {
    if (scanProgress && scanProgress.completed < scanProgress.total) {
      return t('srcGridScanning', { done: scanProgress.completed, total: scanProgress.total });
    }
    return t('srcGridComplete', { total: scanProgress?.total || 155 });
  }
  if (src === 'adsb-local') return t('srcLocalDual');
  if (src === 'adsblol') return t('srcAdsbLol');
  if (src === 'adsbfi') return t('srcAdsbFi');
  return 'LIVE · ADS-B';
}

function pruneClientCaches(activeFlights) {
  const activeSet = new Set();
  for (let i = 0; i < activeFlights.length; i++) {
    if (activeFlights[i]?.icao24) activeSet.add(activeFlights[i].icao24);
  }
  for (const k of state.renderedPos.keys()) {
    if (!activeSet.has(k)) state.renderedPos.delete(k);
  }
  for (const k of state.blends.keys()) {
    if (!activeSet.has(k)) state.blends.delete(k);
  }
  for (const k of state.frameScratch.keys()) {
    if (!activeSet.has(k)) state.frameScratch.delete(k);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (state.trackHistory.size > 4000) {
    for (const [k, hist] of state.trackHistory.entries()) {
      if (k === state.selectedIcao) continue;
      if (!hist.length || nowSec - hist[hist.length - 1].ts > 900) {
        state.trackHistory.delete(k);
      }
    }
  }
  if (state.enrichmentCache.size > 2000) {
    const excess = state.enrichmentCache.size - 1600;
    let removed = 0;
    for (const k of state.enrichmentCache.keys()) {
      if (k === state.selectedIcao) continue;
      state.enrichmentCache.delete(k);
      if (++removed >= excess) break;
    }
  }
  if (state.metarCache.size > 120) {
    const nowMs = Date.now();
    for (const [k, v] of state.metarCache.entries()) {
      if (nowMs - v.at > 30 * 60_000) state.metarCache.delete(k);
    }
  }
}

const OPENSKY_UNION_TS_KEY = 'aeroglobe_os_union_at';
const OPENSKY_UNION_TRY_KEY = 'aeroglobe_os_union_try_at';
const OPENSKY_UNION_CACHE_KEY = 'aeroglobe_os_union_v1';
let openSkyUnionTimer = null;

function mergeOpenSkySupplement(serverFlights) {
  if (!Array.isArray(serverFlights) || state.provider !== 'opensky') return serverFlights;
  if (state.openSkySupplement.size === 0) return serverFlights;
  const ageMs = Date.now() - state.openSkySupplementSyncedAt;
  if (ageMs < 0 || ageMs > 180_000) return serverFlights;

  const indexByIcao = new Map();
  const merged = serverFlights.slice();
  for (let i = 0; i < merged.length; i++) {
    const f = merged[i];
    if (f?.icao24) indexByIcao.set(f.icao24, i);
  }

  for (const [icao24, baseFlight] of state.openSkySupplement.entries()) {
    if (indexByIcao.has(icao24)) {
      const idx = indexByIcao.get(icao24);
      const existing = merged[idx];
      if (existing && (baseFlight.lastContact || 0) > (existing.lastContact || 0) + 5) {
        merged[idx] = hydrateFlight({
          ...existing,
          lat: baseFlight.lat,
          lon: baseFlight.lon,
          altitudeFt: baseFlight.altitudeFt,
          altitudeM: baseFlight.altitudeM,
          speedKts: baseFlight.speedKts,
          speedKmh: baseFlight.speedKmh,
          speedMs: baseFlight.speedMs,
          heading: baseFlight.heading,
          verticalRateFpm: baseFlight.verticalRateFpm,
          verticalRateMs: baseFlight.verticalRateMs,
          lastContact: baseFlight.lastContact
        });
      }
    } else {
      merged.push(hydrateFlight(baseFlight));
    }
  }
  return merged;
}

function hydrateOpenSkySupplementMap(flights, syncedAt) {
  if (!Array.isArray(flights) || flights.length === 0) return false;
  state.openSkySupplement.clear();
  for (let i = 0; i < flights.length; i++) {
    const f = flights[i];
    if (f && f.icao24 && !f.onGround) {
      state.openSkySupplement.set(f.icao24, f);
    }
  }
  state.openSkySupplementSyncedAt = syncedAt || Date.now();
  return state.openSkySupplement.size > 0;
}

function scheduleOpenSkyUnionSupplement({ immediate = false } = {}) {
  if (openSkyUnionTimer) return;

  const applySupplementToLive = () => {
    if (state.provider !== 'opensky' || state.openSkySupplement.size === 0) return;
    const nowMs = performance.now();
    const prevLen = state.rawFlights.length;
    const combined = mergeOpenSkySupplement(state.rawFlights);
    if (combined.length === 0) return;
    if (combined.length !== prevLen || prevLen === 0) {
      captureSmoothBlends(combined, nowMs);
      state.rawFlights = combined;
      state.lastSyncMs = nowMs;
      if (prevLen === 0) {
        state.activeSource = 'opensky';
        statusDotEl.className = 'status-dot';
        sourceLabelEl.textContent = formatSourceTitle('opensky', null);
        liveNoticeEl.classList.add('hidden');
      }
      applySearchFilter();
    }
  };

  // Reuse recent sessionStorage OpenSky vectors across tab reloads at 0 upstream cost
  try {
    const rawCache = window.sessionStorage?.getItem(OPENSKY_UNION_CACHE_KEY);
    if (rawCache) {
      const parsed = JSON.parse(rawCache);
      if (parsed && Array.isArray(parsed.flights) && typeof parsed.at === 'number' && Date.now() - parsed.at < 150_000) {
        if (hydrateOpenSkySupplementMap(parsed.flights, parsed.at)) {
          applySupplementToLive();
        }
      }
    }
  } catch {
    // Ignore storage errors
  }

  const runOnce = async () => {
    if (document.hidden || state.provider !== 'opensky') return;
    const now = Date.now();
    try {
      const lastTry = Number(window.localStorage?.getItem(OPENSKY_UNION_TRY_KEY) || 0);
      if (lastTry > 0 && now - lastTry < 20_000) return;
      if (state.openSkySupplement.size > 0) {
        const lastGlobal = Number(window.localStorage?.getItem(OPENSKY_UNION_TS_KEY) || 0);
        if (lastGlobal > 0 && now - lastGlobal < 110_000) return;
      }
      window.localStorage?.setItem(OPENSKY_UNION_TRY_KEY, String(now));
    } catch {
      // Proceed without cross-tab storage lock
    }
    try {
      const res = await liveClient.fetchOpenSky(false);
      if (res?.ok && Array.isArray(res.flights) && res.flights.length > 0) {
        const stamp = res.updatedAt || Date.now();
        try {
          window.localStorage?.setItem(OPENSKY_UNION_TS_KEY, String(Date.now()));
        } catch {
          // Optional cross-tab rate-limit timestamp
        }
        if (hydrateOpenSkySupplementMap(res.flights, stamp)) {
          const toCache = res.flights.slice(0, isMobileDevice() ? 4500 : 12000);
          runWhenIdle(() => {
            try {
              window.sessionStorage?.setItem(OPENSKY_UNION_CACHE_KEY, JSON.stringify({
                at: stamp,
                flights: toCache.map((f) => ({
                  icao24: f.icao24,
                  callsign: f.callsign,
                  lat: f.lat,
                  lon: f.lon,
                  altitudeFt: f.altitudeFt,
                  speedKts: f.speedKts,
                  heading: f.heading,
                  verticalRateFpm: f.verticalRateFpm || 0,
                  squawk: f.squawk,
                  originCountry: f.originCountry,
                  source: 'opensky',
                  lastContact: f.lastContact
                }))
              }));
            } catch {
              // Session quota optional
            }
          }, 2000);
          applySupplementToLive();
        }
      }
    } catch {
      // Non-fatal residential supplement failure
    }
  };

  const initialDelayMs = isMobileDevice()
    ? (immediate ? 2600 : 3200)
    : (immediate ? 150 : 1200);
  setTimeout(() => { runOnce(); }, initialDelayMs);
  openSkyUnionTimer = setInterval(() => { runOnce(); }, 125_000);
}

function saveClientSnapshot(payload, hydratedFlights = null) {
  const sourceFlights = Array.isArray(hydratedFlights) ? hydratedFlights : payload?.flights;
  if (!payload || !payload.ok || !Array.isArray(sourceFlights) || sourceFlights.length === 0) return;
  const now = Date.now();
  if (now - lastClientSnapshotSaveMs < 15_000) return;
  lastClientSnapshotSaveMs = now;
  const maxSaved = isMobileDevice() ? 500 : 1500;
  const activeSource = payload.activeSource || 'adsb-global';
  const snapshotSlice = sourceFlights.slice(0, maxSaved);
  runWhenIdle(() => {
    try {
      const subset = snapshotSlice.map((f) => {
        const compact = {};
        for (const [k, v] of Object.entries(f)) {
          if (k[0] === '_') continue;
          if (v !== null && v !== undefined && v !== false) compact[k] = v;
        }
        return compact;
      });
      window.localStorage?.setItem(CLIENT_SNAPSHOT_KEY, JSON.stringify({
        savedAt: now,
        activeSource,
        flights: subset
      }));
    } catch {
      // Ignore storage quota or private-browsing errors
    }
  }, 2000);
}

function restoreClientSnapshot() {
  try {
    const raw = window.localStorage?.getItem(CLIENT_SNAPSHOT_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.flights) || parsed.flights.length === 0 || typeof parsed.savedAt !== 'number') {
      return false;
    }
    const ageSec = (Date.now() - parsed.savedAt) / 1000;
    if (ageSec < 0 || ageSec >= 300) return false;

    const rawList = parsed.flights.map((f) => hydrateFlight(f));
    state.activeSource = parsed.activeSource || 'adsb-global';
    state.rawFlights = rawList;
    state.lastSyncMs = performance.now();
    state.lastUpdatedAt = parsed.savedAt;
    statusDotEl.className = 'status-dot warn';
    sourceLabelEl.textContent = t('srcLoading');
    applySearchFilter();
    return true;
  } catch {
    return false;
  }
}

function handleLivePayload(payload) {
  if (!payload || payload.skipped) return;

  if (payload.ok) {
    const nowMs = performance.now();
    const prevByIcao = new Map();
    for (let i = 0; i < state.rawFlights.length; i++) {
      const pf = state.rawFlights[i];
      if (pf?.icao24) prevByIcao.set(pf.icao24, pf);
    }
    let incoming;
    if (payload.format === 'compact-v1' && Array.isArray(payload.rows)) {
      incoming = [];
      for (let i = 0; i < payload.rows.length; i++) {
        const decoded = decodeFlightCompactRow(payload.rows[i]);
        if (decoded) incoming.push(hydrateFlight(decoded, prevByIcao.get(decoded.icao24)));
      }
    } else {
      incoming = (payload.flights || []).map((f) => hydrateFlight(f, f?.icao24 ? prevByIcao.get(String(f.icao24).toLowerCase()) : null));
    }
    incoming = mergeOpenSkySupplement(incoming);
    captureSmoothBlends(incoming, nowMs);
    state.activeSource = payload.activeSource || state.provider;
    state.lastScanProgress = payload.scanProgress || null;
    state.rawFlights = incoming;
    state.lastSyncMs = nowMs;
    state.lastUpdatedAt = payload.updatedAt || Date.now();
    recordTrackPoints(state.rawFlights);
    if (++payloadTickCount % 20 === 0 || state.renderedPos.size > 30000) {
      pruneClientCaches(incoming);
    }
    saveClientSnapshot(payload, incoming);

    statusDotEl.className = 'status-dot';
    sourceLabelEl.textContent = formatSourceTitle(state.activeSource, payload.scanProgress);

    if (payload.notice && state.activeSource !== 'adsb-global') {
      liveNoticeEl.textContent = payload.notice;
      liveNoticeEl.classList.remove('hidden');
    } else {
      liveNoticeEl.classList.add('hidden');
    }
    applySearchFilter();
    updateOceanicCoverageHint();

    // Auto-select flight from shared deep-link (?flight=KAL081 or ?flight=71be20)
    if (state.pendingDeepLinkFlight) {
      const target = state.pendingDeepLinkFlight;
      const found = state.rawFlights.find((f) =>
        (f.callsign && f.callsign.toUpperCase() === target) ||
        (f.iataFlight && f.iataFlight.toUpperCase() === target) ||
        (f.icao24 && f.icao24.toUpperCase() === target)
      );
      if (found) {
        state.pendingDeepLinkFlight = null;
        selectFlight(found.icao24, true);
      }
    }
    return;
  }

  // Strictly real-time ONLY: never inject simulated aircraft on error.
  if (payload.waking) {
    statusDotEl.className = 'status-dot warn';
    sourceLabelEl.textContent = state.rawFlights.length > 0
      ? t('srcHolding')
      : t('srcWakingBackend');
    liveNoticeEl.textContent = payload.error || t('noticeWakingBackend');
    liveNoticeEl.classList.remove('hidden');
    return;
  }

  statusDotEl.className = state.rawFlights.length > 0 ? 'status-dot warn' : 'status-dot error';
  sourceLabelEl.textContent = state.rawFlights.length > 0
    ? t('srcHolding')
    : t('srcWaiting');
  liveNoticeEl.textContent = payload.error || t('errFeedFallback');
  liveNoticeEl.classList.remove('hidden');
}

function stopConnections() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function stopBackendReconnect() {
  if (state.backendReconnectTimer) {
    clearTimeout(state.backendReconnectTimer);
    state.backendReconnectTimer = null;
  }
}

function showBackendWakingStatus() {
  statusDotEl.className = 'status-dot warn';
  sourceLabelEl.textContent = state.rawFlights.length > 0 ? t('srcHolding') : t('srcWakingBackend');
  liveNoticeEl.textContent = t('noticeWakingBackend');
  liveNoticeEl.classList.remove('hidden');
}

async function runBackendWakeProbe() {
  if (state.backendAvailable || !state.backendWaking) {
    stopBackendReconnect();
    return;
  }
  if (document.hidden) {
    state.backendReconnectTimer = setTimeout(runBackendWakeProbe, 5000);
    return;
  }

  state.backendWakeAttempts++;
  showBackendWakingStatus();
  const probe = await probeBackendHealth(state.apiBase, 12000);
  if (probe.ok) {
    stopBackendReconnect();
    state.backendAvailable = true;
    state.backendWaking = false;
    state.backendWakeAttempts = 0;
    loadAirports();
    connectLiveFeed(true);
    return;
  }

  // Keep polling every 4s during cold boot (~90s), then back off to 15s
  const delayMs = state.backendWakeAttempts < 20 ? 4000 : 15000;
  state.backendReconnectTimer = setTimeout(runBackendWakeProbe, delayMs);
}

function startBackendReconnectLoop(immediate = false) {
  showBackendWakingStatus();
  if (state.backendReconnectTimer && !immediate) return;
  stopBackendReconnect();
  state.backendReconnectTimer = setTimeout(runBackendWakeProbe, immediate ? 0 : 4000);
}

async function fetchBackendOnce({ focus = false, isBootstrap = false } = {}) {
  if (!isBootstrap && Date.now() < state.rateLimitUntilMs) {
    return { ok: false, status: 429, rateLimited: true };
  }
  const reqSeq = ++flightsRequestSeq;
  const normLon = ((((globe.targetLon + 180) % 360) + 360) % 360) - 180;
  const qs = new URLSearchParams({
    provider: state.provider,
    format: 'compact'
  });
  if (state.provider === 'adsbfi') {
    qs.set('lat', String(Math.round(globe.targetLat)));
    qs.set('lon', String(Math.round(normLon)));
  } else if (focus) {
    qs.set('lat', String(Math.round(globe.targetLat / 4) * 4));
    qs.set('lon', String(Math.round(normLon / 4) * 4));
    qs.set('focus', '1');
    state.lastCameraFocusMs = Date.now();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), isBootstrap ? 8000 : 15000);
  try {
    let res;
    if (isBootstrap && !focus && state.provider === 'opensky' && window.__aeroglobeBootPromise) {
      const preflight = window.__aeroglobeBootPromise;
      delete window.__aeroglobeBootPromise;
      res = await preflight;
    } else {
      const fetchOpts = focus
        ? { cache: 'no-store', signal: controller.signal }
        : { signal: controller.signal };
      res = await fetch(apiUrl(`/api/flights?${qs.toString()}`), fetchOpts);
    }
    if (!res.ok) {
      if (isBootstrap) return { ok: false, status: res.status };
      if (reqSeq < flightsRequestSeq) return { ok: false, stale: true };
      if (res.status === 429) {
        const retrySec = Math.max(5, Number(res.headers?.get?.('retry-after')) || 15);
        state.rateLimitUntilMs = Date.now() + retrySec * 1000;
        if (state.rawFlights.length > 0) {
          return { ok: false, status: 429, rateLimited: true };
        }
        handleLivePayload({ ok: false, waking: true, error: t('errBackendHttp', { status: 429 }) });
        return { ok: false, status: 429, rateLimited: true };
      }
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        handleLivePayload({ ok: false, waking: true, error: t('noticeWakingBackend') });
        return { ok: false, status: res.status };
      }
      handleLivePayload({ ok: false, error: t('errBackendHttp', { status: res.status }) });
      return { ok: false, status: res.status };
    }
    const ct = res.headers?.get?.('content-type') || '';
    if (!ct.includes('application/json')) {
      return { ok: false, status: res.status };
    }
    const payload = await res.json();
    if (!payload || typeof payload.ok !== 'boolean') {
      return { ok: false, status: res.status };
    }
    if (reqSeq >= flightsRequestSeq || isBootstrap) {
      handleLivePayload(payload);
    }
    return { ok: true, payload };
  } catch (err) {
    if (isBootstrap) return { ok: false, status: 0, error: err };
    if (reqSeq < flightsRequestSeq) return { ok: false, stale: true };
    if (err?.name === 'AbortError') {
      handleLivePayload({ ok: false, waking: true, error: t('noticeWakingBackend') });
      return { ok: false, aborted: true };
    }
    handleLivePayload({ ok: false, error: t('errNetwork', { msg: err?.message || 'network' }) });
    return { ok: false, error: err };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDirectOnce(force = false) {
  const lat = Number(globe.targetLat.toFixed(3));
  const lon = Number(((((globe.targetLon + 180) % 360) + 360) % 360 - 180).toFixed(3));
  const payload = await liveClient.fetchLive({
    provider: state.provider,
    lat,
    lon,
    force
  });
  handleLivePayload(payload);
}

function getAdaptivePollIntervalMs() {
  const nowMs = Date.now();
  if (state.rateLimitUntilMs > nowMs) {
    return Math.max(4_000, state.rateLimitUntilMs - nowMs + 500);
  }
  if (document.hidden) return 60_000;
  const sp = state.lastScanProgress;
  let base = 6_000;
  if (state.activeSource === 'adsb-global' && sp && sp.completed < sp.total) {
    base = sp.completed < 35 ? 2_500 : 3_500;
  }
  return Math.round(base * (0.9 + Math.random() * 0.2));
}

function startBackendPolling(fetchImmediately = true) {
  stopConnections();
  stopBackendReconnect();
  if (fetchImmediately) {
    statusDotEl.className = 'status-dot warn';
    sourceLabelEl.textContent = t('srcLoading');
    fetchBackendOnce({ focus: true });
  }
  const scheduleNext = () => {
    state.pollTimer = setTimeout(async () => {
      if (!state.backendAvailable) return;
      await fetchBackendOnce();
      if (state.backendAvailable) scheduleNext();
    }, getAdaptivePollIntervalMs());
  };
  scheduleNext();
}

function connectLiveFeed(force = false) {
  stopConnections();

  if (state.backendAvailable) {
    startBackendPolling(true);
    return;
  }

  // Configured live backend (Vercel / Render) is waking from cold start -> keep retrying automatically
  // instead of permanently trapping the session in browser-direct OpenSky mode.
  if (state.backendWaking) {
    startBackendReconnectLoop(force);
    return;
  }

  statusDotEl.className = 'status-dot warn';
  sourceLabelEl.textContent = t('srcLoading');

  // Static hosting with backend explicitly disabled (?api=none): direct browser live ADS-B polling
  fetchDirectOnce(force);
  const intervalMs = state.provider === 'adsbfi' ? 6000 : 20000;
  state.pollTimer = setInterval(() => {
    if (!document.hidden) fetchDirectOnce(false);
  }, intervalMs);
}

async function detectBackend() {
  const remoteBase = (urlParams.get('api') || DEFAULT_REMOTE_API_BASE || '').trim();
  const result = await detectBackendConnection({
    remoteBase,
    sameOriginTimeoutMs: 4000,
    remoteTimeoutMs: 8000
  });
  state.apiBase = result.apiBase;
  state.backendWaking = result.waking;
  state.backendWakeAttempts = 0;
  return result.available;
}

function tryResolvePendingAirportDeepLink() {
  if (!state.pendingDeepLinkAirport) return false;
  const target = state.pendingDeepLinkAirport;
  const found = state.airports.find(
    (a) => String(a.iata || '').toUpperCase() === target || String(a.icao || '').toUpperCase() === target
  );
  if (found) {
    state.pendingDeepLinkAirport = null;
    const hasCustomView = urlParams.has('lat') && urlParams.has('lon');
    selectAirport(found, !hasCustomView);
    return true;
  }
  return false;
}

async function loadAirports() {
  if (state.backendAvailable) {
    try {
      const res = await fetch(apiUrl('/api/airports'));
      const data = await res.json();
      state.airports = data.airports || STATIC_AIRPORTS;
      globe.setAirports(state.airports);
      tryResolvePendingAirportDeepLink();
      if (state.searchQuery.trim()) applySearchFilter();
      return;
    } catch {
      // Fallback to static airport reference coordinates
    }
  }
  state.airports = [...STATIC_AIRPORTS];
  globe.setAirports(state.airports);
  tryResolvePendingAirportDeepLink();
}

function dismissActivePanel(restoreFocus = true) {
  if (state.panelMode === 'detail') {
    state.selectedIcao = null;
    state.followSelected = false;
    stopSelectedTracker();
    globe.setSelectedFlight(null, false);
  } else if (state.panelMode === 'airport') {
    state.selectedAirport = null;
    globe.selectedAirportIata = null;
  }
  state.previousAirport = null;
  state.previousFlightIcao = null;
  setPanelMode('none', { restoreFocus });
}

function bindUI() {
  // Real-time ADS-B source buttons (OpenSky global vs adsb.fi local 250NM)
  document.querySelectorAll('.mode-btn[data-provider]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn[data-provider]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.provider = btn.dataset.provider;
      connectLiveFeed(true);
    });
  });

  refreshBtn.addEventListener('click', () => connectLiveFeed(true));

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (!state.backendAvailable && state.backendWaking) {
      startBackendReconnectLoop(true);
      return;
    }
    if (state.backendAvailable && performance.now() - state.lastSyncMs > 6000 && Date.now() >= state.rateLimitUntilMs) {
      fetchBackendOnce();
    }
  });

  searchInputEl.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    applySearchFilter();
    if (state.searchQuery.trim() && state.panelMode === 'none') {
      setPanelMode('list');
    }
  });

  searchInputEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const q = state.searchQuery.trim().toUpperCase();
    if (!q) return;
    e.preventDefault();
    const exactApt = state.matchingAirports.find(
      (a) => String(a.iata || '').toUpperCase() === q || String(a.icao || '').toUpperCase() === q
    );
    if (exactApt || (state.matchingAirports.length > 0 && state.flights.length === 0)) {
      selectAirport(exactApt || state.matchingAirports[0], true);
      if (window.innerWidth <= 780) searchInputEl.blur();
      return;
    }
    if (state.flights.length > 0) {
      const exactFlight = state.flights.find(
        (f) => String(f.callsign || '').toUpperCase() === q ||
               String(f.iataFlight || '').toUpperCase() === q ||
               String(f.icao24 || '').toUpperCase() === q
      );
      selectFlight((exactFlight || state.flights[0]).icao24, true);
      if (window.innerWidth <= 780) searchInputEl.blur();
    }
  });

  toggleListBtn.addEventListener('click', () => {
    setPanelMode(state.panelMode === 'list' ? 'none' : 'list', { restoreFocus: state.panelMode === 'list' });
  });

  const hudTopEl = document.getElementById('hud-top');
  const hudBottomEl = document.getElementById('hud-bottom');
  const mobileSearchBtn = document.getElementById('mobile-search-btn');
  const mobileListBtn = document.getElementById('mobile-list-btn');
  const mobileLayersBtn = document.getElementById('mobile-layers-btn');
  const mobileZoomInBtn = document.getElementById('mobile-zoom-in-btn');
  const mobileZoomOutBtn = document.getElementById('mobile-zoom-out-btn');
  const sheetHandleEl = document.getElementById('sheet-handle');

  if (mobileSearchBtn && hudTopEl) {
    mobileSearchBtn.addEventListener('click', () => {
      const open = hudTopEl.classList.toggle('search-open');
      mobileSearchBtn.classList.toggle('active', open);
      if (open) {
        setTimeout(() => searchInputEl.focus(), 50);
      }
    });
  }

  if (mobileListBtn) {
    mobileListBtn.addEventListener('click', () => {
      setPanelMode(state.panelMode === 'list' ? 'none' : 'list', { restoreFocus: state.panelMode === 'list' });
    });
  }

  if (mobileLayersBtn && hudBottomEl) {
    mobileLayersBtn.addEventListener('click', () => {
      const open = hudBottomEl.classList.toggle('layers-open');
      mobileLayersBtn.classList.toggle('active', open);
    });
  }

  if (mobileZoomInBtn) {
    mobileZoomInBtn.addEventListener('click', () => {
      globe.targetZoom = Math.min(globe.maxZoom, globe.targetZoom * 1.65);
    });
  }

  if (mobileZoomOutBtn) {
    mobileZoomOutBtn.addEventListener('click', () => {
      globe.targetZoom = Math.max(globe.minZoom, globe.targetZoom / 1.65);
    });
  }

  if (sheetHandleEl && sidePanelEl) {
    let sheetDrag = null;
    sheetHandleEl.addEventListener('pointerdown', (e) => {
      if (window.innerWidth > 780) return;
      sheetDrag = {
        pointerId: e.pointerId,
        startY: e.clientY,
        startMs: performance.now(),
        deltaY: 0
      };
      sidePanelEl.style.transition = 'none';
      try {
        sheetHandleEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors
      }
    });

    sheetHandleEl.addEventListener('pointermove', (e) => {
      if (!sheetDrag || e.pointerId !== sheetDrag.pointerId) return;
      const dy = Math.max(0, e.clientY - sheetDrag.startY);
      sheetDrag.deltaY = dy;
      sidePanelEl.style.transform = dy > 0 ? `translateY(${dy.toFixed(1)}px)` : '';
    });

    const endSheetDrag = (e, cancelled = false) => {
      if (!sheetDrag || e.pointerId !== sheetDrag.pointerId) return;
      const { deltaY, startMs } = sheetDrag;
      sheetDrag = null;
      try {
        sheetHandleEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      const elapsedMs = Math.max(1, performance.now() - startMs);
      const velocity = deltaY / elapsedMs;
      if (!cancelled && (deltaY > 68 || (deltaY > 24 && velocity > 0.45))) {
        dismissActivePanel(false);
        return;
      }
      sidePanelEl.style.transition = 'transform 0.18s ease';
      sidePanelEl.style.transform = '';
    };

    sheetHandleEl.addEventListener('pointerup', (e) => endSheetDrag(e, false));
    sheetHandleEl.addEventListener('pointercancel', (e) => endSheetDrag(e, true));

    sheetHandleEl.addEventListener('click', () => {
      dismissActivePanel(false);
    });
  }

  document.getElementById('close-list-btn').addEventListener('click', () => dismissActivePanel(true));
  document.getElementById('close-detail-btn').addEventListener('click', () => dismissActivePanel(true));
  const closeAirportBtn = document.getElementById('close-airport-btn');
  if (closeAirportBtn) {
    closeAirportBtn.addEventListener('click', () => dismissActivePanel(true));
  }

  const originJumpBtn = document.getElementById('detail-origin-btn');
  if (originJumpBtn) {
    originJumpBtn.addEventListener('click', () => {
      if (state.routeOriginAirport) {
        selectAirport(state.routeOriginAirport, true, { fromFlightIcao: state.selectedIcao });
      }
    });
  }

  const destJumpBtn = document.getElementById('detail-dest-btn');
  if (destJumpBtn) {
    destJumpBtn.addEventListener('click', () => {
      if (state.routeDestAirport) {
        selectAirport(state.routeDestAirport, true, { fromFlightIcao: state.selectedIcao });
      }
    });
  }

  const backToAptBtn = document.getElementById('back-to-airport-btn');
  if (backToAptBtn) {
    backToAptBtn.addEventListener('click', () => {
      if (state.previousAirport) {
        selectAirport(state.previousAirport, false);
      }
    });
  }

  const backToFlightBtn = document.getElementById('back-to-flight-btn');
  if (backToFlightBtn) {
    backToFlightBtn.addEventListener('click', () => {
      if (state.previousFlightIcao) {
        selectFlight(state.previousFlightIcao, false);
      }
    });
  }

  // Interactive one-click aircraft category / purpose filters on bottom-right legend & mobile drawer
  document.querySelectorAll('.legend-filter-btn[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.filter;
      state.categoryFilter = state.categoryFilter === next ? null : next;
      updateCategoryFilterUI();
      applySearchFilter();
    });
  });

  const clearAllCategoryFilter = () => {
    state.categoryFilter = null;
    updateCategoryFilterUI();
    applySearchFilter();
  };
  const clearFilterBtn = document.getElementById('clear-filter-btn');
  if (clearFilterBtn) {
    clearFilterBtn.addEventListener('click', clearAllCategoryFilter);
  }
  document.querySelectorAll('.mobile-clear-filter-btn').forEach((btn) => {
    btn.addEventListener('click', clearAllCategoryFilter);
  });
  updateCategoryFilterUI();

  // Region camera presets — only fetch immediately if local area lacks coverage
  document.querySelectorAll('#region-presets .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#region-presets .chip-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.followSelected = false;
      globe.setFollowSelected(false);
      const targetLat = Number(btn.dataset.lat);
      const targetLon = Number(btn.dataset.lon);
      const i18nKey = btn.getAttribute('data-i18n') || '';
      const isOceanicPreset = i18nKey === 'presetAtlantic' || i18nKey === 'presetPacific';
      state.oceanicPresetActive = isOceanicPreset;
      if (isOceanicPreset) {
        state.oceanicHintDismissed = false;
      }
      globe.flyTo(targetLat, targetLon, Number(btn.dataset.zoom));
      updateOceanicCoverageHint();
      if (state.backendAvailable) {
        const sp = state.lastScanProgress;
        const scanComplete = Boolean(sp && sp.completed >= sp.total);
        if (state.provider === 'adsbfi' || (!scanComplete && !hasLocalCoverageInState(targetLat, targetLon))) {
          setTimeout(() => fetchBackendOnce({ focus: true }), 120);
        }
      } else if (state.provider === 'adsbfi' || state.activeSource === 'adsbfi') {
        setTimeout(() => connectLiveFeed(true), 120);
      }
    });
  });

  if (coverageInfoBtn) {
    coverageInfoBtn.addEventListener('click', () => {
      setCoverageCardOpen(!state.coverageCardOpen);
    });
  }
  if (closeCoverageBtn) {
    closeCoverageBtn.addEventListener('click', () => {
      setCoverageCardOpen(false);
      if (coverageInfoBtn && typeof coverageInfoBtn.focus === 'function') {
        try {
          coverageInfoBtn.focus({ preventScroll: true });
        } catch {
          // Ignore focus errors
        }
      }
    });
  }
  if (oceanicHintMoreBtn) {
    oceanicHintMoreBtn.addEventListener('click', () => {
      setCoverageCardOpen(true);
    });
  }
  if (closeOceanicHintBtn) {
    closeOceanicHintBtn.addEventListener('click', () => {
      state.oceanicHintDismissed = true;
      updateOceanicCoverageHint();
    });
  }

  const bindToggle = (id, optKey) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', () => {
      const next = !globe.options[optKey];
      globe.setOption(optKey, next);
      el.classList.toggle('active', next);
    });
  };
  bindToggle('toggle-rotate', 'autoRotate');
  bindToggle('toggle-daynight', 'dayNight');
  bindToggle('toggle-trails', 'showTrails');
  bindToggle('toggle-places', 'showPlaces');
  bindToggle('toggle-airports', 'showAirports');

  document.getElementById('zoom-in-btn').addEventListener('click', () => {
    globe.targetZoom = Math.min(globe.maxZoom, globe.targetZoom * 1.65);
  });
  document.getElementById('zoom-out-btn').addEventListener('click', () => {
    globe.targetZoom = Math.max(globe.minZoom, globe.targetZoom / 1.65);
  });

  followBtn.addEventListener('click', () => {
    if (!state.selectedIcao) return;
    state.followSelected = !state.followSelected;
    globe.setFollowSelected(state.followSelected);
    if (state.followSelected) {
      globe.setOption('autoRotate', false);
      document.getElementById('toggle-rotate').classList.remove('active');
    }
    renderFlightDetail();
  });

  centerBtn.addEventListener('click', () => {
    const f = state.rawFlights.find((item) => item.icao24 === state.selectedIcao);
    if (f) globe.flyTo(f.lat, f.lon, Math.max(globe.targetZoom, 2.3));
  });

  const watchFlightBtn = document.getElementById('watch-flight-btn');
  if (watchFlightBtn) {
    watchFlightBtn.addEventListener('click', () => {
      const f = state.rawFlights.find((item) => item.icao24 === state.selectedIcao);
      if (!f) return;
      toggleWatchFlight(f);
      renderFlightDetail();
      if (state.watchOnly) {
        applySearchFilter();
      } else if (state.panelMode === 'list') {
        renderFlightList();
      }
    });
  }

  const listSortSelect = document.getElementById('list-sort-select');
  if (listSortSelect) {
    listSortSelect.addEventListener('change', (e) => {
      state.listSort = e.target.value || 'nearest';
      renderFlightList();
    });
  }

  const listAltFilter = document.getElementById('list-alt-filter');
  if (listAltFilter) {
    listAltFilter.addEventListener('change', (e) => {
      state.altFilter = e.target.value || 'all';
      applySearchFilter();
    });
  }

  const listWatchOnlyBtn = document.getElementById('list-watch-only-btn');
  if (listWatchOnlyBtn) {
    listWatchOnlyBtn.addEventListener('click', () => {
      state.watchOnly = !state.watchOnly;
      listWatchOnlyBtn.classList.toggle('active', state.watchOnly);
      applySearchFilter();
    });
  }

  document.querySelectorAll('.apt-filter-btn[data-apt-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.airportDirFilter = btn.dataset.aptFilter || 'all';
      renderAirportDetail();
    });
  });

  function applyTheme(isLight) {
    state.isLight = Boolean(isLight);
    document.body.classList.toggle('light-theme', state.isLight);
    globe.setOption('isLight', state.isLight);
    if (themeToggleBtn) {
      themeToggleBtn.textContent = state.isLight ? '☾' : '☀';
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', state.isLight ? '#eaf1f8' : '#040b15');
    try {
      window.localStorage?.setItem('aeroglobe_theme', state.isLight ? 'light' : 'dark');
    } catch {
      // Ignore storage access restrictions
    }
  }
  applyTheme(state.isLight);

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => applyTheme(!state.isLight));
  }

  if (langToggleBtn) {
    langToggleBtn.addEventListener('click', () => {
      const next = getLang() === 'en' ? 'ko' : 'en';
      setLang(next);
      globe.setOption('lang', next);
      applyDomTranslations(next);
      if (state.rawFlights.length > 0) {
        sourceLabelEl.textContent = formatSourceTitle(state.activeSource, state.lastScanProgress);
      } else if (state.backendWaking) {
        showBackendWakingStatus();
      }
      applySearchFilter();
    });
  }

  // Global keyboard shortcuts (/, Esc, +, -, Space, F, L, T)
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable;

    if (e.key === 'Escape') {
      if (isTyping && e.target === searchInputEl) {
        searchInputEl.blur();
      }
      if (state.coverageCardOpen) {
        setCoverageCardOpen(false);
      }
      dismissActivePanel(true);
      return;
    }
    if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === '/') {
      e.preventDefault();
      const hudTopEl = document.getElementById('hud-top');
      if (hudTopEl) hudTopEl.classList.add('search-open');
      searchInputEl.focus();
      searchInputEl.select();
    } else if (e.key === '+' || e.key === '=') {
      globe.targetZoom = Math.min(globe.maxZoom, globe.targetZoom * 1.5);
    } else if (e.key === '-' || e.key === '_') {
      globe.targetZoom = Math.max(globe.minZoom, globe.targetZoom / 1.5);
    } else if (e.key === ' ') {
      e.preventDefault();
      const rotBtn = document.getElementById('toggle-rotate');
      if (rotBtn) rotBtn.click();
    } else if (e.key === 'f' || e.key === 'F') {
      if (state.selectedIcao) followBtn.click();
    } else if (e.key === 'l' || e.key === 'L') {
      if (langToggleBtn) langToggleBtn.click();
    } else if (e.key === 't' || e.key === 'T') {
      applyTheme(!state.isLight);
    }
  });

  async function copyShareLink({ flight = null, airport = null } = {}, btnEl = shareBtn) {
    const shareParams = new URLSearchParams();
    if (flight) {
      shareParams.set('flight', flight.callsign || flight.icao24);
      shareParams.set('lat', Number(flight.lat).toFixed(2));
      shareParams.set('lon', Number(flight.lon).toFixed(2));
      shareParams.set('zoom', Number(Math.max(globe.targetZoom, 2.4)).toFixed(2));
    } else if (airport) {
      shareParams.set('airport', airport.iata || airport.icao);
      if (typeof airport.lat === 'number' && typeof airport.lon === 'number') {
        shareParams.set('lat', Number(airport.lat).toFixed(2));
        shareParams.set('lon', Number(airport.lon).toFixed(2));
      }
      shareParams.set('zoom', Number(Math.max(globe.targetZoom, 3.2)).toFixed(2));
    } else {
      shareParams.set('lat', Number(globe.targetLat).toFixed(2));
      shareParams.set('lon', Number(globe.targetLon).toFixed(2));
      shareParams.set('zoom', Number(Math.max(globe.targetZoom, 2.4)).toFixed(2));
    }
    if (state.categoryFilter) shareParams.set('filter', state.categoryFilter);
    if (getLang() === 'ko') shareParams.set('lang', 'ko');
    if (state.isLight) shareParams.set('theme', 'light');
    const shareUrl = `${window.location.origin}${window.location.pathname}?${shareParams.toString()}`;
    try {
      window.history.replaceState(null, '', `?${shareParams.toString()}`);
    } catch {
      // Ignore history restrictions
    }
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(shareUrl);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (copied && btnEl) {
      btnEl.textContent = t('shareCopied');
      setTimeout(() => { btnEl.textContent = t('shareBtn'); }, 2000);
    } else {
      window.prompt(t('sharePrompt'), shareUrl);
    }
  }

  if (shareBtn) {
    shareBtn.addEventListener('click', () => {
      const f = state.rawFlights.find((item) => item.icao24 === state.selectedIcao) || null;
      copyShareLink({ flight: f }, shareBtn);
    });
  }

  const shareAirportBtn = document.getElementById('share-airport-btn');
  if (shareAirportBtn) {
    shareAirportBtn.addEventListener('click', () => {
      copyShareLink({ airport: state.selectedAirport }, shareAirportBtn);
    });
  }

  const handleResize = () => globe.resize();
  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', () => setTimeout(handleResize, 120));
}

async function loadDetailedGeo() {
  try {
    const res = await fetch('./world-geo.json');
    if (res.ok) {
      const geo = await res.json();
      globe.setDetailedGeo(geo);
    }
  } catch {
    // Keep built-in coarse polygons as fallback
  }
}

function updateClock() {
  utcClockEl.textContent = `${new Date().toISOString().slice(11, 19)} UTC`;
  if (state.panelMode === 'detail' && state.selectedIcao) {
    const f = state.rawFlights.find((item) => item.icao24 === state.selectedIcao);
    if (f) {
      document.getElementById('detail-contact-age').textContent = formatAge(f.lastContact);
    }
  }
}

function animate(now) {
  requestAnimationFrame(animate);
  if (document.hidden) return;
  try {
    const srcList = state.flights;
    const outList = state.frameList;
    outList.length = 0;
    const selectedIcao = state.selectedIcao;
    for (let i = 0; i < srcList.length; i++) {
      const f = srcList[i];
      if (!f || !f.icao24) continue;
      let scratch = f._scratch;
      if (!scratch) {
        scratch = state.frameScratch.get(f.icao24);
        if (!scratch) {
          scratch = { _srcRef: null };
          state.frameScratch.set(f.icao24, scratch);
        }
        f._scratch = scratch;
      }
      updateFrameFlightInPlace(scratch, f, now);
      let rPos = f._rPos;
      if (!rPos) {
        rPos = state.renderedPos.get(f.icao24);
        if (!rPos) {
          rPos = { lat: scratch.lat, lon: scratch.lon, heading: scratch.heading, altitudeFt: scratch.altitudeFt };
          state.renderedPos.set(f.icao24, rPos);
        }
        f._rPos = rPos;
      }
      rPos.lat = scratch.lat;
      rPos.lon = scratch.lon;
      rPos.heading = scratch.heading;
      rPos.altitudeFt = scratch.altitudeFt;
      outList.push(f.icao24 === selectedIcao ? applyEnrichmentToFlight(scratch) : scratch);
    }
    globe.setFlights(outList);
    globe.render(now);
  } catch (err) {
    console.error('[AeroGlobe render]', err);
  }
}

async function init() {
  applyDomTranslations(getLang());
  bindUI();
  updateClock();
  setInterval(updateClock, 1000);
  requestAnimationFrame(animate);

  // Instant first paint: static airports + recent pure-live snapshot (0ms wait)
  globe.setAirports(STATIC_AIRPORTS);
  restoreClientSnapshot();
  tryResolvePendingAirportDeepLink();

  // Register lightweight PWA Service Worker bypassing HTTP cache so mobile updates roll out immediately
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => { reg?.update?.().catch(() => {}); })
      .catch(() => {});
  }

  let geoStarted = false;
  const ensureDetailedGeo = () => {
    if (geoStarted) return;
    geoStarted = true;
    if (isMobileDevice()) {
      requestAnimationFrame(() => setTimeout(loadDetailedGeo, 180));
    } else {
      loadDetailedGeo();
    }
  };
  const geoFallbackTimer = setTimeout(ensureDetailedGeo, 900);

  const apiOverride = (urlParams.get('api') || '').trim();
  const disabledRemote = apiOverride === 'none' || apiOverride === 'off' || apiOverride === 'false';
  if (disabledRemote) {
    clearTimeout(geoFallbackTimer);
    ensureDetailedGeo();
    state.backendAvailable = await detectBackend();
    await loadAirports();
    connectLiveFeed(!state.backendWaking);
    return;
  }

  // Optimistic zero-waterfall Edge-cached boot: consume <head> t=0ms /api/flights compact snapshot
  state.apiBase = apiOverride
    ? apiOverride.replace(/\/$/, '')
    : (window.location.hostname.endsWith('github.io') ? DEFAULT_REMOTE_API_BASE.replace(/\/$/, '') : '');
  statusDotEl.className = 'status-dot warn';
  sourceLabelEl.textContent = t('srcLoading');

  // Fire browser residential-IP OpenSky union in parallel (t=150ms) with Edge /api/flights bootstrap (0 server quota)
  scheduleOpenSkyUnionSupplement({ immediate: true });

  const boot = await fetchBackendOnce({ focus: false, isBootstrap: true });
  clearTimeout(geoFallbackTimer);
  ensureDetailedGeo();
  if (boot.ok) {
    state.backendAvailable = true;
    state.backendWaking = false;
    state.backendWakeAttempts = 0;
    loadAirports(); // Non-blocking enrichment of 66 hub coordinates
    startBackendPolling(false);
    scheduleOpenSkyUnionSupplement();

    // Non-blocking post-paint camera boost only if initial viewport happens to be sparse
    const camLat = globe.targetLat;
    const camLon = ((((globe.targetLon + 180) % 360) + 360) % 360) - 180;
    let nearbyCount = 0;
    for (let i = 0; i < state.rawFlights.length && nearbyCount < 3; i++) {
      const f = state.rawFlights[i];
      if (!f || Math.abs(f.lat - camLat) > 4.5) continue;
      if (haversineKm(camLat, camLon, f.lat, f.lon) <= 450) nearbyCount++;
    }
    if (nearbyCount < 3) {
      setTimeout(() => {
        if (state.backendAvailable && !document.hidden) {
          fetchBackendOnce({ focus: true }).catch(() => {});
        }
      }, 450);
    }
    return;
  }

  // Fallback to full cold-start / static host detection if bootstrap probe failed
  state.backendAvailable = await detectBackend();
  loadAirports();
  connectLiveFeed(!state.backendWaking);
}

init();

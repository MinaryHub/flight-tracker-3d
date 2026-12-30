import { WORLD_POLYGONS, CITY_LIGHTS } from './world-data.js';
import { PLACE_LABELS } from './places-data.js';
import { classifyAircraftIcon } from './aviation-meta.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function altitudeColor(altFt, isLight = false) {
  if (altFt >= 37000) return isLight ? '#d97706' : '#fbbf24'; // High cruise - amber gold
  if (altFt >= 28000) return isLight ? '#0284c7' : '#38bdf8'; // Cruise - sky blue
  if (altFt >= 15000) return isLight ? '#0d9488' : '#2dd4bf'; // Climb / descent - teal
  return isLight ? '#16a34a' : '#4ade80'; // Approach / low - emerald
}

function latLonToVec3(latDeg, lonDeg) {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.sin(lon), Math.sin(lat), cosLat * Math.cos(lon)];
}

function slerpVec3(a, b, t) {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  dot = Math.max(-1, Math.min(1, dot));
  const omega = Math.acos(dot);
  if (omega < 1e-5) return a;
  const sinO = Math.sin(omega);
  const w1 = Math.sin((1 - t) * omega) / sinO;
  const w2 = Math.sin(t * omega) / sinO;
  return [a[0] * w1 + b[0] * w2, a[1] * w1 + b[1] * w2, a[2] * w1 + b[2] * w2];
}

function densifyPolygon(poly, maxStepDeg = 2.8) {
  const vecs = [];
  for (let i = 0; i < poly.length; i++) {
    const a = latLonToVec3(poly[i][0], poly[i][1]);
    const b = latLonToVec3(poly[(i + 1) % poly.length][0], poly[(i + 1) % poly.length][1]);
    const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const angleDeg = Math.acos(dot) * RAD2DEG;
    const steps = Math.max(1, Math.ceil(angleDeg / maxStepDeg));
    for (let s = 0; s < steps; s++) {
      vecs.push(s === 0 ? a : slerpVec3(a, b, s / steps));
    }
  }
  return vecs;
}

function densifyFlatRing(flat, scale = 100, maxStepDeg = 2.6, closed = true) {
  const count = flat.length >> 1;
  const vecs = [];
  const limit = closed ? count : count - 1;
  for (let i = 0; i < limit; i++) {
    const lonA = flat[i * 2] / scale;
    const latA = flat[i * 2 + 1] / scale;
    const nextIdx = (i + 1) % count;
    const lonB = flat[nextIdx * 2] / scale;
    const latB = flat[nextIdx * 2 + 1] / scale;
    const a = latLonToVec3(latA, lonA);
    const b = latLonToVec3(latB, lonB);
    const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const angleDeg = Math.acos(dot) * RAD2DEG;
    const steps = Math.max(1, Math.ceil(angleDeg / maxStepDeg));
    for (let s = 0; s < steps; s++) {
      vecs.push(s === 0 ? a : slerpVec3(a, b, s / steps));
    }
  }
  if (!closed && count > 0) {
    vecs.push(latLonToVec3(flat[(count - 1) * 2 + 1] / scale, flat[(count - 1) * 2] / scale));
  }
  return vecs;
}

function buildGeoEntry(vecs) {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < vecs.length; i++) {
    sx += vecs[i][0];
    sy += vecs[i][1];
    sz += vecs[i][2];
  }
  const len = Math.hypot(sx, sy, sz);
  if (len < 1e-4) {
    return { vecs, center: [0, 1, 0], sinRadius: 1, isLarge: true };
  }
  const center = [sx / len, sy / len, sz / len];
  let minDot = 1;
  for (let i = 0; i < vecs.length; i++) {
    const d = vecs[i][0] * center[0] + vecs[i][1] * center[1] + vecs[i][2] * center[2];
    if (d < minDot) minDot = d;
  }
  const isLarge = minDot < 0.25;
  const sinRadius = isLarge ? 1 : Math.sqrt(Math.max(0, 1 - minDot * minDot));
  return { vecs, center, sinRadius, isLarge };
}

function computeSubsolarPoint(date = new Date()) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
  const dayOfYear = (date - start) / 86400000;
  // Approximate solar declination in degrees
  const decl = -23.44 * Math.cos(((360 / 365) * (dayOfYear + 10)) * DEG2RAD);
  const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const subsolarLon = (12 - utcHours) * 15;
  return { lat: decl, lon: subsolarLon };
}

export function buildAircraftOccupancyGrid(projectedFlights, cellSize = 24) {
  const cells = new Map();
  if (!Array.isArray(projectedFlights) || projectedFlights.length === 0) {
    return { cellSize, cells, count: 0 };
  }
  for (let i = 0; i < projectedFlights.length; i++) {
    const f = projectedFlights[i];
    if (!Number.isFinite(f.x) || !Number.isFinite(f.y)) continue;
    const cx = Math.floor(f.x / cellSize);
    const cy = Math.floor(f.y / cellSize);
    const key = (cx + 2048) * 8192 + (cy + 2048);
    let bucket = cells.get(key);
    if (!bucket) {
      bucket = [];
      cells.set(key, bucket);
    }
    bucket.push(f.x, f.y);
  }
  return { cellSize, cells, count: projectedFlights.length };
}

export function countAircraftInBox(grid, x1, y1, x2, y2, iconPad = 7) {
  if (!grid || !grid.count) return 0;
  const minX = x1 - iconPad;
  const maxX = x2 + iconPad;
  const minY = y1 - iconPad;
  const maxY = y2 + iconPad;
  const cs = grid.cellSize;
  const cx1 = Math.floor(minX / cs);
  const cx2 = Math.floor(maxX / cs);
  const cy1 = Math.floor(minY / cs);
  const cy2 = Math.floor(maxY / cs);
  let hits = 0;
  for (let cx = cx1; cx <= cx2; cx++) {
    const rowBase = (cx + 2048) * 8192;
    for (let cy = cy1; cy <= cy2; cy++) {
      const bucket = grid.cells.get(rowBase + (cy + 2048));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i += 2) {
        const px = bucket[i];
        const py = bucket[i + 1];
        if (px >= minX && px <= maxX && py >= minY && py <= maxY) {
          hits++;
        }
      }
    }
  }
  return hits;
}

export function getPlaceZoomPolicy(place, zoom) {
  if (!place) return { visible: false };
  if (zoom < (place.minZoom ?? 0.85)) return { visible: false };
  if (place.maxZoom && zoom > place.maxZoom) return { visible: false };

  // Wide-view decluttering: defer secondary cities in dense hubs until user zooms closer
  if (place.type === 'city1' && (place.priority ?? 5) < 9) {
    if (zoom < Math.max(place.minZoom ?? 1.2, 1.85)) {
      return { visible: false };
    }
  } else if (place.type === 'city2') {
    if (zoom < Math.max(place.minZoom ?? 2.2, 2.6)) {
      return { visible: false };
    }
  }

  let padScale = 1.0;
  let maxAircraftHits = 1;
  if (zoom < 2.2) {
    padScale = 1.35;
    maxAircraftHits = place.type === 'ocean' ? 1 : 0;
  } else if (zoom < 4.0) {
    padScale = 1.15;
    maxAircraftHits = place.type === 'city1' ? 1 : (place.type === 'ocean' ? 2 : 0);
  } else {
    padScale = 1.0;
    maxAircraftHits = place.type === 'city1' ? 2 : (place.type === 'ocean' ? 3 : 1);
  }

  return { visible: true, maxAircraftHits, padScale };
}

export function selectPlaceLabelPlacement(candidates, placedBoxes, aircraftGrid, maxAircraftHits = 0, bounds = null) {
  let best = null;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const box = c.box;
    if (bounds) {
      if (box[0] < bounds.minX || box[2] > bounds.maxX || box[1] < bounds.minY || box[3] > bounds.maxY) {
        continue;
      }
    }
    let blocked = false;
    for (let j = 0; j < placedBoxes.length; j++) {
      const b = placedBoxes[j];
      if (box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    const hits = countAircraftInBox(aircraftGrid, box[0], box[1], box[2], box[3]);
    if (hits > maxAircraftHits) continue;

    const penalty = c.offsetPenalty ?? i;
    if (!best || hits < best.hits || (hits === best.hits && penalty < best.offsetPenalty)) {
      best = { ...c, hits, offsetPenalty: penalty };
      if (hits === 0 && penalty === 0) return best;
    }
  }
  return best;
}

/**
 * Inverse orthographic projection: convert 2D canvas coordinates (px, py) on the globe disc into geographic (lat, lon).
 * Returns null when (px, py) falls outside the visible planet disc.
 */
export function screenToLatLon(px, py, cx, cy, R, camLat, camLon) {
  if (!R || R <= 0) return null;
  const rx = (px - cx) / R;
  const ry = -(py - cy) / R;
  const r2 = rx * rx + ry * ry;
  if (r2 > 1) return null;
  const rz = Math.sqrt(Math.max(0, 1 - r2));

  const latRad = camLat * DEG2RAD;
  const lonRad = -camLon * DEG2RAD;
  const cosLat = Math.cos(latRad);
  const sinLat = Math.sin(latRad);
  const cosLon = Math.cos(lonRad);
  const sinLon = Math.sin(lonRad);

  // Inverse X rotation (-camLat)
  const x1 = rx;
  const y1 = ry * cosLat + rz * sinLat;
  const z1 = -ry * sinLat + rz * cosLat;

  // Inverse Y rotation (+camLon)
  const vx = x1 * cosLon - z1 * sinLon;
  const vy = y1;
  const vz = x1 * sinLon + z1 * cosLon;

  const lat = Math.asin(Math.max(-1, Math.min(1, vy))) * RAD2DEG;
  const lon = Math.atan2(vx, vz) * RAD2DEG;
  return { lat, lon };
}

/**
 * Closed-form camera solver that keeps the geographic point under (px, py) anchored at (px, py) while zooming from currentZoom to nextZoom.
 */
export function computeZoomToCursorCamera({
  px,
  py,
  cx,
  cy,
  baseRadius,
  camLat,
  camLon,
  currentZoom,
  nextZoom,
  maxLat = 84
}) {
  const curR = baseRadius * currentZoom;
  const pt = screenToLatLon(px, py, cx, cy, curR, camLat, camLon);
  if (!pt) {
    return { lat: camLat, lon: camLon, zoom: nextZoom };
  }

  const nextR = Math.max(1e-3, baseRadius * nextZoom);
  let rx2 = (px - cx) / nextR;
  let ry2 = -(py - cy) / nextR;

  const v = latLonToVec3(pt.lat, pt.lon);
  const vx = v[0];
  const vy = v[1];
  const vz = v[2];
  const cosPtLatSq = Math.max(0, 1 - vy * vy);
  const maxRx = Math.sqrt(Math.max(0, cosPtLatSq - 1e-6)) * 0.998;

  // Clamp gracefully if zooming out moves cursor past the limb or if point latitude cannot reach horizontal offset rx2
  const r2Next = rx2 * rx2 + ry2 * ry2;
  if (r2Next > 0.985) {
    const scale = Math.sqrt(0.985 / r2Next);
    rx2 *= scale;
    ry2 *= scale;
  }
  if (Math.abs(rx2) > maxRx) {
    const scale = maxRx > 0 ? maxRx / Math.abs(rx2) : 0;
    rx2 *= scale;
    ry2 *= scale;
  }

  const rz2 = Math.sqrt(Math.max(0, 1 - rx2 * rx2 - ry2 * ry2));
  const z1 = Math.sqrt(Math.max(0, cosPtLatSq - rx2 * rx2));
  const y1 = vy;

  const newLatDeg = Math.atan2(y1 * rz2 - z1 * ry2, y1 * ry2 + z1 * rz2) * RAD2DEG;
  const lonRad = (cosPtLatSq > 1e-7)
    ? Math.atan2(vz * rx2 - vx * z1, vx * rx2 + vz * z1)
    : (-camLon * DEG2RAD);
  const rawNewLon = -lonRad * RAD2DEG;
  const diffLon = ((rawNewLon - camLon + 540) % 360) - 180;

  return {
    lat: Math.max(-maxLat, Math.min(maxLat, newLatDeg)),
    lon: camLon + diffLon,
    zoom: nextZoom
  };
}

/**
 * Format compact ATC radar callsign + flight-level + vertical trend tag for zoomed-in globe views.
 */
export function formatAtcTagLabel(flight, zoom) {
  if (!flight) return '';
  const isEstimated = Boolean(flight.estimated);
  const isEmergency = !isEstimated && (flight.squawk === '7700' || flight.squawk === '7600' || flight.squawk === '7500');
  const ident = flight.iataFlight || flight.callsign || flight.icao24 || '';
  if (isEmergency) {
    return `🚨 ${flight.squawk} ${flight.callsign || ident}`;
  }
  const base = `${isEstimated ? '~' : ''}${ident}`;
  if (zoom >= 4.5 && typeof flight.altitudeFt === 'number' && flight.altitudeFt > 0) {
    const vr = flight.verticalRateFpm || 0;
    const trend = vr > 350 ? '↑' : (vr < -350 ? '↓' : '');
    const fl = Math.round(flight.altitudeFt / 100);
    const flStr = flight.altitudeFt >= 10000
      ? `FL${String(fl).padStart(3, '0')}`
      : `${(flight.altitudeFt / 1000).toFixed(1)}k`;
    return `${base} · ${flStr}${trend}`;
  }
  return base;
}

/**
 * Closed-form zero-allocation spherical projection + local tangent-plane screen heading & Great-Circle wake tail.
 * Eliminates 3x latLonToVec3 / _rotateVec array allocations per aircraft (~1.8M allocations/sec at 10k flights).
 * Writes into `out` and returns true if visible on-screen, or false if occluded/culled.
 */
export function projectFlightTangent(
  out,
  latDeg,
  lonDeg,
  headingDeg,
  camLonDeg,
  cosCamLat,
  sinCamLat,
  cx,
  cy,
  R,
  lift,
  minX,
  minY,
  maxX,
  maxY,
  bypassBounds,
  cosBack,
  sinBack,
  wantTail,
  wantSurface
) {
  const phi = latDeg * DEG2RAD;
  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const dLon = (lonDeg - camLonDeg) * DEG2RAD;
  const sinDLon = Math.sin(dLon);
  const cosDLon = Math.cos(dLon);

  const rx = cosPhi * sinDLon;
  const y1 = sinPhi;
  const z1 = cosPhi * cosDLon;
  const ry = y1 * cosCamLat - z1 * sinCamLat;
  const rz = y1 * sinCamLat + z1 * cosCamLat;

  const visible = rz > -0.02 || (rx * rx + ry * ry) * (lift * lift) > 1.004004;
  if (!visible) return false;

  const rl = R * lift;
  const px = cx + rx * rl;
  const py = cy - ry * rl;
  if (!bypassBounds && (px < minX || px > maxX || py < minY || py > maxY)) {
    return false;
  }

  const psi = (headingDeg || 0) * DEG2RAD;
  const sinPsi = Math.sin(psi);
  const cosPsi = Math.cos(psi);

  const tx1 = sinPsi * cosDLon - cosPsi * sinPhi * sinDLon;
  const ty1 = cosPsi * cosPhi;
  const tz1 = -sinPsi * sinDLon - cosPsi * sinPhi * cosDLon;

  const trx = tx1;
  const tryCam = ty1 * cosCamLat - tz1 * sinCamLat;
  const trz = ty1 * sinCamLat + tz1 * cosCamLat;

  const screenDx = trx;
  const screenDy = -tryCam;
  const hyp = Math.sqrt(screenDx * screenDx + screenDy * screenDy);

  out.x = px;
  out.y = py;
  out.z = rz;
  if (hyp > 1e-6) {
    out.cosA = screenDx / hyp;
    out.sinA = screenDy / hyp;
    out.angle = Math.atan2(screenDy, screenDx);
  } else {
    out.cosA = 1;
    out.sinA = 0;
    out.angle = 0;
  }

  if (wantTail) {
    const tailRz = rz * cosBack - trz * sinBack;
    if (tailRz > -0.05) {
      out.hasTail = true;
      out.tailX = cx + (rx * cosBack - trx * sinBack) * rl;
      out.tailY = cy - (ry * cosBack - tryCam * sinBack) * rl;
    } else {
      out.hasTail = false;
    }
  } else {
    out.hasTail = false;
  }

  if (wantSurface && rz > 0) {
    out.hasSurface = true;
    out.surfaceX = cx + rx * R;
    out.surfaceY = cy - ry * R;
  } else {
    out.hasSurface = false;
  }

  return true;
}

let cachedUnitPaths = null;

function buildPolyPath(pts) {
  const p = new Path2D();
  p.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) {
    p.lineTo(pts[i], pts[i + 1]);
  }
  p.closePath();
  return p;
}

function getAircraftUnitPaths() {
  if (cachedUnitPaths) return cachedUnitPaths;
  if (typeof Path2D === 'undefined') return null;

  const heliBody = new Path2D();
  heliBody.moveTo(0.78, 0);
  heliBody.quadraticCurveTo(0.52, 0.32, -0.1, 0.24);
  heliBody.lineTo(-0.92, 0.08);
  heliBody.lineTo(-1.06, 0.34);
  heliBody.lineTo(-1.16, 0.30);
  heliBody.lineTo(-1.05, 0);
  heliBody.lineTo(-1.16, -0.30);
  heliBody.lineTo(-1.06, -0.34);
  heliBody.lineTo(-0.92, -0.08);
  heliBody.lineTo(-0.1, -0.24);
  heliBody.quadraticCurveTo(0.52, -0.32, 0.78, 0);
  heliBody.closePath();

  const heliRotor = new Path2D();
  heliRotor.moveTo(-0.78, 0);
  heliRotor.lineTo(0.78, 0);
  heliRotor.moveTo(0, -0.78);
  heliRotor.lineTo(0, 0.78);

  const propBody = buildPolyPath([
    0.98, 0, 0.72, 0.14, 0.28, 0.16, 0.22, 1.08, -0.08, 1.08, -0.12, 0.15,
    -0.78, 0.10, -0.86, 0.42, -1.02, 0.40, -0.96, 0, -1.02, -0.40, -0.86, -0.42,
    -0.78, -0.10, -0.12, -0.15, -0.08, -1.08, 0.22, -1.08, 0.28, -0.16, 0.72, -0.14
  ]);
  const propDisc = new Path2D();
  propDisc.moveTo(1.05, -0.26);
  propDisc.lineTo(1.05, 0.26);

  const bizjet = buildPolyPath([
    1.2, 0, 0.35, 0.13, -0.15, 0.92, -0.38, 0.84, -0.18, 0.15, -0.56, 0.24,
    -0.76, 0.20, -0.78, 0.10, -1.08, 0.44, -1.18, 0.38, -1.02, 0, -1.18, -0.38,
    -1.08, -0.44, -0.78, -0.10, -0.76, -0.20, -0.56, -0.24, -0.18, -0.15,
    -0.38, -0.84, -0.15, -0.92, 0.35, -0.13
  ]);

  const military_fighter = buildPolyPath([
    1.24, 0, 0.35, 0.18, -0.42, 0.96, -0.62, 0.88, -0.54, 0.22, -0.96, 0.48,
    -1.12, 0.40, -0.98, 0.14, -1.06, 0, -0.98, -0.14, -1.12, -0.40, -0.96, -0.48,
    -0.54, -0.22, -0.62, -0.88, -0.42, -0.96, 0.35, -0.18
  ]);

  const military_heavy = buildPolyPath([
    1.08, 0, 0.82, 0.21, 0.26, 0.23, -0.08, 1.06, -0.34, 1.02, -0.20, 0.23,
    -0.82, 0.18, -1.06, 0.52, -1.18, 0.46, -1.02, 0, -1.18, -0.46, -1.06, -0.52,
    -0.82, -0.18, -0.20, -0.23, -0.34, -1.02, -0.08, -1.06, 0.26, -0.23, 0.82, -0.21
  ]);

  const uav = buildPolyPath([
    0.95, 0, 0.15, 0.10, 0.05, 1.28, -0.12, 1.28, -0.10, 0.10, -0.88, 0.08,
    -1.06, 0.34, -0.96, 0, -1.06, -0.34, -0.88, -0.08, -0.10, -0.10, -0.12, -1.28,
    0.05, -1.28, 0.15, -0.10
  ]);

  const balloon = new Path2D();
  balloon.arc(0, 0, 0.62, 0, Math.PI * 2);

  const super_heavy = buildPolyPath([
    1.14, 0, 0.82, 0.21, 0.32, 0.23, -0.18, 1.08, -0.44, 1.02, -0.24, 0.23,
    -0.78, 0.18, -1.04, 0.50, -1.16, 0.44, -0.98, 0, -1.16, -0.44, -1.04, -0.50,
    -0.78, -0.18, -0.24, -0.23, -0.44, -1.02, -0.18, -1.08, 0.32, -0.23, 0.82, -0.21
  ]);
  super_heavy.rect(0.04, 0.36, 0.24, 0.12);
  super_heavy.rect(-0.12, 0.66, 0.22, 0.11);
  super_heavy.rect(0.04, -0.48, 0.24, 0.12);
  super_heavy.rect(-0.12, -0.77, 0.22, 0.11);

  const heavy = buildPolyPath([
    1.16, 0, 0.82, 0.18, 0.30, 0.20, -0.16, 1.06, -0.42, 0.98, -0.20, 0.20,
    -0.78, 0.15, -1.02, 0.46, -1.15, 0.42, -0.98, 0, -1.15, -0.42, -1.02, -0.46,
    -0.78, -0.15, -0.20, -0.20, -0.42, -0.98, -0.16, -1.06, 0.30, -0.20, 0.82, -0.18
  ]);
  heavy.rect(0.04, 0.34, 0.25, 0.12);
  heavy.rect(0.04, -0.46, 0.25, 0.12);

  const cargoSpine = new Path2D();
  cargoSpine.rect(-0.45, -0.10, 0.95, 0.20);

  const narrowbody = buildPolyPath([
    1.15, 0, 0.25, 0.19, -0.18, 1.02, -0.44, 0.92, -0.22, 0.18, -0.78, 0.13,
    -1.02, 0.44, -1.15, 0.40, -0.98, 0, -1.15, -0.40, -1.02, -0.44, -0.78, -0.13,
    -0.22, -0.18, -0.44, -0.92, -0.18, -1.02, 0.25, -0.19
  ]);

  const fastJet = buildPolyPath([1.15, 0, -0.72, 0.78, -0.35, 0, -0.72, -0.78]);
  const fastProp = buildPolyPath([0.9, 0, 0.1, 0.95, -0.85, 0, 0.1, -0.95]);
  const fastHeli = new Path2D();
  fastHeli.arc(0, 0, 0.65, 0, Math.PI * 2);

  cachedUnitPaths = {
    helicopter: heliBody,
    heliRotor,
    prop: propBody,
    propDisc,
    bizjet,
    military_fighter,
    military_heavy,
    uav,
    balloon,
    super_heavy,
    heavy,
    cargoSpine,
    narrowbody,
    fastJet,
    fastProp,
    fastHeli
  };
  return cachedUnitPaths;
}

export class Globe3D {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelectFlight = options.onSelectFlight || (() => {});
    this.onSelectAirport = options.onSelectAirport || (() => {});
    this.onHoverFlight = options.onHoverFlight || (() => {});
    this.onCameraSettled = options.onCameraSettled || (() => {});

    // Camera state (smoothly damped toward target)
    this.minZoom = options.minZoom ?? 0.85;
    this.maxZoom = options.maxZoom ?? 150.0;
    this.camLat = options.initialLat ?? 32;
    this.camLon = options.initialLon ?? 126;
    this.zoom = options.initialZoom ?? 1.25;
    this.targetLat = this.camLat;
    this.targetLon = this.camLon;
    this.targetZoom = this.zoom;

    // Display options
    this.options = {
      autoRotate: options.autoRotate ?? true,
      dayNight: options.dayNight ?? true,
      showTrails: options.showTrails ?? true,
      showAirports: options.showAirports ?? true,
      showPlaces: options.showPlaces ?? true,
      showBorders: options.showBorders ?? true,
      showGraticule: options.showGraticule ?? true,
      altitudeColor: options.altitudeColor ?? true,
      isLight: options.isLight ?? false,
      lang: options.lang ?? 'en'
    };

    // Scene data
    this.flights = [];
    this.airports = [];
    this.selectedIcao = null;
    this.selectedAirportIata = null;
    this.hoveredIcao = null;
    this.followSelected = false;

    // Boot immediately with lightweight coastline polygons, then upgrade seamlessly to 50m detailed vector map
    this.landPolygons = WORLD_POLYGONS.map((poly) => buildGeoEntry(densifyPolygon(poly, 2.8)));
    this.borderLines = [];
    this.lakePolygons = [];
    this.cityVecs = CITY_LIGHTS.map(([lat, lon]) => latLonToVec3(lat, lon));
    this.places = PLACE_LABELS
      .map((p) => ({ ...p, vec: latLonToVec3(p.lat, p.lon) }))
      .sort((a, b) => {
        const tierOrder = { city1: 0, city2: 1, country: 2, ocean: 3 };
        if (tierOrder[a.type] !== tierOrder[b.type]) return tierOrder[a.type] - tierOrder[b.type];
        return (b.priority || 0) - (a.priority || 0);
      });
    this.stars = this._generateStarfield(140);

    // Hit-test cache & reusable zero-allocation projection / batching buffers
    this.screenFlights = [];
    this.screenAirports = [];
    this._projPool = [];
    this._projOut = [];
    this._trailBuckets = new Map();

    // Offscreen static globe layer cache (eliminates redundant 50m vector redraws when stationary)
    this.baseCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    this.baseCtx = this.baseCanvas ? this.baseCanvas.getContext('2d') : null;
    this._baseCacheKey = '';
    this._baseCacheTimeMs = 0;
    this._baseCachedAirports = [];
    this._baseCacheRedraws = 0;

    // Interaction & accessibility state
    this.isDragging = false;
    this.dragMoved = false;
    this.lastPointer = { x: 0, y: 0 };
    this.velocityLon = 0;
    this.velocityLat = 0;
    this._wheelSettleTimer = null;
    this.reducedMotion = Boolean(
      options.reducedMotion ??
      (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
    );
    if (typeof window !== 'undefined' && window.matchMedia) {
      try {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        mq.addEventListener?.('change', (ev) => { this.reducedMotion = Boolean(ev.matches); });
      } catch {
        // Ignore legacy matchMedia listener errors
      }
    }
    this.lastFrameTime = performance.now();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this._bindEvents();
    this.resize();
  }

  /**
   * Load high-resolution Natural Earth 50m land polygons, country borders, and lakes.
   */
  setDetailedGeo(geo) {
    if (!geo || !Array.isArray(geo.land)) return;
    const scale = geo.scale || 100;
    this.landPolygons = geo.land.map((ring) => buildGeoEntry(densifyFlatRing(ring, scale, 2.6, true)));
    this.borderLines = Array.isArray(geo.borders)
      ? geo.borders.map((line) => buildGeoEntry(densifyFlatRing(line, scale, 2.6, false)))
      : [];
    this.lakePolygons = Array.isArray(geo.lakes)
      ? geo.lakes.map((ring) => buildGeoEntry(densifyFlatRing(ring, scale, 2.6, true)))
      : [];
    this._baseCacheKey = '';
  }

  _generateStarfield(count) {
    const stars = [];
    let seed = 4219;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < count; i++) {
      stars.push({
        x: rand(),
        y: rand(),
        r: 0.5 + rand() * 1.15,
        alpha: 0.18 + rand() * 0.55
      });
    }
    return stars;
  }

  setFlights(flights) {
    this.flights = flights || [];
  }

  setAirports(airports) {
    this.airports = (airports || []).map((a) => ({
      ...a,
      vec: latLonToVec3(a.lat, a.lon)
    }));
    this._baseCacheKey = '';
  }

  setOption(key, value) {
    this.options[key] = value;
    this._baseCacheKey = '';
  }

  setSelectedFlight(icao24, fly = false) {
    this.selectedIcao = icao24;
    if (!icao24) {
      this.followSelected = false;
      return;
    }
    if (fly) {
      const f = this.flights.find((item) => item.icao24 === icao24);
      if (f) {
        this.flyTo(f.lat, f.lon, Math.max(this.targetZoom, 2.1));
      }
    }
  }

  setFollowSelected(enabled) {
    this.followSelected = Boolean(enabled);
  }

  flyTo(lat, lon, zoom = 1.6) {
    this.targetLat = Math.max(-80, Math.min(80, lat));
    // Pick shortest longitude wrap path
    let diff = ((lon - this.targetLon + 540) % 360) - 180;
    this.targetLon += diff;
    this.targetZoom = Math.max(this.minZoom, Math.min(this.maxZoom, zoom));
    if (this.reducedMotion) {
      this.camLat = this.targetLat;
      this.camLon = this.targetLon;
      this.zoom = this.targetZoom;
      this.velocityLat = 0;
      this.velocityLon = 0;
    }
  }

  _getBaseRadius() {
    return this.width < this.height
      ? Math.min(this.width * 0.45, this.height * 0.36)
      : Math.min(this.width, this.height) * 0.39;
  }

  _scheduleCameraSettled(delayMs = 320) {
    if (this._wheelSettleTimer) clearTimeout(this._wheelSettleTimer);
    this._wheelSettleTimer = setTimeout(() => {
      this._wheelSettleTimer = null;
      this.onCameraSettled({ lat: this.targetLat, lon: this.targetLon, zoom: this.targetZoom });
    }, delayMs);
  }

  resize() {
    const rect = this.canvas.parentElement
      ? this.canvas.parentElement.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };
    this.width = Math.max(300, rect.width);
    this.height = Math.max(300, rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    if (this.baseCanvas) {
      this.baseCanvas.width = this.canvas.width;
      this.baseCanvas.height = this.canvas.height;
    }
    this._baseCacheKey = '';
  }

  _bindEvents() {
    const el = this.canvas;
    const activePointers = new Map();
    let prevPinchDist = null;
    let wasPinching = false;

    const getPinchDistance = () => {
      const pts = Array.from(activePointers.values());
      if (pts.length < 2) return null;
      return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    };

    el.addEventListener('pointerdown', (e) => {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      this.velocityLon = 0;
      this.velocityLat = 0;
      el.setPointerCapture(e.pointerId);

      if (activePointers.size === 1) {
        this.isDragging = true;
        this.dragMoved = false;
        wasPinching = false;
        prevPinchDist = null;
        this.lastPointer = { x: e.clientX, y: e.clientY };
      } else if (activePointers.size === 2) {
        // Transition cleanly into pinch-to-zoom
        this.isDragging = false;
        this.dragMoved = true;
        wasPinching = true;
        this.followSelected = false;
        prevPinchDist = getPinchDistance();
      }
    });

    el.addEventListener('pointermove', (e) => {
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      }

      // Two-finger pinch-to-zoom (up to 30x)
      if (activePointers.size >= 2) {
        const dist = getPinchDistance();
        if (dist && prevPinchDist && prevPinchDist > 8) {
          const ratio = dist / prevPinchDist;
          this.targetZoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.targetZoom * ratio));
        }
        prevPinchDist = dist;
        return;
      }

      // Single-finger / mouse orbit drag (1:1 pixel-locked even at 150x deep zoom)
      if (this.isDragging && activePointers.size === 1) {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        const moveThresh = e.pointerType === 'touch' ? 5 : 2;
        if (Math.abs(dx) > moveThresh || Math.abs(dy) > moveThresh) {
          this.dragMoved = true;
          this.followSelected = false;
        }
        const baseRadius = this._getBaseRadius();
        const R = Math.max(80, baseRadius * this.zoom);
        const degPerPx = RAD2DEG / R;
        const cosLat = Math.max(0.2, Math.cos(this.camLat * DEG2RAD));
        const dLon = (-dx * degPerPx) / cosLat;
        const dLat = dy * degPerPx;
        this.targetLon += dLon;
        this.targetLat = Math.max(-84, Math.min(84, this.targetLat + dLat));
        this.velocityLon = dLon * 0.32;
        this.velocityLat = dLat * 0.32;
        this.lastPointer = { x: e.clientX, y: e.clientY };
        return;
      }

      // Hover tooltip for mouse/pen only (avoid sticky tooltips on touch screens)
      if (e.pointerType === 'touch') return;
      const hit = this._hitTest(px, py, 16);
      const nextHover = hit ? hit.flight.icao24 : null;
      if (nextHover !== this.hoveredIcao) {
        this.hoveredIcao = nextHover;
        el.style.cursor = hit ? 'pointer' : 'grab';
      }
      this.onHoverFlight(hit ? hit.flight : null, { x: px, y: py });
    });

    const handlePointerEnd = (e, allowTap) => {
      activePointers.delete(e.pointerId);
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      if (activePointers.size === 1) {
        // Resume smooth drag from remaining finger after pinch ends
        const remaining = Array.from(activePointers.values())[0];
        this.lastPointer = { x: remaining.x, y: remaining.y };
        this.isDragging = true;
        prevPinchDist = null;
        return;
      }

      if (activePointers.size === 0) {
        const shouldTap = allowTap && !this.dragMoved && !wasPinching;
        const movedView = this.dragMoved || wasPinching;
        this.isDragging = false;
        prevPinchDist = null;
        wasPinching = false;

        if (movedView) {
          this.onCameraSettled({ lat: this.targetLat, lon: this.targetLon, zoom: this.targetZoom });
        }

        if (shouldTap) {
          const rect = el.getBoundingClientRect();
          const px = e.clientX - rect.left;
          const py = e.clientY - rect.top;
          const tapRadius = e.pointerType === 'touch' ? 30 : 18;
          const hit = this._hitTest(px, py, tapRadius);
          if (hit) {
            this.selectedAirportIata = null;
            this.selectedIcao = hit.flight.icao24;
            this.onSelectFlight(hit.flight);
          } else {
            const airportHit = this.options.showAirports ? this._hitTestAirport(px, py, tapRadius) : null;
            if (airportHit) {
              this.selectedIcao = null;
              this.followSelected = false;
              this.selectedAirportIata = airportHit.airport.iata;
              this.onSelectAirport(airportHit.airport);
            } else {
              this.selectedIcao = null;
              this.selectedAirportIata = null;
              this.followSelected = false;
              this.onSelectFlight(null);
            }
          }
        }
      }
    };

    el.addEventListener('pointerup', (e) => handlePointerEnd(e, true));
    el.addEventListener('pointercancel', (e) => handlePointerEnd(e, false));

    el.addEventListener('pointerleave', () => {
      this.hoveredIcao = null;
      this.onHoverFlight(null, { x: 0, y: 0 });
    });

    const zoomAtPointer = (clientX, clientY, nextZoom, disengageFollow = false) => {
      const clampedZoom = Math.max(this.minZoom, Math.min(this.maxZoom, nextZoom));
      if (disengageFollow) this.followSelected = false;
      if (!this.followSelected) {
        const rect = el.getBoundingClientRect();
        const px = clientX - rect.left;
        const py = clientY - rect.top;
        const solved = computeZoomToCursorCamera({
          px,
          py,
          cx: this.width * 0.5,
          cy: this.height * 0.5,
          baseRadius: this._getBaseRadius(),
          camLat: this.targetLat,
          camLon: this.targetLon,
          currentZoom: this.targetZoom,
          nextZoom: clampedZoom,
          maxLat: 84
        });
        this.targetLat = solved.lat;
        this.targetLon = solved.lon;
      }
      this.targetZoom = clampedZoom;
      if (this.reducedMotion) {
        this.camLat = this.targetLat;
        this.camLon = this.targetLon;
        this.zoom = this.targetZoom;
      }
      this._scheduleCameraSettled();
    };

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0018);
        zoomAtPointer(e.clientX, e.clientY, this.targetZoom * factor, false);
      },
      { passive: false }
    );

    el.addEventListener('dblclick', (e) => {
      zoomAtPointer(e.clientX, e.clientY, this.targetZoom * 2.0, true);
    });
  }

  _hitTest(px, py, radiusPx = 16) {
    let best = null;
    let bestDistSq = radiusPx * radiusPx;
    // Iterate backwards so closer (frontmost) aircraft win
    for (let i = this.screenFlights.length - 1; i >= 0; i--) {
      const item = this.screenFlights[i];
      const dx = item.x - px;
      const dy = item.y - py;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestDistSq) {
        bestDistSq = d2;
        best = item;
      }
    }
    return best;
  }

  _computeRotationMatrix() {
    const lonRad = -this.camLon * DEG2RAD;
    const latRad = this.camLat * DEG2RAD;
    return {
      cosLon: Math.cos(lonRad),
      sinLon: Math.sin(lonRad),
      cosLat: Math.cos(latRad),
      sinLat: Math.sin(latRad)
    };
  }

  _rotateVec(v, m) {
    // Rotate around Y by -camLon
    const x1 = v[0] * m.cosLon + v[2] * m.sinLon;
    const y1 = v[1];
    const z1 = -v[0] * m.sinLon + v[2] * m.cosLon;
    // Rotate around X by camLat
    const x2 = x1;
    const y2 = y1 * m.cosLat - z1 * m.sinLat;
    const z2 = y1 * m.sinLat + z1 * m.cosLat;
    return [x2, y2, z2];
  }

  _projectVec(v, m, cx, cy, R, altitudeScale = 1) {
    const r = this._rotateVec(v, m);
    const sx = cx + r[0] * R * altitudeScale;
    const sy = cy - r[1] * R * altitudeScale;
    return { x: sx, y: sy, z: r[2], rx: r[0], ry: r[1], rz: r[2] };
  }

  render(now = performance.now()) {
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;

    // Follow selected aircraft smoothly if locked
    if (this.followSelected && this.selectedIcao) {
      const tracked = this.flights.find((f) => f.icao24 === this.selectedIcao);
      if (tracked) {
        this.targetLat = Math.max(-80, Math.min(80, tracked.lat));
        const diff = ((tracked.lon - this.targetLon + 540) % 360) - 180;
        this.targetLon += diff * 0.22;
      }
    } else if (this.options.autoRotate && !this.isDragging) {
      this.targetLon += dt * 2.1;
    }

    // Apply subtle inertia after dragging (fine threshold supports 150x deep zoom)
    if (!this.isDragging && (Math.abs(this.velocityLon) > 0.0002 || Math.abs(this.velocityLat) > 0.0002)) {
      this.targetLon += this.velocityLon;
      this.targetLat = Math.max(-84, Math.min(84, this.targetLat + this.velocityLat));
      this.velocityLon *= 0.91;
      this.velocityLat *= 0.91;
    }

    // Smooth camera damping (multiplicative log-space zoom damping stays silky from 0.85x to 150x)
    const damp = 1 - Math.exp(-dt * 9.5);
    this.camLat += (this.targetLat - this.camLat) * damp;
    this.camLon += (this.targetLon - this.camLon) * damp;
    this.zoom *= Math.pow(this.targetZoom / Math.max(0.01, this.zoom), damp);

    const ctx = this.ctx;
    const W = this.width;
    const H = this.height;
    const isLight = this.options.isLight;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const baseRadius = W < H ? Math.min(W * 0.45, H * 0.36) : Math.min(W, H) * 0.39;
    const R = baseRadius * this.zoom;
    const mat = this._computeRotationMatrix();

    const baseKey = [
      W, H, this.dpr,
      this.camLat.toFixed(4),
      this.camLon.toFixed(4),
      this.zoom.toFixed(5),
      isLight ? 1 : 0,
      this.options.dayNight ? 1 : 0,
      this.options.showGraticule ? 1 : 0,
      this.options.showBorders ? 1 : 0,
      this.landPolygons.length
    ].join('|');

    const needsBaseRedraw = !this.baseCtx ||
      this._baseCacheKey !== baseKey ||
      (this.options.dayNight && now - this._baseCacheTimeMs > 60_000);

    const drawStaticBase = (bctx) => {
      // 1. Background
      if (isLight) {
        const bgGrad = bctx.createRadialGradient(W * 0.5, H * 0.45, 40, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
        bgGrad.addColorStop(0, '#eef4fb');
        bgGrad.addColorStop(1, '#dce7f3');
        bctx.fillStyle = bgGrad;
        bctx.fillRect(0, 0, W, H);
      } else {
        const bgGrad = bctx.createRadialGradient(W * 0.5, H * 0.48, 40, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
        bgGrad.addColorStop(0, '#0a1628');
        bgGrad.addColorStop(0.65, '#050c17');
        bgGrad.addColorStop(1, '#02060d');
        bctx.fillStyle = bgGrad;
        bctx.fillRect(0, 0, W, H);

        // Subtle starfield
        for (const s of this.stars) {
          bctx.fillStyle = `rgba(210, 228, 255, ${s.alpha})`;
          bctx.beginPath();
          bctx.arc(s.x * W, s.y * H, s.r, 0, Math.PI * 2);
          bctx.fill();
        }
      }

      // Solar direction in rotated camera space
      const sun = computeSubsolarPoint();
      const sunWorld = latLonToVec3(sun.lat, sun.lon);
      const sunCam = this._rotateVec(sunWorld, mat);

      // 2. Atmospheric outer halo
      const haloGrad = bctx.createRadialGradient(cx, cy, R * 0.94, cx, cy, R * 1.15);
      if (isLight) {
        haloGrad.addColorStop(0, 'rgba(56, 145, 226, 0.24)');
        haloGrad.addColorStop(0.55, 'rgba(96, 165, 250, 0.09)');
        haloGrad.addColorStop(1, 'rgba(96, 165, 250, 0)');
      } else {
        haloGrad.addColorStop(0, 'rgba(56, 189, 248, 0.26)');
        haloGrad.addColorStop(0.45, 'rgba(14, 116, 194, 0.10)');
        haloGrad.addColorStop(1, 'rgba(14, 116, 194, 0)');
      }
      bctx.fillStyle = haloGrad;
      bctx.beginPath();
      bctx.arc(cx, cy, R * 1.15, 0, Math.PI * 2);
      bctx.fill();

      // 3. Ocean sphere body (clipped to planet disc)
      bctx.save();
      bctx.beginPath();
      bctx.arc(cx, cy, R, 0, Math.PI * 2);
      bctx.clip();

      const lightOffsetX = this.options.dayNight ? sunCam[0] * R * 0.45 : -R * 0.32;
      const lightOffsetY = this.options.dayNight ? -sunCam[1] * R * 0.45 : -R * 0.28;
      const oceanGrad = bctx.createRadialGradient(
        cx + lightOffsetX,
        cy + lightOffsetY,
        R * 0.08,
        cx,
        cy,
        R * 1.05
      );
      if (isLight) {
        oceanGrad.addColorStop(0, '#c8e1f6');
        oceanGrad.addColorStop(0.6, '#9fc7e8');
        oceanGrad.addColorStop(1, '#7ba9d1');
      } else {
        oceanGrad.addColorStop(0, '#123152');
        oceanGrad.addColorStop(0.58, '#0b1e36');
        oceanGrad.addColorStop(1, '#050e1c');
      }
      bctx.fillStyle = oceanGrad;
      bctx.fillRect(cx - R - 2, cy - R - 2, R * 2 + 4, R * 2 + 4);

      // 4. Adaptive Lat/Lon Graticule (subdivides cleanly as user zooms in)
      if (this.options.showGraticule) {
        this._drawGraticule(bctx, mat, cx, cy, R, isLight);
      }

      // 5. High-Resolution Continents, Islands, Major Lakes & Country Borders
      this._drawLandmasses(bctx, mat, cx, cy, R, isLight);
      if (this.lakePolygons.length > 0) {
        this._drawLakes(bctx, mat, cx, cy, R, isLight);
      }
      if (this.options.showBorders && this.borderLines.length > 0) {
        this._drawBorders(bctx, mat, cx, cy, R, isLight);
      }

      // 6. Real-time Day/Night terminator & Night City Lights
      if (this.options.dayNight) {
        this._drawTerminatorAndCities(bctx, mat, sunWorld, sunCam, cx, cy, R, isLight);
      }

      // Inner spherical rim lighting
      const rimGrad = bctx.createRadialGradient(cx, cy, R * 0.78, cx, cy, R);
      rimGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      rimGrad.addColorStop(0.82, isLight ? 'rgba(30, 64, 110, 0.06)' : 'rgba(56, 189, 248, 0.04)');
      rimGrad.addColorStop(1, isLight ? 'rgba(30, 64, 110, 0.24)' : 'rgba(125, 211, 252, 0.26)');
      bctx.fillStyle = rimGrad;
      bctx.beginPath();
      bctx.arc(cx, cy, R, 0, Math.PI * 2);
      bctx.fill();

      bctx.restore(); // End planet disc clip

      // Subtle crisp planet border
      bctx.strokeStyle = isLight ? 'rgba(59, 130, 246, 0.35)' : 'rgba(125, 211, 252, 0.28)';
      bctx.lineWidth = 1.2;
      bctx.beginPath();
      bctx.arc(cx, cy, R, 0, Math.PI * 2);
      bctx.stroke();
    };

    if (this.baseCtx) {
      if (needsBaseRedraw) {
        this.baseCtx.setTransform(1, 0, 0, 1, 0, 0);
        this.baseCtx.clearRect(0, 0, this.baseCanvas.width, this.baseCanvas.height);
        this.baseCtx.save();
        this.baseCtx.scale(this.dpr, this.dpr);
        drawStaticBase(this.baseCtx);
        this.baseCtx.restore();
        this._baseCacheKey = baseKey;
        this._baseCacheTimeMs = now;
        this._baseCacheRedraws++;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.baseCanvas, 0, 0);
      ctx.save();
      ctx.scale(this.dpr, this.dpr);
    } else {
      ctx.save();
      ctx.scale(this.dpr, this.dpr);
      drawStaticBase(ctx);
    }

    // Project visible flights once so place/airport labels can avoid dense aircraft clusters
    const projectedFlights = this._projectFlights(mat, cx, cy, R);
    this.screenFlights = projectedFlights;
    const aircraftGrid = buildAircraftOccupancyGrid(projectedFlights, 24);

    // 7. Geographic Place Names, 8. Airport Hubs & 8.5 ATC Radar Range Rings (clipped to planet disc)
    const selectedAirport = this.selectedAirportIata
      ? this.airports.find((a) => a.iata === this.selectedAirportIata)
      : null;
    const selectedFlight = this.selectedIcao
      ? this.flights.find((f) => f.icao24 === this.selectedIcao)
      : null;
    const selectedForRing = selectedAirport || (selectedFlight && this.zoom >= 1.4 ? selectedFlight : null);

    const labelBoxes = [];
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    if (this.options.showPlaces) {
      this._drawPlaces(ctx, mat, cx, cy, R, isLight, labelBoxes, aircraftGrid);
    }

    if (this.options.showAirports) {
      this._drawAirports(ctx, mat, cx, cy, R, isLight, labelBoxes, aircraftGrid);
    } else {
      this.screenAirports = [];
    }

    if (selectedForRing && Number.isFinite(selectedForRing.lat) && Number.isFinite(selectedForRing.lon)) {
      this._drawRadarRangeRings(ctx, selectedForRing.lat, selectedForRing.lon, mat, cx, cy, R, isLight, Boolean(selectedAirport));
    }

    ctx.restore();

    // 9. Selected Flight 3D Live Track & Projected Heading Vector (or Route Arc if available)
    if (selectedFlight) {
      if (selectedFlight.originCoords && selectedFlight.destCoords) {
        this._drawSelectedRouteArc(ctx, selectedFlight, mat, cx, cy, R, isLight);
      } else {
        this._drawLiveSelectedTrack(ctx, selectedFlight, mat, cx, cy, R, isLight);
      }
    }

    // 10. Aircraft Markers (depth-sorted, elevated in 3D space)
    this._drawFlights(ctx, projectedFlights, isLight, now, labelBoxes, aircraftGrid);

    ctx.restore();
  }

  _drawGraticule(ctx, mat, cx, cy, R, isLight) {
    const stepDeg = this.zoom >= 70 ? 0.2 : (this.zoom >= 28 ? 0.5 : (this.zoom >= 12 ? 2 : (this.zoom >= 5.5 ? 5 : (this.zoom >= 2.2 ? 15 : 30))));
    const sampleStep = this.zoom >= 70 ? 0.08 : (this.zoom >= 28 ? 0.2 : (this.zoom >= 8 ? 1 : (this.zoom >= 3.5 ? 2 : 4)));
    const W = this.width;
    const H = this.height;
    // Half angular viewport span for fast culling when deeply zoomed
    const spanDeg = this.zoom > 1.8 ? Math.min(95, (Math.max(W, H) / R) * RAD2DEG * 0.78 + stepDeg * 2) : 180;
    const minLat = Math.max(-84, Math.floor((this.camLat - spanDeg) / stepDeg) * stepDeg);
    const maxLat = Math.min(84, Math.ceil((this.camLat + spanDeg) / stepDeg) * stepDeg);

    ctx.lineWidth = this.zoom >= 5 ? 0.55 : 0.7;

    // Parallels
    for (let lat = minLat; lat <= maxLat + 1e-6; lat += stepDeg) {
      const isEq = Math.abs(lat) < 1e-4;
      const isMajor = isEq || Math.abs(lat - Math.round(lat / 10) * 10) < 1e-4;
      ctx.strokeStyle = isEq
        ? (isLight ? 'rgba(30, 64, 110, 0.24)' : 'rgba(125, 211, 252, 0.18)')
        : isMajor
          ? (isLight ? 'rgba(30, 64, 110, 0.11)' : 'rgba(148, 184, 218, 0.09)')
          : (isLight ? 'rgba(30, 64, 110, 0.06)' : 'rgba(148, 184, 218, 0.05)');
      ctx.beginPath();
      let penDown = false;
      const lonStart = spanDeg < 120 ? this.camLon - spanDeg * 1.4 : -180;
      const lonEnd = spanDeg < 120 ? this.camLon + spanDeg * 1.4 : 180;
      for (let lon = lonStart; lon <= lonEnd; lon += sampleStep) {
        const p = this._projectVec(latLonToVec3(lat, lon), mat, cx, cy, R);
        if (p.z > 0 && p.x >= -60 && p.x <= W + 60 && p.y >= -60 && p.y <= H + 60) {
          if (!penDown) {
            ctx.moveTo(p.x, p.y);
            penDown = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          penDown = false;
        }
      }
      ctx.stroke();
    }

    // Meridians
    const lonSpan = Math.min(180, spanDeg / Math.max(0.25, Math.cos(this.camLat * DEG2RAD)));
    const lonMin = lonSpan < 170 ? Math.floor((this.camLon - lonSpan) / stepDeg) * stepDeg : -180;
    const lonMax = lonSpan < 170 ? Math.ceil((this.camLon + lonSpan) / stepDeg) * stepDeg : 180 - stepDeg;
    for (let lon = lonMin; lon <= lonMax; lon += stepDeg) {
      const normLon = ((((lon + 180) % 360) + 360) % 360) - 180;
      const isMajor = Math.abs(normLon) % 30 === 0;
      ctx.strokeStyle = isMajor
        ? (isLight ? 'rgba(30, 64, 110, 0.11)' : 'rgba(148, 184, 218, 0.09)')
        : (isLight ? 'rgba(30, 64, 110, 0.06)' : 'rgba(148, 184, 218, 0.05)');
      ctx.beginPath();
      let penDown = false;
      for (let lat = minLat; lat <= maxLat; lat += sampleStep) {
        const p = this._projectVec(latLonToVec3(lat, lon), mat, cx, cy, R);
        if (p.z > 0 && p.x >= -60 && p.x <= W + 60 && p.y >= -60 && p.y <= H + 60) {
          if (!penDown) {
            ctx.moveTo(p.x, p.y);
            penDown = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          penDown = false;
        }
      }
      ctx.stroke();
    }
  }

  _drawPolygonEntries(ctx, entries, mat, cx, cy, R, minPxRadius = 1.1) {
    const W = this.width;
    const H = this.height;

    for (let eIdx = 0; eIdx < entries.length; eIdx++) {
      const entry = entries[eIdx];
      if (!entry.isLarge) {
        if (entry.sinRadius * R < minPxRadius) continue;
        const rc = this._rotateVec(entry.center, mat);
        if (rc[2] < -entry.sinRadius - 0.02) continue;
        const radPx = entry.sinRadius * R + 16;
        const scx = cx + rc[0] * R;
        const scy = cy - rc[1] * R;
        if (scx + radPx < 0 || scx - radPx > W || scy + radPx < 0 || scy - radPx > H) continue;
      }

      const poly = entry.vecs;
      const n = poly.length;
      const rotated = new Array(n);
      let anyVisible = false;
      let anyOnScreen = false;
      for (let i = 0; i < n; i++) {
        const r = this._rotateVec(poly[i], mat);
        rotated[i] = r;
        if (r[2] >= 0) {
          anyVisible = true;
          if (!anyOnScreen) {
            const sx = cx + r[0] * R;
            const sy = cy - r[1] * R;
            if (sx >= -80 && sx <= W + 80 && sy >= -80 && sy <= H + 80) anyOnScreen = true;
          }
        }
      }
      if (!anyVisible || (!entry.isLarge && !anyOnScreen)) continue;

      // Start at a visible vertex so hidden chains cleanly pair I_out -> I_in
      let startIdx = 0;
      for (let i = 0; i < n; i++) {
        if (rotated[i][2] >= 0) {
          startIdx = i;
          break;
        }
      }

      const clipped = [];
      let inHidden = false;
      let exitAngle = 0;
      let prevHiddenAngle = 0;
      let hiddenAngleDelta = 0;

      for (let step = 0; step <= n; step++) {
        const curr = rotated[(startIdx + step) % n];
        const prev = rotated[(startIdx + step - 1 + n) % n];
        const currVis = curr[2] >= 0;

        if (step === 0) {
          clipped.push([curr[0], curr[1]]);
          continue;
        }

        if (currVis && !inHidden) {
          clipped.push([curr[0], curr[1]]);
        } else if (!currVis && !inHidden) {
          const t = prev[2] / (prev[2] - curr[2]);
          let ix = prev[0] + (curr[0] - prev[0]) * t;
          let iy = prev[1] + (curr[1] - prev[1]) * t;
          const len = Math.hypot(ix, iy) || 1;
          ix /= len;
          iy /= len;
          clipped.push([ix, iy]);

          inHidden = true;
          exitAngle = Math.atan2(iy, ix);
          const curAng = Math.atan2(curr[1], curr[0]);
          let d = curAng - exitAngle;
          while (d > Math.PI) d -= Math.PI * 2;
          while (d < -Math.PI) d += Math.PI * 2;
          hiddenAngleDelta = d;
          prevHiddenAngle = curAng;
        } else if (!currVis && inHidden) {
          const curAng = Math.atan2(curr[1], curr[0]);
          let d = curAng - prevHiddenAngle;
          while (d > Math.PI) d -= Math.PI * 2;
          while (d < -Math.PI) d += Math.PI * 2;
          hiddenAngleDelta += d;
          prevHiddenAngle = curAng;
        } else if (currVis && inHidden) {
          const t = prev[2] / (prev[2] - curr[2]);
          let ix = prev[0] + (curr[0] - prev[0]) * t;
          let iy = prev[1] + (curr[1] - prev[1]) * t;
          const len = Math.hypot(ix, iy) || 1;
          ix /= len;
          iy /= len;

          const entryAngle = Math.atan2(iy, ix);
          let d = entryAngle - prevHiddenAngle;
          while (d > Math.PI) d -= Math.PI * 2;
          while (d < -Math.PI) d += Math.PI * 2;
          hiddenAngleDelta += d;

          const arcSteps = Math.max(2, Math.ceil(Math.abs(hiddenAngleDelta) / 0.1));
          for (let s = 1; s <= arcSteps; s++) {
            const ang = exitAngle + (hiddenAngleDelta * s) / arcSteps;
            clipped.push([Math.cos(ang), Math.sin(ang)]);
          }
          clipped.push([curr[0], curr[1]]);
          inHidden = false;
        }
      }

      if (clipped.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(cx + clipped[0][0] * R, cy - clipped[0][1] * R);
      for (let i = 1; i < clipped.length; i++) {
        ctx.lineTo(cx + clipped[i][0] * R, cy - clipped[i][1] * R);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  _drawLandmasses(ctx, mat, cx, cy, R, isLight) {
    ctx.fillStyle = isLight ? '#e8ece6' : '#19304a';
    ctx.strokeStyle = isLight ? '#7e9bb0' : '#3e6b99';
    ctx.lineWidth = Math.min(1.5, 0.78 + Math.log2(Math.max(1, this.zoom)) * 0.24);
    this._drawPolygonEntries(ctx, this.landPolygons, mat, cx, cy, R, 1.15);
  }

  _drawLakes(ctx, mat, cx, cy, R, isLight) {
    ctx.fillStyle = isLight ? '#a6cde9' : '#0c223c';
    ctx.strokeStyle = isLight ? '#7e9bb0' : '#315982';
    ctx.lineWidth = 0.7;
    this._drawPolygonEntries(ctx, this.lakePolygons, mat, cx, cy, R, 1.8);
  }

  _drawBorders(ctx, mat, cx, cy, R, isLight) {
    const W = this.width;
    const H = this.height;
    const alpha = Math.min(0.52, 0.22 + Math.log2(Math.max(1, this.zoom)) * 0.09);
    ctx.strokeStyle = isLight
      ? `rgba(71, 95, 120, ${alpha})`
      : `rgba(148, 194, 232, ${alpha})`;
    ctx.lineWidth = this.zoom >= 4 ? 1.0 : 0.75;

    ctx.beginPath();
    for (let bIdx = 0; bIdx < this.borderLines.length; bIdx++) {
      const entry = this.borderLines[bIdx];
      if (!entry.isLarge) {
        if (entry.sinRadius * R < 2.2) continue;
        const rc = this._rotateVec(entry.center, mat);
        if (rc[2] < -entry.sinRadius - 0.02) continue;
        const radPx = entry.sinRadius * R + 16;
        const scx = cx + rc[0] * R;
        const scy = cy - rc[1] * R;
        if (scx + radPx < 0 || scx - radPx > W || scy + radPx < 0 || scy - radPx > H) continue;
      }

      const vecs = entry.vecs;
      let penDown = false;
      for (let i = 0; i < vecs.length; i++) {
        const r = this._rotateVec(vecs[i], mat);
        if (r[2] > 0.01) {
          const sx = cx + r[0] * R;
          const sy = cy - r[1] * R;
          if (!penDown) {
            ctx.moveTo(sx, sy);
            penDown = true;
          } else {
            ctx.lineTo(sx, sy);
          }
        } else {
          penDown = false;
        }
      }
    }
    ctx.stroke();
  }

  _drawPlaces(ctx, mat, cx, cy, R, isLight, placedBoxes = [], aircraftGrid = null) {
    const W = this.width;
    const H = this.height;
    const zoom = this.zoom;
    const bounds = { minX: 12, minY: 12, maxX: W - 12, maxY: H - 12 };

    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    for (let i = 0; i < this.places.length; i++) {
      const pl = this.places[i];
      const policy = getPlaceZoomPolicy(pl, zoom);
      if (!policy.visible) continue;

      const p = this._projectVec(pl.vec, mat, cx, cy, R);
      if (p.z <= 0.14) continue;
      if (p.x < 18 || p.x > W - 18 || p.y < 18 || p.y > H - 18) continue;

      const horizonFade = Math.min(1, (p.z - 0.14) * 2.6);
      const maxFade = pl.maxZoom ? Math.min(1, (pl.maxZoom - zoom) / 1.1) : 1;
      const alpha = horizonFade * maxFade;
      if (alpha < 0.08) continue;

      let fontSize = 11;
      let padX = 5;
      let padY = 3;
      let isCity = false;

      if (pl.type === 'ocean') {
        fontSize = zoom >= 2.2 ? 11.5 : 10.5;
        ctx.font = `italic 500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif`;
        padX = 12;
        padY = 6;
      } else if (pl.type === 'country') {
        fontSize = zoom >= 2.4 ? 12 : 10.5;
        ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif`;
        padX = 8;
        padY = 5;
      } else if (pl.type === 'city1') {
        isCity = true;
        fontSize = zoom >= 3.5 ? 12 : 10.8;
        ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif`;
        padX = 5;
        padY = 3;
      } else {
        isCity = true;
        fontSize = zoom >= 6 ? 11.2 : 10.2;
        ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif`;
        padX = 4;
        padY = 2.5;
      }

      padX *= policy.padScale;
      padY *= policy.padScale;

      const labelText = this.options.lang === 'ko' ? pl.name : (pl.en || pl.name);
      const textW = ctx.measureText(labelText).width;
      const halfH = fontSize * 0.6;

      let candidates;
      if (isCity) {
        const dx = 5.5;
        candidates = [
          // Right (preferred)
          { drawX: p.x + dx, drawY: p.y, textAlign: 'left', box: [p.x - 3, p.y - halfH - padY, p.x + dx + textW + padX, p.y + halfH + padY], offsetPenalty: 0 },
          // Left
          { drawX: p.x - dx, drawY: p.y, textAlign: 'right', box: [p.x - dx - textW - padX, p.y - halfH - padY, p.x + 3, p.y + halfH + padY], offsetPenalty: 1 },
          // Above
          { drawX: p.x, drawY: p.y - halfH - 5, textAlign: 'center', box: [p.x - textW * 0.5 - padX, p.y - fontSize - 5 - padY, p.x + textW * 0.5 + padX, p.y + 3], offsetPenalty: 2 },
          // Below
          { drawX: p.x, drawY: p.y + halfH + 6, textAlign: 'center', box: [p.x - textW * 0.5 - padX, p.y - 3, p.x + textW * 0.5 + padX, p.y + fontSize + 6 + padY], offsetPenalty: 3 },
          // Upper-right
          { drawX: p.x + dx, drawY: p.y - halfH - 3, textAlign: 'left', box: [p.x - 3, p.y - fontSize - 3 - padY, p.x + dx + textW + padX, p.y + 3], offsetPenalty: 4 },
          // Lower-left
          { drawX: p.x - dx, drawY: p.y + halfH + 4, textAlign: 'right', box: [p.x - dx - textW - padX, p.y - 3, p.x + 3, p.y + fontSize + 4 + padY], offsetPenalty: 5 }
        ];
      } else {
        const hw = textW * 0.5;
        candidates = [
          // Center (preferred)
          { drawX: p.x, drawY: p.y, textAlign: 'center', box: [p.x - hw - padX, p.y - halfH - padY, p.x + hw + padX, p.y + halfH + padY], offsetPenalty: 0 },
          // Above
          { drawX: p.x, drawY: p.y - 18, textAlign: 'center', box: [p.x - hw - padX, p.y - 18 - halfH - padY, p.x + hw + padX, p.y - 18 + halfH + padY], offsetPenalty: 1 },
          // Below
          { drawX: p.x, drawY: p.y + 18, textAlign: 'center', box: [p.x - hw - padX, p.y + 18 - halfH - padY, p.x + hw + padX, p.y + 18 + halfH + padY], offsetPenalty: 2 },
          // Left
          { drawX: p.x - 28, drawY: p.y, textAlign: 'center', box: [p.x - 28 - hw - padX, p.y - halfH - padY, p.x - 28 + hw + padX, p.y + halfH + padY], offsetPenalty: 3 },
          // Right
          { drawX: p.x + 28, drawY: p.y, textAlign: 'center', box: [p.x + 28 - hw - padX, p.y - halfH - padY, p.x + 28 + hw + padX, p.y + halfH + padY], offsetPenalty: 4 }
        ];
      }

      const chosen = selectPlaceLabelPlacement(candidates, placedBoxes, aircraftGrid, policy.maxAircraftHits, bounds);
      if (!chosen) continue;
      placedBoxes.push(chosen.box);

      const effectiveAlpha = chosen.hits > 0 ? alpha * 0.78 : alpha;

      if (isCity) {
        const dotR = pl.type === 'city1' ? (zoom >= 3 ? 2.1 : 1.7) : 1.35;
        ctx.fillStyle = isLight
          ? `rgba(15, 23, 42, ${0.75 * effectiveAlpha})`
          : `rgba(226, 240, 255, ${0.82 * effectiveAlpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.textAlign = chosen.textAlign;
      ctx.lineWidth = pl.type === 'ocean' ? 2.4 : 3.2;
      ctx.strokeStyle = isLight
        ? `rgba(240, 246, 252, ${0.9 * effectiveAlpha})`
        : `rgba(4, 12, 24, ${0.9 * effectiveAlpha})`;
      ctx.strokeText(labelText, chosen.drawX, chosen.drawY);

      if (pl.type === 'ocean') {
        ctx.fillStyle = isLight
          ? `rgba(30, 88, 145, ${0.52 * effectiveAlpha})`
          : `rgba(125, 194, 244, ${0.46 * effectiveAlpha})`;
      } else if (pl.type === 'country') {
        ctx.fillStyle = isLight
          ? `rgba(51, 65, 85, ${0.74 * effectiveAlpha})`
          : `rgba(186, 214, 242, ${0.7 * effectiveAlpha})`;
      } else if (pl.type === 'city1') {
        ctx.fillStyle = isLight
          ? `rgba(15, 23, 42, ${0.9 * effectiveAlpha})`
          : `rgba(232, 243, 255, ${0.9 * effectiveAlpha})`;
      } else {
        ctx.fillStyle = isLight
          ? `rgba(30, 41, 59, ${0.82 * effectiveAlpha})`
          : `rgba(196, 218, 242, ${0.82 * effectiveAlpha})`;
      }
      ctx.fillText(labelText, chosen.drawX, chosen.drawY);
    }
    ctx.textAlign = 'left';
  }

  _drawTerminatorAndCities(ctx, mat, sunWorld, sunCam, cx, cy, R, isLight) {
    // Soft night shadow hemisphere projected from anti-solar direction
    const antiX = cx - sunCam[0] * R * 0.72;
    const antiY = cy + sunCam[1] * R * 0.72;
    const nightGrad = ctx.createRadialGradient(antiX, antiY, R * 0.15, antiX, antiY, R * 1.48);
    if (isLight) {
      nightGrad.addColorStop(0, 'rgba(15, 32, 62, 0.34)');
      nightGrad.addColorStop(0.55, 'rgba(15, 32, 62, 0.14)');
      nightGrad.addColorStop(1, 'rgba(15, 32, 62, 0)');
    } else {
      nightGrad.addColorStop(0, 'rgba(2, 6, 15, 0.62)');
      nightGrad.addColorStop(0.55, 'rgba(3, 10, 24, 0.32)');
      nightGrad.addColorStop(1, 'rgba(3, 10, 24, 0)');
    }
    ctx.fillStyle = nightGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // City lights glowing on the night hemisphere
    if (!isLight) {
      for (const cv of this.cityVecs) {
        const sunDot = cv[0] * sunWorld[0] + cv[1] * sunWorld[1] + cv[2] * sunWorld[2];
        if (sunDot > 0.08) continue; // Daylight side
        const p = this._projectVec(cv, mat, cx, cy, R);
        if (p.z <= 0.05) continue;
        const nightIntensity = Math.min(1, (-sunDot + 0.08) * 3.2) * Math.min(1, p.z * 2.5);
        const rad = 2.6 + this.zoom * 1.1;
        const g = ctx.createRadialGradient(p.x, p.y, 0.2, p.x, p.y, rad);
        g.addColorStop(0, `rgba(255, 214, 130, ${0.72 * nightIntensity})`);
        g.addColorStop(1, 'rgba(255, 180, 70, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  _hitTestAirport(px, py, maxDist = 18) {
    let best = null;
    let bestD = maxDist;
    for (let i = 0; i < this.screenAirports.length; i++) {
      const item = this.screenAirports[i];
      const d = Math.hypot(item.x - px, item.y - py);
      if (d <= bestD) {
        bestD = d;
        best = item;
      }
    }
    return best;
  }

  _drawAirports(ctx, mat, cx, cy, R, isLight, placedBoxes = [], aircraftGrid = null) {
    const showLabels = this.zoom >= (this.options.showPlaces ? 2.1 : 1.55);
    const W = this.width;
    const H = this.height;
    const bounds = { minX: 6, minY: 6, maxX: W - 6, maxY: H - 6 };
    this.screenAirports = [];
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    for (const a of this.airports) {
      const p = this._projectVec(a.vec, mat, cx, cy, R);
      if (p.z <= 0.08) continue;
      if (p.x < -10 || p.x > W + 10 || p.y < -10 || p.y > H + 10) continue;
      const alpha = Math.min(1, p.z * 2.2);
      const isSelectedApt = this.selectedAirportIata === a.iata;
      this.screenAirports.push({ airport: a, x: p.x, y: p.y });

      if (isSelectedApt) {
        ctx.save();
        ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.9)' : 'rgba(56, 189, 248, 0.95)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      ctx.fillStyle = isSelectedApt
        ? '#38bdf8'
        : (isLight
          ? `rgba(14, 116, 144, ${0.76 * alpha})`
          : `rgba(56, 189, 248, ${0.72 * alpha})`);
      ctx.beginPath();
      ctx.arc(p.x, p.y, isSelectedApt ? 3.5 : (this.zoom > 2 ? 2.4 : 1.7), 0, Math.PI * 2);
      ctx.fill();

      if ((showLabels || isSelectedApt) && p.z > 0.25) {
        const w = ctx.measureText(a.iata).width;
        const candidates = [
          // Right
          { drawX: p.x + 5, drawY: p.y, textAlign: 'left', box: [p.x + 3, p.y - 6, p.x + 8 + w, p.y + 6], offsetPenalty: 0 },
          // Lower-right
          { drawX: p.x + 5, drawY: p.y + 10, textAlign: 'left', box: [p.x + 3, p.y + 4, p.x + 8 + w, p.y + 16], offsetPenalty: 1 },
          // Left
          { drawX: p.x - 5, drawY: p.y, textAlign: 'right', box: [p.x - 8 - w, p.y - 6, p.x - 3, p.y + 6], offsetPenalty: 2 },
          // Above
          { drawX: p.x, drawY: p.y - 10, textAlign: 'center', box: [p.x - w * 0.5 - 3, p.y - 16, p.x + w * 0.5 + 3, p.y - 4], offsetPenalty: 3 },
          // Below
          { drawX: p.x, drawY: p.y + 11, textAlign: 'center', box: [p.x - w * 0.5 - 3, p.y + 5, p.x + w * 0.5 + 3, p.y + 17], offsetPenalty: 4 }
        ];
        const maxHits = isSelectedApt ? Infinity : (this.zoom >= 3.0 ? 1 : 0);
        const chosen = isSelectedApt
          ? (selectPlaceLabelPlacement(candidates, [], aircraftGrid, Infinity, null) || candidates[0])
          : selectPlaceLabelPlacement(candidates, placedBoxes, aircraftGrid, maxHits, bounds);

        if (chosen) {
          placedBoxes.push(chosen.box);
          ctx.textAlign = chosen.textAlign;
          ctx.lineWidth = 2.6;
          ctx.strokeStyle = isLight
            ? `rgba(240, 246, 252, ${0.86 * alpha})`
            : `rgba(4, 12, 24, ${0.9 * alpha})`;
          ctx.strokeText(a.iata, chosen.drawX, chosen.drawY);
          ctx.fillStyle = isSelectedApt
            ? '#7dd3fc'
            : (isLight
              ? `rgba(14, 116, 144, ${0.88 * alpha})`
              : `rgba(125, 211, 252, ${0.86 * alpha})`);
          ctx.fillText(a.iata, chosen.drawX, chosen.drawY);
        }
      }
    }
    ctx.textAlign = 'left';
  }

  _drawRadarRangeRings(ctx, centerLat, centerLon, mat, cx, cy, R, isLight, isAirport = false) {
    const ringsNm = this.zoom >= 10 ? [25, 100, 250] : [100, 250];
    const phi1 = centerLat * DEG2RAD;
    const lam1 = centerLon * DEG2RAD;
    const sinPhi1 = Math.sin(phi1);
    const cosPhi1 = Math.cos(phi1);
    const segs = 72;

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (let rIdx = 0; rIdx < ringsNm.length; rIdx++) {
      const nm = ringsNm[rIdx];
      const delta = (nm * 1.852) / 6371.0088;
      const sinD = Math.sin(delta);
      const cosD = Math.cos(delta);

      ctx.strokeStyle = isAirport
        ? (isLight ? 'rgba(2, 132, 199, 0.44)' : 'rgba(56, 189, 248, 0.42)')
        : (isLight ? 'rgba(180, 83, 9, 0.40)' : 'rgba(251, 191, 36, 0.36)');
      ctx.lineWidth = rIdx === 0 ? 1.15 : 0.95;

      ctx.beginPath();
      let penDown = false;
      let northLabelPt = null;

      for (let i = 0; i <= segs; i++) {
        const theta = (i / segs) * Math.PI * 2;
        const sinPhi2 = sinPhi1 * cosD + cosPhi1 * sinD * Math.cos(theta);
        const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
        const lam2 = lam1 + Math.atan2(
          Math.sin(theta) * sinD * cosPhi1,
          cosD - sinPhi1 * sinPhi2
        );
        const vec = latLonToVec3(phi2 * RAD2DEG, lam2 * RAD2DEG);
        const p = this._projectVec(vec, mat, cx, cy, R);
        if (p.z > 0.04) {
          if (i === 0) northLabelPt = p;
          if (!penDown) {
            ctx.moveTo(p.x, p.y);
            penDown = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          penDown = false;
        }
      }
      ctx.stroke();

      if (northLabelPt && northLabelPt.z > 0.18) {
        const label = `${nm} NM`;
        ctx.fillStyle = isAirport
          ? (isLight ? 'rgba(2, 132, 199, 0.82)' : 'rgba(125, 211, 252, 0.78)')
          : (isLight ? 'rgba(180, 83, 9, 0.82)' : 'rgba(253, 224, 71, 0.78)');
        ctx.fillText(label, northLabelPt.x, northLabelPt.y - 3);
      }
    }

    ctx.restore();
  }

  _drawSelectedRouteArc(ctx, flight, mat, cx, cy, R, isLight) {
    const startVec = latLonToVec3(flight.originCoords[0], flight.originCoords[1]);
    const endVec = latLonToVec3(flight.destCoords[0], flight.destCoords[1]);
    const segments = 72;
    const progress = typeof flight.progress === 'number' ? flight.progress : 0.5;
    const dot = Math.max(-1, Math.min(1, startVec[0] * endVec[0] + startVec[1] * endVec[1] + startVec[2] * endVec[2]));
    const angularLen = Math.acos(dot);
    const maxLift = Math.min(0.14, 0.03 + angularLen * 0.045);

    const drawSegmentRange = (tStart, tEnd, dashed, strokeStyle, width) => {
      ctx.save();
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = width;
      if (dashed) ctx.setLineDash([5, 5]);
      ctx.beginPath();
      let penDown = false;
      for (let i = 0; i <= segments; i++) {
        const t = tStart + ((tEnd - tStart) * i) / segments;
        const v = slerpVec3(startVec, endVec, t);
        const lift = 1 + Math.sin(Math.PI * t) * maxLift;
        const p = this._projectVec(v, mat, cx, cy, R, lift);
        // True 3D horizon occlusion test for elevated points
        const visible = p.z > 0 || Math.hypot(p.rx * lift, p.ry * lift) > 1.001;
        if (visible) {
          if (!penDown) {
            ctx.moveTo(p.x, p.y);
            penDown = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          penDown = false;
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    // Flown solid luminous path
    drawSegmentRange(0, progress, false, isLight ? '#0284c7' : '#38bdf8', 2.4);
    // Remaining dashed path
    drawSegmentRange(progress, 1, true, isLight ? 'rgba(2, 132, 199, 0.55)' : 'rgba(186, 230, 253, 0.55)', 1.7);

    // Draw Origin & Destination pins
    const endpoints = [
      { vec: startVec, code: flight.origin, color: '#22c55e' },
      { vec: endVec, code: flight.destination, color: '#f59e0b' }
    ];
    ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    for (const ep of endpoints) {
      const p = this._projectVec(ep.vec, mat, cx, cy, R, 1.003);
      if (p.z <= 0) continue;
      ctx.fillStyle = ep.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isLight ? '#ffffff' : '#091526';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (ep.code) {
        ctx.fillStyle = isLight ? 'rgba(255,255,255,0.9)' : 'rgba(9, 20, 38, 0.88)';
        const textW = ctx.measureText(ep.code).width + 10;
        ctx.beginPath();
        ctx.roundRect(p.x + 7, p.y - 9, textW, 18, 4);
        ctx.fill();
        ctx.fillStyle = ep.color;
        ctx.fillText(ep.code, p.x + 12, p.y + 0.5);
      }
    }

    // Mark the last coastal real-time ADS-B reception anchor for estimated oceanic aircraft
    if (flight.estimated && typeof flight.lastLiveLat === 'number' && typeof flight.lastLiveLon === 'number') {
      const pAnchor = this._projectVec(latLonToVec3(flight.lastLiveLat, flight.lastLiveLon), mat, cx, cy, R, 1.012);
      if (pAnchor.z > 0) {
        ctx.fillStyle = '#c084fc';
        ctx.beginPath();
        ctx.arc(pAnchor.x, pAnchor.y, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isLight ? '#ffffff' : '#091526';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        const tag = this.options.lang === 'ko' ? '마지막 수신' : 'Last ADS-B';
        ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif';
        const tw = ctx.measureText(tag).width + 8;
        ctx.fillStyle = isLight ? 'rgba(255,255,255,0.9)' : 'rgba(15, 10, 34, 0.88)';
        ctx.beginPath();
        ctx.roundRect(pAnchor.x + 6, pAnchor.y - 8, tw, 16, 4);
        ctx.fill();
        ctx.fillStyle = '#d8b4fe';
        ctx.fillText(tag, pAnchor.x + 10, pAnchor.y + 0.5);
      }
    }
  }

  _drawLiveSelectedTrack(ctx, flight, mat, cx, cy, R, isLight) {
    // 1. Draw actual recorded live ADS-B track points if we have >= 2 samples
    const track = Array.isArray(flight.track) ? flight.track : [];
    if (track.length >= 2) {
      ctx.save();
      ctx.strokeStyle = isLight ? '#0284c7' : '#38bdf8';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      let penDown = false;
      for (const pt of track) {
        const lift = 1 + 0.008 + Math.min(1.2, (pt.altFt || 0) / 42000) * 0.036;
        const p = this._projectVec(latLonToVec3(pt.lat, pt.lon), mat, cx, cy, R, lift);
        if (p.z > -0.02 || Math.hypot(p.rx * lift, p.ry * lift) > 1.001) {
          if (!penDown) {
            ctx.moveTo(p.x, p.y);
            penDown = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          penDown = false;
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // 2. Draw forward projected true-track dashed arc (~320 km ahead)
    const speedKts = Math.max(120, flight.speedKts || 350);
    const totalDistKm = Math.min(480, Math.max(160, speedKts * 0.7));
    const lift = 1 + 0.008 + Math.min(1.2, (flight.altitudeFt || 0) / 42000) * 0.036;
    const bearing = (flight.heading || 0) * DEG2RAD;
    const lat1 = flight.lat * DEG2RAD;
    const lon1 = flight.lon * DEG2RAD;

    ctx.save();
    ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.6)' : 'rgba(250, 204, 21, 0.65)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    let penDown = false;
    for (let i = 0; i <= 20; i++) {
      const angDist = ((totalDistKm * (i / 20)) / 6371.0088);
      const sinLat2 = Math.sin(lat1) * Math.cos(angDist) + Math.cos(lat1) * Math.sin(angDist) * Math.cos(bearing);
      const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
      const lon2 = lon1 + Math.atan2(
        Math.sin(bearing) * Math.sin(angDist) * Math.cos(lat1),
        Math.cos(angDist) - Math.sin(lat1) * Math.sin(lat2)
      );
      const p = this._projectVec(latLonToVec3(lat2 * RAD2DEG, lon2 * RAD2DEG), mat, cx, cy, R, lift);
      if (p.z > -0.02 || Math.hypot(p.rx * lift, p.ry * lift) > 1.001) {
        if (!penDown) {
          ctx.moveTo(p.x, p.y);
          penDown = true;
        } else {
          ctx.lineTo(p.x, p.y);
        }
      } else {
        penDown = false;
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  _projectFlights(mat, cx, cy, R) {
    const projected = this._projOut;
    projected.length = 0;
    const pool = this._projPool;
    let poolIdx = 0;

    const showTrails = this.options.showTrails;
    const altExag = 1 / (1 + Math.max(0, this.zoom - 2) * 0.32);
    const pad = 90;
    const minX = -pad;
    const minY = -pad;
    const maxX = this.width + pad;
    const maxY = this.height + pad;
    const backRad = Math.max(0.025, 2.4 / Math.max(1, this.zoom * 0.45)) * DEG2RAD;
    const cosBack = showTrails ? Math.cos(backRad) : 1;
    const sinBack = showTrails ? Math.sin(backRad) : 0;
    const zoomSurface = this.zoom > 1.75;
    const camLon = this.camLon;
    const cosCamLat = mat.cosLat;
    const sinCamLat = mat.sinLat;
    const selectedIcao = this.selectedIcao;
    const list = this.flights;

    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const altFt = f.altitudeFt || 0;
      const altRatio = altFt <= 0 ? 0 : (altFt >= 50400 ? 1.2 : altFt / 42000);
      // Smooth 3D runway liftoff: ground/takeoff-roll aircraft hug surface (1.001) and smoothly lift into 3D as altitudeFt climbs
      const baseLift = altFt < 1200 ? (0.001 + (altFt / 1200) * 0.007) : 0.008;
      const lift = 1 + (baseLift + altRatio * 0.036) * altExag;

      let slot = pool[poolIdx];
      if (!slot) {
        slot = {
          flight: null,
          x: 0,
          y: 0,
          z: 0,
          cosA: 1,
          sinA: 0,
          angle: 0,
          hasTail: false,
          tailX: 0,
          tailY: 0,
          hasSurface: false,
          surfaceX: 0,
          surfaceY: 0,
          color: ''
        };
        pool[poolIdx] = slot;
      }

      const isSel = f.icao24 === selectedIcao;
      const ok = projectFlightTangent(
        slot,
        f.lat,
        f.lon,
        f.heading || 0,
        camLon,
        cosCamLat,
        sinCamLat,
        cx,
        cy,
        R,
        lift,
        minX,
        minY,
        maxX,
        maxY,
        isSel,
        cosBack,
        sinBack,
        showTrails,
        zoomSurface || isSel
      );
      if (!ok) continue;

      slot.flight = f;
      projected.push(slot);
      poolIdx++;
    }

    // Painter's depth sort (far -> near)
    projected.sort((a, b) => a.z - b.z);
    return projected;
  }

  _drawFlights(ctx, projected, isLight, now, placedBoxes = [], aircraftGrid = null) {
    const count = projected.length;
    if (count === 0) return;

    const dense = count > 700;
    const densityScale = count > 6000 ? 0.54 : (count > 3200 ? 0.64 : (count > 1800 ? 0.72 : (count > 900 ? 0.85 : 1)));
    const baseSize = Math.min(16.0, (4.4 + Math.log2(Math.max(1, this.zoom)) * 2.15) * densityScale);
    const bounds = { minX: 6, minY: 6, maxX: this.width - 6, maxY: this.height - 6 };
    const maxAmbientTags = this.zoom >= 10 ? 50 : (this.zoom >= 5.5 ? 34 : (this.zoom >= 4.2 ? 24 : 14));
    let ambientTagsPlaced = 0;

    const dpr = this.dpr || 1;
    const unitPaths = getAircraftUnitPaths();
    const useAltColor = this.options.altitudeColor;
    const defaultColor = isLight ? '#0369a1' : '#38bdf8';
    const estColor = isLight ? '#9333ea' : '#c084fc';
    const selectedIcao = this.selectedIcao;
    const hoveredIcao = this.hoveredIcao;

    // Pass 1 (Dense high-flight-count mode): batch regular drop-lines & wake trails into single multi-segment strokes!
    if (dense) {
      if (this.zoom > 2.4) {
        ctx.save();
        ctx.lineWidth = 0.75;
        ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 210, 245, 0.18)';
        ctx.beginPath();
        let hasLiveDrops = false;
        for (let i = 0; i < count; i++) {
          const it = projected[i];
          const f = it.flight;
          if (!it.hasSurface || f.estimated || f.icao24 === selectedIcao) continue;
          if (f.squawk === '7700' || f.squawk === '7600' || f.squawk === '7500') continue;
          ctx.moveTo(it.surfaceX, it.surfaceY);
          ctx.lineTo(it.x, it.y);
          hasLiveDrops = true;
        }
        if (hasLiveDrops) ctx.stroke();

        ctx.strokeStyle = 'rgba(192, 132, 252, 0.28)';
        ctx.beginPath();
        let hasEstDrops = false;
        for (let i = 0; i < count; i++) {
          const it = projected[i];
          const f = it.flight;
          if (!it.hasSurface || !f.estimated || f.icao24 === selectedIcao) continue;
          ctx.moveTo(it.surfaceX, it.surfaceY);
          ctx.lineTo(it.x, it.y);
          hasEstDrops = true;
        }
        if (hasEstDrops) ctx.stroke();
        ctx.restore();
      }

      if (this.options.showTrails) {
        const buckets = this._trailBuckets;
        for (const arr of buckets.values()) arr.length = 0;
        let hasEstTrails = false;

        for (let i = 0; i < count; i++) {
          const it = projected[i];
          const f = it.flight;
          const isEst = Boolean(f.estimated);
          const isEmg = !isEst && (f.squawk === '7700' || f.squawk === '7600' || f.squawk === '7500');
          const c = isEmg
            ? '#ef4444'
            : (isEst ? estColor : (useAltColor ? altitudeColor(f.altitudeFt || 0, isLight) : defaultColor));
          it.color = c;

          if (!it.hasTail || isEmg || f.icao24 === selectedIcao || f.icao24 === hoveredIcao) continue;
          if (isEst) {
            hasEstTrails = true;
            continue;
          }
          let b = buckets.get(c);
          if (!b) {
            b = [];
            buckets.set(c, b);
          }
          b.push(it);
        }

        ctx.save();
        ctx.lineWidth = 0.85;
        ctx.globalAlpha = 0.22;
        for (const [colorKey, list] of buckets.entries()) {
          if (list.length === 0) continue;
          ctx.strokeStyle = colorKey;
          ctx.beginPath();
          for (let j = 0; j < list.length; j++) {
            const it = list[j];
            ctx.moveTo(it.x, it.y);
            ctx.lineTo(it.tailX, it.tailY);
          }
          ctx.stroke();
        }

        if (hasEstTrails) {
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = estColor;
          ctx.globalAlpha = 0.36;
          ctx.beginPath();
          for (let i = 0; i < count; i++) {
            const it = projected[i];
            const f = it.flight;
            if (!it.hasTail || !f.estimated || f.icao24 === selectedIcao || f.icao24 === hoveredIcao) continue;
            ctx.moveTo(it.x, it.y);
            ctx.lineTo(it.tailX, it.tailY);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Pass 2: Depth-sorted aircraft icons, priority trails/drop-lines, takeoff indicators & ATC tags
    const rotorSpin = this.reducedMotion ? 0.785 : ((now * 0.011) % (Math.PI * 2));
    const cosRotor = Math.cos(rotorSpin);
    const sinRotor = Math.sin(rotorSpin);

    for (let i = 0; i < count; i++) {
      const item = projected[i];
      const { flight, x, y, z, angle } = item;
      const isSelected = flight.icao24 === selectedIcao;
      const isHovered = flight.icao24 === hoveredIcao;
      const isEstimated = Boolean(flight.estimated);
      const isEmergency = !isEstimated && (flight.squawk === '7700' || flight.squawk === '7600' || flight.squawk === '7500');
      const altFt = flight.altitudeFt || 0;
      const vrFpm = flight.verticalRateFpm || 0;
      const isTakeoffClimb = !isEstimated && !flight.onGround && altFt < 8500 &&
        (vrFpm >= 450 || (altFt < 1200 && (flight.speedKts || 0) >= 85));

      const depthAlpha = Math.max(0.32, Math.min(1, (z + 0.25) * 1.15));
      const color = (dense && item.color)
        ? item.color
        : (isEmergency
          ? '#ef4444'
          : (isEstimated ? estColor : (useAltColor ? altitudeColor(altFt, isLight) : defaultColor)));

      // Individual drop-lines for non-dense scenes or selected/emergency/takeoff aircraft
      if (item.hasSurface && (!dense || isSelected || isEmergency || (isTakeoffClimb && this.zoom >= 2.1))) {
        ctx.strokeStyle = isEmergency
          ? 'rgba(239, 68, 68, 0.85)'
          : isSelected
            ? 'rgba(251, 191, 36, 0.72)'
            : isEstimated
              ? 'rgba(192, 132, 252, 0.28)'
              : (isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 210, 245, 0.18)');
        ctx.lineWidth = (isSelected || isEmergency) ? 1.2 : 0.75;
        ctx.beginPath();
        ctx.moveTo(item.surfaceX, item.surfaceY);
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.22)' : 'rgba(2, 6, 15, 0.5)';
        ctx.beginPath();
        ctx.arc(item.surfaceX, item.surfaceY, isSelected ? 2.4 : 1.4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Individual gradient wake trail for non-dense scenes or selected/hovered/emergency aircraft
      if (item.hasTail && (!dense || isSelected || isHovered || isEmergency)) {
        ctx.save();
        if (isEstimated) {
          ctx.setLineDash([3, 3]);
        }
        const grad = ctx.createLinearGradient(x, y, item.tailX, item.tailY);
        grad.addColorStop(0, isEmergency ? '#ef4444' : (isSelected ? '#fbbf24' : color));
        grad.addColorStop(1, isEstimated ? 'rgba(192, 132, 252, 0)' : 'rgba(56, 189, 248, 0)');
        ctx.globalAlpha = (isSelected || isEmergency ? 0.85 : (isEstimated ? 0.52 : 0.42)) * depthAlpha;
        ctx.strokeStyle = grad;
        ctx.lineWidth = isSelected || isEmergency ? 2.0 : 1.15;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(item.tailX, item.tailY);
        ctx.stroke();
        ctx.restore();
      }

      // Emergency squawk pulsing crimson rings (7700 / 7600 / 7500)
      if (isEmergency) {
        const wave = this.reducedMotion ? 0.35 : ((now * 0.0022) % 1);
        ctx.save();
        ctx.strokeStyle = `rgba(239, 68, 68, ${(1 - wave) * 0.9})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(x, y, baseSize + 5 + wave * 18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(248, 113, 113, 0.95)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(x, y, baseSize + 6.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Subtle dashed ring for estimated aircraft when zoomed in (skip per-plane ring if > 2500 visible at low zoom)
      if (isEstimated && !isSelected && !isHovered && this.zoom >= (count > 2500 ? 2.1 : 1.55)) {
        ctx.save();
        ctx.setLineDash([2.5, 2.5]);
        ctx.strokeStyle = isLight ? 'rgba(147, 51, 234, 0.55)' : 'rgba(192, 132, 252, 0.52)';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(x, y, baseSize + 3.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Subtle emerald takeoff/liftoff ripple when zoomed onto airport departure corridors
      if (isTakeoffClimb && !isSelected && !isHovered && !isEmergency && this.zoom >= 2.6) {
        ctx.strokeStyle = isLight ? 'rgba(22, 163, 74, 0.45)' : 'rgba(74, 222, 128, 0.45)';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(x, y, baseSize + 2.8, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Selection reticle pulse
      if (isSelected || isHovered) {
        const pulse = (isSelected && !this.reducedMotion) ? (1 + Math.sin(now * 0.006) * 0.14) : 1;
        ctx.save();
        if (isEstimated) ctx.setLineDash([4, 3]);
        ctx.strokeStyle = isSelected ? (isEstimated ? '#d8b4fe' : '#fbbf24') : color;
        ctx.lineWidth = isSelected ? 1.8 : 1.2;
        ctx.beginPath();
        ctx.arc(x, y, (baseSize + 6.5) * pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Size- & purpose-specific aircraft icon silhouette
      const iconMeta = flight._iconMeta || (flight._iconMeta = classifyAircraftIcon(flight));
      const kind = iconMeta.kind;
      const useFastLod = ((count > 5000 && this.zoom < 1.95) || (count > 2200 && this.zoom < 1.55)) && !isSelected && !isHovered && !isEmergency && !isTakeoffClimb;
      const roleScale = (iconMeta.scale || 1.0) * (isTakeoffClimb && !isSelected ? 1.08 : 1.0);
      const s = (isSelected || isEmergency ? baseSize * 1.38 : isHovered ? baseSize * 1.22 : baseSize) * roleScale;
      const fillColor = isEmergency ? '#fca5a5' : (isSelected ? (isEstimated ? '#e9d5ff' : '#fef08a') : color);
      const alpha = isSelected || isHovered || isEmergency ? 1 : (isEstimated ? depthAlpha * 0.78 : depthAlpha);

      if (unitPaths) {
        const cA = kind === 'balloon' ? 1 : item.cosA;
        const sA = kind === 'balloon' ? 0 : item.sinA;
        const sd = s * dpr;
        ctx.setTransform(cA * sd, sA * sd, -sA * sd, cA * sd, x * dpr, y * dpr);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = fillColor;

        if (useFastLod) {
          ctx.fill(kind === 'helicopter' ? unitPaths.fastHeli : (kind === 'prop' ? unitPaths.fastProp : unitPaths.fastJet));
        } else {
          this._drawAircraftUnitPath(ctx, unitPaths, kind, s, isSelected || isEmergency, isEstimated, fillColor, cosRotor, sinRotor, x, y, cA, sA, dpr);
        }

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.globalAlpha = 1;
      } else {
        ctx.save();
        ctx.translate(x, y);
        if (kind !== 'balloon') ctx.rotate(angle);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = fillColor;
        this._drawAircraftIcon(ctx, kind, s, isSelected || isEmergency, isEstimated, now);
        ctx.restore();
      }

      // Collision-free inline ATC radar callsign + flight-level tag
      const isPriorityTag = isSelected || isEmergency;
      const wantAmbientTag = !isPriorityTag && !isHovered && this.zoom >= 3.2 && z > 0.35 && ambientTagsPlaced < maxAmbientTags;
      if (isPriorityTag || wantAmbientTag) {
        ctx.save();
        ctx.font = `${isPriorityTag ? '700' : '600'} 10px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const label = formatAtcTagLabel(flight, this.zoom);
        const tw = ctx.measureText(label).width + 8;
        const pad = Math.max(8.5, s + 5.5);
        const candidates = [
          // Right
          { pillX: x + pad, pillY: y - 8, box: [x + pad, y - 8, x + pad + tw, y + 8], offsetPenalty: 0 },
          // Left
          { pillX: x - pad - tw, pillY: y - 8, box: [x - pad - tw, y - 8, x - pad, y + 8], offsetPenalty: 1 },
          // Above
          { pillX: x - tw * 0.5, pillY: y - pad - 15, box: [x - tw * 0.5, y - pad - 15, x + tw * 0.5, y - pad + 1], offsetPenalty: 2 },
          // Below
          { pillX: x - tw * 0.5, pillY: y + pad - 1, box: [x - tw * 0.5, y + pad - 1, x + tw * 0.5, y + pad + 15], offsetPenalty: 3 }
        ];

        const chosen = isPriorityTag
          ? (selectPlaceLabelPlacement(candidates, placedBoxes, aircraftGrid, Infinity, bounds) ||
             selectPlaceLabelPlacement(candidates, [], aircraftGrid, Infinity, null) ||
             candidates[0])
          : selectPlaceLabelPlacement(candidates, placedBoxes, aircraftGrid, 0, bounds);

        if (chosen) {
          placedBoxes.push(chosen.box);
          if (!isPriorityTag) ambientTagsPlaced++;

          ctx.fillStyle = isEmergency
            ? 'rgba(153, 27, 27, 0.92)'
            : (isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(6, 15, 29, 0.86)');
          ctx.beginPath();
          ctx.roundRect(chosen.pillX, chosen.pillY, tw, 16, 4);
          ctx.fill();
          if (isPriorityTag) {
            ctx.strokeStyle = isEmergency ? 'rgba(252, 165, 165, 0.7)' : 'rgba(251, 191, 36, 0.65)';
            ctx.lineWidth = 1;
            ctx.stroke();
          }
          ctx.fillStyle = isEmergency
            ? '#fecaca'
            : isSelected
              ? (isEstimated ? '#d8b4fe' : (isLight ? '#b45309' : '#fde047'))
              : (isEstimated ? '#d8b4fe' : (isLight ? '#0f172a' : '#e2e8f0'));
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, chosen.pillX + 4, chosen.pillY + 8.5);
        }
        ctx.restore();
      }
    }
  }

  _drawAircraftUnitPath(ctx, up, kind, s, isSelected, isEstimated, fillColor, cosRotor, sinRotor, x, y, cA, sA, dpr) {
    if (kind === 'helicopter') {
      ctx.fill(up.helicopter);
      const sd = s * dpr;
      const rx = (x + cA * s * 0.18) * dpr;
      const ry = (y + sA * s * 0.18) * dpr;
      const rc = cA * cosRotor - sA * sinRotor;
      const rs = sA * cosRotor + cA * sinRotor;
      ctx.setTransform(rc * sd, rs * sd, -rs * sd, rc * sd, rx, ry);
      ctx.strokeStyle = isSelected ? '#fef08a' : fillColor;
      ctx.lineWidth = Math.max(1.0 / s, 0.14);
      ctx.lineCap = 'round';
      ctx.stroke(up.heliRotor);
      return;
    }
    if (kind === 'prop') {
      ctx.fill(up.prop);
      ctx.strokeStyle = isSelected ? '#fef08a' : fillColor;
      ctx.lineWidth = Math.max(0.9 / s, 0.12);
      ctx.stroke(up.propDisc);
      return;
    }
    if (kind === 'bizjet') {
      ctx.fill(up.bizjet);
      if (isSelected) {
        ctx.strokeStyle = isEstimated ? '#7e22ce' : '#92400e';
        ctx.lineWidth = 0.8 / s;
        ctx.stroke(up.bizjet);
      }
      return;
    }
    if (kind === 'military_fighter') {
      ctx.fill(up.military_fighter);
      ctx.strokeStyle = isSelected ? '#fef08a' : '#f87171';
      ctx.lineWidth = Math.max(0.85 / s, 0.1);
      ctx.stroke(up.military_fighter);
      return;
    }
    if (kind === 'military_heavy') {
      ctx.fill(up.military_heavy);
      ctx.strokeStyle = isSelected ? '#fef08a' : '#f87171';
      ctx.lineWidth = Math.max(0.85 / s, 0.09);
      ctx.stroke(up.military_heavy);
      return;
    }
    if (kind === 'uav') {
      ctx.fill(up.uav);
      return;
    }
    if (kind === 'balloon') {
      ctx.fill(up.balloon);
      ctx.strokeStyle = 'rgba(255,255,255,0.65)';
      ctx.lineWidth = 1 / s;
      ctx.stroke(up.balloon);
      return;
    }
    if (kind === 'super_heavy') {
      ctx.fill(up.super_heavy);
      if (isSelected) {
        ctx.strokeStyle = isEstimated ? '#7e22ce' : '#92400e';
        ctx.lineWidth = 0.8 / s;
        ctx.stroke(up.super_heavy);
      }
      return;
    }
    if (kind === 'heavy' || kind === 'cargo') {
      ctx.fill(up.heavy);
      if (kind === 'cargo') {
        ctx.fillStyle = isSelected ? '#92400e' : '#fb923c';
        ctx.fill(up.cargoSpine);
      }
      if (isSelected) {
        ctx.strokeStyle = isEstimated ? '#7e22ce' : '#92400e';
        ctx.lineWidth = 0.8 / s;
        ctx.stroke(up.heavy);
      }
      return;
    }
    ctx.fill(up.narrowbody);
    if (isSelected) {
      ctx.strokeStyle = isEstimated ? '#7e22ce' : '#92400e';
      ctx.lineWidth = 0.8 / s;
      ctx.stroke(up.narrowbody);
    }
  }

  _drawAircraftIcon(ctx, kind, s, isSelected, isEstimated, now) {
    if (kind === 'helicopter') {
      // Teardrop fuselage + tail boom + horizontal tail fin
      ctx.beginPath();
      ctx.moveTo(s * 0.78, 0);
      ctx.quadraticCurveTo(s * 0.52, s * 0.32, -s * 0.1, s * 0.24);
      ctx.lineTo(-s * 0.92, s * 0.08);
      ctx.lineTo(-s * 1.06, s * 0.34);
      ctx.lineTo(-s * 1.16, s * 0.30);
      ctx.lineTo(-s * 1.05, 0);
      ctx.lineTo(-s * 1.16, -s * 0.30);
      ctx.lineTo(-s * 1.06, -s * 0.34);
      ctx.lineTo(-s * 0.92, -s * 0.08);
      ctx.lineTo(-s * 0.1, -s * 0.24);
      ctx.quadraticCurveTo(s * 0.52, -s * 0.32, s * 0.78, 0);
      ctx.closePath();
      ctx.fill();

      // Spinning 4-blade main rotor centered on cabin
      const spin = this.reducedMotion ? 0.785 : ((now * 0.011) % (Math.PI * 2));
      ctx.save();
      ctx.translate(s * 0.18, 0);
      ctx.rotate(spin);
      ctx.strokeStyle = isSelected ? '#fef08a' : ctx.fillStyle;
      ctx.lineWidth = Math.max(1.0, s * 0.14);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-s * 0.78, 0);
      ctx.lineTo(s * 0.78, 0);
      ctx.moveTo(0, -s * 0.78);
      ctx.lineTo(0, s * 0.78);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (kind === 'prop') {
      // General aviation / Turboprop: straight unswept high-aspect wings + nose prop bar
      ctx.beginPath();
      ctx.moveTo(s * 0.98, 0);
      ctx.lineTo(s * 0.72, s * 0.14);
      ctx.lineTo(s * 0.28, s * 0.16);
      ctx.lineTo(s * 0.22, s * 1.08);
      ctx.lineTo(-s * 0.08, s * 1.08);
      ctx.lineTo(-s * 0.12, s * 0.15);
      ctx.lineTo(-s * 0.78, s * 0.10);
      ctx.lineTo(-s * 0.86, s * 0.42);
      ctx.lineTo(-s * 1.02, s * 0.40);
      ctx.lineTo(-s * 0.96, 0);
      ctx.lineTo(-s * 1.02, -s * 0.40);
      ctx.lineTo(-s * 0.86, -s * 0.42);
      ctx.lineTo(-s * 0.78, -s * 0.10);
      ctx.lineTo(-s * 0.12, -s * 0.15);
      ctx.lineTo(-s * 0.08, -s * 1.08);
      ctx.lineTo(s * 0.22, -s * 1.08);
      ctx.lineTo(s * 0.28, -s * 0.16);
      ctx.lineTo(s * 0.72, -s * 0.14);
      ctx.closePath();
      ctx.fill();

      // Subtle front propeller disc bar
      ctx.strokeStyle = isSelected ? '#fef08a' : ctx.fillStyle;
      ctx.lineWidth = Math.max(0.9, s * 0.12);
      ctx.beginPath();
      ctx.moveTo(s * 1.05, -s * 0.26);
      ctx.lineTo(s * 1.05, s * 0.26);
      ctx.stroke();
      return;
    }

    if (kind === 'bizjet') {
      // Business Jet: slender needle nose, narrow swept wings, rear-mounted engines, T-tail
      ctx.beginPath();
      ctx.moveTo(s * 1.2, 0);
      ctx.lineTo(s * 0.35, s * 0.13);
      ctx.lineTo(-s * 0.15, s * 0.92);
      ctx.lineTo(-s * 0.38, s * 0.84);
      ctx.lineTo(-s * 0.18, s * 0.15);
      ctx.lineTo(-s * 0.56, s * 0.24); // rear engine pod
      ctx.lineTo(-s * 0.76, s * 0.20);
      ctx.lineTo(-s * 0.78, s * 0.10);
      ctx.lineTo(-s * 1.08, s * 0.44); // T-tail
      ctx.lineTo(-s * 1.18, s * 0.38);
      ctx.lineTo(-s * 1.02, 0);
      ctx.lineTo(-s * 1.18, -s * 0.38);
      ctx.lineTo(-s * 1.08, -s * 0.44);
      ctx.lineTo(-s * 0.78, -s * 0.10);
      ctx.lineTo(-s * 0.76, -s * 0.20);
      ctx.lineTo(-s * 0.56, -s * 0.24);
      ctx.lineTo(-s * 0.18, -s * 0.15);
      ctx.lineTo(-s * 0.38, -s * 0.84);
      ctx.lineTo(-s * 0.15, -s * 0.92);
      ctx.lineTo(s * 0.35, -s * 0.13);
      ctx.closePath();
      ctx.fill();
      return;
    }

    if (kind === 'military_fighter') {
      // Sharp Delta-Wing Fighter Jet + tactical crimson edge accent
      ctx.beginPath();
      ctx.moveTo(s * 1.24, 0);
      ctx.lineTo(s * 0.35, s * 0.18);
      ctx.lineTo(-s * 0.42, s * 0.96);
      ctx.lineTo(-s * 0.62, s * 0.88);
      ctx.lineTo(-s * 0.54, s * 0.22);
      ctx.lineTo(-s * 0.96, s * 0.48);
      ctx.lineTo(-s * 1.12, s * 0.40);
      ctx.lineTo(-s * 0.98, s * 0.14);
      ctx.lineTo(-s * 1.06, 0);
      ctx.lineTo(-s * 0.98, -s * 0.14);
      ctx.lineTo(-s * 1.12, -s * 0.40);
      ctx.lineTo(-s * 0.96, -s * 0.48);
      ctx.lineTo(-s * 0.54, -s * 0.22);
      ctx.lineTo(-s * 0.62, -s * 0.88);
      ctx.lineTo(-s * 0.42, -s * 0.96);
      ctx.lineTo(s * 0.35, -s * 0.18);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#fef08a' : '#f87171';
      ctx.lineWidth = Math.max(0.85, s * 0.1);
      ctx.stroke();
      return;
    }

    if (kind === 'military_heavy') {
      // Tactical Military Transport / Tanker (C-17 / C-130 / KC-135) with broad fuselage & T-tail
      ctx.beginPath();
      ctx.moveTo(s * 1.08, 0);
      ctx.lineTo(s * 0.82, s * 0.21);
      ctx.lineTo(s * 0.26, s * 0.23);
      ctx.lineTo(-s * 0.08, s * 1.06);
      ctx.lineTo(-s * 0.34, s * 1.02);
      ctx.lineTo(-s * 0.20, s * 0.23);
      ctx.lineTo(-s * 0.82, s * 0.18);
      ctx.lineTo(-s * 1.06, s * 0.52);
      ctx.lineTo(-s * 1.18, s * 0.46);
      ctx.lineTo(-s * 1.02, 0);
      ctx.lineTo(-s * 1.18, -s * 0.46);
      ctx.lineTo(-s * 1.06, -s * 0.52);
      ctx.lineTo(-s * 0.82, -s * 0.18);
      ctx.lineTo(-s * 0.20, -s * 0.23);
      ctx.lineTo(-s * 0.34, -s * 1.02);
      ctx.lineTo(-s * 0.08, -s * 1.06);
      ctx.lineTo(s * 0.26, -s * 0.23);
      ctx.lineTo(s * 0.82, -s * 0.21);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#fef08a' : '#f87171';
      ctx.lineWidth = Math.max(0.85, s * 0.09);
      ctx.stroke();
      return;
    }

    if (kind === 'uav') {
      // High-aspect thin long-wing UAV / Drone
      ctx.beginPath();
      ctx.moveTo(s * 0.95, 0);
      ctx.lineTo(s * 0.15, s * 0.10);
      ctx.lineTo(s * 0.05, s * 1.28);
      ctx.lineTo(-s * 0.12, s * 1.28);
      ctx.lineTo(-s * 0.10, s * 0.10);
      ctx.lineTo(-s * 0.88, s * 0.08);
      ctx.lineTo(-s * 1.06, s * 0.34);
      ctx.lineTo(-s * 0.96, 0);
      ctx.lineTo(-s * 1.06, -s * 0.34);
      ctx.lineTo(-s * 0.88, -s * 0.08);
      ctx.lineTo(-s * 0.10, -s * 0.10);
      ctx.lineTo(-s * 0.12, -s * 1.28);
      ctx.lineTo(s * 0.05, -s * 1.28);
      ctx.lineTo(s * 0.15, -s * 0.10);
      ctx.closePath();
      ctx.fill();
      return;
    }

    if (kind === 'balloon') {
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();
      return;
    }

    if (kind === 'super_heavy') {
      // 4-Engine Super-Heavy Widebody (A380, B747, A340): wide fuselage + 4 visible wing engines
      ctx.beginPath();
      ctx.moveTo(s * 1.14, 0);
      ctx.lineTo(s * 0.82, s * 0.21);
      ctx.lineTo(s * 0.32, s * 0.23);
      ctx.lineTo(-s * 0.18, s * 1.08);
      ctx.lineTo(-s * 0.44, s * 1.02);
      ctx.lineTo(-s * 0.24, s * 0.23);
      ctx.lineTo(-s * 0.78, s * 0.18);
      ctx.lineTo(-s * 1.04, s * 0.50);
      ctx.lineTo(-s * 1.16, s * 0.44);
      ctx.lineTo(-s * 0.98, 0);
      ctx.lineTo(-s * 1.16, -s * 0.44);
      ctx.lineTo(-s * 1.04, -s * 0.50);
      ctx.lineTo(-s * 0.78, -s * 0.18);
      ctx.lineTo(-s * 0.24, -s * 0.23);
      ctx.lineTo(-s * 0.44, -s * 1.02);
      ctx.lineTo(-s * 0.18, -s * 1.08);
      ctx.lineTo(s * 0.32, -s * 0.23);
      ctx.lineTo(s * 0.82, -s * 0.21);
      ctx.closePath();
      ctx.fill();

      // 4 distinct engine nacelles (2 per wing)
      ctx.fillRect(s * 0.04, s * 0.36, s * 0.24, s * 0.12);
      ctx.fillRect(-s * 0.12, s * 0.66, s * 0.22, s * 0.11);
      ctx.fillRect(s * 0.04, -s * 0.48, s * 0.24, s * 0.12);
      ctx.fillRect(-s * 0.12, -s * 0.77, s * 0.22, s * 0.11);
    } else if (kind === 'heavy' || kind === 'cargo') {
      // Widebody Twin-Jet (B777, B787, A350, A330, Cargo Freighter)
      ctx.beginPath();
      ctx.moveTo(s * 1.16, 0);
      ctx.lineTo(s * 0.82, s * 0.18);
      ctx.lineTo(s * 0.30, s * 0.20);
      ctx.lineTo(-s * 0.16, s * 1.06);
      ctx.lineTo(-s * 0.42, s * 0.98);
      ctx.lineTo(-s * 0.20, s * 0.20);
      ctx.lineTo(-s * 0.78, s * 0.15);
      ctx.lineTo(-s * 1.02, s * 0.46);
      ctx.lineTo(-s * 1.15, s * 0.42);
      ctx.lineTo(-s * 0.98, 0);
      ctx.lineTo(-s * 1.15, -s * 0.42);
      ctx.lineTo(-s * 1.02, -s * 0.46);
      ctx.lineTo(-s * 0.78, -s * 0.15);
      ctx.lineTo(-s * 0.20, -s * 0.20);
      ctx.lineTo(-s * 0.42, -s * 0.98);
      ctx.lineTo(-s * 0.16, -s * 1.06);
      ctx.lineTo(s * 0.30, -s * 0.20);
      ctx.lineTo(s * 0.82, -s * 0.18);
      ctx.closePath();
      ctx.fill();

      // 2 prominent widebody engine nacelles
      ctx.fillRect(s * 0.04, s * 0.34, s * 0.25, s * 0.12);
      ctx.fillRect(s * 0.04, -s * 0.46, s * 0.25, s * 0.12);

      // Cargo freighter amber-orange fuselage spine accent
      if (kind === 'cargo') {
        ctx.fillStyle = isSelected ? '#92400e' : '#fb923c';
        ctx.fillRect(-s * 0.45, -s * 0.10, s * 0.95, s * 0.20);
      }
    } else {
      // Classic Narrowbody Airliner (A320, B737, E190)
      ctx.beginPath();
      ctx.moveTo(s * 1.15, 0);
      ctx.lineTo(s * 0.25, s * 0.19);
      ctx.lineTo(-s * 0.18, s * 1.02);
      ctx.lineTo(-s * 0.44, s * 0.92);
      ctx.lineTo(-s * 0.22, s * 0.18);
      ctx.lineTo(-s * 0.78, s * 0.13);
      ctx.lineTo(-s * 1.02, s * 0.44);
      ctx.lineTo(-s * 1.15, s * 0.40);
      ctx.lineTo(-s * 0.98, 0);
      ctx.lineTo(-s * 1.15, -s * 0.40);
      ctx.lineTo(-s * 1.02, -s * 0.44);
      ctx.lineTo(-s * 0.78, -s * 0.13);
      ctx.lineTo(-s * 0.22, -s * 0.18);
      ctx.lineTo(-s * 0.44, -s * 0.92);
      ctx.lineTo(-s * 0.18, -s * 1.02);
      ctx.lineTo(s * 0.25, -s * 0.19);
      ctx.closePath();
      ctx.fill();
    }

    if (isSelected) {
      ctx.strokeStyle = isEstimated ? '#7e22ce' : '#92400e';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
  }
}

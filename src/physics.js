// Capsule-style character movement and ray casting against terrain + colliders.
import { grid, CN, CELL, CORG, cellIndex, COLLIDERS } from './world.js';
import { heightAt, HALF } from './terrain.js';

export const STEP = 0.46;
let stamp = 1;
const near = [];
/** Colliders whose grid cells touch a circle. Returns a shared array. */
export function query(x, z, r) {
  near.length = 0; stamp++;
  for (let j = cellIndex(z - r); j <= cellIndex(z + r); j++) for (let i = cellIndex(x - r); i <= cellIndex(x + r); i++) {
    const cell = grid[j * CN + i];
    for (let k = 0; k < cell.length; k++) { const c = cell[k]; if (c.stamp !== stamp) { c.stamp = stamp; near.push(c); } }
  }
  return near;
}

const push = { x: 0, z: 0 };
/** Penetration of a circle into a collider footprint. Writes the push-out vector. */
export function overlap(c, x, z, r) {
  const dx = x - c.x, dz = z - c.z;
  if (!c.box) {
    const d2 = dx * dx + dz * dz, rr = r + c.r;
    if (d2 >= rr * rr) return false;
    const d = Math.sqrt(d2) || 1e-4;
    push.x = dx / d * (rr - d); push.z = dz / d * (rr - d);
    if (d2 < 1e-8) push.x = rr;
    return true;
  }
  const lx = dx * c.cos - dz * c.sin, lz = dx * c.sin + dz * c.cos;
  const cx = lx < -c.hx ? -c.hx : lx > c.hx ? c.hx : lx, cz = lz < -c.hz ? -c.hz : lz > c.hz ? c.hz : lz;
  let px = lx - cx, pz = lz - cz;
  const d2 = px * px + pz * pz;
  if (d2 >= r * r) return false;
  if (d2 > 1e-10) {
    const d = Math.sqrt(d2), k = (r - d) / d;
    px *= k; pz *= k;
  } else {
    const ex = c.hx - Math.abs(lx), ez = c.hz - Math.abs(lz);
    if (ex < ez) { px = (lx < 0 ? -1 : 1) * (ex + r); pz = 0; } else { pz = (lz < 0 ? -1 : 1) * (ez + r); px = 0; }
  }
  push.x = px * c.cos + pz * c.sin; push.z = -px * c.sin + pz * c.cos;
  return true;
}

// A collider may carry `top(x, z)`, the height of its walkable surface at a point (pitched roofs), used instead of y1,
// and `bar(x, z)`, the height that stops a body there when it differs from what can be stood on.
const topOf = (c, x, z) => c.top ? c.top(x, z) : c.y1;

/** Highest walkable surface under a footprint that is not above maxY. */
export function groundAt(x, z, r, maxY) {
  let g = heightAt(x, z);
  const list = query(x, z, r);
  for (let i = 0; i < list.length; i++) {
    const c = list[i], top = topOf(c, x, z);
    if (top > g && top <= maxY && overlap(c, x, z, r * 0.6)) g = top;
  }
  return g;
}
export function ceilingAt(x, z, r, fromY) {
  let top = 1e9;
  const list = query(x, z, r);
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.y0 >= fromY && c.y0 < top && overlap(c, x, z, r * 0.85)) top = c.y0;
  }
  return top;
}

/** e: { pos, vel, radius, height, grounded }. Sub-stepped so nothing tunnels. */
export function moveEntity(e, dt, gravity = 16) {
  const { pos, vel } = e, r = e.radius;
  const n = Math.max(1, Math.ceil((Math.hypot(vel.x, vel.z) + Math.abs(vel.y)) * dt / 0.14)), h = dt / n;
  let landed = 0;
  for (let s = 0; s < n; s++) {
    const ox = pos.x, oz = pos.z;
    pos.x += vel.x * h; pos.z += vel.z * h;
    // terrain too steep to climb acts as a wall
    const th = heightAt(pos.x, pos.z), run = Math.hypot(pos.x - ox, pos.z - oz);
    if (run > 1e-5 && th > pos.y + 0.02 && (th - heightAt(ox, oz)) / run > 1.25) { pos.x = ox; pos.z = oz; }
    for (let pass = 0; pass < 3; pass++) {
      let hit = false;
      const list = query(pos.x, pos.z, r + 0.05);
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.y0 >= pos.y + e.height || (c.bar ? c.bar(pos.x, pos.z) : topOf(c, pos.x, pos.z)) <= pos.y + (e.grounded ? STEP : 0.25)) continue;
        if (c.roofFrom !== undefined && pos.y >= c.roofFrom) continue; // already up on the roof: a chimney must not fling you off
        if (!overlap(c, pos.x, pos.z, r)) continue;
        pos.x += push.x; pos.z += push.z; hit = true;
        const l = Math.hypot(push.x, push.z);
        if (l > 1e-6) {
          const nx = push.x / l, nz = push.z / l, into = vel.x * nx + vel.z * nz;
          if (into < 0) { vel.x -= nx * into; vel.z -= nz * into; }
        }
      }
      if (!hit) break;
    }
    vel.y -= gravity * h;
    let ny = pos.y + vel.y * h;
    if (vel.y > 0) {
      const top = ceilingAt(pos.x, pos.z, r, pos.y + e.height - 0.12);
      if (ny + e.height > top) { ny = top - e.height; vel.y = 0; }
    }
    const g = groundAt(pos.x, pos.z, r, pos.y + (e.grounded ? STEP : 0.25));
    if (vel.y <= 0 && (ny <= g || e.grounded && ny - g < 0.42)) {
      if (!e.grounded && vel.y < -4) landed = -vel.y;
      pos.y = g; vel.y = 0; e.grounded = true;
    } else { pos.y = ny; e.grounded = false; }
    // a rising jump can carry the feet into a slope
    const floor = heightAt(pos.x, pos.z);
    if (pos.y < floor) { pos.y = floor; if (vel.y < 0) vel.y = 0; }
    const lim = HALF - 30;
    if (pos.x < -lim) pos.x = -lim; else if (pos.x > lim) pos.x = lim;
    if (pos.z < -lim) pos.z = -lim; else if (pos.z > lim) pos.z = lim;
  }
  return landed;
}

export const hit = { nx: 0, ny: 1, nz: 0, kind: 'ground', col: null };
let nX = 0, nY = 0, nZ = 0;
function rayCollider(c, ox, oy, oz, dx, dy, dz, best) {
  if (c.walkOnly) return best;
  if (c.box) {
    const rx = ox - c.x, rz = oz - c.z;
    const lx = rx * c.cos - rz * c.sin, lz = rx * c.sin + rz * c.cos, ldx = dx * c.cos - dz * c.sin, ldz = dx * c.sin + dz * c.cos;
    let t0 = 0, t1 = best, ax = -1, sg = 0;
    // x, y, z slabs
    if (Math.abs(ldx) < 1e-9) { if (lx < -c.hx || lx > c.hx) return best; }
    else { let a = (-c.hx - lx) / ldx, b = (c.hx - lx) / ldx; if (a > b) { const t = a; a = b; b = t; } if (a > t0) { t0 = a; ax = 0; sg = ldx > 0 ? -1 : 1; } if (b < t1) t1 = b; }
    if (Math.abs(dy) < 1e-9) { if (oy < c.y0 || oy > c.y1) return best; }
    else { let a = (c.y0 - oy) / dy, b = (c.y1 - oy) / dy; if (a > b) { const t = a; a = b; b = t; } if (a > t0) { t0 = a; ax = 1; sg = dy > 0 ? -1 : 1; } if (b < t1) t1 = b; }
    if (Math.abs(ldz) < 1e-9) { if (lz < -c.hz || lz > c.hz) return best; }
    else { let a = (-c.hz - lz) / ldz, b = (c.hz - lz) / ldz; if (a > b) { const t = a; a = b; b = t; } if (a > t0) { t0 = a; ax = 2; sg = ldz > 0 ? -1 : 1; } if (b < t1) t1 = b; }
    if (t0 > t1 || t0 >= best || ax < 0) return best;
    if (ax === 0) { nX = sg * c.cos; nY = 0; nZ = -sg * c.sin; } else if (ax === 1) { nX = 0; nY = sg; nZ = 0; } else { nX = sg * c.sin; nY = 0; nZ = sg * c.cos; }
    return t0;
  }
  const rx = ox - c.x, rz = oz - c.z, a = dx * dx + dz * dz;
  if (a > 1e-9) {
    const b = rx * dx + rz * dz, cc = rx * rx + rz * rz - c.r * c.r, disc = b * b - a * cc;
    if (disc < 0) return best;
    const t = (-b - Math.sqrt(disc)) / a;
    if (t >= 0 && t < best) {
      const y = oy + dy * t;
      if (y >= c.y0 && y <= c.y1) { nX = (rx + dx * t) / c.r; nY = 0; nZ = (rz + dz * t) / c.r; return t; }
    }
  }
  if (dy < -1e-9) {
    const t = (c.y1 - oy) / dy;
    if (t >= 0 && t < best && (rx + dx * t) ** 2 + (rz + dz * t) ** 2 <= c.r * c.r) { nX = 0; nY = 1; nZ = 0; return t; }
  }
  return best;
}

/** Distance along a unit ray to the first solid thing, or maxT. Fills `hit` when something was hit. */
// no ray in this world is longer, so no input can keep the marches below going
const RAY_MAX = 2000;
export function raycast(ox, oy, oz, dx, dy, dz, maxT, terrainStep = 1.6) {
  if (!(maxT > 0) || !Number.isFinite(ox + oy + oz + dx + dy + dz)) return maxT;
  const reach = Math.min(maxT, RAY_MAX);
  let best = reach;
  stamp++;
  let i = Math.floor((ox - CORG) / CELL), j = Math.floor((oz - CORG) / CELL);
  const si = dx > 0 ? 1 : -1, sj = dz > 0 ? 1 : -1;
  const tdx = Math.abs(dx) > 1e-9 ? CELL / Math.abs(dx) : 1e9, tdz = Math.abs(dz) > 1e-9 ? CELL / Math.abs(dz) : 1e9;
  let tx = Math.abs(dx) > 1e-9 ? ((CORG + (i + (dx > 0 ? 1 : 0)) * CELL) - ox) / dx : 1e9;
  let tz = Math.abs(dz) > 1e-9 ? ((CORG + (j + (dz > 0 ? 1 : 0)) * CELL) - oz) / dz : 1e9;
  let entry = 0;
  while (entry < best && i >= 0 && j >= 0 && i < CN && j < CN) {
    const cell = grid[j * CN + i];
    for (let k = 0; k < cell.length; k++) {
      const c = cell[k];
      if (c.stamp === stamp) continue;
      c.stamp = stamp;
      const t = rayCollider(c, ox, oy, oz, dx, dy, dz, best);
      if (t < best) { best = t; hit.nx = nX; hit.ny = nY; hit.nz = nZ; hit.kind = c.kind; hit.col = c; }
    }
    if (tx < tz) { entry = tx; tx += tdx; i += si; } else { entry = tz; tz += tdz; j += sj; }
  }
  // terrain: march, then bisect
  let prev = 0;
  for (let t = Math.min(terrainStep, best); prev < best; t = Math.min(t + terrainStep, best)) {
    if (oy + dy * t < heightAt(ox + dx * t, oz + dz * t)) {
      let a = prev, b = t;
      for (let k = 0; k < 7; k++) { const m = (a + b) / 2; if (oy + dy * m < heightAt(ox + dx * m, oz + dz * m)) b = m; else a = m; }
      hit.nx = 0; hit.ny = 1; hit.nz = 0; hit.kind = 'ground'; hit.col = null;
      return a;
    }
    prev = t;
    if (dy > 0 && oy + dy * t > 80) break;
  }
  return best === reach ? maxT : best;
}

export function lineOfSight(ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dy, dz) || 1;
  return raycast(ax, ay, az, dx / d, dy / d, dz / d, d, 3) >= d - 0.05;
}

/** A fingerprint of the built world, so two machines can tell that they walk the same one. */
export function COLLIDERS_HASH() {
  let h = 0x811c9dc5;
  for (const c of COLLIDERS) for (const v of [c.x, c.z, c.y0, c.y1]) h = Math.imul(h ^ Math.round(v * 20), 0x01000193) >>> 0;
  return h;
}

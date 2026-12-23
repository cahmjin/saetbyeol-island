// Two-level navigation: a coarse 6 m grid for travel, a lazily built 0.5 m grid for local A*.
import { heightAt, slopeAt } from './terrain.js';
import { query, overlap, STEP } from './physics.js';
import { BUILDINGS } from './world.js';

const F = 0.5, FN = 1800, FORG = -450;
const fine = new Uint8Array(FN * FN); // 0 unknown, 1 free, 2 blocked
export function walkable(x, z, r = 0.33) {
  const h = heightAt(x, z);
  if (h < 0.35 || slopeAt(x, z) > 0.95) return false;
  const list = query(x, z, r);
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.y1 > h + STEP && c.y0 < h + 1.75 && overlap(c, x, z, r)) return false;
  }
  return true;
}
const fc = v => Math.max(0, Math.min(FN - 1, Math.floor((v - FORG) / F)));
const fpos = i => FORG + (i + 0.5) * F;
function free(i, j) {
  const k = j * FN + i;
  let v = fine[k];
  if (!v) v = fine[k] = walkable(fpos(i), fpos(j)) ? 1 : 2;
  return v === 1;
}

// ---- generic A* on scratch buffers ----
const MAXW = 200, MAXC = MAXW * MAXW;
const g = new Float32Array(MAXC), from = new Int32Array(MAXC), mark = new Int32Array(MAXC), closed = new Int32Array(MAXC);
const heapN = new Int32Array(MAXC * 4), heapF = new Float32Array(MAXC * 4);
let heapSize = 0, run = 0;
function hpush(n, f) {
  if (heapSize >= heapN.length) return;
  let i = heapSize++;
  while (i > 0) { const p = (i - 1) >> 1; if (heapF[p] <= f) break; heapN[i] = heapN[p]; heapF[i] = heapF[p]; i = p; }
  heapN[i] = n; heapF[i] = f;
}
function hpop() {
  const out = heapN[0], n = heapN[--heapSize], f = heapF[heapSize];
  let i = 0;
  for (;;) {
    let c = i * 2 + 1;
    if (c >= heapSize) break;
    if (c + 1 < heapSize && heapF[c + 1] < heapF[c]) c++;
    if (heapF[c] >= f) break;
    heapN[i] = heapN[c]; heapF[i] = heapF[c]; i = c;
  }
  heapN[i] = n; heapF[i] = f;
  return out;
}
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1];
function astar(w, h, start, goal, passable, cost, limit) {
  run++; heapSize = 0;
  const gx = goal % w, gz = (goal / w) | 0;
  const est = n => { const ax = Math.abs(n % w - gx), az = Math.abs(((n / w) | 0) - gz); return Math.max(ax, az) + 0.414 * Math.min(ax, az); };
  g[start] = 0; from[start] = -1; mark[start] = run; hpush(start, est(start));
  let best = start, bestH = est(start), count = 0;
  while (heapSize && count < limit) {
    const n = hpop();
    if (closed[n] === run) continue;
    closed[n] = run; count++;
    const e = est(n);
    if (e < bestH) { bestH = e; best = n; }
    if (n === goal) break;
    const x = n % w, z = (n / w) | 0;
    for (let k = 0; k < 8; k++) {
      const ax = x + DX[k], az = z + DZ[k];
      if (ax < 0 || az < 0 || ax >= w || az >= h) continue;
      const m = az * w + ax;
      if (closed[m] === run || !passable(ax, az)) continue;
      if (k > 3 && (!passable(ax, z) || !passable(x, az))) continue;
      const c = g[n] + (k > 3 ? 1.414 : 1) * cost(m);
      if (mark[m] !== run || c < g[m]) { mark[m] = run; g[m] = c; from[m] = n; hpush(m, c + est(m) * 1.05); }
    }
  }
  const path = [];
  for (let n = best; n >= 0; n = from[n]) path.push(n);
  return path.reverse();
}

/** Nearest walkable point within a few metres, or null. */
export function nearestFree(x, z, maxR = 6) {
  if (walkable(x, z, 0.36)) return { x, z };
  for (let r = 0.5; r <= maxR; r += 0.5) for (let a = 0; a < 16; a++) {
    const px = x + Math.cos(a * Math.PI / 8) * r, pz = z + Math.sin(a * Math.PI / 8) * r;
    if (walkable(px, pz, 0.36)) return { x: px, z: pz };
  }
  return null;
}

/** Fine path between points at most ~70 m apart. Returns [{x,z}] (best effort). */
export function localPath(sx, sz, tx, tz) {
  const margin = 12;
  const i0 = fc(Math.min(sx, tx) - margin), j0 = fc(Math.min(sz, tz) - margin);
  const w = Math.min(MAXW, fc(Math.max(sx, tx) + margin) - i0 + 1), h = Math.min(MAXW, fc(Math.max(sz, tz) + margin) - j0 + 1);
  const si = Math.min(w - 1, Math.max(0, fc(sx) - i0)), sj = Math.min(h - 1, Math.max(0, fc(sz) - j0));
  const goalF = nearestFree(tx, tz, 3) || { x: tx, z: tz };
  const ti = Math.min(w - 1, Math.max(0, fc(goalF.x) - i0)), tj = Math.min(h - 1, Math.max(0, fc(goalF.z) - j0));
  const cells = astar(w, h, sj * w + si, tj * w + ti, (i, j) => free(i + i0, j + j0), () => 1, 9000);
  const out = [];
  for (let k = 1; k < cells.length; k++) {
    const n = cells[k], prev = cells[k - 1], next = cells[k + 1];
    if (next !== undefined && next - n === n - prev && k % 4) continue; // drop collinear points
    out.push({ x: fpos(n % w + i0), z: fpos(((n / w) | 0) + j0) });
  }
  return out;
}

const C = 6, CW = 140, CORG2 = -420;
const coarseCost = new Float32Array(CW * CW);
let coarseReady = false;
function buildCoarse() {
  coarseReady = true;
  for (let j = 0; j < CW; j++) for (let i = 0; i < CW; i++) {
    const x = CORG2 + (i + 0.5) * C, z = CORG2 + (j + 0.5) * C;
    let wet = 0;
    for (const [a, b] of [[0, 0], [-2, -2], [2, -2], [-2, 2], [2, 2]]) if (heightAt(x + a, z + b) < 0.4 || slopeAt(x + a, z + b) > 0.9) wet++;
    let cost = wet >= 2 ? 0 : 1 + slopeAt(x, z) * 2;
    if (cost && BUILDINGS.some(b => Math.hypot(b.x - x, b.z - z) < Math.max(b.w, b.d) / 2 + 2)) cost = 5;
    coarseCost[j * CW + i] = cost;
  }
}
const cc = v => Math.max(0, Math.min(CW - 1, Math.floor((v - CORG2) / C)));
export function coarsePath(sx, sz, tx, tz) {
  if (!coarseReady) buildCoarse();
  const cells = astar(CW, CW, cc(sz) * CW + cc(sx), cc(tz) * CW + cc(tx),
    (i, j) => coarseCost[j * CW + i] > 0, m => coarseCost[m], 8000);
  const out = cells.slice(1).map(n => ({ x: CORG2 + (n % CW + 0.5) * C, z: CORG2 + (((n / CW) | 0) + 0.5) * C }));
  out.push({ x: tx, z: tz });
  return out;
}

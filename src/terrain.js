// Island heightfield. The render mesh and collision share the same grid and triangulation.
import * as THREE from 'three';
import { clamp, lerp, smooth, fbm, noise } from './util.js';

export const GS = 3, GN = 301, ORIGIN = -450, HALF = 450;
export const LOCATIONS = [
  { id: 'port', name: '갈매포구', x: -285, z: 90, r: 52, h: 2.4 },
  { id: 'village', name: '솔밭마을', x: -55, z: 45, r: 68, h: 9 },
  { id: 'farm', name: '누렁들 농장', x: 130, z: 150, r: 58, h: 7 },
  { id: 'depot', name: '쇠내 창고터', x: 190, z: -55, r: 55, h: 6 },
  { id: 'radar', name: '하늬봉 관측소', x: -65, z: -185, r: 34, h: 36 },
  { id: 'quarry', name: '돌서리 채석장', x: 110, z: -205, r: 44, h: 8 },
  { id: 'school', name: '안개골 분교', x: -205, z: -85, r: 40, h: 12 },
  { id: 'cape', name: '등불곶', x: 5, z: 268, r: 32, h: 5 },
];
const L = id => LOCATIONS.find(l => l.id === id);
const link = (a, b, mx, mz) => [[L(a).x, L(a).z], [mx, mz], [L(b).x, L(b).z]];
export const ROADS = [
  link('port', 'village', -170, 40), link('village', 'farm', 30, 125), link('village', 'depot', 70, -5),
  link('village', 'school', -130, -40), link('school', 'port', -285, -10), link('school', 'radar', -150, -165),
  link('radar', 'quarry', 20, -175), link('quarry', 'depot', 185, -150), link('depot', 'farm', 205, 60), link('farm', 'cape', 80, 245),
  link('village', 'cape', -70, 175),
];

export function roadDist(x, z) {
  let best = 1e9;
  for (const r of ROADS) for (let i = 1; i < r.length; i++) {
    const ax = r[i - 1][0], az = r[i - 1][1], bx = r[i][0] - ax, bz = r[i][1] - az;
    const t = clamp(((x - ax) * bx + (z - az) * bz) / (bx * bx + bz * bz), 0, 1);
    const d = Math.hypot(x - ax - bx * t, z - az - bz * t);
    if (d < best) best = d;
  }
  return best;
}

function rawHeight(x, z) {
  const coast = Math.hypot(x, z * 1.04) + (fbm(x * 0.011 + 3, z * 0.011 + 7) - 0.5) * 110;
  const mask = smooth(385, 305, coast);
  let h = 3 + fbm(x * 0.008 + 11, z * 0.008 + 5) * 22 - 5;
  const ridge = 1 - Math.abs(fbm(x * 0.006 - 4, z * 0.006 + 2) * 2 - 1);
  h += Math.pow(ridge, 6) * 13;
  h = Math.max(h, 2) + (noise(x * 0.06, z * 0.06) - 0.5) * 1.2;
  h = lerp(-9, h, mask);
  for (const l of LOCATIONS) {
    const d = Math.hypot(x - l.x, z - l.z);
    const outer = l.id === 'radar' ? l.r * 3.1 : l.r * 1.9;
    if (d < outer) h = lerp(h, l.h, smooth(outer, l.r, d));
    if (l.id === 'quarry' && d > l.r * 1.02 && d < l.r * 1.75) {
      // rock rim with two openings
      const a = Math.atan2(z - l.z, x - l.x);
      const open = Math.max(smooth(0.6, 0.25, Math.abs(a - 2.9)), smooth(0.6, 0.25, Math.abs(a - 0.6)));
      h += Math.sin((d - l.r * 1.02) / (l.r * 0.73) * Math.PI) * 10 * (1 - open);
    }
  }
  return h;
}

const heights = new Float32Array(GN * GN);
for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) heights[j * GN + i] = rawHeight(ORIGIN + i * GS, ORIGIN + j * GS);

export function heightAt(x, z) {
  let gx = (x - ORIGIN) / GS, gz = (z - ORIGIN) / GS;
  gx = clamp(gx, 0, GN - 1.001); gz = clamp(gz, 0, GN - 1.001);
  const i = gx | 0, j = gz | 0, fx = gx - i, fz = gz - j, k = j * GN + i;
  const h00 = heights[k], h10 = heights[k + 1], h01 = heights[k + GN], h11 = heights[k + GN + 1];
  return fx + fz <= 1 ? h00 + (h10 - h00) * fx + (h01 - h00) * fz : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}
export const slopeAt = (x, z) => Math.hypot(heightAt(x + 1.5, z) - heightAt(x - 1.5, z), heightAt(x, z + 1.5) - heightAt(x, z - 1.5)) / 3;

let baked = null;
/** Grass cover (0..1) and baked ground colour (sRGB bytes) under a point. */
export function grassAt(x, z) {
  const { size, span, weights, color } = baked;
  const i = clamp((x - ORIGIN) / span * size | 0, 0, size - 1), j = clamp((z - ORIGIN) / span * size | 0, 0, size - 1), k = (j * size + i) * 4;
  return { w: weights[k] / 255, r: color[k], g: color[k + 1], b: color[k + 2], forest: baked.aux[k] / 255, road: baked.aux[k + 1] / 255, meadow: baked.aux[k + 2] / 255 };
}
/** Lay forest floor under the trees: items are { x, z, r }. */
export function paintForest(items) {
  const { size, span, aux, auxTex } = baked, px = size / span;
  for (const o of items) {
    for (let j = Math.max(0, (o.z - o.r - ORIGIN) * px | 0); j <= Math.min(size - 1, (o.z + o.r - ORIGIN) * px | 0); j++)
      for (let i = Math.max(0, (o.x - o.r - ORIGIN) * px | 0); i <= Math.min(size - 1, (o.x + o.r - ORIGIN) * px | 0); i++) {
        const x = ORIGIN + (i + 0.5) / px, z = ORIGIN + (j + 0.5) / px, k = (j * size + i) * 4;
        const d = Math.hypot(x - o.x, z - o.z) + (noise(x * 0.7, z * 0.7) - 0.5) * o.r;
        const v = smooth(o.r, o.r * 0.35, d) * 255;
        if (v > aux[k]) aux[k] = v;
      }
  }
  auxTex.needsUpdate = true;
}
/** Bake soft contact darkening into the ground: items are { x, z, hx, hz, yaw, fall, k } (hx = hz = 0 for a disc). */
export function shadeGround(items) {
  const { size, span, tint, tex } = baked, px = size / span;
  const shade = new Float32Array(size * size).fill(1);
  for (const o of items) {
    const c = Math.cos(o.yaw || 0), s = Math.sin(o.yaw || 0), R = Math.hypot(o.hx || 0, o.hz || 0) + o.fall;
    for (let j = Math.max(0, (o.z - R - ORIGIN) * px | 0); j <= Math.min(size - 1, (o.z + R - ORIGIN) * px | 0); j++)
      for (let i = Math.max(0, (o.x - R - ORIGIN) * px | 0); i <= Math.min(size - 1, (o.x + R - ORIGIN) * px | 0); i++) {
        const dx = ORIGIN + (i + 0.5) / px - o.x, dz = ORIGIN + (j + 0.5) / px - o.z;
        const lx = dx * c - dz * s, lz = dx * s + dz * c;
        const d = Math.hypot(Math.max(0, Math.abs(lx) - (o.hx || 0)), Math.max(0, Math.abs(lz) - (o.hz || 0)));
        if (d >= o.fall) continue;
        const t = 1 - d / o.fall, k = j * size + i;
        shade[k] = Math.min(shade[k], 1 - (1 - o.k) * t * t);
      }
  }
  for (let k = 0; k < size * size; k++) if (shade[k] < 1) for (let q = 0; q < 3; q++) tint[k * 4 + q] *= shade[k];
  tex.needsUpdate = true;
}

export function bakeColorMap(size = 1536) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size), d = img.data;
  const span = (GN - 1) * GS;
  const mix = (a, b, t) => { a[0] += (b[0] - a[0]) * t; a[1] += (b[1] - a[1]) * t; a[2] += (b[2] - a[2]) * t; };
  const col = [0, 0, 0], W = [1, 0, 0, 0];
  const weights = new Uint8Array(size * size * 4), tint = new Uint8Array(size * size * 4), aux = new Uint8Array(size * size * 4);
  const HUE = [[0.9, 1.0, 0.84], [0.96, 0.96, 0.93], [0.98, 0.99, 0.97], [1.02, 1.0, 0.93]];
  const lay = (i, t) => { for (let k = 0; k < 4; k++) W[k] += ((k === i ? 1 : 0) - W[k]) * t; };
  const GRASS = [86, 96, 66], DRY = [112, 110, 80], DARK = [64, 78, 52], DIRT = [104, 92, 76], ROCK = [118, 116, 108], SAND = [166, 154, 124], ROAD = [132, 119, 100], YARD = [112, 105, 89];
  // road mask at low res, sampled per pixel
  const RN = 901, road = new Float32Array(RN * RN);
  for (let j = 0; j < RN; j++) for (let i = 0; i < RN; i++) road[j * RN + i] = roadDist(ORIGIN + i, ORIGIN + j);
  for (let y = 0; y < size; y++) {
    const z = ORIGIN + (y + 0.5) / size * span;
    for (let x = 0; x < size; x++) {
      const wx = ORIGIN + (x + 0.5) / size * span;
      const h = heightAt(wx, z), s = slopeAt(wx, z);
      const n = noise(wx * 0.035, z * 0.035), m = noise(wx * 0.19, z * 0.19);
      col[0] = GRASS[0]; col[1] = GRASS[1]; col[2] = GRASS[2];
      W[0] = 1; W[1] = W[2] = W[3] = 0;
      mix(col, DRY, smooth(0.45, 0.75, n) * 0.85); mix(col, DARK, smooth(0.52, 0.72, fbm(wx * 0.012, z * 0.012, 2)) * 0.8);
      const bare = smooth(0.62, 0.8, m) * 0.5 + smooth(0.28, 0.5, s) * 0.7, stone = smooth(0.5, 0.75, s + (m - 0.5) * 0.3);
      mix(col, DIRT, bare); lay(1, bare);
      mix(col, ROCK, stone); lay(2, stone);
      for (const l of LOCATIONS) {
        const dl = Math.hypot(wx - l.x, z - l.z);
        if (dl >= l.r) continue;
        const stony = l.id === 'quarry' || l.id === 'radar', t = smooth(l.r, l.r * 0.45, dl + (n - 0.5) * 30) * 0.8;
        mix(col, stony ? ROCK : YARD, t); lay(stony ? 2 : 1, t * 0.85);
      }
      const rd = road[clamp(Math.round(z - ORIGIN), 0, RN - 1) * RN + clamp(Math.round(wx - ORIGIN), 0, RN - 1)];
      if (rd < 6) { const t = smooth(4.2, 2.2, rd + (m - 0.5) * 1.6); mix(col, ROAD, t); lay(1, t); }
      const beach = smooth(2.0, 0.9, h + (n - 0.5));
      mix(col, SAND, beach); lay(3, beach);
      const k = (y * size + x) * 4, v = 0.9 + m * 0.2;
      d[k] = col[0] * v; d[k + 1] = col[1] * v; d[k + 2] = col[2] * v; d[k + 3] = 255;
      const road1 = rd < 6 ? smooth(4.2, 2.2, rd) : 0;
      for (let q = 0; q < 4; q++) weights[k + q] = W[q] * 255;
      for (let q = 0; q < 3; q++) {
        const base = W[0] * GRASS[q] + W[1] * DIRT[q] + W[2] * ROCK[q] + W[3] * SAND[q];
        const hue = W[0] * HUE[0][q] + W[1] * HUE[1][q] + W[2] * HUE[2][q] + W[3] * HUE[3][q];
        tint[k + q] = clamp(hue * lerp(1, col[q] / base, 0.8) * v * (1 + road1 * 0.55) * 128, 0, 255);
      }
      tint[k + 3] = 255;
      // gravel on the roads, lush patches in the meadows
      let yard = 0;
      for (const l of LOCATIONS) yard = Math.max(yard, smooth(l.r * 0.9, l.r * 0.4, Math.hypot(wx - l.x, z - l.z)));
      aux[k + 1] = rd < 6 ? smooth(3.6, 2.2, rd + (m - 0.5) * 1.5) * 255 : 0;
      aux[k + 2] = smooth(0.34, 0.56, fbm(wx * 0.021 + 9, z * 0.021 + 4)) * (1 - yard * 0.85) * 255;
      aux[k + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  baked = { size, span, weights, tint, color: d, aux };
  const data = bytes => {
    const t = new THREE.DataTexture(bytes, size, size);
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
    return t;
  };
  baked.tex = data(tint);
  baked.auxTex = data(aux);
  return { canvas: c, weights: data(weights), tint: baked.tex, aux: baked.auxTex };
}

export function buildTerrain(materials) {
  const { canvas, weights, tint, aux } = bakeColorMap();
  const color = new THREE.CanvasTexture(canvas);
  color.colorSpace = THREE.SRGBColorSpace; color.anisotropy = 8; color.flipY = false;
  const mat = materials.terrain({ color, weights, tint, aux, span: (GN - 1) * GS, origin: ORIGIN });
  const group = new THREE.Group(), CH = 50;
  for (let cz = 0; cz < GN - 1; cz += CH) for (let cx = 0; cx < GN - 1; cx += CH) {
    const n = CH + 1, pos = new Float32Array(n * n * 3), nor = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2), idx = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const gi = cx + i, gj = cz + j, k = j * n + i, x = ORIGIN + gi * GS, z = ORIGIN + gj * GS;
      pos.set([x, heights[gj * GN + gi], z], k * 3);
      const hx = heights[gj * GN + Math.min(GN - 1, gi + 1)] - heights[gj * GN + Math.max(0, gi - 1)];
      const hz = heights[Math.min(GN - 1, gj + 1) * GN + gi] - heights[Math.max(0, gj - 1) * GN + gi];
      const l = Math.hypot(hx, 2 * GS, hz);
      nor.set([-hx / l, 2 * GS / l, -hz / l], k * 3);
      uv.set([gi / (GN - 1), gj / (GN - 1)], k * 2);
    }
    for (let j = 0; j < CH; j++) for (let i = 0; i < CH; i++) {
      const a = j * n + i, b = a + 1, c = a + n, e = c + 1;
      idx.push(a, c, b, b, c, e);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.matrixAutoUpdate = false;
    group.add(m);
  }
  const water = new THREE.Mesh(new THREE.PlaneGeometry(3200, 3200).rotateX(-Math.PI / 2), materials.water);
  water.position.y = 0;
  group.add(water);
  return { group, water, canvas };
}

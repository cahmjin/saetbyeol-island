// Buildings, props, vegetation: visuals plus the colliders and the spatial grid used for movement and rays.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { LOCATIONS, heightAt, slopeAt, roadDist, grassAt, shadeGround, paintForest } from './terrain.js';
import { getProp, hasModel, whenModel, modelNodes, ground } from './assets.js';
import { createForest, createScatter, foliageMaterial, TREES, windTime } from './nature.js';
import { rng, fbm, noise, hash2 } from './util.js';

export const CELL = 8, CN = 120, CORG = -480;
export const COLLIDERS = [];
export const grid = Array.from({ length: CN * CN }, () => []);
export const BUILDINGS = [];
export const LOOT_SPOTS = []; // { x, y, z, tier, upper }
export const cellIndex = v => Math.max(0, Math.min(CN - 1, Math.floor((v - CORG) / CELL)));

function insert(c, ex, ez) {
  c.stamp = 0;
  COLLIDERS.push(c);
  for (let j = cellIndex(c.z - ez); j <= cellIndex(c.z + ez); j++)
    for (let i = cellIndex(c.x - ex); i <= cellIndex(c.x + ex); i++) grid[j * CN + i].push(c);
}
export function addBox(x, z, y0, y1, hx, hz, yaw = 0, kind = 'wall', extra) {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  insert({ box: true, x, z, y0, y1, hx, hz, cos, sin, kind, ...extra }, Math.abs(cos) * hx + Math.abs(sin) * hz, Math.abs(sin) * hx + Math.abs(cos) * hz);
}
export function addCylinder(x, z, r, y0, y1, kind = 'trunk') { insert({ box: false, x, z, r, y0, y1, kind }, r, r); }

// ---- visual batching ----
const batches = new Map();
function uvBox(w, h, d, rep) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv;
  rep = rep || 2;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) { const i = f * 4 + v; uv.setXY(i, uv.getX(i) * dims[f][0] / rep, uv.getY(i) * dims[f][1] / rep); }
  return g;
}
/** info: { base, tint: [r,g,b], inside(x, y, z) } for building pieces. */
function visual(region, mat, geo, info) {
  const key = region + '|' + mat;
  if (!batches.has(key)) batches.set(key, []);
  const pos = geo.attributes.position, nor = geo.attributes.normal, n = pos.count;
  const col = new Float32Array(n * 3).fill(1), gh = new Float32Array(n).fill(10), ins = new Float32Array(n);
  if (info) for (let i = 0; i < n; i++) {
    if (info.tint) col.set(info.tint, i * 3);
    gh[i] = pos.getY(i) - info.base;
    ins[i] = info.inside(pos.getX(i) + nor.getX(i) * 0.2, pos.getY(i) + nor.getY(i) * 0.2, pos.getZ(i) + nor.getZ(i) * 0.2) ? 1 : 0;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aGh', new THREE.BufferAttribute(gh, 1));
  geo.setAttribute('aIn', new THREE.BufferAttribute(ins, 1));
  batches.get(key).push(geo);
}
const weatheredMats = new Map();
/** Copy of a wall material with grime near the ground and a soft light fill indoors. */
function weathered(src) {
  if (weatheredMats.has(src)) return weatheredMats.get(src);
  const m = src.clone();
  m.vertexColors = true; m.userData = src.userData;
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aGh, aIn;\nvarying vec2 vB;\nvarying vec3 vWp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvB = vec2(aGh, aIn); vWp = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 vB; varying vec3 vWp;
      float wh(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      float wn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(wh(i), wh(i + vec2(1,0)), f.x), mix(wh(i + vec2(0,1)), wh(i + vec2(1,1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float blotch = wn(vec2(vWp.x + vWp.z, vWp.y * 1.6) * 0.9), streak = wn(vec2((vWp.x - vWp.z) * 5.0, vWp.y * 0.5));
        float grime = mix(0.52, 1.0, smoothstep(-0.1, 1.25, vB.x + (blotch - 0.5) * 0.9)) * (0.84 + 0.22 * blotch + 0.1 * streak);
        diffuseColor.rgb *= mix(grime, 1.12, vB.y);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vB.y * (0.3 + 0.14 * clamp(vB.x / 3.0, 0.0, 1.0));`);
  };
  m.customProgramCacheKey = () => 'weathered';
  weatheredMats.set(src, m);
  return m;
}

const instances = new Map(); // "kind|chunk" -> [{matrix, color}]
let forest = null, scatter3d = null; // trees; rocks and undergrowth
const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
function instance(kind, x, y, z, yaw, sx = 1, sy = sx, sz = sx, color = null) {
  const size = 150;
  const key = kind + '|' + (Math.floor((x + 450) / size) + 16 * Math.floor((z + 450) / size));
  if (!instances.has(key)) instances.set(key, []);
  M.compose(P.set(x, y, z), Q.setFromAxisAngle(UP, yaw), S.set(sx, sy, sz));
  instances.get(key).push({ matrix: M.clone(), color });
}

// ---- building blocks ----
function building(mats, region, o) {
  const { x: cx, z: cz, w, d, yaw = 0, storeys = 1, wall = 'plaster', roof = 'roof', gable = true, open = false, base } = o;
  const cos = Math.cos(yaw), sin = Math.sin(yaw), T = 0.26, H = 3.0;
  const wx = (lx, lz) => cx + lx * cos + lz * sin, wz = (lx, lz) => cz - lx * sin + lz * cos;
  const TINTS = [[1, 1, 1], [1.1, 1.0, 0.88], [0.86, 0.93, 1.0], [0.9, 0.88, 0.8], [1.12, 1.08, 1.0], [0.92, 1.0, 0.9]];
  const tint = TINTS[BUILDINGS.length % TINTS.length];
  const inside = (x, y, z) => {
    const dx = x - cx, dz = z - cz, lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
    return Math.abs(lx) < w / 2 + 0.01 && Math.abs(lz) < d / 2 + 0.01 && y > base - 0.1 && y < base + storeys * H + 0.3;
  };
  const shutter = { base, tint: [[0.55, 0.75, 0.7], [0.8, 0.5, 0.42], [0.5, 0.62, 0.8], [0.9, 0.85, 0.65]][BUILDINGS.length % 4], inside };
  const info = { base, tint, inside }, plain = { base, tint: [1, 1, 1], inside }, shade = { base, tint: [0.55, 0.52, 0.5], inside };
  const stoneTrim = { base, tint: [0.86, 0.83, 0.76], inside };
  const ceil = { base, tint: [1.55, 1.48, 1.32], inside };
  const put3 = (mat, geo, how = plain) => visual(region, mat, geo.rotateY(yaw).translate(cx, base, cz), how);
  /** solid block given in building-local coordinates */
  const block = (mat, x0, x1, y0, y1, z0, z1, collide = true, kind = 'wall', how) => {
    if (x1 - x0 < 0.02 || y1 - y0 < 0.02 || z1 - z0 < 0.02) return;
    const lx = (x0 + x1) / 2, lz = (z0 + z1) / 2;
    visual(region, mat, uvBox(x1 - x0, y1 - y0, z1 - z0, mats[mat].userData.repeat || 2).rotateY(yaw).translate(wx(lx, lz), base + (y0 + y1) / 2, wz(lx, lz)), how || (mat === wall ? info : plain));
    if (collide) addBox(wx(lx, lz), wz(lx, lz), base + y0, base + y1, (x1 - x0) / 2, (z1 - z0) / 2, yaw, kind);
  };
  /** wall along x (alongX) or z, with rectangular openings [{a, b, y0, y1}] */
  const side = (alongX, at, from, to, level, openings) => {
    const y = level * H;
    const put = (a, b, v0, v1) => alongX ? block(wall, a, b, y + v0, y + v1, at - T / 2, at + T / 2) : block(wall, at - T / 2, at + T / 2, y + v0, y + v1, a, b);
    // skirting board and ceiling moulding on the inner face
    const inward = at < 0 ? 1 : -1, face = at + inward * T / 2;
    const strip = (a, b, v0, v1) => { const p = Math.min(face, face + inward * 0.035), q = Math.max(face, face + inward * 0.035); alongX ? block('wood', a, b, y + v0, y + v1, p, q, false) : block('wood', p, q, y + v0, y + v1, a, b, false); };
    let u = from;
    for (const q of openings.sort((p, q) => p.a - q.a)) {
      put(u, q.a, 0, H);
      put(q.a, q.b, 0, q.y0);
      put(q.a, q.b, q.y1, H);
      strip(u, q.a, 0.015, 0.16); if (q.y0 > 0) strip(q.a, q.b, 0.015, 0.16);
      // timber frame, proud of the wall on both faces
      const trim = (a, b, v0, v1) => alongX ? block('wood', a, b, y + v0, y + v1, at - T / 2 - 0.04, at + T / 2 + 0.04, false) : block('wood', at - T / 2 - 0.04, at + T / 2 + 0.04, y + v0, y + v1, a, b, false);
      trim(q.a - 0.09, q.a + 0.01, q.y0, q.y1 + 0.1); trim(q.b - 0.01, q.b + 0.09, q.y0, q.y1 + 0.1); trim(q.a + 0.01, q.b - 0.01, q.y1 - 0.02, q.y1 + 0.1);
      if (q.y0 > 0) trim(q.a - 0.16, q.b + 0.16, q.y0 - 0.08, q.y0 + 0.02);
      // outside the wall: a door lintel and a parked sliding door on sheds, shutters on houses
      const outer = at - inward * T / 2;
      const out = (mat, a, b, v0, v1, depth, how) => { const p = Math.min(outer, outer - inward * depth), r = Math.max(outer, outer - inward * depth); alongX ? block(mat, a, b, y + v0, y + v1, p, r, false, 'wall', how) : block(mat, p, r, y + v0, y + v1, a, b, false, 'wall', how); };
      const clear = (a, b) => a > from + 0.05 && b < to - 0.05 && !openings.some(o => o !== q && a < o.b + (o.y0 === 0 && wall !== 'metal' ? 0.9 : 0.12) && b > o.a - (o.y0 === 0 && wall !== 'metal' ? 0.9 : 0.12));
      if (wall === 'metal') {
        if (q.y0 === 0) {
          const wd = q.b - q.a;
          out('rust', q.a - 0.2, q.b + 0.2, q.y1 + 0.1, q.y1 + 0.34, 0.16);
          if (!hasModel('shutter') && clear(q.b + 0.12, q.b + 0.12 + wd)) {
            out('rust', q.b + 0.12, q.b + 0.12 + wd, 0.05, q.y1 + 0.08, 0.1);
            for (const v of [0.35, 1.2, 2.05]) out('metal', q.b + 0.14, q.b + 0.1 + wd, v, v + 0.07, 0.125, shade);
            out('metal', q.a - 0.2, q.b + 0.2 + wd, q.y1 + 0.1, q.y1 + 0.18, 0.18, shade);
          }
        }
      } else if (q.y0 > 0) {
        for (const [a, b] of [[q.a - 0.62, q.a - 0.11], [q.b + 0.11, q.b + 0.62]]) {
          if (!clear(a, b)) continue;
          out('wood', a, b, q.y0, q.y1 + 0.05, 0.06, shutter);
          for (const v of [0.18, 0.8]) out('wood', a + 0.03, b - 0.03, q.y0 + v, q.y0 + v + 0.09, 0.085, shutter);
        }
      }
      if (q.y0 > 0) { // glass just behind the bars: mirrors the sky from outside, invisible from within
        const pane = new THREE.PlaneGeometry(q.b - q.a, q.y1 - q.y0), v = y + (q.y0 + q.y1) / 2, m2 = (q.a + q.b) / 2, z = at + inward * 0.035;
        pane.rotateY(alongX ? (inward < 0 ? 0 : Math.PI) : -inward * Math.PI / 2).translate(alongX ? m2 : z, v, alongX ? z : m2);
        put3('glass', pane);
        // a deep sill and a head moulding on the weather face
        out(wall === 'metal' ? 'rust' : 'plaster', q.a - 0.16, q.b + 0.16, q.y0 - 0.15, q.y0 - 0.07, 0.15, wall === 'metal' ? undefined : stoneTrim);
        if (wall !== 'metal') out('plaster', q.a - 0.14, q.b + 0.14, q.y1 + 0.1, q.y1 + 0.22, 0.09, stoneTrim);
      } else if (wall !== 'metal') {
        // double doors swung right back against the wall, under a stone lintel, with a worn step
        const half = Math.min((q.b - q.a) / 2, 0.75), leaf = { base, tint: [[0.62, 0.8, 0.72], [0.86, 0.56, 0.44], [0.58, 0.68, 0.86], [0.95, 0.86, 0.66]][BUILDINGS.length % 4], inside };
        out('plaster', q.a - 0.16, q.b + 0.16, q.y1 + 0.1, q.y1 + 0.28, 0.1, stoneTrim);
        if (level === 0) out('concrete', q.a - 0.1, q.b + 0.1, -0.1, 0.03, 0.34);
        for (const [a, b] of [[q.a - 0.1 - half, q.a - 0.1], [q.b + 0.1, q.b + 0.1 + half]]) {
          if (a < from || b > to || openings.some(o => o !== q && a < o.b + (o.y0 > 0 ? 0.1 : 0) && b > o.a - (o.y0 > 0 ? 0.1 : 0))) continue;
          out('wood', a, b, 0.04, 2.33, 0.11, leaf);
          for (const [v0, v1] of [[0.22, 0.98], [1.16, 2.14]]) out('wood', a + 0.1, b - 0.1, v0, v1, 0.135, shade);
          out('rust', a + 0.05, a + 0.2, 1.04, 1.1, 0.16);
        }
      }
      if (q.y0 > 0) { // glazing bars set into the reveal give the opening depth
        const mid = (q.a + q.b) / 2, v = (q.y0 + q.y1) / 2;
        const bar = (a, b, v0, v1) => alongX ? block('wood', a, b, y + v0, y + v1, at - 0.025, at + 0.025, false, 'wall', shade) : block('wood', at - 0.025, at + 0.025, y + v0, y + v1, a, b, false, 'wall', shade);
        bar(mid - 0.022, mid + 0.022, q.y0, q.y1); bar(q.a, q.b, v - 0.022, v + 0.022);
      }
      u = q.b;
    }
    put(u, to, 0, H);
    if (wall === 'metal') { // standing ribs of the corrugated cladding
      const rib = at - inward * T / 2, p = Math.min(rib, rib - inward * 0.05), r = Math.max(rib, rib - inward * 0.05);
      for (let a = from + 0.2; a < to - 0.1; a += 0.46) {
        const hole = openings.find(q => a + 0.09 > q.a - 0.1 && a < q.b + 0.1);
        for (const [v0, v1] of hole ? [[0.22, hole.y0 - 0.1], [hole.y1 + 0.36, H]] : [[0.22, H]]) {
          if (alongX) block(wall, a, a + 0.09, y + v0, y + v1, p, r, false); else block(wall, p, r, y + v0, y + v1, a, a + 0.09, false);
        }
      }
    }
    strip(u, to, 0.015, 0.16); strip(from, to, H - 0.32, H - 0.2);
  };
  const door = (c, wd = 1.5) => ({ a: c - wd / 2, b: c + wd / 2, y0: 0, y1: 2.35 });
  const win = c => ({ a: c - 0.65, b: c + 0.65, y0: 1.05, y1: 2.15 });
  const hw = w / 2, hd = d / 2, two = storeys > 1;
  const solid = []; // ground floor openings of the front [0] and back [1] walls
  for (let lv = 0; lv < storeys; lv++) {
    const ground = lv === 0;
    const front = ground ? [door(open ? 0 : -w * 0.12, open ? Math.min(4, w * 0.45) : 1.5)] : [];
    if (w > 6.5) front.push(win(w * 0.3)); if (!ground || w > 9) front.push(win(-w * 0.32));
    const back = two ? [win(hw - 1.6)] : ground && d > 6 ? [door(w * 0.2)] : [win(0)];
    if (ground) solid.push(front, back);
    side(true, hd - T / 2, -hw, hw, lv, front);
    side(true, -hd + T / 2, -hw, hw, lv, back);
    side(false, -hw + T / 2, -hd + T, hd - T, lv, [win(d * 0.12)]);
    side(false, hw - T / 2, -hd + T, hd - T, lv, ground && (open || w > 10) ? [door(0, open ? 3 : 1.5)] : [win(0)]);
  }
  // concrete plinth around the foot of the walls
  for (const [a, b, c, e] of [[-hw - 0.06, hw + 0.06, -hd - 0.06, -hd + 0.01], [-hw - 0.06, -hw + 0.01, -hd, hd], [hw - 0.01, hw + 0.06, -hd, hd]]) block('concrete', a, b, -0.5, 0.22, c, e, false);
  const footing = { base, tint: [0.9, 0.86, 0.8], inside }, course = { base, tint: [0.86, 0.83, 0.76], inside };
  // a proud, darker foundation course on all four sides, broken at the doors
  for (const [i, k] of [[0, 1], [1, -1]]) {
    let u = -hw - 0.09;
    for (const q of [...solid[i].filter(o => o.y0 === 0).sort((p, r) => p.a - r.a), { a: hw + 0.09, b: hw + 0.09 }]) {
      block('concrete', u, q.a - 0.1, -0.5, 0.36, Math.min(k * hd, k * (hd + 0.09)), Math.max(k * hd, k * (hd + 0.09)), false, 'wall', footing);
      u = q.b + 0.1;
    }
  }
  for (const k of [1, -1]) if (!(k > 0 && (open || w > 10))) block('concrete', Math.min(k * hw, k * (hw + 0.09)), Math.max(k * hw, k * (hw + 0.09)), -0.5, 0.36, -hd - 0.09, hd + 0.09, false, 'wall', footing);
  if (wall !== 'metal') for (let lv = 1; lv <= storeys; lv++) {
    const v0 = lv * H - (lv === storeys ? 0.16 : 0.09), v1 = lv * H + (lv === storeys ? 0 : 0.09);
    for (const k of [1, -1]) {
      block('plaster', -hw - 0.07, hw + 0.07, v0, v1, Math.min(k * hd, k * (hd + 0.07)), Math.max(k * hd, k * (hd + 0.07)), false, 'wall', course);
      block('plaster', Math.min(k * hw, k * (hw + 0.07)), Math.max(k * hw, k * (hw + 0.07)), v0, v1, -hd, hd, false, 'wall', course);
    }
  }
  const floorMat = wall === 'metal' ? 'concrete' : 'wood';
  block(floorMat, -hw + T, hw - T, -0.3, 0.015, -hd + T, hd - T, false);
  if (two) {
    const n = 12, run = 0.32, x0 = -hw + 1.35, x1 = x0 + n * run, zb = -hd + T, zs = zb + 1.55;
    for (let i = 0; i < n; i++) {
      const a = x0 + i * run, h = (i + 1) * H / n;
      addBox(wx(a + run / 2, (zb + zs) / 2), wz(a + run / 2, (zb + zs) / 2), base, base + h, run / 2, (zs - zb) / 2, yaw, 'stair');
      block('wood', a - 0.05, a + run, h - 0.06, h, zb, zs + 0.03, false);
      block('wood', a, a + 0.04, h - H / n, h - 0.06, zb, zs - 0.02, false, 'wall', shade);
      block('wood', a + 0.04, a + run, 0, h - 0.06, zb, zs - 0.14, false, 'wall', shade);
    }
    const slope = Math.atan2(H, n * run);
    put3('wood', uvBox(Math.hypot(n * run, H), 0.28, 0.08, 2).rotateZ(slope).translate((x0 + x1) / 2, H / 2 - 0.03, zs - 0.04));
    block('wood', -hw + T, hw - T, H - 0.2, H, zs + 0.05, hd - T, true, 'floor');
    block('wood', -hw + T, x0, H - 0.2, H, zb, zs + 0.05, true, 'floor');
    block('wood', x1, hw - T, H - 0.2, H, zb, zs + 0.05, true, 'floor');
    // boarded ceiling under the upper floor, with exposed joists; the stairwell stays open
    for (const [a, b, c, e] of [[-hw + T, hw - T, zs + 0.05, hd - T], [-hw + T, x0, zb, zs + 0.05], [x1, hw - T, zb, zs + 0.05]]) block('plaster', a, b, H - 0.225, H - 0.2, c, e, false, 'wall', ceil);
    for (let x = -hw + 1.2; x < hw - 0.6; x += 1.5) block('wood', x, x + 0.13, H - 0.34, H - 0.225, x > x0 - 0.15 && x < x1 ? zs + 0.05 : zb, hd - T, false);
  }
  const top = storeys * H;
  if (gable) {
    // stepped colliders under a sloped visual roof
    const rh = Math.min(1.75, d * 0.2), layers = Math.ceil(rh / 0.35);
    addBox(cx, cz, base + top, base + top + 0.15, hw + 0.25, hd + 0.25, yaw, 'roof');
    for (let i = 1; i < layers; i++) addBox(cx, cz, base + top, base + top + 0.15 + i * rh / layers, hw + 0.25, (hd + 0.25) * (1 - i / layers), yaw, 'roof');
    const rv = Math.min(2.7, d * 0.32);
    const E = 0.65, sl = Math.hypot(hd + E, rv), ang = Math.atan2(rv, hd + E), rep = mats[roof].userData.repeat || 2;
    for (const k of [1, -1]) {
      put3(roof, uvBox(w + 0.9, 0.12, sl, rep).rotateX(k * ang).translate(0, top + rv / 2 + 0.1, k * (hd + E) / 2), info);
      // fascia along the eaves, barge boards up the gables
      put3('wood', uvBox(w + 0.96, 0.22, 0.07, 2).translate(0, top + 0.05, k * (hd + E + 0.02)));
      for (const e of [1, -1]) put3('wood', uvBox(0.08, 0.2, sl + 0.05, 2).rotateX(k * ang).translate(e * (hw + 0.46), top + rv / 2 + 0.07, k * (hd + E) / 2));
    }
    put3(roof, uvBox(w + 1, 0.12, 0.42, rep).translate(0, top + rv + 0.15, 0), shade);
    // feet follow the visible pitch; bullets still meet the stepped boxes above
    const eaveY = base + top + 0.1 + 0.06 / Math.cos(ang), ridgeY = base + top + rv + 0.21;
    addBox(cx, cz, base + top, ridgeY, hw + 0.45, hd + E, yaw, 'roof', {
      walkOnly: true,
      top: (x, z) => {
        const az = Math.min(hd + E, Math.abs((x - cx) * sin + (z - cz) * cos));
        return az < 0.21 ? ridgeY : eaveY + rv * (1 - az / (hd + E));
      },
    });
    const tri = new THREE.Shape([new THREE.Vector2(-hd, 0), new THREE.Vector2(hd, 0), new THREE.Vector2(0, rv)]);
    for (const s of [1, -1]) {
      const gableGeo = new THREE.ExtrudeGeometry(tri, { depth: T, bevelEnabled: false });
      const gu = gableGeo.attributes.uv, gr = mats[wall].userData.repeat || 2;
      for (let i = 0; i < gu.count; i++) gu.setXY(i, gu.getX(i) / gr, gu.getY(i) / gr);
      const g = gableGeo.rotateY(Math.PI / 2).translate(s > 0 ? hw - T : -hw, top, 0).rotateY(yaw).translate(cx, base, cz);
      visual(region, wall, g, info);
    }
    put3('wood', uvBox(w - 0.1, 0.1, d - 0.1, 2).translate(0, top + 0.04, 0));
    put3('plaster', uvBox(w - 2 * T, 0.02, d - 2 * T, 3).translate(0, top - 0.015, 0), ceil);
    for (let x = -hw + 1.3; x < hw - 0.6; x += 1.6) put3('wood', uvBox(0.14, 0.13, d - 2 * T, 2).translate(x, top - 0.085, 0), info);
    // chimney, gutters and downpipes
    const chx = hw * (BUILDINGS.length % 2 ? 0.55 : -0.55), chz = -hd * 0.34;
    put3('brick', uvBox(0.55, rv + 0.55, 0.55, 2.2).translate(chx, top + (rv + 0.55) / 2, chz));
    put3('concrete', uvBox(0.7, 0.1, 0.7, 2).translate(chx, top + rv + 0.6, chz));
    addBox(wx(chx, chz), wz(chx, chz), base + top + 0.15, base + top + rv + 0.65, 0.35, 0.35, yaw, 'roof');
    for (const k of [1, -1]) {
      put3('metal', uvBox(w + 0.9, 0.09, 0.13, 2).translate(0, top - 0.03, k * (hd + E + 0.09)), shade);
      for (const e of [1, -1]) {
        put3('metal', new THREE.CylinderGeometry(0.05, 0.05, top - 0.05, 8).translate(e * (hw - 0.14), (top - 0.05) / 2, k * (hd + 0.08)), shade);
        put3('metal', uvBox(0.09, 0.09, E + 0.1, 2).translate(e * (hw - 0.14), top - 0.07, k * (hd + E / 2 + 0.06)), shade);
      }
    }
  } else {
    block('concrete', -hw - 0.2, hw + 0.2, top, top + 0.22, -hd - 0.2, hd + 0.2, true, 'roof');
    for (const [a, b, c, e] of [[-hw - 0.2, hw + 0.2, -hd - 0.2, -hd], [-hw - 0.2, hw + 0.2, hd, hd + 0.2], [-hw - 0.2, -hw, -hd, hd], [hw, hw + 0.2, -hd, hd]]) block(roof, a, b, top + 0.22, top + 0.4, c, e, true, 'roof');
    // corner posts, roof vents and plant, ceiling girders
    for (const x of [-hw - 0.09, hw - 0.05]) for (const z of [-hd - 0.09, hd - 0.05]) block('rust', x, x + 0.14, 0, top + 0.02, z, z + 0.14, false);
    for (let i = 0; i < Math.max(1, w / 5 | 0); i++) {
      const x = -hw + 1.4 + i * 4.2;
      block('metal', x, x + 1.3, top + 0.22, top + 0.82, -0.6, 0.5, true, 'roof');
      block('rust', x + 0.1, x + 1.2, top + 0.82, top + 0.9, -0.5, 0.4, true, 'roof');
      addCylinder(wx(x + 2.2, hd * 0.45), wz(x + 2.2, hd * 0.45), 0.24, base + top + 0.22, base + top + 1.05, 'roof');
      put3('metal', new THREE.CylinderGeometry(0.22, 0.22, 0.7, 10).translate(x + 2.2, top + 0.55, hd * 0.45), plain);
      put3('rust', new THREE.ConeGeometry(0.34, 0.2, 10).translate(x + 2.2, top + 1, hd * 0.45), plain);
    }
    if (!two) for (let x = -hw + 2.2; x < hw - 1; x += 3.2) {
      block('rust', x, x + 0.16, top - 0.24, top - 0.02, -hd + T, hd - T, false);
      block('rust', x, x + 0.16, top - 0.34, top - 0.24, -hd + T, -hd + T + 0.5, false);
      block('rust', x, x + 0.16, top - 0.34, top - 0.24, hd - T - 0.5, hd - T, false);
    }
  }
  // sparse furniture along the walls, clear of doors and stairs: it gives cover and something to search round
  const n = BUILDINGS.length, big = w > 12 || open;
  const dye = (r, g, b) => ({ base, tint: [r, g, b], inside });
  /** rounded soft shape given by its centre and size, in building-local coordinates */
  const soft = (x, y, z, sx, sy, sz, how) => visual(region, 'plaster', new RoundedBoxGeometry(sx, sy, sz, 2, Math.min(sx, sy, sz) * 0.45).rotateY(yaw).translate(wx(x, z), base + y, wz(x, z)), how);
  /** a scenery model placed in building-local coordinates */
  const place = (kind, x, z, y, turn = 0) => instance(kind, wx(x, z), base + y, wz(x, z), yaw + turn);
  const table = (x, z, y) => {
    for (let i = 0; i < 4; i++) block('wood', x - 0.65, x + 0.65, y + 0.74, y + 0.8, z - 0.4 + i * 0.202, z - 0.4 + i * 0.202 + 0.194, false, 'wall', i % 2 ? plain : dye(1.12, 1.08, 1.0));
    addBox(wx(x, z), wz(x, z), base + y + 0.72, base + y + 0.8, 0.65, 0.4, yaw, 'furniture');
    for (const i of [-0.56, 0.49]) for (const k of [-0.33, 0.26]) block('wood', x + i, x + i + 0.07, y, y + 0.74, z + k, z + k + 0.07, false, 'wall', shade);
    for (const k of [-0.32, 0.29]) block('wood', x - 0.53, x + 0.53, y + 0.64, y + 0.74, z + k, z + k + 0.03, false);
    block('wood', x - 0.54, x + 0.54, y + 0.18, y + 0.23, z - 0.02, z + 0.03, false, 'wall', shade);
    // a chair (or stool) pushed half under it, a tin and a box left on top
    if (hasModel('chair')) place('chair', x - 0.3, z - 0.55, y, 0.25);
    else {
      block('wood', x - 0.5, x - 0.14, y + 0.42, y + 0.47, z - 0.62, z - 0.28, false);
      for (const i of [-0.48, -0.2]) for (const k of [-0.6, -0.34]) block('wood', x + i, x + i + 0.04, y, y + 0.42, z + k, z + k + 0.04, false, 'wall', shade);
    }
    visual(region, 'metal', new THREE.CylinderGeometry(0.055, 0.055, 0.14, 10).rotateY(yaw).translate(wx(x + 0.34, z - 0.1), base + y + 0.87, wz(x + 0.34, z - 0.1)), plain);
    block('rust', x - 0.34, x - 0.08, y + 0.8, y + 0.9, z + 0.04, z + 0.22, false);
  };
  const shelf = (x, z, y) => { // against a side wall, long side along z
    addBox(wx(x, z), wz(x, z), base + y, base + y + 1.9, 0.26, 0.72, yaw, 'furniture');
    if (hasModel('steelshelf')) {
      place('steelshelf', x - 0.02, z, y);
      // supplies on the four lower boards
      for (let lv = 0; lv < 4; lv++) for (let i = 0; i < 4; i++) {
        const pick = (i * 7 + lv * 5 + n * 3) % 7, floor = y + 0.118 + lv * 0.459, a = z - 0.48 + i * 0.32;
        if (pick === 0 && hasModel('jerrycan') && lv < 3) place('jerrycan', x - 0.02, a, floor, Math.PI / 2);
        else if (pick === 1 && hasModel('ammobox')) place('ammobox', x - 0.02, a, floor, Math.PI / 2 + 0.2);
        else if (pick === 2) block('wood', x - 0.17, x + 0.13, floor, floor + 0.2, a - 0.13, a + 0.12, false);
        else if (pick === 3) block('plaster', x - 0.15, x + 0.11, floor, floor + 0.26, a - 0.1, a + 0.1, false, 'wall', dye(0.7, 0.58, 0.4));
      }
      return;
    }
    for (const h of [0.1, 0.65, 1.2, 1.75]) block('wood', x - 0.22, x + 0.22, y + h, y + h + 0.045, z - 0.7, z + 0.7, false);
    for (const k of [-0.72, 0.68]) for (const e of [-0.22, 0.18]) block('metal', x + e, x + e + 0.04, y, y + 1.86, z + k, z + k + 0.04, false, 'wall', shade);
    block('wood', x + 0.19, x + 0.21, y + 0.1, y + 1.78, z - 0.68, z + 0.68, false, 'wall', shade);
    for (let lv = 0; lv < 3; lv++) {
      const floor = y + 0.145 + lv * 0.55;
      for (let i = 0; i < 4; i++) {
        const pick = (i * 7 + lv * 5 + n * 3) % 6, a = z - 0.62 + i * 0.32;
        if (pick < 2) { block(pick ? 'plaster' : 'wood', x - 0.16, x + 0.13, floor, floor + 0.2 + pick * 0.08, a, a + 0.25, false, 'wall', pick ? dye(0.75, 0.62, 0.42) : plain); block('rust', x - 0.165, x - 0.155, floor + 0.07, floor + 0.13, a + 0.05, a + 0.2, false); }
        else if (pick < 5) for (let j = 0; j < pick - 2; j++) visual(region, pick === 3 ? 'rust' : 'metal', new THREE.CylinderGeometry(0.06, 0.06, 0.17, 9).rotateY(yaw).translate(wx(x - 0.02, a + 0.06 + j * 0.13), base + floor + 0.085, wz(x - 0.02, a + 0.06 + j * 0.13)), plain);
      }
    }
  };
  const bed = (x, z, y) => {
    addBox(wx(x, z), wz(x, z), base + y, base + y + 0.56, 0.45, 1.0, yaw, 'furniture');
    if (hasModel('bedframe')) { // iron frame with a mattress, blanket and pillow laid on it
      place('bedframe', x, z, y);
      soft(x, y + 0.53, z + 0.02, 0.84, 0.15, 1.84, dye(0.6, 0.58, 0.5));
      soft(x + 0.01, y + 0.59, z + 0.3, 0.88, 0.09, 1.16, [dye(0.34, 0.4, 0.3), dye(0.42, 0.24, 0.2), dye(0.26, 0.32, 0.44)][n % 3]);
      soft(x, y + 0.64, z - 0.66, 0.56, 0.12, 0.34, dye(0.92, 0.9, 0.82));
      return;
    }
    for (const i of [-0.47, 0.41]) for (const k of [-0.97, 0.91]) block('wood', x + i, x + i + 0.06, y, y + (k < 0 ? 0.68 : 0.36), z + k, z + k + 0.06, false, 'wall', shade);
    for (const i of [-0.47, 0.43]) block('wood', x + i, x + i + 0.04, y + 0.14, y + 0.25, z - 0.92, z + 0.92, false);
    block('wood', x - 0.43, x + 0.43, y + 0.16, y + 0.2, z - 0.92, z + 0.92, false, 'wall', shade);
    for (const v of [0.36, 0.55]) block('wood', x - 0.41, x + 0.41, y + v, y + v + 0.11, z - 0.96, z - 0.93, false);
    soft(x, y + 0.27, z, 0.88, 0.16, 1.82, dye(0.66, 0.64, 0.56));
    soft(x + 0.01, y + 0.33, z + 0.28, 0.93, 0.09, 1.22, [dye(0.34, 0.4, 0.3), dye(0.42, 0.24, 0.2), dye(0.26, 0.32, 0.44)][n % 3]);
    soft(x, y + 0.38, z - 0.67, 0.56, 0.12, 0.34, dye(0.92, 0.9, 0.82));
  };
  /** sofa against the right-hand wall with a low table before it */
  const lounge = (z, y) => {
    if (!hasModel('sofa')) return;
    place('sofa', IXw - 0.36, z, y, -Math.PI / 2);
    addBox(wx(IXw - 0.36, z), wz(IXw - 0.36, z), base + y, base + y + 0.8, 0.33, 0.8, yaw, 'furniture');
    if (hasModel('lowtable')) { place('lowtable', IXw - 1.35, z, y, Math.PI / 2); addBox(wx(IXw - 1.35, z), wz(IXw - 1.35, z), base + y, base + y + 0.45, 0.33, 0.68, yaw, 'furniture'); }
  };
  const pallet = (x, z, y, count) => {
    for (let k = 0; k < count; k++) {
      const h = y + k * 0.16;
      for (let i = 0; i < 5; i++) block('wood', x - 0.6 + i * 0.26, x - 0.6 + i * 0.26 + 0.17, h + 0.1, h + 0.14, z - 0.5, z + 0.5, false);
      for (const e of [-0.46, 0, 0.46]) block('wood', x - 0.6, x + 0.6, h, h + 0.1, z + e - 0.05, z + e + 0.05, false, 'wall', shade);
    }
    addBox(wx(x, z), wz(x, z), base + y, base + y + count * 0.16, 0.6, 0.5, yaw, 'furniture');
  };
  const crate = (x, z, y, s) => PROP.crate(wx(x, z), base + y, wz(x, z), yaw + (x > 0 ? 0.12 : -0.1), s);
  const barrel = (x, z, y) => PROP.barrel(wx(x, z), base + y, wz(x, z));
  const IX = hw - T, IZ = hd - T, IXw = IX;
  shelf(IX - 0.24, -IZ + 0.75, 0);
  crate(-IX + 0.55, IZ - 0.55, 0, 0.95); if (w > 7) crate(-IX + 1.6, IZ - 0.45, 0, 0.7);
  if (d > 5.5) table(IX - 1.0, IZ - 0.75, 0);
  if (!two) { barrel(-IX + 0.45, -IZ + 0.45, 0); if (w > 7) bed(-IX + 0.55, -0.35, 0); }
  if (big) { pallet(-w * 0.18, -d * 0.12, 0, 4); crate(-w * 0.18, -d * 0.12, 0.64, 0.8); pallet(w * 0.16, -d * 0.2, 0, 2); crate(w * 0.24, d * 0.08, 0, 1.15); barrel(w * 0.24 + 0.95, d * 0.08, 0); }
  else if (w > 8.5 && !two) pallet(w * 0.05, -IZ + 0.6, 0, 3);
  if (two) {
    bed(-IX + 0.55, IZ - 1.05, H); shelf(IX - 0.24, IZ - 1.0, H); crate(IX - 0.6, -IZ + 0.6, H, 0.9);
    table(0.1, IZ - 0.55, H); if (w > 9) pallet(-1.6, 0.35, H, 2);
    if (hasModel('sofa')) lounge(0.15, H); else if (w > 9) barrel(IX - 0.45, 0.2, H);
  }
  // a sitting corner downstairs where the right-hand wall has no door
  if (!open && w >= 8 && w <= 10 && d >= 7) lounge(0.1, 0);
  // yard clutter along the blind left-hand wall, which has no doors
  if (hasModel('drum')) {
    const out = -hw - 0.42, turn = (BUILDINGS.length % 5) * 0.4;
    if (BUILDINGS.length % 2 === 0) { PROP.barrel(wx(out, -hd + 0.8), base, wz(out, -hd + 0.8)); if (hasModel('jerrycan')) { place('jerrycan', out, -hd + 1.55, 0, Math.PI / 2 + 0.2); place('jerrycan', out - 0.05, -hd + 1.82, 0, Math.PI / 2 - 0.3); } }
    else if (hasModel('cement')) for (let i = 0; i < 6; i++) place('cement', out - 0.02, -hd + 0.75 + (i % 3) * 0.5 + (i > 2 ? 0.12 : 0), i > 2 ? 0.21 : 0, Math.PI / 2 + (i % 3 - 1) * 0.12);
    if (hasModel('tyre')) { place('tyre', out + 0.08, hd - 0.7, 0, Math.PI / 2 + 0.1); place('tyre', out - 0.14, hd - 1.15, 0, Math.PI / 2 + turn); }
    if (BUILDINGS.length % 3 === 0 && hasModel('longcrate')) {
      place('longcrate', out - 0.08, 0.1, 0, Math.PI / 2);
      addBox(wx(out - 0.08, 0.1), wz(out - 0.08, 0.1), base - 0.3, base + 0.46, 0.27, 0.62, yaw, 'crate');
      if (hasModel('ammobox')) place('ammobox', out - 0.08, 0.35, 0.46, 1.2);
    }
  }
  // closed roller doors, framed in steel, wherever the front or back wall of a shed has a wide enough blind stretch
  if (wall === 'metal' && hasModel('shutter')) {
    let hung = 0;
    for (const [face, turn] of [[1, 0], [-1, Math.PI]]) {
      const taken = solid[face > 0 ? 0 : 1].map(o => [o.a - 0.2, o.b + 0.2]);
      for (let x = hw - 1.6; x >= -hw + 1.6 && hung < 3; x -= 0.2) {
        if (taken.some(([p, q]) => x + 1.38 > p && x - 1.38 < q)) continue;
        taken.push([x - 1.38, x + 1.38]); hung++;
        const at = face * (hd + 0.05), z0 = Math.min(at, at + face * 0.14), z1 = Math.max(at, at + face * 0.14);
        place('shutter', x, at, 0, turn);
        for (const k of [-1.3, 1.22]) block('rust', x + k, x + k + 0.08, 0, 2.5, z0, z1, false);
        block('rust', x - 1.3, x + 1.3, 2.4, 2.52, z0, z1, false);
      }
    }
  }

  // loot: ground floor in front of the stairs, upper floor anywhere off the stairwell
  const spots = [[-hw * 0.5, hd * 0.25], [hw * 0.55, -hd * 0.35], [hw * 0.45, hd * 0.45], [0, 0]];
  const count = Math.min(spots.length, 2 + Math.floor(w * d / 40));
  for (let i = 0; i < count; i++) {
    const [lx, lz] = spots[i];
    LOOT_SPOTS.push({ x: wx(lx, two ? Math.max(lz, -hd + 2.5) : lz), y: base, z: wz(lx, two ? Math.max(lz, -hd + 2.5) : lz), tier: o.tier || 1, upper: false });
  }
  if (two) for (const lx of [-hw * 0.4, hw * 0.5]) LOOT_SPOTS.push({ x: wx(lx, hd * 0.3), y: base + H, z: wz(lx, hd * 0.3), tier: (o.tier || 1) + 1, upper: true, b: BUILDINGS.length });
  // waypoints bots follow up and down the stairs (the fine nav grid only covers the ground floor)
  let stair = null;
  if (two) {
    const zc = -hd + T + 0.775, zf = -hd + T + 1.55 + 0.65, x0 = -hw + 1.35, x1 = x0 + 12 * 0.32;
    const pt = (lx, lz) => ({ x: wx(lx, lz), z: wz(lx, lz) });
    stair = { a0: pt(x0 - 0.5, zf), a1: pt(x0 - 0.45, zc), top: pt(x1 + 0.5, zc), landing: pt(x1 + 0.5, zf) };
  }
  BUILDINGS.push({ x: cx, z: cz, w, d, yaw, storeys, base, wx, wz, stair });
}

// ---- props with colliders ----
const PROP = {
  crate: (x, y, z, yaw, s = 1) => { instance('crate', x, y, z, yaw, s); addBox(x, z, y - 0.2, y + s, s / 2, s / 2, yaw, 'crate'); },
  barrel: (x, y, z) => { instance(hasModel('drum') ? 'drum' : 'barrel', x, y, z, (x * 7 + z * 3) % 6.28); addCylinder(x, z, 0.37, y - 0.2, y + 1.1, 'metal'); COLLIDERS[COLLIDERS.length - 1].stain = false; },
  sandbag: (x, y, z, yaw) => { instance('sandbag', x, y, z, yaw); addBox(x, z, y - 0.3, y + 1.05, 1.3, 0.3, yaw, 'sandbag'); },
  fence: (x, y, z, yaw) => { instance('fence', x, y, z, yaw); addBox(x, z, y - 0.6, y + 1.05, 1.5, 0.08, yaw, 'fence'); },
  wreck: (x, y, z, yaw) => { instance(hasModel('covercar') && hash2(Math.round(x), Math.round(z)) < 0.55 ? 'covercar' : 'wreck', x, y - 0.05, z, yaw); addBox(x, z, y - 0.3, y + 0.95, 2.25, 1.0, yaw, 'metal', { stain: false }); addBox(x, z, y + 0.95, y + 1.45, 1.15, 0.9, yaw, 'metal', { stain: false }); },
  container: (x, y, z, yaw, color) => { instance('container', x, y, z, yaw, 1, 1, 1, color); addBox(x, z, y - 0.3, y + 2.6, 3, 1.2, yaw, 'metal', { lift: 0.062 }); },
  rock: (x, y, z, s, yaw) => {
    if (hasModel('boulder') && hasModel('moss')) {
      const h = hash2(Math.round(x * 2), Math.round(z * 2));
      scatter3d.add(h < 0.28 ? 'boulder0' : 'moss' + ((h - 0.28) / 0.72 * 6 | 0), M.compose(P.set(x, y - s * 0.16, z), Q.setFromAxisAngle(UP, yaw), S.set(s, s, s)));
    } else instance((x + z) & 1 ? 'rock' : 'rock2', x, y - s * 0.18, z, yaw, s, s * 0.85, s);
    addCylinder(x, z, s * 0.82, y - 1, y + s * 0.9, 'rock'); },
  tree: (kind, x, y, z, yaw, s) => { forest.add(kind, x, y - 0.12, z, yaw, s); addCylinder(x, z, Math.max(0.2, TREES[kind].trunk * s), y - 1, y + TREES[kind].height * s, 'trunk'); },
  fencemetal: (x, y, z, yaw) => { instance('fencemetal', x, y, z, yaw); addBox(x, z, y - 0.6, y + 2.4, 1.5, 0.08, yaw, 'metal', { stain: false }); },
  milcrate: (x, y, z, yaw) => { instance('milcrate', x, y, z, yaw); addBox(x, z, y - 0.3, y + 0.32, 0.9, 0.5, yaw, 'crate'); },
  barrier: (x, y, z, yaw) => { instance('barrier', x, y - 0.04, z, yaw); addBox(x, z, y - 0.4, y + 1.05, 0.78, 0.23, yaw, 'concrete', { stain: false }); },
};

function localTools(l) {
  return {
    at: (dx, dz) => [l.x + dx, heightAt(l.x + dx, l.z + dz), l.z + dz],
    fenceLine(x0, z0, x1, z1, gapEvery = 5, kind = 'fence') {
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.floor(len / 3), yaw = Math.atan2(-(z1 - z0), x1 - x0);
      for (let i = 0; i < n; i++) {
        if (i % gapEvery === gapEvery - 1) continue;
        const t = (i + 0.5) * 3 / len, x = l.x + x0 + (x1 - x0) * t, z = l.z + z0 + (z1 - z0) * t;
        PROP[kind](x, heightAt(x, z), z, yaw);
      }
    },
  };
}

function buildLocations(mats) {
  const R = rng(77);
  for (const l of LOCATIONS) {
    const t = localTools(l);
    const B = (dx, dz, w, d, opts = {}) => building(mats, l.id, { x: l.x + dx, z: l.z + dz, w, d, base: l.h, ...opts });
    const prop = (name, dx, dz, ...rest) => PROP[name](...t.at(dx, dz), ...rest);
    const cache = (dx, dz, tier = 1) => { const [x, y, z] = t.at(dx, dz); LOOT_SPOTS.push({ x, y, z, tier, upper: false }); };
    const clutter = (n, rad) => {
      for (let i = 0; i < n; i++) {
        const a = R() * 6.283, r = (0.25 + R() * 0.75) * rad, dx = Math.cos(a) * r, dz = Math.sin(a) * r;
        if (BUILDINGS.some(b => Math.hypot(b.x - l.x - dx, b.z - l.z - dz) < Math.max(b.w, b.d) / 2 + 2.5)) continue;
        const k = R();
        if (i % 9 === 4) prop('milcrate', dx, dz, R() * 3);
        else if (i % 9 === 7) prop('barrier', dx, dz, R() * 3);
        else if (k < 0.45) {
          prop('crate', dx, dz, R() * 3, 1 + R() * 0.3); if (R() < 0.4) prop('crate', dx + 1.5, dz, R(), 0.8);
          if (hasModel('jerrycan')) { const [x, y, z] = t.at(dx - 0.9, dz + 0.5); instance('jerrycan', x, y, z, k * 14); }
          if (hasModel('longcrate') && i % 3 === 0) { const [x, y, z] = t.at(dx + 0.2, dz - 1.35); instance('longcrate', x, y, z, k * 3); addBox(x, z, y - 0.3, y + 0.46, 0.62, 0.27, k * 3, 'crate'); if (hasModel('ammobox')) instance('ammobox', x, y + 0.46, z, k * 9); }
        }
        else if (k < 0.7) { prop('barrel', dx, dz); prop('barrel', dx + 0.8, dz + 0.3); }
        else if (k < 0.85) prop('sandbag', dx, dz, R() * 3);
        else prop('wreck', dx, dz, R() * 6);
        if (R() < 0.25) cache(dx - 1.4, dz + 1.2);
      }
    };
    if (l.id === 'village') {
      B(-30, -20, 9, 7, { storeys: 2, wall: 'plaster' }); B(-6, -28, 8, 6, { wall: 'brick', roof: 'roof2' });
      B(22, -22, 10, 8, { storeys: 2, wall: 'brick' }); B(36, 4, 7, 9, { yaw: -Math.PI / 2, wall: 'plaster2' });
      B(18, 24, 9, 7, { yaw: Math.PI, wall: 'plaster' }); B(-10, 30, 8, 7, { yaw: Math.PI, wall: 'plaster2', roof: 'roof2' });
      B(-36, 16, 10, 7, { storeys: 2, yaw: Math.PI / 2, wall: 'plaster' }); B(-4, 0, 6, 5, { yaw: 0.35, wall: 'wood', roof: 'roof2' });
      t.fenceLine(-52, -40, 50, -40); t.fenceLine(-24, 10, -24, 44); t.fenceLine(28, 12, 52, 26);
      prop('wreck', 8, 8, 0.7); prop('wreck', -18, -6, 2.3); clutter(22, 48);
    } else if (l.id === 'port') {
      B(14, -26, 14, 10, { wall: 'metal', gable: false, roof: 'rust', open: true, tier: 2 }); B(18, 0, 9, 8, { storeys: 2, wall: 'plaster2', roof: 'roof2', yaw: -Math.PI / 2 });
      B(12, 27, 10, 7, { yaw: Math.PI, wall: 'wood' }); B(-10, 30, 7, 6, { yaw: Math.PI, wall: 'brick' });
      const colors = [0x8a4b3a, 0x3f5d6b, 0x6b7048, 0x9a7a3c];
      for (let i = 0; i < 7; i++) prop('container', -16 + (i % 3) * 8, -14 + Math.floor(i / 3) * 6 + (i % 2), i % 3 === 1 ? 0.12 : 0, new THREE.Color(colors[i % 4]));
      // piers reaching into the sea
      for (const pz of [-8, 14]) for (let k = 0; k < 14; k++) {
        const x = l.x - 30 - k * 4, y = l.h - 0.9 - Math.min(k, 3) * 0.1;
        if (heightAt(x, l.z + pz) > y) continue;
        visual(l.id, 'wood', uvBox(4.05, 0.3, 3.4, 2).translate(x, y - 0.15, l.z + pz));
        addBox(x, l.z + pz, y - 7, y, 2.02, 1.7, 0, 'deck');
        for (const s of [-1.5, 1.5]) visual(l.id, 'wood', uvBox(0.25, 6, 0.25, 2).translate(x, y - 3.2, l.z + pz + s));
      }
      clutter(18, 36);
    } else if (l.id === 'farm') {
      B(-22, -16, 11, 8, { storeys: 2, wall: 'plaster' }); B(14, -24, 15, 10, { wall: 'wood', roof: 'roof', open: true, tier: 2 });
      B(26, 10, 8, 7, { yaw: -Math.PI / 2, wall: 'wood', roof: 'roof2' }); B(-28, 20, 7, 6, { yaw: Math.PI / 2, wall: 'brick' });
      t.fenceLine(-46, -36, 44, -36); t.fenceLine(-46, -36, -46, 40); t.fenceLine(-46, 40, 44, 40); t.fenceLine(44, -36, 44, 40); t.fenceLine(-14, 8, 14, 8, 4); t.fenceLine(-14, 8, -14, 40, 4);
      for (let i = 0; i < 14; i++) { const [x, y, z] = t.at(-6 + (i % 5) * 7, 16 + Math.floor(i / 5) * 8 + (i % 2)); visual(l.id, 'hay', new THREE.CylinderGeometry(0.85, 0.85, 1.3, 14).rotateZ(Math.PI / 2).rotateY(i).translate(x, y + 0.8, z)); addCylinder(x, z, 0.8, y - 0.3, y + 1.5, 'hay'); }
      prop('wreck', 0, -6, 1.9); clutter(14, 40);
    } else if (l.id === 'depot') {
      B(-20, -18, 18, 11, { wall: 'metal', gable: false, roof: 'rust', open: true, tier: 2 }); B(16, -20, 14, 10, { wall: 'metal', gable: false, roof: 'rust', open: true, tier: 2 });
      B(-24, 18, 10, 8, { storeys: 2, wall: 'concrete', gable: false, roof: 'concrete', tier: 2 }); B(22, 22, 8, 7, { yaw: Math.PI, wall: 'brick' });
      const colors = [0x8a4b3a, 0x3f5d6b, 0x6b7048, 0x8d8d85];
      for (let i = 0; i < 12; i++) prop('container', -8 + (i % 4) * 9.5, -2 + Math.floor(i / 4) * 7 + (i % 2) * 1.5, i % 5 === 0 ? Math.PI / 2 : 0, new THREE.Color(colors[(i * 7) % 4]));
      t.fenceLine(-42, -34, 42, -34, 6, 'fencemetal'); t.fenceLine(-42, 34, 42, 34, 6, 'fencemetal'); clutter(20, 42);
    } else if (l.id === 'radar') {
      B(-14, 6, 10, 8, { storeys: 2, wall: 'concrete', gable: false, roof: 'concrete', tier: 3 }); B(13, 10, 8, 7, { yaw: Math.PI, wall: 'metal', gable: false, roof: 'metal', tier: 2 });
      const [x, y, z] = t.at(4, -12);
      visual(l.id, 'concrete', uvBox(6, 1.2, 6, 2).translate(x, y + 0.6, z)); addBox(x, z, y - 0.5, y + 1.2, 3, 3, 0, 'concrete');
      for (const [a, b] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) { visual(l.id, 'metal', uvBox(0.3, 9, 0.3, 2).translate(x + a, y + 5.7, z + b)); addBox(x + a, z + b, y + 1.2, y + 10, 0.15, 0.15, 0, 'metal'); }
      visual(l.id, 'metal', uvBox(5, 0.3, 5, 2).translate(x, y + 10.2, z));
      visual(l.id, 'plaster2', new THREE.SphereGeometry(5, 18, 8, 0, Math.PI * 2, 0, Math.PI * 0.32).rotateX(-1.2).translate(x, y + 16, z + 1));
      for (let i = 0; i < 9; i++) { const a = i * 0.698; if (i !== 2 && i !== 6) prop('sandbag', Math.cos(a) * 26, Math.sin(a) * 26, -a - Math.PI / 2); }
      cache(4, -6, 3); clutter(9, 26);
    } else if (l.id === 'quarry') {
      B(-18, 14, 9, 7, { wall: 'metal', gable: false, roof: 'rust', tier: 2 }); B(20, -16, 7, 6, { wall: 'wood', tier: 2 });
      for (let i = 0; i < 16; i++) { const a = R() * 6.28, r = 8 + R() * 30, dx = Math.cos(a) * r, dz = Math.sin(a) * r;
        if (BUILDINGS.some(b => Math.hypot(b.x - l.x - dx, b.z - l.z - dz) < 8)) continue; prop('rock', dx, dz, 1.3 + R() * 1.8, R() * 6); }
      prop('wreck', 4, 6, 0.3); prop('container', -6, -22, 0.4, new THREE.Color(0x9a7a3c)); cache(0, 0, 2); cache(12, 12, 2); cache(-14, -8, 2); clutter(10, 34);
    } else if (l.id === 'school') {
      B(0, -16, 18, 9, { storeys: 2, wall: 'brick', roof: 'roof2', tier: 2 }); B(-22, 8, 8, 10, { yaw: Math.PI / 2, wall: 'plaster' }); B(20, 14, 9, 7, { yaw: Math.PI, wall: 'plaster2' });
      t.fenceLine(-32, 28, 30, 28, 4); t.fenceLine(-32, -28, -32, 28, 6); clutter(10, 30);
    } else {
      B(-8, 4, 8, 7, { wall: 'plaster', roof: 'roof' }); B(12, -8, 7, 6, { yaw: -0.5, wall: 'wood' });
      const [x, y, z] = t.at(6, 12);
      visual(l.id, 'plaster', new THREE.CylinderGeometry(1.7, 2.4, 13, 16).translate(x, y + 6.5, z));
      visual(l.id, 'roof', new THREE.CylinderGeometry(2.1, 2.1, 0.5, 16).translate(x, y + 13.2, z));
      visual(l.id, 'roof', new THREE.ConeGeometry(1.5, 1.8, 12).translate(x, y + 15.2, z));
      addCylinder(x, z, 2.25, y - 1, y + 13.4, 'concrete');
      t.fenceLine(-22, -20, 22, -20, 4); clutter(8, 24);
    }
  }
}

// closed exterior shells: scenery and hard cover, not enterable
const DRESS = [
  ['village', 'house_a', 34, -44], ['village', 'house_b', -44, -38], ['village', 'shed_a', 46, 36],
  ['port', 'shed_b', 30, -36], ['port', 'house_a', 38, 24],
  ['farm', 'shed_a', -40, -28], ['farm', 'house_a', 40, -30],
  ['depot', 'shed_b', 40, 2], ['depot', 'frame', -34, -2],
  ['school', 'house_b', 30, -28], ['school', 'shed_b', -34, -22], ['quarry', 'shed_a', 28, 22], ['cape', 'house_b', -24, -14],
];
function dress() {
  for (const [id, kind, dx, dz] of DRESS) {
    const l = LOCATIONS.find(q => q.id === id), prop = getProp(kind);
    for (const p of prop.parts) p.geometry.computeBoundingBox();
    const box = new THREE.Box3();
    for (const p of prop.parts) box.union(p.geometry.boundingBox);
    const hx = (box.max.x - box.min.x) / 2 * 0.86, hz = (box.max.z - box.min.z) / 2 * 0.86, rad = Math.hypot(hx, hz);
    // nudge outward in a spiral until clear of buildings and roads
    for (let k = 0; k < 60; k++) {
      const a = k * 2.4, r = k * 0.6, x = l.x + dx + Math.cos(a) * r, z = l.z + dz + Math.sin(a) * r;
      if (roadDist(x, z) < Math.min(hx, hz) + 2.5 || heightAt(x, z) < 1.5 || slopeAt(x, z) > 0.3) continue;
      if (BUILDINGS.some(b => Math.hypot(b.x - x, b.z - z) < rad + Math.hypot(b.w, b.d) / 2 + 0.5)) continue;
      if (query2(x, z, rad)) continue;
      const y = Math.min(heightAt(x - hx, z - hz), heightAt(x + hx, z + hz), heightAt(x, z)) - 0.08, yaw = Math.round(Math.atan2(l.x - x, l.z - z) / (Math.PI / 2)) * Math.PI / 2;
      instance(kind, x, y, z, yaw);
      const y1 = y + (box.max.y - box.min.y) * 0.85, roof = roofField(prop.parts, box);
      const cos = Math.cos(yaw), sin = Math.sin(yaw), mx = (box.min.x + box.max.x) / 2, mz = (box.min.z + box.max.z) / 2;
      const sample = (px, pz) => roof.at((px - x) * cos - (pz - z) * sin, (px - x) * sin + (pz - z) * cos);
      const roofFrom = y + roof.eave - 0.5;
      // feet rest on whatever the model has there (roof, porch deck); the wall box still stops bodies under the roof
      const top = (px, pz) => { const h = sample(px, pz); return h === null ? -1e9 : y + h; };
      const solid = (px, pz) => { const h = sample(px, pz); return h === null ? y1 : y + h; };
      const bar = (px, pz) => Math.max(solid(px, pz), solid(px + 0.3, pz), solid(px - 0.3, pz), solid(px, pz + 0.3), solid(px, pz - 0.3));
      addBox(x, z, y - 1, y1, hx, hz, yaw, 'wall', { roofFrom, top, bar });
      // and the overhangs beyond it, feet only
      addBox(x + mx * cos + mz * sin, z - mx * sin + mz * cos, y + roof.eave - 0.4, y + box.max.y, (box.max.x - box.min.x) / 2, (box.max.z - box.min.z) / 2, yaw, 'roof',
        { walkOnly: true, roofFrom, top });
      DRESSING.push({ x, z, r: rad, kind });
      break;
    }
  }
}
/**
 * Top surface of a model on a 4 cm grid, in its own space. `at` gives null where there is no geometry at all; `eave`
 * is a typical height of the roof's lower edge.
 */
const fields = new Map();
function roofField(parts, box) {
  if (fields.has(parts)) return fields.get(parts);
  const CELLM = 0.04, x0 = box.min.x, z0 = box.min.z, nx = Math.ceil((box.max.x - x0) / CELLM), nz = Math.ceil((box.max.z - z0) / CELLM);
  const data = new Float32Array(nx * nz).fill(-1e9), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const { geometry: g } of parts) {
    const pos = g.attributes.position, idx = g.index, count = idx ? idx.count : pos.count;
    for (let t = 0; t < count; t += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(t) : t); b.fromBufferAttribute(pos, idx ? idx.getX(t + 1) : t + 1); c.fromBufferAttribute(pos, idx ? idx.getX(t + 2) : t + 2);
      const den = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
      if (Math.abs(den) < 1e-8) continue;
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x, c.x) - x0) / CELLM)), i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x, c.x) - x0) / CELLM));
      const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z, c.z) - z0) / CELLM)), j1 = Math.min(nz - 1, Math.floor((Math.max(a.z, b.z, c.z) - z0) / CELLM));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * CELLM, z = z0 + (j + 0.5) * CELLM;
        const u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / den, v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / den;
        if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
        const y = u * a.y + v * b.y + (1 - u - v) * c.y;
        if (y > data[j * nx + i]) data[j * nx + i] = y;
      }
    }
  }
  const MIN = 1.8, solid = [...data].filter(h => h > MIN).sort((p, q) => p - q);
  const field = {
    eave: solid.length ? solid[solid.length * 0.08 | 0] : box.max.y,
    at(lx, lz) {
      const i = Math.min(nx - 1, Math.max(0, Math.floor((lx - x0) / CELLM))), j = Math.min(nz - 1, Math.max(0, Math.floor((lz - z0) / CELLM)));
      const h = data[j * nx + i];
      return h > -1e8 ? h : null;
    },
  };
  fields.set(parts, field);
  return field;
}

export const DRESSING = [];
const query2 = (x, z, r) => COLLIDERS.some(c => c.kind !== 'fence' && !c.walkOnly && Math.hypot(c.x - x, c.z - z) < r + (c.box ? Math.max(c.hx, c.hz) : c.r));

function scatter(R) {
  const clear = (x, z, pad) => !LOCATIONS.some(l => Math.hypot(x - l.x, z - l.z) < l.r * pad) && roadDist(x, z) > 5 && !DRESSING.some(d => Math.hypot(d.x - x, d.z - z) < d.r + 3);
  // forests and lone trees
  const blocked = (x, z, r) => query2(x, z, r);
  for (let z = -370; z < 370; z += 7) for (let x = -370; x < 370; x += 7) {
    const px = x + R() * 5, pz = z + R() * 5, dens = fbm(px * 0.012 + 40, pz * 0.012 + 40, 3);
    const p = dens > 0.57 ? 0.75 : 0.018;
    if (R() > p) continue;
    const h = heightAt(px, pz);
    if (h < 2.2 || slopeAt(px, pz) > 0.7 || !clear(px, pz, 1.12)) continue;
    const pine = h > 17 || fbm(px * 0.007, pz * 0.007, 2) > 0.5, k = R();
    const kind = k < 0.16 ? 'firYoung' : pine ? (k < 0.75 ? 'pineMedium' : 'firTall') : (k < 0.75 ? 'firTall' : 'pineMedium');
    PROP.tree(kind, px, h, pz, R() * 6.28, 0.75 + R() * 0.45);
    if (dens > 0.57 && R() < 0.35) { // saplings between the big trunks
      const a = R() * 6.28, qx = px + Math.cos(a) * 3.2, qz = pz + Math.sin(a) * 3.2;
      if (clear(qx, qz, 1.12) && !blocked(qx, qz, 0.6)) PROP.tree('firYoung', qx, heightAt(qx, qz), qz, R() * 6.28, 0.55 + R() * 0.5);
    }
  }
  // ferns and shrubs under and around the trees, a few bushes out in the meadows
  const R2 = rng(515), up = new THREE.Vector3(0, 1, 0), pm = new THREE.Matrix4(), pq = new THREE.Quaternion(), pp = new THREE.Vector3(), ps = new THREE.Vector3();
  const sprig = (kind, x, z, size) => {
    const h = heightAt(x, z);
    if (h < 2 || slopeAt(x, z) > 0.75 || roadDist(x, z) < 4 || BUILDINGS.some(b => Math.hypot(b.x - x, b.z - z) < Math.max(b.w, b.d) / 2 + 2) || DRESSING.some(d => Math.hypot(d.x - x, d.z - z) < d.r + 1)) return;
    const v = 0.85 + R2() * 0.3;
    scatter3d.add(kind, pm.compose(pp.set(x, h - 0.04, z), pq.setFromAxisAngle(up, R2() * 6.28), ps.set(size, size * v, size)), new THREE.Color(v, 0.9 + R2() * 0.2, 0.85 + R2() * 0.2));
  };
  for (const list of Object.values(forest.lists)) for (const t of list) {
    const near = () => { const a = R2() * 6.28, r = 1.1 + R2() * 3.4; return [t.x + Math.cos(a) * r, t.z + Math.sin(a) * r]; };
    for (let i = 0; i < 2; i++) if (R2() < 0.42) sprig('fern' + (R2() * 4 | 0), ...near(), 0.8 + R2() * 0.7);
    if (R2() < 0.2) sprig('shrubB' + (R2() * 4 | 0), ...near(), 0.9 + R2() * 0.8);
    if (R2() < 0.045) sprig('shrubA' + (R2() * 4 | 0), ...near(), 0.75 + R2() * 0.5);
  }
  for (let i = 0; i < 2600; i++) {
    const x = R2() * 700 - 350, z = R2() * 700 - 350;
    if (LOCATIONS.some(l => Math.hypot(x - l.x, z - l.z) < l.r * 0.8)) continue;
    if (R2() < 0.75) sprig('shrubB' + (R2() * 4 | 0), x, z, 0.8 + R2() * 0.9); else sprig('shrubA' + (R2() * 4 | 0), x, z, 0.6 + R2() * 0.45);
  }
  if (hasModel('face1') && hasModel('face2') && hasModel('boulder') && hasModel('moss')) rockFaces();
  // rocks: ridges and clusters
  for (let i = 0; i < 1500; i++) {
    const x = R() * 740 - 370, z = R() * 740 - 370, h = heightAt(x, z), s = slopeAt(x, z);
    if (h < 0.6 || !clear(x, z, 1.05) || (s < 0.25 && R() > 0.22)) continue;
    const size = 0.5 + R() * R() * 2.4;
    PROP.rock(x, h, z, size, R() * 6.28);
    if (R() < 0.35) PROP.rock(x + size * 1.3, heightAt(x + size * 1.3, z + 0.5), z + 0.5, size * 0.6, R() * 6);
  }
  // wrecks and cover along roads, some with a small cache
  for (let i = 0; i < 260; i++) {
    const x = R() * 640 - 320, z = R() * 640 - 320, rd = roadDist(x, z);
    if (rd < 4 || rd > 9 || heightAt(x, z) < 1.5 || slopeAt(x, z) > 0.25 || LOCATIONS.some(l => Math.hypot(x - l.x, z - l.z) < l.r * 1.1)) continue;
    const k = R();
    if (k < 0.3) PROP.wreck(x, heightAt(x, z), z, R() * 6); else if (k < 0.55) PROP.fence(x, heightAt(x, z), z, R() * 3);
    else if (k < 0.7) PROP.barrier(x, heightAt(x, z), z, R() * 3); else PROP.crate(x, heightAt(x, z), z, R() * 3, 1.2);
    if (R() < 0.35) LOOT_SPOTS.push({ x: x + 2.6, y: heightAt(x + 2.6, z), z, tier: 1, upper: false });
  }
}

/** Ragged growth along the foot of the walls, leaving the doorways clear. */
function plantWeeds() {
  const R = rng(4242), m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (const b of BUILDINGS) {
    const cos = Math.cos(b.yaw), sin = Math.sin(b.yaw), hw = b.w / 2, hd = b.d / 2;
    for (const [ax, az, bx, bz] of [[-hw, hd, hw, hd], [-hw, -hd, hw, -hd], [-hw, -hd, -hw, hd], [hw, -hd, hw, hd]]) {
      const len = Math.hypot(bx - ax, bz - az), ox = ax === bx ? Math.sign(ax) : 0, oz = az === bz ? Math.sign(az) : 0;
      for (let t = 0.2; t < len; t += 0.34 + R() * 0.5) {
        const off = 0.14 + R() * R() * 0.6, lx = ax + (bx - ax) * t / len + ox * off, lz = az + (bz - az) * t / len + oz * off;
        // doors are near the middle of the walls: keep those stretches bare
        if (Math.abs((ax === bx ? lz : lx + (oz > 0 ? (b.w > 12 ? 0 : b.w * 0.12) : -b.w * 0.2))) < (b.w > 12 ? 2.4 : 1.3)) continue;
        const x = b.x + lx * cos + lz * sin, z = b.z - lx * sin + lz * cos, h = heightAt(x, z), s = 0.45 + R() * R() * 0.9;
        if (Math.abs(h - b.base) > 0.6 || roadDist(x, z) < 3 || LOOT_SPOTS.some(l => Math.hypot(l.x - x, l.z - z) < 0.8)) continue;
        scatter3d.add('weed', m.compose(p.set(x, h - 0.02, z), q.setFromAxisAngle(up, R() * 6.28), sc.set(s, s * (0.6 + R() * 0.7), s)));
      }
    }
  }
  scatter3d.build('weed', [grass.weed], null, { range: 55 });
}

/**
 * Rocky cuttings. The quarry rim is one broken band of rock: scans sunk into the slope so only their ragged upper
 * edge stands out, packed with half-buried boulders, scree at the foot. Other steep ground gets boulder clusters.
 */
function rockFaces() {
  const R = rng(331), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ'), p = new THREE.Vector3(), sc = new THREE.Vector3();
  const quarry = LOCATIONS.find(l => l.id === 'quarry');
  const clearOf = (x, z, pad) => heightAt(x, z) > 2.5 && roadDist(x, z) > 6 && !BUILDINGS.some(b => Math.hypot(b.x - x, b.z - z) < Math.max(b.w, b.d) / 2 + pad) && !LOOT_SPOTS.some(l => Math.hypot(l.x - x, l.z - z) < pad);
  /** downhill direction and grade */
  const fall = (x, z) => {
    const dx = heightAt(x - 2, z) - heightAt(x + 2, z), dz = heightAt(x, z - 2) - heightAt(x, z + 2), len = Math.hypot(dx, dz) || 1;
    return { dx: dx / len, dz: dz / len, grade: Math.atan(len / 4) };
  };
  const widths = {};
  const boulder = (x, z, width, sink, squash = 1, stretch = 1) => {
    const kind = R() < 0.25 ? 'boulder0' : 'moss' + (R() * 6 | 0);
    if (!widths[kind]) {
      const b = new THREE.Box3();
      for (const part of getProp(kind).parts) { part.geometry.computeBoundingBox(); b.union(part.geometry.boundingBox); }
      widths[kind] = b.max.x - b.min.x || 1;
    }
    const s = width / widths[kind], g = fall(x, z);
    // lie with the slope, each a little differently
    // stretched blocks keep their long side across the slope and stay nearly level, like bedding
    const bed = stretch > 1;
    q.setFromAxisAngle(p.set(g.dz, 0, -g.dx).normalize(), g.grade * (bed ? 0.2 : 0.6) + (R() - 0.5) * (bed ? 0.15 : 0.4))
      .multiply(new THREE.Quaternion().setFromEuler(e.set((R() - 0.5) * 0.2, bed ? Math.atan2(g.dx, g.dz) + (R() < 0.5 ? 0 : 3.14) + (R() - 0.5) * 0.4 : R() * 6.28, (R() - 0.5) * 0.2)));
    scatter3d.add(kind, m.compose(p.set(x, heightAt(x, z) - width * sink, z), q, sc.set(s * stretch * (0.85 + R() * 0.4), s * squash * (0.7 + R() * 0.5), s * (0.85 + R() * 0.4))));
  };
  // the quarry wall: walk out from the middle to the foot of the climb, all the way round
  for (let a = 0; a < 6.28; a += 0.062) {
    const c = Math.cos(a), s = Math.sin(a);
    let foot = 0, crest = 0, high = -1e9;
    for (let r = quarry.r * 0.75; r < quarry.r * 1.8; r += 0.8) {
      const x = quarry.x + c * r, z = quarry.z + s * r, h = heightAt(x, z);
      if (!foot && slopeAt(x, z) > 0.45) foot = r;
      if (foot && h > high) { high = h; crest = r; }
      if (foot && h < high - 1) break;
    }
    if (!foot || crest - foot < 3) continue;
    const at = t => { const r = foot + (crest - foot) * t + (R() - 0.5) * 1.6, b = a + (R() - 0.5) * 0.05; return [quarry.x + Math.cos(b) * r, quarry.z + Math.sin(b) * r]; };
    if (!clearOf(...at(0.3), 3)) continue;
    const big = fbm(a * 3.1, 7.3);
    // bedded ledges in runs that hold together for a stretch and then break off, loose knobs between them
    [0.16, 0.48, 0.82].forEach((t, row) => {
      if (fbm(a * 5.5 + row * 9.1, row * 3.7) > 0.46) boulder(...at(t + (big - 0.5) * 0.25), 2.4 + R() * 2.2, 0.09 + R() * 0.05, 0.85 + R() * 0.5, 1.35);
    });
    for (let i = 0; i < 2; i++) if (R() < 0.5) boulder(...at(0.1 + R() * 0.8), 0.9 + R() * R() * 2, 0.15, 1);
    // fallen blocks at the foot, then scree spilling on to the floor
    if (R() < 0.55) {
      const [x, z] = at(-0.04), w = 0.9 + R() * 1.6;
      if (clearOf(x, z, 4)) { boulder(x, z, w, 0.14); if (w > 1.6) addCylinder(x, z, w * 0.36, heightAt(x, z) - 2, heightAt(x, z) + w * 0.4, 'rock'); }
    }
    for (let i = 0; i < 5; i++) { const [x, z] = at(-0.22 + R() * 0.5); if (clearOf(x, z, 1.2)) boulder(x, z, 0.14 + R() * R() * 0.7, 0.1); }
  }
  // elsewhere: clusters that read as rock breaking through
  const put = [];
  for (let z = -360; z < 360; z += 6) for (let x = -360; x < 360; x += 6) {
    const px = x + R() * 4, pz = z + R() * 4;
    if (put.length >= 45 || slopeAt(px, pz) < 0.45 || Math.hypot(px - quarry.x, pz - quarry.z) < quarry.r * 2 || put.some(o => Math.hypot(o[0] - px, o[1] - pz) < 16) || !clearOf(px, pz, 8)) continue;
    const g = fall(px, pz), w = 1.8 + R() * 2.2;
    boulder(px, pz, w, 0.24, 0.85);
    addCylinder(px, pz, w * 0.36, heightAt(px, pz) - 3, heightAt(px, pz) + w * 0.3, 'rock');
    for (let i = 0; i < 9; i++) { // strung out along the contour, smaller further off
      const along = (R() - 0.5) * 8, down = (R() - 0.35) * 3.5, x2 = px - g.dz * along + g.dx * down, z2 = pz + g.dx * along + g.dz * down;
      boulder(x2, z2, i < 3 ? 0.9 + R() * 1.4 : 0.2 + R() * 0.6, i < 3 ? 0.24 : 0.12, 0.85);
    }
    put.push([px, pz]);
  }
}

let grass = null;
const GRASS_N = 112, GRASS_STEP = 0.62; // the drawn cards of the fallback
// scanned grass: a dense inner square and a sparser outer one, cross-faded by distance in the shader
const RING_NEAR = { step: 0.48, n: 70, from: 0, to: 17 }, RING_FAR = { step: 1.08, n: 68, from: 9, to: 36 };

/** A patch of clumps about `spread` metres out from its centre, each turned, sized and leaning its own way. */
function grassPatch(nodes, count, spread, seed) {
  const R = rng(seed), list = [];
  for (let i = 0; i < count; i++) {
    const g = nodes[(R() * nodes.length) | 0].parts[0].geometry.clone();
    g.deleteAttribute('color');
    const k = 0.9 + R() * 0.3, a = i / count * 6.283 + R(), r = i ? spread * (0.45 + R() * 0.55) : 0;
    g.rotateY(R() * 6.283).scale(k * 1.08, k * (0.55 + R() * 0.3), k * 1.08).rotateX((R() - 0.5) * 0.3).rotateZ((R() - 0.5) * 0.3).translate(Math.cos(a) * r, -0.015, Math.sin(a) * r);
    const nr = g.attributes.normal;
    for (let j = 0; j < nr.count; j++) nr.setXYZ(j, 0, 1, 0);
    list.push(g);
  }
  return mergeGeometries(list);
}

/** Mean linear brightness of the blades in a grass atlas, so tinting keeps their own light and shade. */
function bladeLum(map) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(map.image, 0, 0, 128, 128);
  const d = g.getImageData(0, 0, 128, 128).data, col = new THREE.Color();
  let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { col.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, THREE.SRGBColorSpace); sum += col.r * 0.3 + col.g * 0.55 + col.b * 0.15; n++; }
  return n ? sum / n : 0.1;
}

/** Grass that takes its colour from the ground it stands in: dark at the root, lighter and greener at the tip. */
function turfMaterial(map, ring, straw) {
  const U = ground.uniforms;
  const m = foliageMaterial({ map, side: THREE.DoubleSide }, { sway: 0.09, fill: 0.22, alphaTest: 0.26 });
  const before = m.onBeforeCompile, lum = bladeLum(map);
  const fade = ring === 'near' ? '1.0 - smoothstep(11.0, 16.0, gd)' : ring === 'far' ? 'smoothstep(9.0, 15.0, gd) * (1.0 - smoothstep(25.0, 35.0, gd))' : '1.0 - smoothstep(40.0, 54.0, gd)';
  m.onBeforeCompile = sh => {
    before(sh);
    if (U) Object.assign(sh.uniforms, { macroMap: U.macroMap, splatMap: U.splatMap, tintMap: U.tintMap, auxMap: U.auxMap, avgC: U.avgC });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
      varying vec3 vGround; varying float vH;
      ${U ? U.glsl : ''}`)
      .replace('#include <project_vertex>', `vec2 root = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz;
        vH = position.y;
        float gd = distance(root, cameraPosition.xz);
        transformed *= ${fade};
        ${U ? `float wt[7]; vec3 hue; float light, bare, two; groundMix(root, wt, hue, light, bare, two);
        vec3 soilColour = vec3(0.0);
        for (int i = 0; i < 7; i++) soilColour += avgC[i] * wt[i];
        soilColour = mix(vec3(dot(soilColour, vec3(0.3, 0.55, 0.15))), soilColour, 0.76 + 0.2 * (wt[4] + wt[5]));
        vGround = soil(soilColour, bare) * hue * light;` : 'vGround = vec3(0.11, 0.13, 0.05);'}
        #include <project_vertex>`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vGround; varying float vH;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float blade = clamp(dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15)) / ${lum.toFixed(4)}, 0.55, 1.6);
          float tip = smoothstep(0.02, 0.3, vH);
          vec3 c = vGround * mix(0.9, 1.05, blade - 0.55) * 1.43 * mix(0.82, ${straw ? '1.5' : '1.28'}, tip);
          diffuseColor.rgb = c * mix(vec3(1.0), ${straw ? 'vec3(1.08, 1.0, 0.76)' : 'vec3(0.86, 1.06, 0.76)'}, tip);
        }`);
  };
  m.customProgramCacheKey = () => ['turf', ring, straw, !!U].join(':');
  return m;
}

const canvasTexture = (size, draw) => {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c); t.anisotropy = 4;
  return t;
};
function makeCards() {
  const R = rng(9);
  // shade and cut-out are separate maps, so the mip levels never pick up a dark fringe
  const map = canvasTexture(128, (g, n) => {
    const grd = g.createLinearGradient(0, n, 0, 0); grd.addColorStop(0, '#b4b4b4'); grd.addColorStop(0.55, '#e4e4e4'); grd.addColorStop(1, '#fff');
    g.fillStyle = grd; g.fillRect(0, 0, n, n);
  });
  const alphaMap = canvasTexture(128, (g, n) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, n, n); g.fillStyle = '#fff';
    for (let i = 0; i < 70; i++) {
      const x = 14 + R() * (n - 28), h = n * (0.35 + R() * 0.6) * (1 - Math.abs(x - n / 2) / n * 0.8), lean = (R() - 0.5) * 36, w = 1 + R() * 1.6;
      g.beginPath(); g.moveTo(x - w, n); g.quadraticCurveTo(x - w * 0.5 + lean * 0.3, n - h * 0.65, x + lean, n - h); g.quadraticCurveTo(x + w * 0.5 + lean * 0.3, n - h * 0.6, x + w, n); g.fill();
    }
  });
  const quads = [];
  for (let k = 0; k < 3; k++) for (const flip of [0, Math.PI]) {
    // both windings with upward normals, so neither side renders black
    const q = new THREE.PlaneGeometry(0.72, 0.34).translate(0, 0.17, 0).rotateY(k * Math.PI / 3 + flip);
    const nr = q.attributes.normal;
    for (let i = 0; i < nr.count; i++) nr.setXYZ(i, 0, 1, 0);
    quads.push(q);
  }
  const mat = new THREE.MeshLambertMaterial({ map, alphaMap, alphaTest: 0.45 });
  mat.onBeforeCompile = sh => {
    sh.uniforms.uTime = windTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 o = instanceMatrix[3].xyz;
        float sway = sin(uTime * 1.7 + o.x * 0.35 + o.z * 0.27) * 0.055 + sin(uTime * 3.1 + o.z * 1.3) * 0.018;
        transformed.x += sway * uv.y; transformed.z += sway * 0.6 * uv.y;
        transformed *= 1.0 - smoothstep(22.0, 34.0, distance(o.xz, cameraPosition.xz));`);
  };
  const m = new THREE.InstancedMesh(mergeGeometries(quads), mat, GRASS_N * GRASS_N);
  m.frustumCulled = false; m.receiveShadow = true;
  const c = new THREE.Color();
  for (let i = 0; i < m.count; i++) m.setColorAt(i, c.set(0));
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return { mesh: m };
}
/** Patches built from the scanned clumps, or the drawn cards when they are missing. */
function makeGrass() {
  let meshes, scanned = false, weed = null;
  if (hasModel('grassA') && hasModel('grassB')) {
    scanned = true;
    const green = modelNodes('grassA').slice(0, 3), dry = modelNodes('grassB').slice(0, 3);
    const gMap = green[0].parts[0].material.map, dMap = dry[0].parts[0].material.map;
    meshes = [];
    for (const [ring, name, count, spread] of [[RING_NEAR, 'near', 5, 0.34], [RING_FAR, 'far', 4, 0.66]]) {
      const half = Math.PI * ring.to * ring.to / (ring.step * ring.step);
      const mats = [turfMaterial(gMap, name, false), turfMaterial(dMap, name, true)];
      for (const [nodes, mat, seed, part] of [[green, mats[0], 11, 0.6], [green, mats[0], 23, 0.6], [dry, mats[1], 37, 0.22]]) {
        const geo = grassPatch(nodes, count, spread, seed + (name === 'far' ? 100 : 0));
        meshes.push(new THREE.InstancedMesh(geo, mat, Math.ceil(half * part)));
      }
    }
    weed = { geometry: grassPatch([...green, ...dry], 3, 0.16, 71), material: turfMaterial(gMap, 'weed', false) };
  } else meshes = [makeCards().mesh];
  const c = new THREE.Color();
  for (const m of meshes) {
    m.frustumCulled = false; m.receiveShadow = true; m.count = 0;
    if (!scanned) for (let i = 0; i < m.instanceMatrix.count; i++) m.setColorAt(i, c.set(0));
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }
  // loose stones among the tufts
  const stone = new THREE.DodecahedronGeometry(0.065, 0).scale(1.25, 0.6, 1);
  const rocks = new THREE.InstancedMesh(stone, new THREE.MeshLambertMaterial({ color: 0xa8a294, emissive: 0x2a2822 }), 1800);
  rocks.frustumCulled = false; rocks.count = 0;
  rocks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // loot spots by 4 m cell, so grass can be kept low around them
  const spots = new Map();
  for (const l of LOOT_SPOTS) if (!l.upper) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const key = (Math.floor(l.x / 4) + i) + ':' + (Math.floor(l.z / 4) + j);
    (spots.get(key) || spots.set(key, []).get(key)).push(l);
  }
  return { meshes, scanned, rocks, spots, weed, gx: 1e9, gz: 1e9 };
}
const nearBuilding = (px, pz, pad) => BUILDINGS.some(q => Math.abs(px - q.x) < 16 && Math.abs(pz - q.z) < 16 && Math.abs((px - q.x) * Math.cos(q.yaw) - (pz - q.z) * Math.sin(q.yaw)) < q.w / 2 + pad && Math.abs((px - q.x) * Math.sin(q.yaw) + (pz - q.z) * Math.cos(q.yaw)) < q.d / 2 + pad);
/** Re-scatter grass clumps around the viewer (deterministic per world cell). */
/** Re-plant the two squares of patches around the viewer. */
function updateTurf(x, z) {
  const gx = Math.round(x / 2.2), gz = Math.round(z / 2.2);
  if (gx === grass.gx && gz === grass.gz) return;
  grass.gx = gx; grass.gz = gz;
  const ax = gx * 2.2, az = gz * 2.2, { meshes } = grass, counts = meshes.map(() => 0);
  let stones = 0;
  const stone = (px, pz, a, b) => {
    if (stones >= 1800 || slopeAt(px, pz) > 0.4 || nearBuilding(px, pz, 0.15)) return;
    const k = 0.35 + a * b * 1.3;
    M.compose(P.set(px, heightAt(px, pz) + 0.014 * k, pz), Q.setFromAxisAngle(UP, b * 6.28), S.set(k, k * (0.6 + a * 0.6), k));
    grass.rocks.setMatrixAt(stones++, M);
  };
  [RING_NEAR, RING_FAR].forEach((ring, far) => {
    const bx = Math.round(ax / ring.step), bz = Math.round(az / ring.step), salt = far * 977;
    for (let j = -ring.n / 2; j <= ring.n / 2; j++) for (let i = -ring.n / 2; i <= ring.n / 2; i++) {
      const cx = bx + i + salt, cz = bz + j + salt;
      const a = hash2(cx, cz), b = hash2(cz + 91, cx - 17);
      const px = (bx + i + a - 0.5) * ring.step, pz = (bz + j + b - 0.5) * ring.step;
      const reach = Math.hypot(px - ax, pz - az);
      if (reach > ring.to || reach < ring.from - 1) continue;
      const h = heightAt(px, pz);
      if (h < 1.8) continue;
      const under = grassAt(px, pz), bare = Math.max(under.road, 1 - under.w);
      if (bare > 0.35 && h > 2.2 && hash2(cx + 3, cz + 7) > 0.93 && reach < 30) stone(px + 0.2, pz, a, b);
      if (slopeAt(px, pz) > 0.5 || under.road > 0.35) continue;
      const patch = noise(px * 0.16, pz * 0.16), pick = hash2(cx + 13, cz + 2);
      let s = (0.82 + patch * 0.42) * (under.w > 0.62 ? 1 : 0.55 + under.w * 0.6);
      // bare yards keep only a tuft here and there, thicker towards the edge of the turf
      if (under.w < 0.42) { if (hash2(cx - 8, cz + 19) > 0.04 + under.w * 0.45) continue; s *= 0.5; }
      if (under.forest > 0.45) { if (hash2(cx + 61, cz - 5) > 0.22) continue; s *= 0.8; }
      if (nearBuilding(px, pz, far ? 0.8 : 0.45)) continue;
      // keep loot readable: nothing on top of a spot, short grass around it
      let low = 1;
      for (const l of grass.spots.get(Math.floor(px / 4) + ':' + Math.floor(pz / 4)) || []) {
        const d = Math.min(Math.hypot(l.x - px, l.z - pz), Math.hypot(l.x + 0.55 - px, l.z + 0.15 - pz));
        if (d < 0.8) low = 0; else if (d < 2) low = Math.min(low, 0.4);
      }
      if (!low) continue;
      const v = far * 3 + (pick > 0.86 - (1 - under.meadow) * 0.1 ? 2 : pick * 7 & 1), mesh = meshes[v], n = counts[v];
      if (n >= mesh.instanceMatrix.count) continue;
      M.compose(P.set(px, h - 0.02, pz), Q.setFromAxisAngle(UP, b * 6.28), S.set(s, s * (0.66 + under.meadow * 0.24 + a * 0.18) * low, s));
      mesh.setMatrixAt(n, M);
      counts[v]++;
    }
  });
  grass.rocks.count = stones; grass.rocks.instanceMatrix.needsUpdate = true;
  meshes.forEach((m, v) => { m.count = counts[v]; m.instanceMatrix.needsUpdate = true; });
}

function updateGrass(x, z) {
  const gx = Math.round(x / GRASS_STEP / 6) * 6, gz = Math.round(z / GRASS_STEP / 6) * 6;
  if (gx === grass.gx && gz === grass.gz) return;
  grass.gx = gx; grass.gz = gz;
  let stones = 0;
  const { meshes, scanned } = grass, counts = meshes.map(() => 0);
  const c = grass.color || (grass.color = new THREE.Color());
  for (let j = 0; j < GRASS_N; j++) for (let i = 0; i < GRASS_N; i++) {
    const cx = gx + i - GRASS_N / 2, cz = gz + j - GRASS_N / 2;
    const a = hash2(cx, cz), b = hash2(cz + 91, cx - 17);
    const px = (cx + a) * GRASS_STEP, pz = (cz + b) * GRASS_STEP, h = heightAt(px, pz);
    const under = grassAt(px, pz);
    // patchy: thick tufts in places, bare ground between
    const patch = noise(px * 0.16, pz * 0.16);
    // a stone here and there, more of them where the grass is thin
    if (a > 0.99 - (under.w < 0.5 ? 0.04 : 0) && stones < 700 && h > 0.6 && Math.abs(i - GRASS_N / 2) < 42 && Math.abs(j - GRASS_N / 2) < 42 && !nearBuilding(px, pz, 0.2)) {
      const k = 0.45 + hash2(cx + 3, cz + 7) * 1.1;
      M.compose(P.set(px + 0.2, heightAt(px + 0.2, pz), pz), Q.setFromAxisAngle(UP, b * 6.28), S.set(k, k * (0.6 + b * 0.6), k));
      grass.rocks.setMatrixAt(stones++, M);
    }
    const cover = Math.max(under.w, under.meadow * under.w * 1.4);
    let s = h < 1.8 || slopeAt(px, pz) > 0.5 || under.w < 0.3 || under.road > 0.3 || patch < 0.2 - under.meadow * 0.15 ? 0 : (0.45 + a * 0.55 + Math.max(0, patch - 0.55) * 1.3) * Math.min(1, cover + 0.25);
    if (under.forest > 0.45) s = hash2(cx + 61, cz - 5) < 0.18 ? s * 0.8 : 0; // only a little under the trees
    if (s && nearBuilding(px, pz, 0.55)) s = 0;
    // keep loot readable: nothing on top of a spot, short grass around it
    let low = 1;
    if (s) for (const l of grass.spots.get(Math.floor(px / 4) + ':' + Math.floor(pz / 4)) || []) {
      const d = Math.min(Math.hypot(l.x - px, l.z - pz), Math.hypot(l.x + 0.55 - px, l.z + 0.15 - pz));
      if (d < 0.75) s = 0; else if (d < 1.8) low = 0.35;
    }
    if (!s) continue;
    const straw = hash2(cx - 29, cz + 53) > 0.9 - (1 - under.meadow) * 0.12;
    const v = scanned ? (straw ? 3 : 0) + (hash2(cx + 13, cz + 2) * 3 | 0) : 0, mesh = meshes[v], n = counts[v];
    if (n >= mesh.instanceMatrix.count) continue;
    const wide = scanned ? s * 1.5 : s, tall = s * (0.75 + hash2(cx + 5, cz) * 0.6) * low * (scanned ? 0.92 + under.meadow * 0.3 : straw ? 1.15 : 0.95);
    M.compose(P.set(px, h - 0.04, pz), Q.setFromAxisAngle(UP, b * 6.28), S.set(wide, tall, wide));
    mesh.setMatrixAt(n, M);
    const t = 1.16 + hash2(cx, cz + 31) * 0.55;
    if (scanned) { // a wash of the ground colour so the clumps belong to their patch
      const g = (under.r + under.g + under.b) / 3 || 1, k = 0.82 + hash2(cx, cz + 31) * 0.36;
      c.setRGB(k * (0.75 + under.r / g * 0.25), k * (0.75 + under.g / g * 0.25), k * (0.75 + under.b / g * 0.25));
    } else c.setRGB(Math.min(255, under.r * t * (straw ? 1.45 : 1.02)) / 255, Math.min(255, under.g * t * (straw ? 1.25 : 1.1)) / 255, under.b * t * 0.9 / 255, THREE.SRGBColorSpace);
    mesh.setColorAt(n, c);
    counts[v]++;
  }
  grass.rocks.count = stones; grass.rocks.instanceMatrix.needsUpdate = true;
  meshes.forEach((m, v) => { m.count = counts[v]; m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; });
}

/** Darken the ground under trees, props and along the foot of buildings. */
function contactShade() {
  const items = BUILDINGS.map(b => ({ x: b.x, z: b.z, hx: b.w / 2, hz: b.d / 2, yaw: b.yaw, fall: 2, k: 0.62 }));
  const SIZE = { covercar: [1.3, 1.4, 0.55], drum: [0.3, 0.6, 0.6], longcrate: [0.4, 0.7, 0.65], sofa: [0.5, 0.6, 0.7], rock: [0.6, 1.4, 0.68], rock2: [0.6, 1.4, 0.68], crate: [0.35, 0.8, 0.6], barrel: [0.25, 0.7, 0.6], sandbag: [0.6, 0.9, 0.65], wreck: [1.3, 1.4, 0.55], container: [1.6, 1.6, 0.6], milcrate: [0.5, 0.8, 0.65] };
  for (const [key, list] of instances) {
    const d = SIZE[key.split('|')[0]];
    if (!d) continue;
    for (const { matrix } of list) {
      const e = matrix.elements, s = Math.hypot(e[0], e[1], e[2]);
      items.push({ x: e[12], z: e[14], hx: d[0] * s * 0.7, hz: d[0] * s * 0.7, fall: d[1] * s, k: d[2] });
    }
  }
  for (const [kind, list] of Object.entries(forest.lists)) for (const t of list) {
    const e = t.m.elements, s = Math.hypot(e[0], e[1], e[2]);
    items.push({ x: t.x, z: t.z, hx: 0.15 * s, hz: 0.15 * s, fall: (kind === 'firYoung' ? 1.6 : 3) * s, k: 0.7 });
  }
  for (const kind of ['boulder0', 'moss0', 'moss1', 'moss2', 'moss3', 'moss4', 'moss5', 'face1', 'face2']) for (const it of scatter3d.list(kind)) {
    const e = it.m.elements, s = Math.hypot(e[0], e[1], e[2]) * (kind.startsWith('face') ? 1.6 : 1);
    items.push({ x: it.x, z: it.z, hx: 0.4 * s, hz: 0.4 * s, fall: 1.3 * s, k: 0.66 });
  }
  shadeGround(items);
  paintForest(Object.entries(forest.lists).flatMap(([kind, list]) => list.map(t => ({ x: t.x, z: t.z, r: kind === 'firYoung' ? 3.4 : 6.6 }))));
}

export function buildWorld(mats) {
  const R = rng(2024), group = new THREE.Group();
  forest = createForest(group); scatter3d = createScatter(group);
  buildLocations(mats);
  dress();
  scatter(R);
  contactShade();
  mats.hay = mats.hay || new THREE.MeshLambertMaterial({ color: 0xb89c55, map: mats.plaster.map });
  for (const [key, list] of batches) {
    const geo = mergeGeometries(list.map(g => g.index ? g.toNonIndexed() : g));
    const mesh = new THREE.Mesh(geo, weathered(mats[key.split('|')[1]]));
    mesh.castShadow = key.split('|')[1] !== 'glass'; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
    group.add(mesh);
    list.length = 0;
  }
  const chunks = [];
  const RANGE = {
    rock: 320, rock2: 320, milcrate: 110, barrier: 180, barrel: 170, drum: 170, crate: 200, sandbag: 200, fencemetal: 220, wreck: 320, covercar: 320, longcrate: 110,
    jerrycan: 60, ammobox: 40, tyre: 80, cement: 90, bedframe: 70, sofa: 70, chair: 55, lowtable: 55, steelshelf: 60, shutter: 260,
  };
  for (const [key, list] of instances) {
    const kind = key.split('|')[0];
    for (const part of getProp(kind).parts) {
      const mesh = new THREE.InstancedMesh(part.geometry, part.material, list.length);
      list.forEach((it, i) => { mesh.setMatrixAt(i, it.matrix); if (kind === 'container' && !part.plain) mesh.setColorAt(i, it.color); });
      mesh.castShadow = part.castShadow; mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.userData.far = RANGE[kind] ?? 600;
      chunks.push(mesh); group.add(mesh);
    }
  }
  forest.build();
  if (hasModel('boulder') && hasModel('moss')) for (const kind of ['boulder0', 'moss0', 'moss1', 'moss2', 'moss3', 'moss4', 'moss5'])
    scatter3d.build(kind, getProp(kind).parts, getProp(kind, true).parts, { range: 330, lod: 55, shadow: true });
  if (hasModel('face1') && hasModel('face2')) for (const kind of ['face1', 'face2']) scatter3d.build(kind, getProp(kind).parts, getProp(kind, true).parts, { range: 420, lod: 90, shadow: true });
  // undergrowth arrives after the title screen; if it never does, the ground simply stays bare there
  for (const [id, prefix, opts] of [['fern', 'fern', { range: 52 }], ['shrubB', 'shrubB', { range: 60 }], ['shrubA', 'shrubA', { range: 85, shadow: true }]]) {
    whenModel(id).then(ok => {
      if (!ok) return;
      modelNodes(id).slice(0, 4).forEach((node, i) => scatter3d.build(prefix + i,
        node.parts.map(p => ({ geometry: p.geometry, material: foliageMaterial(p.material, { sway: id === 'fern' ? 0.05 : 0.012, fill: 0.2 }) })), null, opts));
    });
  }
  grass = makeGrass();
  if (grass.weed) plantWeeds();
  group.add(...grass.meshes, grass.rocks);
  return {
    group,
    update(x, y, z, yaw = 0, pitch = 0) {
      for (const m of chunks) {
        const s = m.boundingSphere;
        m.visible = Math.hypot(s.center.x - x, s.center.z - z, y - s.center.y) - s.radius < m.userData.far + Math.max(0, y - 40) * 3;
      }
      const ground = heightAt(x, z), high = y - ground > 40 || pitch < -0.95;
      forest.update(x, y, z, yaw, pitch, ground);
      scatter3d.update(x, z, yaw, high);
      const show = y - ground < 40;
      for (const m of grass.meshes) m.visible = show;
      grass.rocks.visible = show;
      if (show) (grass.scanned ? updateTurf : updateGrass)(x, z);
    },
  };
}

// Blood, kept moderate: a short spray where a round lands, stains on what is behind, a few drops under the badly hurt and a
// modest pool under the fallen. All drawn in code. Two draw calls: one for the decals, one for the droplets and mist.
import * as THREE from 'three';
import { raycast, hit, groundAt } from './physics.js';
import { heightAt } from './terrain.js';
import { BUILDINGS } from './world.js';
import { rand, rng, clamp, smooth } from './util.js';

const MAX = 150, CELLS = 6, VERTS = (CELLS + 1) ** 2, DROPS = 420;
const LIFE = 90, FADE = 6; // seconds a stain stays, and how long it takes to go
const FLOOR_LIFT = 0.015; // the drawn floor of a house sits this far over the ground the feet use
const V = THREE.Vector3, UP = new V(0, 1, 0);

/** the shapes, 4 x 2 tiles: two spatters, two streaks, two runs, drops, a pool. White: alpha is the blood, grey its depth */
function atlas() {
  const T = 256, c = document.createElement('canvas'); c.width = T * 4; c.height = T * 2;
  const g = c.getContext('2d'), R = rng(61), r = (a, b) => a + R() * (b - a);
  /** a ragged blot */
  const blot = (x, y, rad, ragged = 0.35, shade = 255, a = 1) => {
    g.fillStyle = `rgba(${shade},${shade},${shade},${a})`; g.beginPath();
    const n = 22, k = Array.from({ length: n }, () => 1 + r(-ragged, ragged));
    for (let i = 0; i <= n; i++) {
      const t = i / n * 6.2832, q = rad * (k[i % n] + k[(i + 1) % n]) / 2;
      i ? g.quadraticCurveTo(x + Math.cos(t - 0.14) * rad * k[i % n] * 1.06, y + Math.sin(t - 0.14) * rad * k[i % n] * 1.06, x + Math.cos(t) * q, y + Math.sin(t) * q) : g.moveTo(x + Math.cos(t) * q, y + Math.sin(t) * q);
    }
    g.fill();
  };
  /** a thrown drop: a thin neck and a round end, away from (x, y) */
  const thrown = (x, y, a, len, rad) => {
    const ex = x + Math.cos(a) * len, ey = y + Math.sin(a) * len, px = -Math.sin(a) * rad * 0.7, py = Math.cos(a) * rad * 0.7;
    g.fillStyle = `rgba(235,235,235,${r(0.75, 1)})`; g.beginPath();
    g.moveTo(x + Math.cos(a) * len * 0.45, y + Math.sin(a) * len * 0.45); g.lineTo(ex + px, ey + py); g.lineTo(ex - px, ey - py); g.fill();
    blot(ex, ey, rad, 0.2, 235);
  };
  for (let tile = 0; tile < 8; tile++) {
    const ox = (tile % 4) * T, oy = (tile >> 2) * T, cx = ox + T / 2, cy = oy + T / 2;
    g.save(); g.beginPath(); g.rect(ox + 3, oy + 3, T - 6, T - 6); g.clip();
    if (tile < 2) { // round spatter
      blot(cx, cy, 34, 0.45, 215, 0.95); blot(cx + r(-12, 12), cy + r(-12, 12), 22, 0.4, 170);
      for (let i = 0; i < 24; i++) thrown(cx, cy, r(0, 6.3), r(34, 108), r(1.5, 6.5));
      for (let i = 0; i < 170; i++) { const a = r(0, 6.3), d = r(25, 118); blot(cx + Math.cos(a) * d, cy + Math.sin(a) * d, r(0.7, 2.6), 0.2, 240, r(0.5, 0.95)); }
    } else if (tile < 4) { // streak, flung towards +x
      blot(ox + 62, cy, 25, 0.4, 200, 0.95);
      for (let i = 0; i < 26; i++) thrown(ox + 56, cy + r(-10, 10), r(-0.24, 0.24), r(30, 165), r(1.5, 7));
      for (let i = 0; i < 200; i++) { const x = r(50, 245), s = (x - 50) / 195; blot(ox + x, cy + r(-1, 1) * (10 + s * 34), r(0.6, 3.2) * (1 - s * 0.5), 0.25, 240, r(0.5, 0.95)); }
    } else if (tile < 6) { // spatter with runs; +x is down
      const bx = ox + 80;
      blot(bx, cy, 30, 0.45, 210, 0.96);
      for (let i = 0; i < 16; i++) thrown(bx, cy, r(0, 6.3), r(30, 62), r(1.5, 5));
      for (let i = 0; i < 5; i++) {
        const y = cy + r(-24, 24), len = r(40, 140), w = r(2.5, 6);
        g.strokeStyle = 'rgba(225,225,225,.92)'; g.lineCap = 'round'; g.lineWidth = w;
        g.beginPath(); g.moveTo(bx, y); g.bezierCurveTo(bx + len * 0.3, y + r(-4, 4), bx + len * 0.7, y + r(-4, 4), bx + len, y + r(-3, 3)); g.stroke();
        blot(bx + len, y, w * 0.85, 0.1, 185);
      }
    } else if (tile === 6) { // a few drops
      for (let i = 0; i < 6; i++) { const x = cx + r(-80, 80), y = cy + r(-80, 80), s = r(6, 20); blot(x, y, s, 0.22, 205, 0.95); for (let k = 0; k < 5; k++) { const a = r(0, 6.3); blot(x + Math.cos(a) * s * 1.6, y + Math.sin(a) * s * 1.6, r(1, 2.5), 0.2, 240, 0.8); } }
    } else { // pool: smooth, lobed, deepest inside
      blot(cx, cy, 92, 0.16, 225, 0.93);
      for (let i = 0; i < 7; i++) { const a = r(0, 6.3); blot(cx + Math.cos(a) * r(45, 70), cy + Math.sin(a) * r(45, 70), r(26, 42), 0.14, 215, 0.93); }
      blot(cx, cy, 70, 0.18, 150); blot(cx + r(-18, 18), cy + r(-18, 18), 44, 0.2, 105);
    }
    g.restore();
  }
  const t = new THREE.CanvasTexture(c); t.anisotropy = 4;
  return t;
}

export function createBlood(scene) {
  // ---------------------------------------------------------------- stains
  const pos = new Float32Array(MAX * VERTS * 3), nor = new Float32Array(MAX * VERTS * 3), local = new Float32Array(MAX * VERTS * 2), data = new Float32Array(MAX * VERTS * 4);
  const index = new Uint16Array(MAX * CELLS * CELLS * 6);
  const geo = new THREE.BufferGeometry();
  const attr = (name, a, n) => { const b = new THREE.BufferAttribute(a, n).setUsage(THREE.DynamicDrawUsage); geo.setAttribute(name, b); return b; };
  attr('position', pos, 3); attr('normal', nor, 3); attr('aLocal', local, 2); attr('aData', data, 4); // tile, born, grow time, size seed
  geo.setIndex(new THREE.BufferAttribute(index, 1).setUsage(THREE.DynamicDrawUsage));
  const time = { value: 0 };
  const mat = new THREE.MeshStandardMaterial({ map: atlas(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6, roughness: 0.3, metalness: 0, envMapIntensity: 0.55 });
  mat.onBeforeCompile = shader => {
    shader.uniforms.bloodTime = time;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aLocal;\nattribute vec4 aData;\nvarying vec2 vLocal;\nvarying vec4 vData;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocal = aLocal; vData = aData;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float bloodTime;\nvarying vec2 vLocal;\nvarying vec4 vData;')
      .replace('#include <map_fragment>', `
        float age = bloodTime - vData.y;
        float grown = vData.z > 0.0 ? mix(0.22, 1.0, 1.0 - pow(1.0 - clamp(age / vData.z, 0.0, 1.0), 2.0)) : 1.0;
        vec2 q = vLocal / grown + 0.5;
        if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) discard;
        float tile = floor(vData.x + 0.5);
        vec4 s = texture2D(map, (vec2(mod(tile, 4.0), 1.0 - floor(tile / 4.0)) + q) / vec2(4.0, 2.0));
        float dry = smoothstep(2.0, 24.0, age);
        // thin edges show the surface through and are brighter; the deep middle is nearly black red
        vec3 fresh = mix(vec3(0.018, 0.0008, 0.0006), vec3(0.085, 0.0035, 0.002), clamp((s.r - 0.4) * 1.7, 0.0, 1.0));
        diffuseColor.rgb = fresh * mix(1.0, 0.45, dry) + vec3(0.006, 0.002, 0.0) * dry;
        diffuseColor.a = s.a * 0.94 * (1.0 - smoothstep(${LIFE - FADE}.0, ${LIFE}.0, age)) * smoothstep(0.0, 0.08, age);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.22, 0.86, smoothstep(1.0, 18.0, bloodTime - vData.y));');
  };
  const decals = new THREE.Mesh(geo, mat);
  decals.frustumCulled = false; decals.receiveShadow = true; decals.renderOrder = 1; decals.name = 'Blood';
  scene.add(decals);
  let next = 0, count = 0;

  /** write one decal: at(u, v) gives the world point for u, v in -0.5..0.5, or null where there is no surface */
  function lay(tile, normal, at, now, grow = 0) {
    const points = [];
    for (let j = 0; j <= CELLS; j++) for (let i = 0; i <= CELLS; i++) points.push(at(i / CELLS - 0.5, j / CELLS - 0.5));
    // cells hanging off an edge are left out altogether, so nothing floats
    const cells = [];
    for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) {
      const a = j * (CELLS + 1) + i, q = [a, a + 1, a + CELLS + 2, a + CELLS + 1];
      if (q.every(k => points[k])) cells.push(q);
    }
    if (cells.length < CELLS * CELLS * 0.3) return false;
    const n = next, base = n * VERTS; next = (next + 1) % MAX; count = Math.min(MAX, count + 1);
    points.forEach((p, k) => {
      const v = base + k;
      if (p) pos.set([p.x, p.y, p.z], v * 3); else pos.set([0, -900, 0], v * 3);
      nor.set([p?.nx ?? normal.x, p?.ny ?? normal.y, p?.nz ?? normal.z], v * 3);
      local.set([(k % (CELLS + 1)) / CELLS - 0.5, ((k / (CELLS + 1)) | 0) / CELLS - 0.5], v * 2);
      data.set([tile, now, grow, 0], v * 4);
    });
    // face the triangles along the normal
    const i0 = n * CELLS * CELLS * 6;
    index.fill(0, i0, i0 + CELLS * CELLS * 6);
    const [a, b, , d] = cells[0];
    const e1 = new V().subVectors(points[b], points[a]), e2 = new V().subVectors(points[d], points[a]), flip = e1.cross(e2).dot(normal) < 0;
    cells.forEach((q, k) => {
      const [p0, p1, p2, p3] = q.map(x => base + x);
      index.set(flip ? [p0, p2, p1, p0, p3, p2] : [p0, p1, p2, p0, p2, p3], i0 + k * 6);
    });
    for (const name of ['position', 'normal', 'aLocal', 'aData']) geo.attributes[name].needsUpdate = true;
    geo.index.needsUpdate = true;
    geo.setDrawRange(0, count * CELLS * CELLS * 6);
    return true;
  }

  const inHouse = (x, z) => BUILDINGS.some(b => {
    const dx = x - b.x, dz = z - b.z, c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    return Math.abs(dx * c - dz * s) < b.w / 2 && Math.abs(dx * s + dz * c) < b.d / 2 && Math.abs(heightAt(x, z) - b.base) < 0.3;
  });
  /** the walkable surface at (x, z) near height y, as drawn */
  function floorAt(x, z, y) {
    const g = groundAt(x, z, 0.01, y + 0.3), land = heightAt(x, z), soil = g <= land + 0.005;
    return { y: soil && inHouse(x, z) ? land + FLOOR_LIFT : g, soil };
  }
  const slope = (x, z, out) => out.set(heightAt(x - 0.3, z) - heightAt(x + 0.3, z), 0.6, heightAt(x, z - 0.3) - heightAt(x, z + 0.3)).normalize();

  /** a decal lying on the ground or a floor, `len` along the bearing (ax, az) */
  function onFloor(tile, x, y, z, ax, az, len, wid, now, grow = 0) {
    const centre = floorAt(x, z, y);
    if (centre.y < 0.06 || Math.abs(centre.y - y) > 0.5) return false; // under water, or nothing there
    const l = Math.hypot(ax, az) || 1, ux = ax / l, uz = az / l, n = slope(x, z, new V());
    if (!centre.soil) n.copy(UP);
    return lay(tile, n, (u, v) => {
      const px = x + ux * u * len - uz * v * wid, pz = z + uz * u * len + ux * v * wid, f = floorAt(px, pz, centre.y);
      // indoors and on decks the surface must be level with the middle: no stain hangs over a step or stair
      if (f.y < 0.05 || f.soil !== centre.soil || !(f.soil && !inHouse(px, pz)) && Math.abs(f.y - centre.y) > 0.03) return null;
      // nothing through a wall: the way from the middle must be clear
      const dx = px - x, dz = pz - z, dy = f.y - centre.y, d = Math.hypot(dx, dy, dz);
      if (d > 0.05 && raycast(x, centre.y + 0.07, z, dx / d, dy / d, dz / d, d) < d - 0.005) return null;
      const p = new V(px, f.y + 0.012, pz);
      if (f.soil && !inHouse(px, pz)) { const m = slope(px, pz, new V()); p.nx = m.x; p.ny = m.y; p.nz = m.z; }
      return p;
    }, now, grow);
  }

  const soft = c => !c || !(c.stain === false || c.top || ['trunk', 'rock', 'crate', 'furniture', 'sandbag', 'hay'].includes(c.kind));
  /** a decal on an upright face found at p with normal n */
  function onWall(p, n, col, along, len, wid, now, tile) {
    if (col?.kind === 'fence') return onFence(p, col, len, now);
    const down = new V(0, -1, 0), runs = tile === 4 || tile === 5;
    // runs hang straight down; a streak follows the way the drop was travelling across the face
    const t = runs ? down : along.clone().addScaledVector(n, -along.dot(n));
    if (t.lengthSq() < 0.02) t.copy(down);
    t.addScaledVector(n, -t.dot(n)).normalize();
    const b = new V().crossVectors(n, t), lift = col?.lift ?? 0.006;
    for (let shrink = 1; shrink > 0.4; shrink *= 0.7) {
      const done = lay(tile, n, (u, v) => {
        const q = p.clone().addScaledVector(t, u * len * shrink).addScaledVector(b, v * wid * shrink);
        const d = raycast(q.x + n.x * 0.12, q.y + n.y * 0.12, q.z + n.z * 0.12, -n.x, -n.y, -n.z, 0.24);
        if (Math.abs(d - 0.12) > 0.012 || hit.nx * n.x + hit.ny * n.y + hit.nz * n.z < 0.9 || q.y < heightAt(q.x, q.z) + 0.01 || !soft(hit.col)) return null;
        return q.addScaledVector(n, lift);
      }, now);
      if (done) return true;
    }
    return false;
  }
  /** a rail fence is mostly air: the stain keeps to the rail nearest the hit (see the fence model) */
  function onFence(p, c, len, now) {
    const foot = c.y0 + 0.6, dx = p.x - c.x, dz = p.z - c.z;
    const u = dx * c.cos - dz * c.sin, w = dx * c.sin + dz * c.cos, side = w < 0 ? -1 : 1;
    const rail = Math.abs(p.y - foot - 0.95) < Math.abs(p.y - foot - 0.55) ? 0.95 : 0.55, L = Math.min(len, 0.55);
    const mid = clamp(u, -1.5 + L / 2, 1.5 - L / 2), n = new V(c.sin * side, 0, c.cos * side), depth = 0.035 * side + 0.004 * side;
    return lay(rand(0, 1) < 0.5 ? 2 : 0, n, (a, b) => {
      const x = mid + a * L, z = depth;
      return new V(c.x + x * c.cos + z * c.sin, foot + rail + b * 0.13, c.z - x * c.sin + z * c.cos);
    }, now);
  }

  /** what a round carries through: the first thing behind within reach, and a few drops on the floor under the hit */
  function stain(x, y, z, dx, dy, dz, amount, now) {
    const k = clamp(amount / 40, 0.5, 1.5);
    const dir = new V(dx, dy - 0.12, dz).normalize(), reach = 3.4;
    const t = raycast(x, y, z, dir.x, dir.y, dir.z, reach);
    if (t < reach) {
      const p = new V(x, y, z).addScaledVector(dir, t), n = new V(hit.nx, hit.ny, hit.nz), col = hit.col, ground = hit.kind === 'ground';
      const size = (0.42 + t * 0.14) * k;
      // the shape follows the angle it lands at: round when it falls steeply, drawn out when it skims
      if (ground || n.y > 0.8) { const flat = clamp(1 + dir.y * 1.5, 0, 1); if (soft(col)) onFloor((flat > 0.35 ? 2 : 0) + (rand(0, 1) < 0.5 ? 1 : 0), p.x, p.y, p.z, dx, dz, size * (1 + flat * 0.8), size * (1 - flat * 0.15), now); }
      else if (n.y > -0.3 && soft(col)) {
        const low = rand(0, 1), tile = low < 0.34 ? 4 : low < 0.5 ? 5 : low < 0.75 ? 0 : 2;
        onWall(p, n, col, dir, size * (tile === 2 ? 1.5 : 1.15), size, now, tile);
      }
    }
    const floor = groundAt(x, z, 0.05, y);
    if (y - floor < 2.2) onFloor(6, x + dx * rand(0.2, 0.9), floor, z + dz * rand(0.2, 0.9), rand(-1, 1), rand(-1, 1), 0.45 * k, 0.45 * k, now);
  }

  // ---------------------------------------------------------------- droplets and mist
  const dp = new Float32Array(DROPS * 3), ds = new Float32Array(DROPS), da = new Float32Array(DROPS), dk = new Float32Array(DROPS);
  const drops = Array.from({ length: DROPS }, () => ({ t: 0, life: 0, v: new V(), size: 0, grow: 0, alpha: 0, floor: 0, g: 0 }));
  const dgeo = new THREE.BufferGeometry();
  for (const [name, a, n] of [['position', dp, 3], ['aSize', ds, 1], ['aAlpha', da, 1], ['aMist', dk, 1]]) dgeo.setAttribute(name, new THREE.BufferAttribute(a, n).setUsage(THREE.DynamicDrawUsage));
  const dmat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uScale: { value: 500 }, uLight: { value: 1 } }]),
    vertexShader: `attribute float aSize, aAlpha, aMist; uniform float uScale; varying float vA, vM;
      #include <fog_pars_vertex>
      void main() { vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
        gl_PointSize = clamp(aSize * uScale * projectionMatrix[1][1] / -mvPosition.z, 1.0, 220.0); vA = aAlpha * smoothstep(0.15, 0.7, -mvPosition.z); vM = aMist;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform float uLight; varying float vA, vM;
      #include <fog_pars_fragment>
      void main() { vec2 q = gl_PointCoord - 0.5; float r = length(q) * 2.0;
        float lumps = 0.75 + 0.25 * sin(q.x * 23.0 + q.y * 11.0) * sin(q.y * 19.0 - q.x * 7.0);
        float a = vM > 0.5 ? pow(max(0.0, 1.0 - r), 1.4) * lumps : smoothstep(1.0, 0.55, r);
        if (a * vA < 0.01) discard;
        vec3 c = (vM > 0.5 ? vec3(0.13, 0.008, 0.005) : vec3(0.085, 0.002, 0.002)) * uLight;
        gl_FragColor = vec4(c, a * vA);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const cloud = new THREE.Points(dgeo, dmat);
  cloud.frustumCulled = false; cloud.renderOrder = 2; scene.add(cloud);
  let nd = 0;
  function emit(x, y, z, vx, vy, vz, size, grow, alpha, life, floor, mist) {
    const i = nd; nd = (nd + 1) % DROPS;
    const d = drops[i];
    d.t = 0; d.life = life; d.v.set(vx, vy, vz); d.size = size; d.grow = grow; d.alpha = alpha; d.floor = floor; d.g = mist ? 0.6 : 9;
    dp.set([x, y, z], i * 3); dk[i] = mist ? 1 : 0; ds[i] = size; da[i] = 0;
  }
  function spray(x, y, z, dx, dy, dz, amount, head) {
    const k = clamp(amount / 30, 0.5, 1.6) * (head ? 1.35 : 1), floor = groundAt(x, z, 0.05, y);
    // out of the far side
    for (let i = 0, n = Math.round(24 * k); i < n; i++) {
      const s = rand(1.2, 4.6);
      emit(x + dx * 0.16, y + rand(-0.04, 0.04), z + dz * 0.16, dx * s + rand(-0.9, 0.9), dy * s + rand(-0.5, 1.4), dz * s + rand(-0.9, 0.9), rand(0.012, 0.042) * Math.min(1.15, Math.sqrt(k)), 0, 0.95, rand(0.35, 0.65), floor);
    }
    for (let i = 0; i < 3; i++) emit(x + dx * (0.16 + i * 0.09), y + rand(-0.05, 0.05), z + dz * (0.16 + i * 0.09), dx * rand(0.5, 1.6), rand(-0.1, 0.4), dz * rand(0.5, 1.6), 0.15 * Math.sqrt(k), 0.36 * k, 0.72 - i * 0.1, rand(0.36, 0.55), floor, true);
    // and a little back the way it came
    for (let i = 0; i < 4; i++) emit(x - dx * 0.1, y, z - dz * 0.1, -dx * rand(0.6, 2) + rand(-0.6, 0.6), rand(-0.2, 1), -dz * rand(0.6, 2) + rand(-0.6, 0.6), rand(0.014, 0.03), 0, 0.9, rand(0.25, 0.4), floor);
    emit(x - dx * 0.1, y, z - dz * 0.1, -dx * 0.4, 0.15, -dz * 0.4, 0.08, 0.18, 0.45, 0.25, floor, true);
  }

  // ---------------------------------------------------------------- the match
  const pools = [], trail = new Map();
  let now = 0;

  const B = {
    enabled: true,
    get count() { return count; },
    spray, stain, lay, onFloor,
    /** a round has struck victim at (x, y, z) travelling (dx, dy, dz). armoured: a vest or helmet took part of it */
    hit(G, victim, part, x, y, z, dx, dy, dz, amount, armoured) {
      if (armoured || !B.enabled) G.fx.armour(x, y, z, dx, dy, dz, armoured);
      if (!B.enabled) return;
      const part2 = armoured ? 0.35 : 1;
      // your own spray would be in your eyes: the screen tells you instead
      if (!victim.isPlayer) spray(x, y, z, dx, dy, dz, amount * part2, part === 'head');
      if (!armoured || Math.random() < 0.4) stain(x, y, z, dx, dy, dz, amount * part2, now);
    },
    death(c) { if (B.enabled) pools.push({ c, at: now + 1.5 }); },
    clear() {
      next = count = 0; index.fill(0); geo.index.needsUpdate = true; geo.setDrawRange(0, 0);
      for (const d of drops) d.life = 0;
      da.fill(0); dp.fill(-900);
      for (const n of ['position', 'aAlpha']) dgeo.attributes[n].needsUpdate = true;
      pools.length = 0; trail.clear();
    },
    set(on) { B.enabled = on; if (!on) B.clear(); decals.visible = cloud.visible = on; },
    update(G, dt, light) {
      now = G.time; time.value = now;
      decals.visible = cloud.visible = B.enabled && G.state !== 'title';
      if (!B.enabled) return;
      dmat.uniforms.uScale.value = G.renderer.domElement.height / 2;
      dmat.uniforms.uLight.value = light ?? 1;
      for (let i = 0; i < DROPS; i++) {
        const d = drops[i];
        if (d.life <= 0) continue;
        d.t += dt;
        const k = d.t / d.life, j = i * 3;
        d.v.y -= d.g * dt; if (d.grow) d.v.multiplyScalar(Math.max(0, 1 - 3 * dt));
        dp[j] += d.v.x * dt; dp[j + 1] += d.v.y * dt; dp[j + 2] += d.v.z * dt;
        if (k >= 1 || dp[j + 1] < d.floor) { d.life = 0; da[i] = 0; dp[j + 1] = -900; continue; }
        ds[i] = d.size + d.grow * Math.sqrt(k);
        // thinning out as it nears the floor, so nothing cuts a hard line into it
        da[i] = d.alpha * (1 - k * k) * smooth(0, 0.12, dp[j + 1] - d.floor);
      }
      for (const n of ['position', 'aSize', 'aAlpha', 'aMist']) dgeo.attributes[n].needsUpdate = true;
      if (dt <= 0) return;
      // drops under the badly hurt, a step apart
      for (const c of G.chars) {
        if (!c.alive || c.air || c.hp >= 35) { trail.delete(c); continue; }
        const last = trail.get(c);
        if (!last) { trail.set(c, { x: c.pos.x, z: c.pos.z }); continue; }
        const moved = Math.hypot(c.pos.x - last.x, c.pos.z - last.z);
        if (moved < 1.3 + (c.hp / 35)) continue;
        last.x = c.pos.x; last.z = c.pos.z;
        if (moved < 8) onFloor(6, c.pos.x + rand(-0.2, 0.2), c.pos.y, c.pos.z + rand(-0.2, 0.2), rand(-1, 1), rand(-1, 1), 0.2, 0.2, now);
      }
      // pools, once the body has come to rest
      for (let i = pools.length - 1; i >= 0; i--) {
        const q = pools[i];
        if (now < q.at) continue;
        pools.splice(i, 1);
        const c = q.c, at = new V(c.pos.x, c.pos.y, c.pos.z);
        // the chest of the fallen soldier, where there is one to ask
        const bone = c.model?.object3D?.getObjectByName('mixamorigSpine1');
        if (bone && c.model.object3D.visible) { const w = bone.getWorldPosition(new V()); if (Math.hypot(w.x - at.x, w.z - at.z) < 2) { at.x = w.x; at.z = w.z; } }
        const size = rand(1.15, 1.5);
        onFloor(7, at.x, at.y, at.z, rand(-1, 1), rand(-1, 1), size, size, now, 7);
      }
    },
  };
  return B;
}

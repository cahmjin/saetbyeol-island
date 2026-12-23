// The drop transport: a four-engine turboprop with a high wing and a tail ramp, modelled here. Real metres, centre of the
// fuselage at the origin, nose towards -z, +x to starboard. About 30 m long and 40 m across.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, clamp, smooth } from './util.js';

const V = THREE.Vector3;
const TOP = new THREE.Color(0x767c72), BELLY = new THREE.Color(0x959b9f), DARK = new THREE.Color(0x3b3e41), BLACK = new THREE.Color(0x17181a);
const LINE = new THREE.Color(0x3f433f), INSIDE = new THREE.Color(0x262a24), RIB = new THREE.Color(0x4a5042), METAL = new THREE.Color(0xa9aaa6);

// ---------------------------------------------------------------- the shapes
/** fuselage stations: z, half width, top, bottom */
const HULL = [
  [-15, 0.04, -0.4, -0.48], [-14.75, 0.5, 0.02, -0.94], [-14.1, 1.02, 0.52, -1.42], [-13.1, 1.52, 1.12, -1.82], [-11.8, 1.93, 1.78, -2.12],
  [-10.2, 2.14, 2.18, -2.27], [-8.4, 2.2, 2.3, -2.3], [-3, 2.2, 2.3, -2.3], [2.5, 2.2, 2.3, -2.3], [4.5, 2.17, 2.3, -2.2],
  [6.5, 2.04, 2.3, -1.75], [8.8, 1.74, 2.29, -0.82], [11, 1.33, 2.25, 0.16], [13, 0.85, 2.15, 0.98], [14.5, 0.42, 2.0, 1.45], [15.1, 0.08, 1.82, 1.66],
];
/** smooth value of column c at z */
function station(z, c) {
  let i = 0;
  while (i < HULL.length - 2 && z > HULL[i + 1][0]) i++;
  const a = HULL[i], b = HULL[i + 1], p = HULL[i - 1] || a, q = HULL[i + 2] || b, h = b[0] - a[0];
  const t = clamp((z - a[0]) / h, 0, 1), t2 = t * t, t3 = t2 * t;
  const m0 = (b[c] - p[c]) / ((b[0] - p[0]) || 1) * h, m1 = (q[c] - a[c]) / ((q[0] - a[0]) || 1) * h;
  return (2 * t3 - 3 * t2 + 1) * a[c] + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * b[c] + (t3 - t2) * m1;
}
const sq = v => Math.sign(v) * Math.pow(Math.abs(v), 2 / 2.35); // a rounded section, a little fuller than an ellipse
/** a point of the hull: angle from the top, positive to starboard */
function hullAt(z, a) {
  const w = station(z, 1), top = station(z, 2), bot = station(z, 3);
  return new V(w * sq(Math.sin(a)), (top + bot) / 2 + (top - bot) / 2 * sq(Math.cos(a)), z);
}
/** the same, lifted off the skin (or sunk into it) by off */
function hull(z, a, off = 0) {
  const p = hullAt(z, a);
  if (!off) return p;
  const da = hullAt(z, a + 0.01).sub(hullAt(z, a - 0.01)), dz = hullAt(Math.min(15.1, z + 0.02), a).sub(hullAt(Math.max(-15, z - 0.02), a));
  return p.addScaledVector(dz.cross(da).normalize(), off); // outwards
}

/** a lifting surface: s is the span from 0 to 1, u the chord, face +1 or -1; up is the thickness direction */
function foil({ le, chord, thick, camber = 0, up }) {
  return (s, u, face, off = 0) => {
    const c = chord(s), t = thick(s), yt = 5 * t * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
    const p = le(s); p.z += u * c;
    return p.addScaledVector(up, (camber * 4 * u * (1 - u) + face * yt) * c + face * off);
  };
}
const HALF = 20;
const wingAt = side => foil({
  le: s => new V(side * s * HALF, 2.42 + s * 0.85, -3.7 + s * 1.15), chord: s => 5.4 - 2.7 * Math.max(0, s - 0.25) / 0.75 - 0.15 * s,
  thick: s => 0.145 - 0.045 * s, camber: 0.022, up: new V(0, 1, 0),
});
const tailAt = side => foil({ le: s => new V(side * s * 8, 1.75 + s * 0.3, 11 + s * 2.1), chord: s => 3.7 - s * 1.9, thick: s => 0.11 - s * 0.02, up: new V(0, 1, 0) });
const finAt = foil({ le: s => new V(0, 2 + s * 7.1, 8.4 + s * 4.3), chord: s => 5.6 - s * 3.1, thick: s => 0.1 - s * 0.02, up: new V(1, 0, 0) });
const ENGINES = [-10.6, -5.2, 5.2, 10.6];
const engineY = x => 2.42 + Math.abs(x) / HALF * 0.85 - 0.42, engineZ = x => -3.7 + Math.abs(x) / HALF * 1.15 - 2.9;
const RAMP = { z0: 3.6, z1: 8.9, door: 11.2, a: 0.98 }; // the opening in the belly: ramp, then the door that has swung up inside

// ---------------------------------------------------------------- geometry
/** a grid of points f(i / nu, j / nv); normals smooth across it, uv in tiles of 4 m, `out` says which way the faces look */
function grid(nu, nv, f, { out, wrap = false, uv } = {}) {
  const pos = [], tex = [], idx = [], pts = [];
  for (let j = 0; j <= nv; j++) {
    const row = []; let run = 0;
    for (let i = 0; i <= nu; i++) {
      const p = f(i / nu, j / nv);
      if (i) run += p.distanceTo(row[i - 1]);
      row.push(p); pos.push(p.x, p.y, p.z);
      tex.push(...(uv ? uv(p, i / nu, j / nv, run) : [p.z / 4, run / 4]));
    }
    pts.push(row);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    idx.push(a, b, d, a, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2));
  g.setIndex(idx); g.computeVertexNormals();
  const N = g.attributes.normal;
  // face the way asked: the normals of the whole sheet against the outward direction
  if (out) {
    let sum = 0;
    const n = new V();
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) sum += n.fromBufferAttribute(N, j * (nu + 1) + i).dot(out(pts[j][i]).normalize());
    if (sum < 0) {
      for (let k = 0; k < idx.length; k += 3) { const t = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t; }
      g.setIndex(idx); g.computeVertexNormals();
    }
  }
  if (wrap) { // the seam of a closed section shares one normal
    const M = g.attributes.normal, a = new V(), b = new V();
    for (let j = 0; j <= nv; j++) {
      const i0 = j * (nu + 1), i1 = i0 + nu;
      a.fromBufferAttribute(M, i0).add(b.fromBufferAttribute(M, i1)).normalize();
      M.setXYZ(i0, a.x, a.y, a.z); M.setXYZ(i1, a.x, a.y, a.z);
    }
  }
  return g;
}
const radial = p => new V(p.x, p.y - (station(p.z, 2) + station(p.z, 3)) / 2, 0);
const inwards = p => radial(p).negate();
/** a strip of hull skin from z0 to z1 between two angles */
const skin = (z0, z1, a0, a1, nz, na, off = 0, out = radial) => grid(na, nz, (u, v) => hull(z0 + (z1 - z0) * v, a0 + (a1 - a0) * u, off), { out, wrap: a1 - a0 > 6.2 });
/** a patch of a lifting surface */
const patch = (f, s0, s1, u0, u1, face, ns, nu, off, out) => grid(nu, ns, (u, v) => f(s0 + (s1 - s0) * v, u0 + (u1 - u0) * u, face, off), { out: () => out.clone() });
/** a solid of revolution along z: profile of [z, radius] */
function turned(profile, x, y, seg, { sx = 1, sy = 1 } = {}) {
  return grid(seg, profile.length - 1, (u, v) => {
    const [z, r] = profile[Math.round(v * (profile.length - 1))], a = u * Math.PI * 2;
    return new V(x + Math.sin(a) * r * sx, y + Math.cos(a) * r * sy, z);
  }, { out: p => new V(p.x - x, p.y - y, 0), wrap: true });
}

// ---------------------------------------------------------------- paint
const hash = (() => { const r = rng(417), v = Array.from({ length: 4096 }, () => r()); return (x, y) => v[((x & 63) + (y & 63) * 64)]; })();
function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j, s = a * a * (3 - 2 * a), t = b * b * (3 - 2 * b);
  return (hash(i, j) * (1 - s) + hash(i + 1, j) * s) * (1 - t) + (hash(i, j + 1) * (1 - s) + hash(i + 1, j + 1) * s) * t;
}
/** the service finish: darker above, paler below, soot behind the engines and grime along the belly */
function service(p, n, c) {
  c.copy(BELLY).lerp(TOP, smooth(-0.35, 0.25, n.y + (p.y > -0.5 ? 0.25 : -0.15)));
  if (p.z < -14.2) c.copy(DARK); // radome
  let soot = 0;
  for (const x of ENGINES) {
    const dx = Math.abs(p.x - x), back = p.z - (engineZ(x) + 3.4);
    if (dx < 1.1 && back > 0 && back < 6 && p.y > 0.8) soot = Math.max(soot, (1 - dx / 1.1) * (1 - back / 6) * (0.55 + 0.45 * noise(p.x * 7, p.z * 0.7)));
  }
  const grime = smooth(0.1, -0.9, n.y) * Math.max(0, noise(p.x * 1.4 + 9, p.z * 0.35) - 0.45) * 0.7;
  const blotch = (noise(p.x * 0.55 + 31, p.z * 0.55 + p.y) - 0.5) * 0.13 + (noise(p.x * 2.3, p.z * 2.3 + p.y * 3) - 0.5) * 0.06;
  return c.multiplyScalar((1 + blotch) * (1 - soot * 0.75) * (1 - grime));
}
function paint(g, colour) {
  const out = g.index ? g.toNonIndexed() : g, P = out.attributes.position, N = out.attributes.normal, col = new Float32Array(P.count * 3);
  const p = new V(), n = new V(), c = new THREE.Color();
  for (let i = 0; i < P.count; i++) {
    p.fromBufferAttribute(P, i); n.fromBufferAttribute(N, i);
    const k = colour ? c.copy(colour) : service(p, n, c);
    col.set([k.r, k.g, k.b], i * 3);
  }
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

function canvas(w, h, draw, srgb) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
/** skin panels, their joints, rivet rows and streaks along the airflow (u). One tile is 4 m. */
function skinTextures() {
  const S = 1024, r = rng(73);
  const panels = [];
  for (let y = 0; y < S;) {
    const h = Math.min(S - y, 150 + (r() * 3 | 0) * 64);
    for (let x = 0; x < S;) { const w = Math.min(S - x, 200 + (r() * 4 | 0) * 90); panels.push([x, y, w, h, r()]); x += w; }
    y += h;
  }
  const rivets = (g, x, y, w, h) => {
    for (let i = x + 14; i < x + w - 8; i += 22) for (const j of [y + 11, y + h - 11]) { g.beginPath(); g.arc(i, j, 3, 0, 6.29); g.fill(); }
    for (let j = y + 30; j < y + h - 24; j += 22) for (const i of [x + 11, x + w - 11]) { g.beginPath(); g.arc(i, j, 3, 0, 6.29); g.fill(); }
  };
  const map = canvas(S, S, g => {
    for (const [x, y, w, h, k] of panels) {
      const v = 238 + k * 17 | 0; g.fillStyle = `rgb(${v},${v},${v - 2})`; g.fillRect(x, y, w, h);
      g.strokeStyle = 'rgba(40,42,40,.3)'; g.lineWidth = 4; g.strokeRect(x, y, w, h);
      g.fillStyle = 'rgba(70,72,70,.4)'; rivets(g, x, y, w, h);
    }
    for (let i = 0; i < 240; i++) {
      const x = r() * S, y = r() * S, len = 30 + r() * 220;
      const gr = g.createLinearGradient(x, 0, x + len, 0);
      gr.addColorStop(0, `rgba(45,40,34,${0.05 + r() * 0.15})`); gr.addColorStop(1, 'rgba(45,40,34,0)');
      g.fillStyle = gr; g.fillRect(x, y, len, 1 + r() * 6);
    }
  }, true);
  const height = document.createElement('canvas'); height.width = height.height = S;
  const hg = height.getContext('2d');
  for (const [x, y, w, h, k] of panels) {
    const v = 122 + k * 12 | 0; hg.fillStyle = `rgb(${v},${v},${v})`; hg.fillRect(x, y, w, h);
    hg.strokeStyle = '#5c5c5c'; hg.lineWidth = 4; hg.strokeRect(x, y, w, h);
    hg.fillStyle = '#b8b8b8'; rivets(hg, x, y, w, h);
  }
  const src = hg.getImageData(0, 0, S, S).data, at = (x, y) => src[(((y + S) % S) * S + (x + S) % S) * 4] / 255;
  const normal = canvas(S, S, g => {
    const img = g.createImageData(S, S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 1.6, dy = (at(x, y + 1) - at(x, y - 1)) * 1.6, l = Math.hypot(dx, dy, 1), k = (y * S + x) * 4;
      img.data.set([(-dx / l * 0.5 + 0.5) * 255, (dy / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255, 255], k);
    }
    g.putImageData(img, 0, 0);
  });
  const rough = canvas(256, 256, g => {
    g.fillStyle = '#d0d0d0'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 500; i++) { const v = 160 + r() * 95 | 0; g.fillStyle = `rgba(${v},${v},${v},.35)`; g.beginPath(); g.ellipse(r() * 256, r() * 256, 3 + r() * 26, 2 + r() * 8, 0, 0, 6.29); g.fill(); }
  });
  return { map, normal, rough };
}
/** the insignia (a morning star in a ring, between bars) on the left half, the tail number on the right */
function markings() {
  return canvas(1024, 512, g => {
    const ink = '#262b2c', pale = '#c9ccc6';
    g.fillStyle = ink; g.fillRect(36, 214, 440, 84);
    g.fillStyle = pale; g.fillRect(52, 232, 408, 18); g.fillRect(52, 262, 408, 18);
    g.fillStyle = ink; g.beginPath(); g.arc(256, 256, 178, 0, 6.29); g.fill();
    g.strokeStyle = pale; g.lineWidth = 16; g.beginPath(); g.arc(256, 256, 146, 0, 6.29); g.stroke();
    g.fillStyle = pale; g.beginPath();
    for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2 - Math.PI / 2, R = i % 4 === 0 ? 132 : i % 2 === 0 ? 74 : 36; g[i ? 'lineTo' : 'moveTo'](256 + Math.cos(a) * R, 256 + Math.sin(a) * R); }
    g.fill();
    g.fillStyle = ink; g.font = 'bold 150px "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('SB-417', 768, 216);
    g.font = 'bold 56px "Arial Narrow", Arial, sans-serif'; g.fillText('SAETBYEOL AIRLIFT', 768, 340);
  }, true);
}

// ---------------------------------------------------------------- the airframe
/** every painted part; hi: seen close, with the small things */
function airframe(hi) {
  const parts = [], add = (g, colour) => parts.push(paint(g, colour));
  const n = (a, b) => hi ? a : b;
  const A = RAMP.a, PI = Math.PI;
  // fuselage: whole sections fore and aft, open underneath where the ramp is
  add(skin(-15, -11.8, -PI, PI, n(16, 5), n(64, 16)));
  add(skin(-11.8, RAMP.z0, -PI, PI, n(34, 8), n(64, 16)));
  add(skin(RAMP.z0, RAMP.door, -PI + A, PI - A, n(20, 6), n(48, 14)));
  add(skin(RAMP.door, 15.1, -PI, PI, n(14, 4), n(64, 16)));
  // the hold: its lining, floor, forward bulkhead, frames and the lip round the opening
  const lining = 0.13;
  add(skin(-1, RAMP.z0, -PI, PI, n(8, 2), n(40, 10), -lining, inwards), INSIDE);
  add(skin(RAMP.z0, RAMP.door, -PI + A, PI - A, n(12, 3), n(32, 10), -lining, inwards), INSIDE);
  add(grid(n(24, 8), 1, (u, v) => v ? hull(-1, u * PI * 2, -lining) : new V(0, 0, -1), { out: () => new V(0, 0, 1) }), INSIDE);
  const floor = z => hull(z, PI - A, -lining).y;
  add(grid(4, 1, (u, v) => new V((u - 0.5) * 3.5, floor(RAMP.z0), -1 + v * (RAMP.z0 + 1)), { out: () => new V(0, 1, 0) }), DARK);
  if (hi) {
    for (const x of [-0.9, 0.9]) add(new THREE.BoxGeometry(0.14, 0.06, 4.5).translate(x, floor(RAMP.z0) + 0.03, 1.3), METAL);
    for (let z = 0.2; z < RAMP.door; z += 1.15) {
      const lim = z < RAMP.z0 ? PI - 0.75 : PI - A;
      add(grid(36, 1, (u, v) => hull(z + v * 0.14, -lim + u * 2 * lim, -lining - 0.05), { out: inwards }), RIB);
    }
    for (const s of [-1, 1]) {
      add(grid(14, 1, (u, v) => hull(RAMP.z0 + u * (RAMP.door - RAMP.z0), s * (PI - A), v ? -lining : 0.012), { out: () => new V(0, -1, 0) }), METAL);
      // troop seats folded along the walls
      add(new THREE.BoxGeometry(0.12, 0.5, 4).translate(s * 1.93, -0.55, 1.4), new THREE.Color(0x5b3a2c));
    }
    add(grid(20, 1, (u, v) => hull(RAMP.door, PI - A + u * 2 * A, v ? -lining : 0), { out: () => new V(0, 0, -1) }), METAL);
  }
  // wing root fairing over the top of the fuselage
  add(grid(n(20, 8), n(20, 6), (u, v) => {
    const z = -5 + v * 8.4, bulge = Math.pow(Math.max(0, Math.sin(PI * v)), 0.55), a = (u - 0.5) * PI;
    return new V(Math.sin(a) * 1.9, 1.95 + Math.cos(a) * 0.95 * bulge, z);
  }, { out: p => new V(p.x, p.y - 1.9, 0) }));
  // wings and tail surfaces: upper and lower skin and the tip
  const chordwise = u => (1 - Math.cos(u * PI)) / 2;
  const surface = (f, ns, nu, outUp, uv, tip) => {
    for (const face of [1, -1]) add(grid(nu, ns, (u, v) => f(v, chordwise(u), face), { out: () => outUp.clone().multiplyScalar(face), uv }));
    add(grid(nu, 1, (u, v) => f(1, chordwise(u), v ? 1 : -1), { out: () => tip.clone(), uv }));
  };
  const flat = p => [p.z / 4, p.x / 4], tall = p => [p.z / 4, p.y / 4];
  for (const side of [-1, 1]) {
    const w = wingAt(side), t = tailAt(side);
    surface(w, n(32, 6), n(20, 7), new V(0, 1, 0), flat, new V(side, 0, 0));
    surface(t, n(14, 3), n(14, 5), new V(0, 1, 0), flat, new V(side, 0, 0));
    if (!hi) continue;
    // control surfaces: the gap lines of flaps, ailerons and elevators, above and below
    for (const face of [1, -1]) {
      const up = new V(0, face, 0), line = (f, s0, s1, u, width = 0.012) => add(patch(f, s0, s1, u, u + width, face, 16, 1, 0.014, up), LINE);
      line(w, 0.11, 0.62, 0.7); line(w, 0.65, 0.97, 0.73); line(t, 0.1, 0.97, 0.66, 0.018);
      for (const [f, s, u] of [[w, 0.11, 0.7], [w, 0.385, 0.7], [w, 0.62, 0.7], [w, 0.65, 0.73], [w, 0.97, 0.73], [t, 0.1, 0.66], [t, 0.97, 0.66]]) add(patch(f, s, s + 0.003, u, 0.995, face, 1, 6, 0.014, up), LINE);
      add(patch(w, 0.09, 0.985, 0.0, 0.055, face, 24, 4, 0.012, up), DARK); // de-icing boots
      add(patch(t, 0.08, 0.985, 0.0, 0.07, face, 12, 4, 0.012, up), DARK);
    }
    add(patch(w, 0.93, 0.995, 0.1, 0.6, 1, 4, 4, 0.018, new V(0, 1, 0)), new THREE.Color(0xa9682c)); // high-visibility tips
    // flap track fairings under the wing
    for (const s of [0.2, 0.4, 0.58]) { const a = w(s, 0.55, -1), b = w(s, 1, -1); add(turned([[a.z, 0], [a.z + 0.4, 0.14], [b.z - 0.3, 0.12], [b.z + 0.45, 0]], a.x, a.y - 0.08, 10, { sy: 1.25 })); }
  }
  surface(finAt, n(18, 4), n(18, 6), new V(1, 0, 0), tall, new V(0, 1, 0));
  // dorsal fillet running into the fin
  for (const side of [-1, 1]) add(grid(1, n(12, 4), (u, v) => new V(side * 0.09 * (1 - u), 2.15 + u * (Math.pow(v, 2.2) * 1.2 + 0.04), 4.6 + v * 4.6), { out: () => new V(side, 0.2, 0) }));
  if (hi) {
    for (const face of [1, -1]) {
      const out = new V(face, 0, 0);
      add(patch(finAt, 0.06, 0.96, 0.64, 0.655, face, 18, 1, 0.014, out), LINE);
      for (const s of [0.06, 0.96]) add(patch(finAt, s, s + 0.005, 0.65, 0.995, face, 1, 6, 0.014, out), LINE);
      add(patch(finAt, 0.02, 0.985, 0.0, 0.055, face, 14, 4, 0.012, out), DARK);
    }
  }
  // engines: nacelle, intake lip, spinner and jet pipe
  for (const x of ENGINES) {
    const y = engineY(x), z = engineZ(x), seg = n(26, 9);
    add(turned([[z, 0.5], [z + 0.12, 0.64], [z + 0.7, 0.74], [z + 2, 0.72], [z + 3.4, 0.6], [z + 4.6, 0.36], [z + 5.3, 0.05]], x, y, seg, { sy: 1.12 }));
    add(turned([[z + 0.02, 0.36], [z - 0.04, 0.46], [z, 0.505]], x, y, seg, { sy: 1.12 }), METAL);
    add(turned([[z + 0.04, 0.02], [z + 0.02, 0.37]], x, y, seg, { sy: 1.12 }), BLACK);
    add(turned([[z - 0.75, 0], [z - 0.66, 0.13], [z - 0.45, 0.25], [z - 0.2, 0.33], [z + 0.03, 0.34]], x, y, seg), DARK);
    // the chin scoop and the jet pipe under the wing
    add(turned([[z + 0.35, 0.02], [z + 0.45, 0.3], [z + 1.8, 0.28], [z + 2.8, 0.05]], x, y - 0.72, n(14, 6), { sx: 1.25, sy: 0.8 }));
    if (hi) add(turned([[z + 0.342, 0.02], [z + 0.44, 0.25]], x, y - 0.72, 14, { sx: 1.25, sy: 0.8 }), BLACK);
    add(turned([[z + 3.1, 0.24], [z + 4.35, 0.24], [z + 4.36, 0.19], [z + 4.1, 0.02]], x, y - 0.42, n(16, 6), { sx: 1.1 }), new THREE.Color(0x4a3f36));
  }
  // main gear fairings low on each side
  for (const s of [-1, 1]) add(grid(n(20, 8), n(24, 7), (u, v) => {
    const z = -5.6 + v * 10, k = Math.pow(Math.max(0, Math.sin(PI * v)), 0.42), a = u * PI * 2;
    return new V(s * 2.0 + Math.sin(a) * 0.72 * k, -1.62 + Math.cos(a) * 0.78 * k, z);
  }, { out: p => new V(p.x - s * 2, p.y + 1.62, 0), wrap: true }));
  if (hi) {
    // nose wheel doors, troop doors, escape hatches
    const outline = (z0, z1, a0, a1, w = 0.05, wa = 0.022) => {
      for (const z of [z0, z1 - w]) add(skin(z, z + w, a0, a1, 1, 10, 0.014), LINE);
      for (const a of [a0, a1 - wa]) add(skin(z0, z1, a, a + wa, 8, 1, 0.014), LINE);
    };
    for (const s of [-1, 1]) {
      const span = (a0, a1) => s > 0 ? [a0, a1] : [-a1, -a0];
      outline(4.7, 6, ...span(1.2, 2.05)); // paratroop door
      outline(-9.2, -8.1, ...span(1.15, 1.95)); // crew door
      outline(-12, -9.8, ...span(2.75, 3.12));
    }
    outline(-7.4, -6.4, -0.22, 0.22, 0.04, 0.016);
    // antennae: blades above and below, and the long wire to the fin
    for (const [z, a, h] of [[-10, 0, 0.55], [-7.6, 0, 0.32], [5.2, 0, 0.45], [-8.5, PI, 0.4], [1.8, PI, 0.3]]) {
      const p = hull(z, a), d = a ? -1 : 1;
      add(new THREE.BoxGeometry(0.06, h, 0.3).rotateX(0.45 * d).translate(0, p.y + d * h * 0.4, z), DARK);
    }
    const wire = (a, b, r) => { const d = b.clone().sub(a); add(new THREE.CylinderGeometry(r, r, d.length(), 5).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new V(0, 1, 0), d.clone().normalize())).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), DARK); };
    wire(new V(0, 2.85, -9.9), finAt(0.96, 0.05, 1), 0.014);
    for (const s of [-1, 1]) wire(wingAt(s)(0.985, 1, 1), wingAt(s)(0.985, 1, 1).add(new V(0, -0.12, 0.5)), 0.016);
    // cockpit window frames under the glass
    for (const [z0, z1, a0, a1] of PANES) add(skin(z0 - 0.1, z1 + 0.1, a0 - 0.05, a1 + 0.05, 6, 6, 0.016), DARK);
    add(skin(-14.15, -13.68, -0.6, 0.6, 4, 12, 0.014), new THREE.Color(0x202224)); // anti-glare panel
  }
  return mergeGeometries(parts);
}
/** cockpit panes as [z0, z1, angle0, angle1] */
const PANES = [
  [-13.52, -12.72, -0.98, -0.53], [-13.56, -12.7, -0.47, -0.03], [-13.56, -12.7, 0.03, 0.47], [-13.52, -12.72, 0.53, 0.98],
  [-12.9, -12.0, 1.08, 1.42], [-12.9, -12.0, -1.42, -1.08], [-11.82, -11.2, 1.12, 1.42], [-11.82, -11.2, -1.42, -1.12],
];
function glazing() {
  const g = PANES.map(([z0, z1, a0, a1]) => skin(z0, z1, a0, a1, 6, 6, 0.032));
  for (const s of [-1, 1]) for (const z of [-6.6, -4.9, -3.2, 2.6]) // portholes
    g.push(grid(14, 2, (u, v) => { const t = u * Math.PI * 2, r = v * 0.24; return hull(z + Math.sin(t) * r, s * 1.32 + Math.cos(t) * r / 2.2, 0.026); }, { out: radial }));
  return mergeGeometries(g);
}
/** the ramp as a closed slab following the belly, about its hinge line */
function ramp() {
  const A = RAMP.a, PI = Math.PI, len = RAMP.z1 - RAMP.z0, hinge = new V(0, hull(RAMP.z0, PI - A).y, RAMP.z0);
  const belly = grid(20, 14, (u, v) => hull(RAMP.z0 + v * len, PI - A + u * 2 * A), { out: radial });
  const deck = grid(2, 14, (u, v) => hull(RAMP.z0 + v * len, PI - A).lerp(hull(RAMP.z0 + v * len, PI + A), u).add(new V(0, 0.02, 0)), { out: () => new V(0, 1, 0) });
  const end = grid(20, 1, (u, v) => v ? hull(RAMP.z1, PI - A + u * 2 * A) : hull(RAMP.z1, PI - A).lerp(hull(RAMP.z1, PI + A), u), { out: () => new V(0, 0, 1) });
  const parts = [paint(belly), paint(deck, DARK), paint(end, METAL)];
  // grip strips across the deck, and a rail each side
  for (let i = 1; i < 12; i++) {
    const a = hull(RAMP.z0 + i / 12 * len, PI - A);
    parts.push(paint(new THREE.BoxGeometry(Math.abs(a.x) * 1.7, 0.035, 0.09).translate(0, a.y + 0.04, a.z), METAL));
  }
  for (const s of [-1, 1]) parts.push(paint(grid(1, 14, (u, v) => hull(RAMP.z0 + v * len, s * (PI - A)).add(new V(-Math.sign(hull(RAMP.z0 + v * len, s * (PI - A)).x) * u * 0.14, 0.06, 0)), { out: () => new V(0, 1, 0) }), METAL));
  return { g: mergeGeometries(parts).translate(0, -hinge.y, -hinge.z), hinge };
}
function decals() {
  const quads = [];
  // part of the atlas: u0..u1, v0..v1
  const put = (nu, nv, f, out, [u0, u1, v0, v1]) => quads.push(grid(nu, nv, f, { out, uv: (p, u, v) => [u0 + (u1 - u0) * u, v0 + (v1 - v0) * v] }));
  const STAR = [0, 0.5, 0, 1], NUMBER = [0.5, 1, 0.22, 0.8];
  for (const s of [-1, 1]) {
    // rear fuselage sides; u runs to the reader's right, v up
    put(8, 8, (u, v) => hull(s > 0 ? 2.9 - u * 1.9 : 1 + u * 1.9, s * (1.76 - v * 0.66), 0.03), radial, STAR);
    put(10, 4, (u, v) => finAt(0.2 + v * 0.18, s > 0 ? 0.62 - u * 0.54 : 0.08 + u * 0.54, s, 0.022), () => new V(s, 0, 0), NUMBER);
  }
  // wing: port above, starboard below
  const up = wingAt(-1), dn = wingAt(1);
  put(8, 8, (u, v) => up(0.82 - u * 0.14, 0.78 - v * 0.66, 1, 0.03), () => new V(0, 1, 0), STAR);
  put(8, 8, (u, v) => dn(0.68 + u * 0.14, 0.78 - v * 0.66, -1, 0.03), () => new V(0, -1, 0), STAR);
  return mergeGeometries(quads);
}
/** one propeller: four twisted, tapered blades with painted tips, about z */
function propeller() {
  const blade = [];
  for (const face of [1, -1]) blade.push(grid(5, 10, (u, v) => {
    const r = 0.28 + v * 1.84, w = 0.16 + 0.2 * Math.sin(Math.PI * Math.min(1, v * 0.9 + 0.06)), twist = 0.95 - v * 0.7, x = (u - 0.5) * w, t = face * 0.022 * (1 - v * 0.6) * Math.sin(Math.PI * u);
    return new V(x * Math.cos(twist) - t * Math.sin(twist), r, x * Math.sin(twist) + t * Math.cos(twist));
  }, { out: () => new V(0, 0, face) }));
  const one = mergeGeometries(blade).toNonIndexed(), P = one.attributes.position, col = new Float32Array(P.count * 3), tip = new THREE.Color(0xd4a52c);
  for (let i = 0; i < P.count; i++) { const c = P.getY(i) > 1.9 ? tip : BLACK; col.set([c.r, c.g, c.b], i * 3); }
  one.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return mergeGeometries([0, 1, 2, 3].map(i => one.clone().rotateZ(i * Math.PI / 2)));
}
/** the smear of a turning propeller */
const blurTexture = () => canvas(256, 256, g => {
  g.lineWidth = 2;
  for (let r = 24; r < 122; r += 2) { g.strokeStyle = `rgba(30,32,34,${0.13 + 0.05 * Math.sin(r * 0.9) + (r > 100 ? 0.04 : 0)})`; g.beginPath(); g.arc(128, 128, r, 0, 6.29); g.stroke(); }
  g.strokeStyle = 'rgba(212,165,44,.35)'; g.lineWidth = 5; g.beginPath(); g.arc(128, 128, 119, 0, 6.29); g.stroke();
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 4; i++) { // thinner between the blades
    const gr = g.createConicGradient(i * Math.PI / 2, 128, 128);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.1, 'rgba(0,0,0,.6)'); gr.addColorStop(0.22, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(128, 128, 126, 0, 6.29); g.fill();
  }
}, true);
const soft = (w, h, pixel) => canvas(w, h, g => {
  const img = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.data.set(pixel(x / (w - 1), y / (h - 1)), (y * w + x) * 4);
  g.putImageData(img, 0, 0);
}, true);
/** faint exhaust trails: two crossed ribbons behind each engine */
function trails() {
  const g = [];
  for (const x of ENGINES) for (const level of [true, false]) {
    const y = engineY(x) - 0.42, z = engineZ(x) + 4.5;
    g.push(grid(1, 8, (u, v) => { const s = (u - 0.5) * (0.22 + v * 1.3); return new V(x + (level ? s : 0), y - v * 0.7 + (level ? 0 : s), z + v * 34); }, { uv: (p, u, v) => [u, v] }));
  }
  return mergeGeometries(g);
}

/** The transport. Returns a group to place and head; call userData.update(matchTime, jumpable) while it is on screen. */
export function createPlane() {
  const root = new THREE.Group(); root.name = 'Transport';
  const body = new THREE.Group(); root.add(body);
  const tex = skinTextures();
  const skinMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: tex.map, normalMap: tex.normal, roughnessMap: tex.rough, normalScale: new THREE.Vector2(0.45, 0.45), roughness: 0.66, metalness: 0.28, envMapIntensity: 1.15 });
  const mesh = (geo, mat, parent, shadow = true) => { const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = shadow; parent.add(m); return m; };
  const near = new THREE.Group(), far = new THREE.Group(), lod = new THREE.LOD();
  lod.addLevel(near, 0); lod.addLevel(far, 120); body.add(lod);
  mesh(airframe(true), skinMat, near);
  mesh(glazing(), new THREE.MeshStandardMaterial({ color: 0x1a2a36, roughness: 0.04, metalness: 0.92, envMapIntensity: 1.9 }), near, false);
  mesh(decals(), new THREE.MeshStandardMaterial({ map: markings(), transparent: true, alphaTest: 0.35, roughness: 0.6, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -2 }), near, false).receiveShadow = true;
  mesh(airframe(false), skinMat, far);
  const door = ramp();
  const rampMesh = mesh(door.g, skinMat, body); rampMesh.position.copy(door.hinge);

  // propellers: one instanced draw for the blades, one for the blur
  const blades = new THREE.InstancedMesh(propeller(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3, transparent: true, opacity: 0.72, side: THREE.DoubleSide }), 4);
  const discs = new THREE.InstancedMesh(new THREE.CircleGeometry(2.14, 40), new THREE.MeshBasicMaterial({ map: blurTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide }), 4);
  blades.frustumCulled = discs.frustumCulled = false;
  body.add(blades, discs);

  const smoke = soft(32, 256, (u, t) => [188, 186, 180, 255 * 0.14 * Math.sin(Math.PI * u) ** 2 * smooth(0, 0.08, t) * (1 - t) ** 1.4 * (0.75 + 0.25 * noise(u * 6, t * 40))]);
  smoke.flipY = false;
  mesh(trails(), new THREE.MeshBasicMaterial({ map: smoke, transparent: true, depthWrite: false, side: THREE.DoubleSide }), body, false);

  // navigation lights: port red, starboard green, white strobes, red beacons and the jump light in the hold
  const tip = s => wingAt(s)(1, 0.18, 1);
  const finTop = finAt(1, 0.4, 1); finTop.x = 0; finTop.y += 0.12;
  const LAMPS = [
    { p: tip(-1).add(new V(-0.08, 0, 0)), c: 0xff2a1a, size: 1.5 }, { p: tip(1).add(new V(0.08, 0, 0)), c: 0x22ff55, size: 1.5 },
    { p: new V(0, 1.76, 15.22), c: 0xffffff, size: 2.6, strobe: 0 }, { p: tip(-1).add(new V(-0.1, 0, 0.5)), c: 0xffffff, size: 2.6, strobe: 0.45 }, { p: tip(1).add(new V(0.1, 0, 0.5)), c: 0xffffff, size: 2.6, strobe: 0.45 },
    { p: finTop, c: 0xff2a1a, size: 2, strobe: 0.2 }, { p: new V(0, -2.42, -1.5), c: 0xff2a1a, size: 2, strobe: 0.7 },
    { p: hull(3.4, Math.PI / 2, -0.24), c: 0xff2a1a, size: 0.9, jump: true },
  ];
  const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.085, 8, 6), new THREE.MeshBasicMaterial({ toneMapped: false }), LAMPS.length);
  const at = new THREE.Matrix4(), colour = new THREE.Color();
  LAMPS.forEach((l, i) => { bulbs.setMatrixAt(i, at.makeTranslation(l.p.x, l.p.y, l.p.z)); bulbs.setColorAt(i, colour.set(l.c)); });
  const glowGeo = new THREE.BufferGeometry().setFromPoints(LAMPS.map(l => l.p));
  glowGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(LAMPS.length * 3), 3));
  const glow = new THREE.Points(glowGeo, new THREE.PointsMaterial({
    map: soft(64, 64, (u, v) => { const k = Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.5) * 2) ** 2; return [255 * k, 255 * k, 255 * k, 255]; }),
    size: 1.5, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false,
  }));
  bulbs.frustumCulled = glow.frustumCulled = false;
  body.add(bulbs, glow);

  const spin = new THREE.Quaternion(), Z = new V(0, 0, 1), one = new V(1, 1, 1), hub = new V();
  root.userData.update = (t, jumpable = false) => {
    // a gentle roll, pitch and heave; the camera rides the unmoved parent, so it reads against the frame
    body.rotation.set(Math.sin(t * 0.9 + 1) * 0.006, 0, Math.sin(t * 0.55) * 0.028 + Math.sin(t * 1.7) * 0.004);
    body.position.y = Math.sin(t * 1.15) * 0.22;
    rampMesh.rotation.x = 0.04 + smooth(0.1, 1.8, t) * 0.33;
    ENGINES.forEach((x, i) => {
      hub.set(x, engineY(x), engineZ(x) - 0.3);
      blades.setMatrixAt(i, at.compose(hub, spin.setFromAxisAngle(Z, t * 41 + i * 0.7), one));
      discs.setMatrixAt(i, at.compose(hub, spin.setFromAxisAngle(Z, -t * 7 + i), one));
    });
    blades.instanceMatrix.needsUpdate = discs.instanceMatrix.needsUpdate = true;
    const c = glowGeo.attributes.color;
    LAMPS.forEach((l, i) => {
      const on = l.strobe === undefined ? 1 : ((t + l.strobe) % 1.2) < 0.09 ? 1 : 0;
      colour.set(l.jump && jumpable ? 0x22ff55 : l.c).multiplyScalar(on ? 1 : 0.22);
      bulbs.setColorAt(i, colour);
      colour.multiplyScalar(on * Math.min(1, l.size / 2));
      c.setXYZ(i, colour.r, colour.g, colour.b);
    });
    c.needsUpdate = true; bulbs.instanceColor.needsUpdate = true;
  };
  root.userData.update(0);
  return root;
}

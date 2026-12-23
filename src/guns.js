// The six guns, modelled here. Gun space in real metres: the trigger grip at the origin, the muzzle towards -z, +x to
// the right. Sight tops sit exactly on the sight height, so aiming needs no correction. `hi` adds the small parts seen
// in first person; the plain build is for bots and loot.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { rng, clamp } from './util.js';

/** muzzle and sight height per gun (metres from the trigger grip) */
export const GUN_SPECS = {
  pistol: { muzzle: [0, 0.0819, -0.1737], sightHeight: 0.1008 },
  smg: { muzzle: [0, 0.107, -0.267], sightHeight: 0.166 },
  ar: { muzzle: [0, 0.079, -0.615], sightHeight: 0.146 },
  shotgun: { muzzle: [0, 0.077, -0.726], sightHeight: 0.124 },
  dmr: { muzzle: [0, 0.1168, -0.776], sightHeight: 0.21 },
  sniper: { muzzle: [0, 0.064, -0.86], sightHeight: 0.128 },
};
/** pivot: on the bore, gun space. angle: where the handle points, seen from behind. arm: to the middle of the knob */
export const SNIPER_BOLT = { pivot: [0, 0.064, 0.035], angle: -0.62, arm: 0.056, lift: 1.2, pull: 0.085 };

// ---------------------------------------------------------------- finishes
function canvasTexture(w, h, pixel, srgb) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), img = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, gr, b] = pixel(x, y), k = (y * w + x) * 4;
    img.data[k] = r; img.data[k + 1] = gr; img.data[k + 2] = b; img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
/** tiling value noise, cells across a w x h field */
function noise(seed, cx, cy, w, h) {
  const r = rng(seed), v = Array.from({ length: cx * cy }, () => r());
  return (x, y) => {
    const fx = x * cx / w, fy = y * cy / h, i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j;
    const p = (u, q) => v[(((q % cy) + cy) % cy) * cx + (((u % cx) + cx) % cx)];
    const s = a * a * (3 - 2 * a), t = b * b * (3 - 2 * b);
    return (p(i, j) * (1 - s) + p(i + 1, j) * s) * (1 - t) + (p(i, j + 1) * (1 - s) + p(i + 1, j + 1) * s) * t;
  };
}
function normalFrom(height, n, bump) {
  return canvasTexture(n, n, (x, y) => {
    const at = (u, v) => height((u + n) % n, (v + n) % n);
    const dx = (at(x + 1, y) - at(x - 1, y)) * bump, dy = (at(x, y + 1) - at(x, y - 1)) * bump, l = Math.hypot(dx, dy, 1);
    return [(-dx / l * 0.5 + 0.5) * 255, (dy / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255];
  });
}
let M = null;
function mats() {
  if (M) return M;
  const fine = noise(3, 128, 128, 256, 256), speck = noise(4, 64, 64, 256, 256), smudge = noise(5, 7, 7, 256, 256), dust = noise(6, 23, 23, 256, 256);
  // roughness: a broad handling film, finger-sized smears and fine dust
  const rough = canvasTexture(256, 256, (x, y) => {
    const v = clamp(0.84 + (smudge(x, y) - 0.5) * 0.28 + (dust(x, y) - 0.5) * 0.12 + (speck(x, y) - 0.5) * 0.07, 0.6, 1) * 255;
    return [v, v, v];
  });
  const park = normalFrom((x, y) => fine(x, y) * 0.55 + speck(x, y) * 0.45, 256, 1.1);
  const grit = normalFrom((x, y) => speck(x, y) * 0.5 + fine(x, y) * 0.5, 256, 1.8);
  const a = noise(8, 5, 40, 512, 128), b = noise(9, 3, 90, 512, 128), warp = noise(10, 6, 4, 512, 128);
  const grain = canvasTexture(512, 128, (x, y) => {
    const yy = y + (warp(x, y) - 0.5) * 22;
    const ring = Math.abs(Math.sin((yy + a(x, yy) * 26) * 0.34));
    const v = clamp(0.62 + 0.34 * Math.pow(ring, 0.6) + (b(x, yy) - 0.5) * 0.3, 0.35, 1) * 255;
    return [v, v * 0.97, v * 0.93];
  }, true);
  const std = (name, o, normal, k = 0.5, extra) => {
    const m = new THREE.MeshStandardMaterial({ name, vertexColors: true, roughnessMap: rough, normalMap: normal, normalScale: new THREE.Vector2(k, k), ...o, ...extra });
    m.userData.gun = true;
    return m;
  };
  M = {
    steel: std('Gun_Steel', { color: 0x505256, roughness: 0.4, metalness: 0.66, envMapIntensity: 0.95 }, park, 0.13),
    blued: std('Gun_Blued', { color: 0x3a3c40, roughness: 0.3, metalness: 0.72, envMapIntensity: 1.0 }, park, 0.2),
    alu: std('Gun_Alu', { color: 0x45484d, roughness: 0.47, metalness: 0.52, envMapIntensity: 0.85 }, park, 0.3),
    poly: std('Gun_Polymer', { color: 0x34373a, roughness: 0.68, metalness: 0.02, envMapIntensity: 0.6 }, grit, 0.14),
    tan: std('Gun_Tan', { color: 0x655c44, roughness: 0.66, metalness: 0.05, envMapIntensity: 0.55 }, grit, 0.16),
    rubber: std('Gun_Rubber', { color: 0x161616, roughness: 0.96, metalness: 0, envMapIntensity: 0.25 }, grit, 0.8),
    wood: std('Gun_Wood', { color: 0x80481f, roughness: 0.62, metalness: 0, envMapIntensity: 0.4 }, park, 0.12, { map: grain }),
    bright: std('Gun_Bright', { color: 0x9a9a96, roughness: 0.34, metalness: 0.9, envMapIntensity: 0.7 }, park, 0.25),
    brass: std('Gun_Brass', { color: 0xb08a3e, roughness: 0.36, metalness: 0.85, envMapIntensity: 0.7 }, park, 0.2),
    red: std('Gun_Red', { color: 0xc23a1c, roughness: 0.5, metalness: 0, envMapIntensity: 0.3 }, park, 0.2),
    far: std('Gun_Far', { color: 0xffffff, roughness: 0.58, metalness: 0.35, envMapIntensity: 0.5 }, null, 0, { roughnessMap: null }),
    haze: std('Gun_Haze', { color: 0x0e0f10, roughness: 1, metalness: 0, envMapIntensity: 0 }, null, 0, { roughnessMap: null, transparent: true, opacity: 0.32, depthWrite: false }),
    lens: std('Gun_Lens', { color: 0x1b2748, roughness: 0.06, metalness: 0.85, envMapIntensity: 1.6, emissive: 0x07040f }, null, 0),
  };
  return M;
}
/** how strongly each finish shows bare metal (or pale wear) on its edges */
const WEAR = { haze: 0, steel: 2.6, blued: 2.4, alu: 2.0, poly: 0.5, tan: 0.25, rubber: 0, wood: 0.35, bright: 0.25, brass: 0.2, red: 0, lens: 0 };

// ---------------------------------------------------------------- geometry kit
const chip = (() => { let n = null; return (x, y, z) => (n ||= noise(12, 32, 32, 32, 32))(z * 260 + x * 90, y * 260 + x * 140); })();
/** uvs by the face each vertex looks along (in metres: long axis first), and vertex colours with worn edges. */
function finish(geo, key, wear) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const P = g.attributes.position, N = g.attributes.normal, n = P.count, uv = new Float32Array(n * 2), col = new Float32Array(n * 3);
  const [su, sv] = key === 'wood' ? [2.2, 9] : [11, 11];
  // wear belongs to the chamfers: thin strips at an angle, not every sloping face
  const thin = new Uint8Array(n), a = new THREE.Vector3(), b = new THREE.Vector3(), c3 = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(P, i); b.fromBufferAttribute(P, i + 1); c3.fromBufferAttribute(P, i + 2);
    const long = Math.max(a.distanceTo(b), b.distanceTo(c3), c3.distanceTo(a));
    if (e1.subVectors(b, a).cross(e2.subVectors(c3, a)).length() / (long || 1) < 0.0048) thin.fill(1, i, i + 3);
  }
  for (let i = 0; i < n; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i), ax = Math.abs(N.getX(i)), ay = Math.abs(N.getY(i)), az = Math.abs(N.getZ(i));
    const [u, v] = ax >= ay && ax >= az ? [z, y] : ay >= az ? [z, x] : [x, y];
    uv[i * 2] = u * su; uv[i * 2 + 1] = v * sv;
    const edge = thin[i] && Math.max(ax, ay, az) < 0.93 ? 1 : 0;
    const c = 1 + edge * wear * clamp((chip(x, y, z) - 0.3) * 2.2, 0, 1) * (WEAR[key] || 0);
    col.fill(c, i * 3, i * 3 + 3);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', P); out.setAttribute('normal', N);
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

/** Collects parts by moving group and finish, then merges them: one draw per finish per group. */
function kit(hi) {
  const bins = {};
  let group = '';
  const add = (key, geo, wear = 1) => { ((bins[group] ||= {})[key] ||= []).push(finish(geo, key, wear)); };
  const K = {
    hi,
    /** parts added inside fn belong to a named group that moves or hides on its own */
    part(name, fn) { const was = group; group = name; fn(); group = was; },
    add,
    /** a box with rounded edges */
    box(key, w, h, d, x, y, z, { rx = 0, rz = 0, ry = 0, r = 0.0022, wear = 1 } = {}) {
      const g = new RoundedBoxGeometry(w, h, d, hi && Math.max(w, h, d) > 0.05 ? 2 : 1, Math.min(r, w * 0.45, h * 0.45, d * 0.45));
      if (rz) g.rotateZ(rz); if (rx) g.rotateX(rx); if (ry) g.rotateY(ry);
      add(key, g.translate(x, y, z), wear);
    },
    /** a side outline of [z, y] points given a width, edges chamfered */
    side(key, points, width, { x = 0, bevel = 0.003, wear = 1, holes = [] } = {}) {
      const b = Math.min(bevel, width * 0.4);
      const shape = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(-z, y)));
      for (const h of holes) shape.holes.push(new THREE.Path(h.map(([z, y]) => new THREE.Vector2(-z, y))));
      const g = new THREE.ExtrudeGeometry(shape, { depth: width - b * 2, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: hi ? 2 : 1, curveSegments: hi ? 8 : 4 });
      add(key, g.translate(0, 0, -(width - b * 2) / 2).rotateY(Math.PI / 2).translate(x, 0, 0), wear);
    },
    /** a turned part along the bore: profile of [z, radius] from the rear (larger z) to the front */
    turn(key, profile, y, { x = 0, seg = 0, wear = 1, sx = 1, sy = 1 } = {}) {
      const pts = profile.map(([z, r]) => new THREE.Vector2(r, -z));
      // each step of the profile is its own band, so the shading stays crisp at shoulders
      for (let i = 1; i < pts.length; i++) {
        const g = new THREE.LatheGeometry([pts[i - 1], pts[i]], seg || (hi ? 22 : 10));
        add(key, g.rotateX(-Math.PI / 2).scale(sx, sy, 1).translate(x, y, 0), wear);
      }
    },
    /** a plain rod with chamfered ends */
    rod(key, z0, z1, y, r, o = {}) {
      const c = Math.min(r * 0.25, 0.002);
      K.turn(key, [[z0, 0], [z0, r - c], [z0 - c, r], [z1 + c, r], [z1, r - c], [z1, 0]], y, o);
    },
    /** a pin or screw head standing out of a side face, with its slot */
    pin(x, y, z, r = 0.004) {
      const s = Math.sign(x) || 1;
      add('bright', new THREE.CylinderGeometry(r, r, 0.0024, hi ? 14 : 8).rotateZ(Math.PI / 2).translate(x, y, z), 0);
      if (hi) add('rubber', new THREE.BoxGeometry(0.0006, r * 1.5, r * 0.32).rotateX(0.7).translate(x + s * 0.0013, y, z), 0);
    },
    /** a slotted accessory rail on top (up = 1) or underneath */
    rail(z0, z1, y, width = 0.02, up = 1) {
      const n = Math.floor((z0 - z1) / 0.01), pts = [[z0, y], [z1, y]];
      for (let i = 0; i < n; i++) {
        const a = z1 + i * 0.01;
        pts.push([a, y + up * 0.0058], [a + 0.0056, y + up * 0.0058], [a + 0.0056, y + up * 0.0024], [a + 0.01, y + up * 0.0024]);
      }
      pts.push([z0, y + up * 0.0024]);
      K.side('alu', up > 0 ? pts : pts.reverse(), width, { bevel: 0.0012 });
    },
    /** raised or sunk ribs on a side face */
    ribs(key, count, x, y, z, step, w, h, d, rx = 0) { for (let i = 0; i < count; i++) K.box(key, w, h, d, x, y, z + i * step, { rx, r: 0.0006, wear: 0.4 }); },
    /** trigger and its guard: the guard runs from z0 (rear) to z1 under y */
    trigger(z0, z1, y, drop = 0.034, at = -0.024) {
      const curve = new THREE.CatmullRomCurve3([[z0, y], [z0 - 0.004, y - drop * 0.8], [z0 - 0.016, y - drop], [z1 + 0.012, y - drop], [z1, y - drop * 0.7], [z1, y]].map(([z, h]) => new THREE.Vector3(0, h, z)), false, 'catmullrom', 0.25);
      add('alu', new THREE.TubeGeometry(curve, hi ? 28 : 10, 0.0028, hi ? 8 : 5).scale(2.6, 1, 1));
      K.side('blued', [[at + 0.005, y], [at - 0.001, y - drop * 0.35], [at - 0.001, y - drop * 0.62], [at + 0.004, y - drop * 0.78], [at + 0.008, y - drop * 0.72], [at + 0.0055, y - drop * 0.5], [at + 0.007, y - drop * 0.3], [at + 0.012, y]], 0.0072, { bevel: 0.0018 });
    },
    /** a sling loop on a side */
    loop(x, y, z) { add('steel', new THREE.TorusGeometry(0.009, 0.0022, hi ? 8 : 5, hi ? 16 : 8).scale(1.3, 1, 1).rotateY(Math.PI / 2).translate(x, y, z)); },
    build(root) {
      const groups = {}, m = mats();
      if (!hi) { // seen from a few metres off: every finish in one draw, its colour in the vertices
        const list = [];
        for (const name in bins) for (const key in bins[name]) for (const g of bins[name][key]) {
          const at = name === 'SniperBolt' ? g.translate(...SNIPER_BOLT.pivot) : g, col = at.attributes.color, tone = m[key].color;
          for (let i = 0; i < col.count; i++) { const w = key === 'wood' ? 0.72 : 1; col.setXYZ(i, col.getX(i) * tone.r * w, col.getY(i) * tone.g * w, col.getZ(i) * tone.b * w); }
          list.push(at);
        }
        const mesh = new THREE.Mesh(mergeGeometries(list), m.far); mesh.castShadow = true; root.add(mesh);
        return groups;
      }
      for (const name in bins) {
        const parent = name ? groups[name] = root.add(Object.assign(new THREE.Group(), { name })).children.at(-1) : root;
        for (const key in bins[name]) {
          const list = bins[name][key], mesh = new THREE.Mesh(list.length > 1 ? mergeGeometries(list) : list[0], m[key]);
          mesh.frustumCulled = false; mesh.castShadow = true; parent.add(mesh);
        }
      }
      return groups;
    },
  };
  return K;
}

// ---------------------------------------------------------------- the guns
/** front post on a protected base, and at the rear a notch or a peep ring, the sight line at sh */
function irons(K, front, rear, frontBase, rearBase, sh, peep) {
  K.side('steel', [[front + 0.016, frontBase], [front + 0.007, frontBase + 0.011], [front - 0.007, frontBase + 0.011], [front - 0.016, frontBase]], 0.026);
  K.box('steel', 0.0046, sh - frontBase - 0.006, 0.004, 0, (sh + frontBase + 0.006) / 2, front, { r: 0.0007 });
  if (K.hi) K.box('bright', 0.003, 0.003, 0.0008, 0, sh - 0.0016, front + 0.0024, { r: 0.0002, wear: 0 });
  for (const x of [-0.0105, 0.0105]) K.side('steel', [[front + 0.007, frontBase + 0.008], [front + 0.004, sh + 0.004], [front - 0.004, sh + 0.004], [front - 0.007, frontBase + 0.008]], 0.0036, { x, bevel: 0.001 });
  K.side('steel', [[rear + 0.018, rearBase], [rear + 0.01, rearBase + 0.008], [rear - 0.01, rearBase + 0.008], [rear - 0.018, rearBase]], 0.028);
  if (peep) {
    // a flip-up sight: clamp on the rail, a protective ear each side of the ring and a windage drum
    K.box('steel', 0.03, 0.009, 0.034, 0, rearBase + 0.006, rear, { r: 0.0022 });
    for (const x of [-0.0138, 0.0138]) K.side('steel', [[rear + 0.015, rearBase + 0.008], [rear + 0.006, sh + 0.007], [rear - 0.005, sh + 0.007], [rear - 0.012, rearBase + 0.008]], 0.0046, { x, bevel: 0.0013 });
    K.add('steel', new THREE.CylinderGeometry(0.0052, 0.0052, 0.007, K.hi ? 18 : 8).rotateZ(Math.PI / 2).translate(0.019, sh - 0.012, rear));
    if (K.hi) {
      for (let i = 0; i < 9; i++) K.box('rubber', 0.0012, 0.0012, 0.0112, 0.0172 + i * 0.00046, sh - 0.012, rear, { r: 0.0003, wear: 0 });
      for (const x of [-0.0153, 0.0153]) for (const z of [-0.008, 0.009]) K.pin(x, rearBase + 0.006, rear + z, 0.0028);
    }
    K.box('steel', 0.01, sh - rearBase - 0.014, 0.008, 0, (sh + rearBase - 0.002) / 2, rear, { r: 0.002 });
    K.add('steel', new THREE.TorusGeometry(0.0084, 0.0024, K.hi ? 10 : 5, K.hi ? 32 : 10).translate(0, sh, rear), 0.4);
    // the soft rim of something too close to the eye to be in focus
    if (K.hi) K.add('haze', new THREE.TorusGeometry(0.0094, 0.0026, 8, 32).translate(0, sh, rear), 0);
  } else for (const x of [-0.0072, 0.0072]) K.box('steel', 0.0076, sh - rearBase - 0.006, 0.006, x, (sh + rearBase + 0.006) / 2, rear, { r: 0.001 });
  if (K.hi) for (const x of [-0.015, 0.015]) K.pin(x, rearBase + 0.005, rear, 0.0036);
}
/** a muzzle device with a real bore and side ports */
function muzzleDevice(K, z, y, r, len, ports = 3) {
  const bore = r * 0.45;
  K.turn('steel', [[z + len, r * 0.8], [z + len - 0.004, r], [z + 0.002, r], [z, r - 0.0016], [z, bore], [z + 0.03, bore * 0.9]], y);
  K.turn('rubber', [[z + 0.03, bore * 0.9], [z + 0.031, 0]], y);
  if (K.hi) for (let i = 0; i < ports; i++) for (const x of [-r * 0.96, r * 0.96]) K.box('rubber', 0.0024, r * 0.9, 0.006, x, y + 0.001, z + 0.012 + i * 0.011, { r: 0.0008, wear: 0 });
}
function ejectionPort(K, x, y, z, len, h) {
  K.box('rubber', 0.002, h, len, x, y, z, { r: 0.0007, wear: 0 });
  if (!K.hi) return;
  K.box('bright', 0.0016, h * 0.55, len * 0.8, x + 0.0004, y, z, { r: 0.0006, wear: 0 }); // the carrier behind it
  K.box('steel', 0.0028, h * 0.5, len * 1.04, x + 0.002, y - h * 0.78, z, { rz: 0.5, r: 0.001 }); // dust cover, hanging open
  K.turn('steel', [[z + len * 0.55, 0.0016], [z - len * 0.55, 0.0016]], y - h * 0.55, { x: x + 0.0012, seg: 8 });
}

const BUILD = {
  ar(K, { muzzle: [, by, mz], sightHeight: sh }) {
    // upper and lower receiver
    K.side('alu', [[0.055, 0.062], [0.055, 0.082], [0.022, 0.104], [-0.15, 0.104], [-0.165, 0.096], [-0.165, 0.062]], 0.038);
    K.side('alu', [[0.06, 0.064], [-0.17, 0.064], [-0.17, 0.03], [-0.1, 0.026], [-0.095, 0.012], [-0.03, 0.012], [-0.014, 0.022], [0.03, 0.024], [0.06, 0.04]], 0.034);
    K.rail(0.022, -0.16, 0.103, 0.019);
    ejectionPort(K, 0.0196, 0.083, -0.07, 0.056, 0.016);
    // the left flank, which the eye looks along: the parting line of the receivers, a stiffening rib and its screws
    K.box('rubber', 0.0012, 0.0016, 0.2, -0.0192, 0.0642, -0.056, { r: 0.0004, wear: 0 });
    K.box('alu', 0.0034, 0.0052, 0.15, -0.019, 0.0925, -0.075, { r: 0.0012 });
    if (K.hi) {
      for (const z of [0.006, -0.042, -0.128]) K.pin(-0.0196, 0.078, z, 0.0034);
      K.box('steel', 0.0026, 0.011, 0.034, -0.0192, 0.077, -0.09, { r: 0.0012 });
      for (let i = 0; i < 4; i++) K.box('rubber', 0.001, 0.008, 0.0022, -0.0206, 0.077, -0.101 + i * 0.0072, { r: 0.0003, wear: 0 });
      K.add('steel', new THREE.CylinderGeometry(0.0062, 0.0062, 0.0036, 20).rotateZ(Math.PI / 2).translate(-0.0198, 0.079, 0.028));
      K.add('rubber', new THREE.CylinderGeometry(0.0034, 0.0034, 0.001, 16).rotateZ(Math.PI / 2).translate(-0.0217, 0.079, 0.028), 0);
    }
    // the rear charging handle and its latch, right under the eye
    K.box('alu', 0.012, 0.007, 0.03, 0, 0.089, 0.048, { r: 0.0022 });
    K.box('alu', 0.05, 0.008, 0.011, 0, 0.089, 0.063, { r: 0.0026 });
    if (K.hi) { K.box('steel', 0.011, 0.01, 0.016, -0.028, 0.089, 0.061, { r: 0.002 }); for (let i = 0; i < 4; i++) K.box('rubber', 0.0012, 0.0012, 0.009, -0.0305 + i * 0.0026, 0.0943, 0.06, { r: 0.0003, wear: 0 }); }
    K.side('alu', [[-0.02, 0.07], [-0.028, 0.09], [-0.042, 0.09], [-0.046, 0.07]], 0.008, { x: 0.021 }); // case deflector
    for (const [x, y, z] of [[0.018, 0.038, 0.022], [-0.018, 0.038, 0.022], [0.018, 0.05, -0.15], [-0.018, 0.05, -0.15], [-0.018, 0.046, -0.03]]) K.pin(x, y, z);
    if (K.hi) { // selector, magazine release, bolt catch
      K.box('steel', 0.003, 0.006, 0.022, -0.019, 0.05, 0.004, { rx: -0.5, r: 0.001 });
      K.box('steel', 0.004, 0.012, 0.012, 0.019, 0.042, -0.1, { r: 0.0016 });
      K.box('steel', 0.003, 0.02, 0.008, -0.019, 0.07, -0.11);
    }
    // grip: raked, with a textured panel each side
    K.side('poly', [[0.028, 0.022], [0.052, -0.07], [0.047, -0.078], [0.012, -0.076], [0.008, -0.066], [-0.004, -0.014], [-0.012, 0.022]], 0.029, { bevel: 0.008 });
    if (K.hi) for (const x of [-0.0147, 0.0147]) for (let i = 0; i < 7; i++) K.box('rubber', 0.0014, 0.003, 0.024, x, -0.008 - i * 0.0095, 0.016 + i * 0.0026, { rx: 0.25, r: 0.0005, wear: 0 });
    K.trigger(-0.008, -0.064, 0.02);
    K.part('Magazine', () => {
      K.side('steel', [[-0.108, 0.03], [-0.105, -0.04], [-0.118, -0.118], [-0.13, -0.146], [-0.186, -0.128], [-0.176, -0.1], [-0.168, -0.035], [-0.168, 0.03]], 0.024, { bevel: 0.004 });
      if (K.hi) for (const x of [-0.0122, 0.0122]) for (const dz of [0.012, 0.03]) K.side('steel', [[-0.122 - dz, 0.008], [-0.124 - dz, -0.045], [-0.135 - dz, -0.11], [-0.139 - dz, -0.108], [-0.129 - dz, -0.045], [-0.127 - dz, 0.008]], 0.0022, { x, bevel: 0.0008 });
      K.side('poly', [[-0.127, -0.14], [-0.134, -0.156], [-0.191, -0.137], [-0.185, -0.123]], 0.029, { bevel: 0.003 });
    });
    // handguard: slim, railed above and below, slotted
    K.side('alu', [[-0.166, 0.056], [-0.176, 0.102], [-0.352, 0.102], [-0.362, 0.092], [-0.362, 0.064], [-0.35, 0.056]], 0.036, { bevel: 0.008 });
    K.rail(-0.168, -0.35, 0.101, 0.018);
    K.rail(-0.178, -0.345, 0.0575, 0.018, -1);
    if (K.hi) for (const x of [-0.0182, 0.0182]) for (let i = 0; i < 5; i++) K.box('rubber', 0.0014, 0.01, 0.022, x, by + 0.001, -0.194 - i * 0.033, { r: 0.0006, wear: 0 });
    K.turn('steel', [[-0.16, 0.017], [-0.172, 0.017], [-0.172, 0.012]], by);
    // barrel, gas block and tube
    K.turn('blued', [[-0.35, 0.0105], [-0.41, 0.0105], [-0.416, 0.0085], [mz + 0.045, 0.0085]], by);
    K.box('steel', 0.024, 0.03, 0.03, 0, by + 0.003, -0.43);
    K.rod('blued', -0.35, -0.43, by + 0.021, 0.0035);
    if (K.hi) for (const z of [-0.422, -0.438]) K.pin(0.012, by - 0.002, z, 0.003);
    muzzleDevice(K, mz, by, 0.0125, 0.05);
    // charging handle on the left, where the hand takes it
    K.part('Bolt', () => {
      K.box('steel', 0.016, 0.009, 0.014, -0.024, 0.092, -0.11, { r: 0.0025 });
      K.box('steel', 0.006, 0.012, 0.022, -0.031, 0.092, -0.108, { r: 0.002 });
      if (K.hi) K.ribs('steel', 4, -0.0345, 0.092, -0.115, 0.0045, 0.0012, 0.011, 0.0018);
    });
    // stock on its buffer tube
    K.part('Butt', () => {
      // the back of the receiver: the ring the stock tube screws into, its latch and the take-down pin head
      K.turn('steel', [[0.068, 0], [0.068, 0.012], [0.064, 0.0165], [0.055, 0.0165]], by);
      if (K.hi) { K.turn('rubber', [[0.0686, 0], [0.0685, 0.006]], by, { seg: 14 }); K.box('steel', 0.018, 0.008, 0.006, 0, 0.084, 0.056, { r: 0.0015 }); K.box('rubber', 0.03, 0.002, 0.001, 0, 0.064, 0.0553, { r: 0.0003, wear: 0 }); }
      K.turn('alu', [[0.2, 0.0145], [0.058, 0.0145]], by);
      K.turn('steel', [[0.07, 0.018], [0.058, 0.018]], by, { seg: 8 });
      K.side('poly', [[0.12, 0.062], [0.13, 0.1], [0.265, 0.103], [0.27, -0.012], [0.235, -0.014], [0.16, 0.052]], 0.034, { bevel: 0.006, holes: [[[0.19, 0.052], [0.245, 0.012], [0.245, 0.058]]] });
      K.box('rubber', 0.036, 0.118, 0.014, 0, 0.045, 0.275, { r: 0.004 });
      if (K.hi) K.ribs('rubber', 7, 0, -0.002, 0.283, 0, 0.03, 0.0035, 0.002);
      K.loop(-0.019, 0.02, 0.238);
    });
    K.loop(-0.019, 0.066, -0.345);
    irons(K, -0.4, 0.012, 0.09, 0.108, sh, true);
    K.box('steel', 0.018, 0.012, 0.036, 0, 0.09, -0.392); // the front sight's clamp on the barrel
  },

  smg(K, { muzzle: [, by, mz], sightHeight: sh }) {
    K.side('alu', [[0.055, 0.072], [0.055, 0.1], [0.018, 0.128], [-0.11, 0.128], [-0.11, 0.072]], 0.038, { bevel: 0.006 });
    K.side('poly', [[0.05, 0.076], [-0.105, 0.076], [-0.105, 0.05], [-0.05, 0.042], [0.02, 0.042], [0.05, 0.056]], 0.033, { bevel: 0.004 });
    // fore-end where the support hand wraps
    K.side('poly', [[-0.108, 0.067], [-0.108, 0.129], [-0.215, 0.129], [-0.226, 0.118], [-0.226, 0.08], [-0.214, 0.067]], 0.052, { bevel: 0.012 });
    K.side('poly', [[-0.2, 0.068], [-0.205, 0.052], [-0.222, 0.05], [-0.226, 0.07]], 0.03); // hand stop
    if (K.hi) for (const x of [-0.0262, 0.0262]) K.ribs('rubber', 6, x, 0.096, -0.2, 0.014, 0.0016, 0.036, 0.005);
    K.rail(0.018, -0.205, 0.127, 0.019);
    ejectionPort(K, 0.0196, 0.103, -0.04, 0.045, 0.018);
    K.box('rubber', 0.0012, 0.0016, 0.15, -0.0192, 0.0755, -0.028, { r: 0.0004, wear: 0 });
    K.box('alu', 0.0034, 0.0052, 0.11, -0.019, 0.117, -0.045, { r: 0.0012 });
    if (K.hi) {
      for (const z of [0.012, -0.036, -0.095]) K.pin(-0.0196, 0.102, z, 0.0034);
      K.box('steel', 0.0026, 0.012, 0.03, -0.0192, 0.099, -0.066, { r: 0.0012 });
      for (let i = 0; i < 4; i++) K.box('rubber', 0.001, 0.008, 0.0022, -0.0206, 0.099, -0.076 + i * 0.0066, { r: 0.0003, wear: 0 });
    }
    for (const [x, y, z] of [[0.019, 0.085, 0.035], [-0.019, 0.085, 0.035], [0.019, 0.085, -0.092], [-0.019, 0.085, -0.092], [-0.017, 0.062, -0.04]]) K.pin(x, y, z);
    if (K.hi) K.box('steel', 0.003, 0.007, 0.02, -0.018, 0.064, -0.002, { rx: -0.6, r: 0.001 });
    // grip holding the magazine
    K.side('poly', [[0.024, 0.046], [0.027, -0.045], [0.02, -0.052], [-0.015, -0.052], [-0.018, -0.045], [-0.016, 0.046]], 0.033, { bevel: 0.007 });
    if (K.hi) for (const x of [-0.0167, 0.0167]) K.ribs('rubber', 6, x, 0.004, -0.008, 0.0055, 0.0014, 0.07, 0.0025, 0.08);
    K.trigger(-0.016, -0.07, 0.042);
    K.part('Magazine', () => {
      K.side('steel', [[0.017, 0.02], [0.02, -0.142], [-0.012, -0.142], [-0.012, 0.02]], 0.022, { bevel: 0.003 });
      if (K.hi) for (const x of [-0.0112, 0.0112]) K.ribs('steel', 2, x, -0.095, -0.004, 0.014, 0.002, 0.08, 0.004);
      K.box('poly', 0.028, 0.013, 0.042, 0, -0.147, 0.004, { r: 0.004 });
    });
    K.turn('blued', [[-0.22, 0.0095], [mz + 0.036, 0.0095]], by);
    muzzleDevice(K, mz, by, 0.0135, 0.04, 2);
    K.part('Bolt', () => {
      K.box('steel', 0.012, 0.008, 0.012, -0.023, 0.123, -0.03, { r: 0.002 });
      K.box('steel', 0.006, 0.011, 0.018, -0.029, 0.123, -0.03, { r: 0.002 });
    });
    K.part('Butt', () => {
      for (const x of [-0.013, 0.013]) K.turn('steel', [[0.235, 0.0042], [0.052, 0.0042]], 0.104, { x, seg: 10 });
      K.side('poly', [[0.228, 0.122], [0.252, 0.124], [0.258, 0.02], [0.238, 0.014], [0.232, 0.07]], 0.036, { bevel: 0.005 });
      K.box('rubber', 0.038, 0.108, 0.008, 0, 0.069, 0.259, { r: 0.003 });
    });
    K.loop(-0.02, 0.1, 0.045); K.loop(-0.028, 0.092, -0.212);
    irons(K, -0.19, 0.004, 0.132, 0.132, sh, true);
  },

  shotgun(K, { muzzle: [, by, mz], sightHeight: sh }) {
    K.side('steel', [[0.052, 0.014], [0.05, 0.05], [-0.004, 0.09], [-0.165, 0.09], [-0.17, 0.082], [-0.17, 0.012], [-0.16, 0.006], [-0.02, 0.006], [0.02, 0.004]], 0.038, { bevel: 0.007 });
    ejectionPort(K, 0.0196, 0.062, -0.09, 0.07, 0.022);
    if (K.hi) K.box('rubber', 0.022, 0.003, 0.085, 0, 0.0062, -0.115, { r: 0.001, wear: 0 }); // loading port
    for (const [x, y, z] of [[0.019, 0.028, 0.012], [-0.019, 0.028, 0.012], [0.019, 0.024, -0.15], [-0.019, 0.024, -0.15]]) K.pin(x, y, z);
    if (K.hi) K.box('steel', 0.006, 0.006, 0.014, 0.012, 0.004, -0.068, { r: 0.002 }); // slide release
    K.trigger(-0.008, -0.068, 0.008, 0.032);
    // barrel, magazine tube, band and rib
    K.turn('blued', [[-0.165, 0.0135], [mz + 0.006, 0.0125], [mz, 0.0122], [mz, 0.0092], [mz + 0.05, 0.009]], by);
    K.turn('rubber', [[mz + 0.05, 0.009], [mz + 0.051, 0]], by);
    K.turn('blued', [[-0.165, 0.0155], [-0.6, 0.0155]], 0.037);
    K.turn('steel', [[-0.6, 0.0175], [-0.604, 0.018], [-0.628, 0.018], [-0.634, 0.012], [-0.636, 0]], 0.037, { seg: K.hi ? 24 : 10 });
    K.side('steel', [[-0.575, 0.025], [-0.575, 0.086], [-0.597, 0.086], [-0.597, 0.025]], 0.03, { bevel: 0.004 });
    K.box('steel', 0.0075, 0.0045, mz * -1 - 0.176, 0, by + 0.0145, (mz - 0.17) / 2, { r: 0.001 });
    if (K.hi) K.ribs('steel', 16, 0, by + 0.0122, mz + 0.03, 0.032, 0.004, 0.003, 0.006);
    K.side('steel', [[mz + 0.075, by + 0.012], [mz + 0.034, sh - 0.012], [mz + 0.024, sh - 0.012], [mz + 0.018, by + 0.012]], 0.008, { bevel: 0.0015 });
    K.add('brass', new THREE.SphereGeometry(0.0038, 12, 8).translate(0, sh, mz + 0.03), 0);
    K.box('steel', 0.0022, sh - by - 0.016, 0.004, 0, (sh + by + 0.014) / 2, mz + 0.03, { r: 0.0007 });
    K.side('steel', [[0.02, 0.087], [0.012, 0.095], [-0.014, 0.095], [-0.024, 0.087]], 0.024, { bevel: 0.002 }); // notch rear sight
    for (const x of [-0.0064, 0.0064]) K.box('steel', 0.0065, sh - 0.094, 0.007, x, (sh + 0.094) / 2 - 0.001, 0.0, { r: 0.0009 });
    // the pump: a ribbed fore-end round the tube, on two action bars
    K.part('Pump', () => {
      const profile = [[-0.19, 0.022], [-0.196, 0.0305]];
      for (let z = -0.21; z > -0.35; z -= 0.018) profile.push([z, 0.0305], [z - 0.002, 0.0268], [z - 0.008, 0.0268], [z - 0.01, 0.0305]);
      profile.push([-0.362, 0.0305], [-0.37, 0.022]);
      K.turn('wood', profile, 0.029, { sx: 0.95, sy: 1.04 });
      for (const x of [-0.0165, 0.0165]) K.box('steel', 0.003, 0.01, 0.07, x, 0.03, -0.165, { r: 0.001 });
    });
    // stock with a pistol wrist
    K.part('Butt', () => {
      K.side('wood', [[0.046, 0.072], [0.09, 0.062], [0.13, 0.05], [0.335, 0.046], [0.342, -0.07], [0.3, -0.072], [0.11, -0.022], [0.07, -0.05], [0.046, -0.052], [0.03, -0.01], [0.04, 0.012]], 0.036, { bevel: 0.011 });
      K.box('rubber', 0.038, 0.122, 0.018, 0, -0.012, 0.348, { r: 0.005 });
      if (K.hi) for (const x of [-0.0182, 0.0182]) K.ribs('rubber', 6, x, -0.018, 0.052, 0.006, 0.0012, 0.032, 0.0022, 0.45);
      K.loop(-0.018, -0.03, 0.29);
    });
    K.loop(-0.02, 0.036, -0.6);
  },

  dmr(K, { muzzle: [, by, mz], sightHeight: sh }) {
    K.side('tan', [[0.07, 0.092], [0.07, 0.15], [-0.13, 0.15], [-0.13, 0.092]], 0.042, { bevel: 0.006 });
    K.side('tan', [[0.072, 0.094], [-0.135, 0.094], [-0.2, 0.08], [-0.198, 0.03], [-0.125, 0.026], [-0.11, 0.042], [-0.01, 0.042], [0.022, 0.03], [0.072, 0.052]], 0.04, { bevel: 0.005 });
    K.rail(0.065, -0.128, 0.149, 0.02);
    ejectionPort(K, 0.0216, 0.122, -0.07, 0.07, 0.022);
    for (const [x, y, z] of [[0.021, 0.064, 0.038], [-0.021, 0.064, 0.038], [0.021, 0.068, -0.19], [-0.021, 0.068, -0.19], [-0.021, 0.11, 0.02]]) K.pin(x, y, z, 0.0048);
    if (K.hi) { K.box('steel', 0.003, 0.007, 0.024, -0.022, 0.07, 0.01, { rx: -0.5, r: 0.001 }); K.box('steel', 0.004, 0.014, 0.012, 0.022, 0.056, -0.11, { r: 0.0016 }); }
    K.side('poly', [[0.022, 0.044], [0.052, -0.06], [0.047, -0.07], [0.012, -0.068], [0.008, -0.058], [-0.006, 0], [-0.014, 0.044]], 0.031, { bevel: 0.009 });
    if (K.hi) for (const x of [-0.0157, 0.0157]) for (let i = 0; i < 6; i++) K.box('rubber', 0.0014, 0.0032, 0.025, x, 0.01 - i * 0.0105, 0.012 + i * 0.003, { rx: 0.27, r: 0.0005, wear: 0 });
    K.trigger(-0.01, -0.092, 0.042);
    K.part('Magazine', () => {
      K.side('steel', [[-0.124, 0.06], [-0.128, -0.075], [-0.2, -0.066], [-0.194, 0.06]], 0.028, { bevel: 0.004 });
      if (K.hi) for (const x of [-0.0142, 0.0142]) K.ribs('steel', 3, x, -0.012, -0.182, 0.018, 0.002, 0.09, 0.004);
      K.side('poly', [[-0.12, -0.072], [-0.122, -0.09], [-0.205, -0.08], [-0.204, -0.063]], 0.034);
    });
    K.side('tan', [[-0.132, 0.094], [-0.132, 0.15], [-0.37, 0.15], [-0.382, 0.138], [-0.382, 0.102], [-0.368, 0.093]], 0.047, { bevel: 0.01 });
    K.rail(-0.134, -0.365, 0.149, 0.019);
    K.rail(-0.3, -0.37, 0.0945, 0.018, -1);
    if (K.hi) for (const x of [-0.0236, 0.0236]) for (let i = 0; i < 6; i++) K.box('rubber', 0.0016, 0.011, 0.024, x, by + 0.004, -0.165 - i * 0.036, { r: 0.0007, wear: 0 });
    K.turn('blued', [[-0.38, 0.0135], [-0.46, 0.0135], [-0.468, 0.0108], [mz + 0.058, 0.0098]], by);
    K.box('steel', 0.028, 0.03, 0.03, 0, by + 0.004, -0.47);
    K.rod('blued', -0.38, -0.47, by + 0.022, 0.0042);
    muzzleDevice(K, mz, by, 0.0145, 0.065, 4);
    K.part('Bolt', () => {
      K.box('steel', 0.018, 0.009, 0.012, -0.029, 0.15, -0.06, { r: 0.0025 });
      K.turn('steel', [[-0.052, 0.0072], [-0.07, 0.0072], [-0.071, 0]], 0.15, { x: -0.037, seg: 12 });
    });
    K.part('Butt', () => {
      K.side('tan', [[0.072, 0.094], [0.072, 0.146], [0.27, 0.146], [0.275, 0.004], [0.235, 0.002], [0.11, 0.084]], 0.036, { bevel: 0.007, holes: [[[0.17, 0.088], [0.245, 0.034], [0.245, 0.098]]] });
      K.box('poly', 0.03, 0.022, 0.11, 0, 0.158, 0.17, { r: 0.008 }); // cheek rest
      for (const z of [0.135, 0.205]) K.turn('steel', [[z + 0.005, 0.0035], [z - 0.005, 0.0035]], 0.148, { seg: 8 });
      K.box('rubber', 0.04, 0.15, 0.018, 0, 0.074, 0.282, { r: 0.005 });
      if (K.hi) K.ribs('rubber', 8, 0, 0.012, 0.292, 0, 0.032, 0.004, 0.002);
      K.loop(-0.02, 0.03, 0.24);
    });
    K.loop(-0.024, 0.11, -0.35);
    scope(K, sh, 0.05, -0.19, 0.155, 0.014);
  },

  pistol(K, { muzzle: [, by, mz], sightHeight: sh }) {
    const top = 0.094;
    K.part('Slide', () => {
      K.side('blued', [[0.034, 0.066], [0.032, top - 0.004], [0.026, top], [mz + 0.014, top], [mz + 0.003, top - 0.007], [mz + 0.003, 0.066]], 0.027, { bevel: 0.0045 });
      if (K.hi) for (const x of [-0.0137, 0.0137]) { K.ribs('rubber', 7, x, 0.08, -0.002, 0.0045, 0.0012, 0.02, 0.0018, -0.25); K.ribs('rubber', 4, x, 0.08, mz + 0.018, 0.0045, 0.0012, 0.018, 0.0018, -0.25); }
      K.box('rubber', 0.012, 0.0016, 0.036, 0.006, top - 0.0002, -0.06, { r: 0.0005, wear: 0 }); // ejection port
      K.box('bright', 0.008, 0.0014, 0.03, 0.006, top + 0.0002, -0.06, { r: 0.0004, wear: 0 });
      K.box('rubber', 0.0016, 0.012, 0.036, 0.0134, top - 0.008, -0.06, { r: 0.0005, wear: 0 });
      // sights: a notch at the rear, a blade with a red dot in front
      for (const x of [-0.0066, 0.0066]) K.box('steel', 0.0068, sh - top + 0.002, 0.008, x, (sh + top - 0.002) / 2, 0.022, { r: 0.0008 });
      K.box('steel', 0.0032, sh - top + 0.002, 0.007, 0, (sh + top - 0.002) / 2, mz + 0.02, { r: 0.0008 });
      if (K.hi) K.box('red', 0.0018, 0.0018, 0.0006, 0, sh - 0.0022, mz + 0.0237, { r: 0.0002, wear: 0 });
      K.turn('steel', [[mz + 0.004, 0.0078], [mz, 0.0074], [mz, 0.0048], [mz + 0.02, 0.0046]], by);
      K.turn('rubber', [[mz + 0.02, 0.0046], [mz + 0.021, 0]], by);
    });
    // frame and grip
    K.side('poly', [[0.03, 0.068], [mz + 0.008, 0.068], [mz + 0.008, 0.052], [-0.075, 0.048], [-0.07, 0.03], [-0.02, 0.028], [-0.012, 0.012], [-0.001, -0.046], [0.04, -0.04], [0.031, 0.016], [0.03, 0.044], [0.042, 0.062]], 0.026, { bevel: 0.006 });
    K.rail(-0.082, mz + 0.014, 0.053, 0.019, -1);
    if (K.hi) for (const x of [-0.0132, 0.0132]) for (let i = 0; i < 6; i++) K.box('rubber', 0.0012, 0.0028, 0.022, x, 0.004 - i * 0.0075, 0.012 + i * 0.0017, { rx: 0.22, r: 0.0004, wear: 0 });
    K.trigger(-0.012, -0.07, 0.032, 0.032, -0.028);
    for (const x of [-0.0134, 0.0134]) K.pin(x, 0.056, -0.04, 0.003);
    if (K.hi) { K.box('steel', 0.0024, 0.006, 0.026, -0.014, 0.058, -0.02, { r: 0.001 }); K.box('steel', 0.003, 0.009, 0.009, -0.014, 0.03, -0.008, { r: 0.0015 }); }
    K.part('Magazine', () => {
      K.side('steel', [[-0.004, 0.02], [0.008, -0.05], [0.032, -0.046], [0.022, 0.02]], 0.018, { bevel: 0.002 });
      K.side('poly', [[-0.003, -0.045], [-0.001, -0.056], [0.042, -0.049], [0.04, -0.039]], 0.029, { bevel: 0.004 });
    });
  },

  sniper(K, { muzzle: [, by, mz], sightHeight: sh }) {
    // stock: fore-end and action bed with the grip, then the comb and butt
    K.side('wood', [[-0.4, 0.012], [-0.4, 0.047], [-0.36, 0.05], [-0.08, 0.05], [0.04, 0.047], [0.098, 0.03], [0.096, 0.004], [0.052, -0.066], [0.01, -0.072], [0.004, -0.044], [0.002, -0.004], [-0.02, 0.004], [-0.14, 0.002], [-0.2, 0.004]], 0.044, { bevel: 0.012 });
    K.part('Butt', () => {
      K.side('wood', [[0.094, 0.032], [0.16, 0.052], [0.32, 0.05], [0.325, -0.072], [0.27, -0.074], [0.094, -0.004]], 0.044, { bevel: 0.012 });
      K.box('poly', 0.046, 0.128, 0.008, 0, -0.011, 0.328, { r: 0.002 });
      K.box('rubber', 0.046, 0.128, 0.014, 0, -0.011, 0.339, { r: 0.005 });
      if (K.hi) K.ribs('rubber', 8, 0, -0.062, 0.347, 0, 0.036, 0.004, 0.002);
      K.loop(0, -0.076, 0.25);
    });
    if (K.hi) {
      for (const x of [-0.0224, 0.0224]) { // chequering on grip and fore-end
        K.ribs('rubber', 6, x, -0.03, 0.022, 0.0075, 0.0008, 0.05, 0.0016, 0.55);
        K.ribs('rubber', 12, x, 0.022, -0.33, 0.009, 0.0008, 0.028, 0.0016, 0.55);
      }
      for (const [y, z] of [[0.028, 0.07], [0.02, -0.1]]) K.pin(0.0228, y, z, 0.0055);
    }
    K.trigger(-0.006, -0.066, 0.006, 0.03);
    // receiver and barrel
    K.turn('steel', [[0.066, 0.0205], [0.058, 0.022], [-0.17, 0.022], [-0.176, 0.0165], [-0.19, 0.0165]], 0.064);
    ejectionPort(K, 0.0212, 0.068, -0.06, 0.06, 0.018);
    K.turn('blued', [[-0.186, 0.0142], [-0.3, 0.013], [mz + 0.07, 0.0096]], 0.064);
    if (K.hi) for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3 + 0.5; K.add('rubber', new THREE.BoxGeometry(0.0022, 0.0022, 0.3).translate(Math.cos(a) * 0.0118, 0.064 + Math.sin(a) * 0.0118, -0.48), 0); } // flutes
    muzzleDevice(K, mz, by, 0.0155, 0.072, 4);
    scope(K, sh, 0.095, -0.255, 0.085, 0.022);
    // magazine
    K.part('Magazine', () => {
      K.side('steel', [[-0.062, 0.012], [-0.064, -0.04], [-0.134, -0.04], [-0.132, 0.012]], 0.03, { bevel: 0.003 });
      K.side('poly', [[-0.058, -0.038], [-0.06, -0.048], [-0.14, -0.048], [-0.138, -0.038]], 0.036);
    });
    // the bolt: turns about the bore and draws back. Its handle points out and down on the right
    K.part('SniperBolt', () => {
      K.turn('bright', [[0.045, 0.0105], [-0.07, 0.0105]], 0);
      K.turn('steel', [[0.082, 0], [0.08, 0.009], [0.066, 0.014], [0.043, 0.014]], 0);
      const dir = new THREE.Vector3(Math.cos(SNIPER_BOLT.angle), Math.sin(SNIPER_BOLT.angle), 0), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const stem = new THREE.CylinderGeometry(0.0052, 0.0064, SNIPER_BOLT.arm, K.hi ? 12 : 7).translate(0, SNIPER_BOLT.arm / 2, 0).applyQuaternion(q);
      K.add('bright', stem, 0);
      K.add('poly', new THREE.SphereGeometry(0.0128, K.hi ? 18 : 8, K.hi ? 12 : 6).translate(dir.x * SNIPER_BOLT.arm, dir.y * SNIPER_BOLT.arm, 0), 0);
    });
  },
};

/** A scope on two rings: eyepiece at z0, objective at z1, mounts down to `base`, bell radius. */
function scope(K, y, z0, z1, base, bell) {
  const r = 0.0135, mid = (z0 + z1) / 2;
  K.turn('alu', [[z0, r], [z0, r + 0.0042], [z0 - 0.03, r + 0.0042], [z0 - 0.04, r + 0.001], [z0 - 0.06, r], [z1 + 0.075, r], [z1 + 0.045, bell], [z1, bell], [z1, bell - 0.003]], y);
  K.turn('lens', [[z1 + 0.008, bell - 0.0035], [z1 + 0.005, 0]], y);
  K.turn('alu', [[z0, r + 0.001], [z0 + 0.001, r + 0.0042], [z0, r + 0.0042]], y);
  K.turn('lens', [[z0 - 0.004, 0], [z0 - 0.001, r + 0.001]], y);
  if (K.hi) K.turn('rubber', [[z0 - 0.008, r + 0.0046], [z0 - 0.024, r + 0.0046]], y); // zoom ring
  // turrets with knurled caps
  const cap = (dx, dy) => {
    const g = new THREE.CylinderGeometry(0.0105, 0.0105, 0.016, K.hi ? 26 : 10, 1);
    if (K.hi) { const P = g.attributes.position; for (let i = 0; i < P.count; i++) { const a = Math.atan2(P.getZ(i), P.getX(i)), k = Math.round(a / (Math.PI * 2) * 26) % 2 ? 0.9 : 1; P.setX(i, P.getX(i) * k); P.setZ(i, P.getZ(i) * k); } g.computeVertexNormals(); }
    if (dx) g.rotateZ(-Math.PI / 2);
    K.add('alu', g.translate(dx * 0.022, y + dy * 0.022, mid + 0.01));
    if (K.hi) K.add('bright', new THREE.CylinderGeometry(0.004, 0.004, 0.0018, 10).rotateZ(dx ? -Math.PI / 2 : 0).translate(dx * 0.0308, y + dy * 0.0308, mid + 0.01), 0);
  };
  cap(0, 1); cap(1, 0);
  K.box('alu', 0.03, 0.03, 0.03, 0, y, mid + 0.01, { r: 0.008 });
  for (const z of [mid + 0.065, mid - 0.055]) {
    K.turn('steel', [[z + 0.009, r], [z + 0.008, r + 0.0036], [z - 0.008, r + 0.0036], [z - 0.009, r]], y);
    K.box('steel', 0.018, y - r - base, 0.016, 0, (y - r + base) / 2, z, { r: 0.002 });
    K.box('steel', 0.028, 0.007, 0.02, 0, base + 0.003, z, { r: 0.002 });
    if (K.hi) K.pin(0.0145, base + 0.003, z, 0.0032);
  }
}

const built = {};
/**
 * A gun as { object3D, muzzle, sightHeight, parts, butt(aimed) }. hi: full first-person detail with its moving parts;
 * without it a light copy for bots and loot. Geometry is shared between copies.
 */
export function buildGun(id, hi) {
  const spec = GUN_SPECS[id], key = id + hi;
  if (!built[key]) {
    const root = new THREE.Group(), K = kit(hi);
    BUILD[id](K, spec);
    const groups = K.build(root);
    if (groups.SniperBolt) groups.SniperBolt.position.fromArray(SNIPER_BOLT.pivot);
    let triangles = 0;
    root.traverse(o => { if (o.isMesh) triangles += o.geometry.attributes.position.count / 3; });
    built[key] = { root, triangles };
  }
  const object3D = built[key].root.clone(), parts = {};
  for (const o of object3D.children) if (o.isGroup && o.name !== 'Butt') parts[o.name] = o;
  const butt = object3D.children.find(o => o.name === 'Butt');
  const muzzle = new THREE.Object3D(); muzzle.position.fromArray(spec.muzzle); object3D.add(muzzle);
  return {
    object3D, muzzle, sightHeight: spec.sightHeight, parts: hi ? parts : {}, loaded: true, triangles: built[key].triangles,
    /** aimed, the stock is beside the eye: drop it from view */
    butt(aimed) { if (butt) butt.visible = !aimed; },
  };
}

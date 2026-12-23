// The only place that knows what things look and sound like. Game logic talks to these getters;
// phase 2 fills in MANIFEST URLs and nothing else has to change.
// A null url means "use the procedural placeholder" and nothing is fetched.
import * as THREE from 'three';
import { createSoldier } from './soldier.js';
import { mixamoArm } from './viewarms.js';
import { buildGun, GUN_SPECS } from './guns.js';
export { SNIPER_BOLT } from './guns.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import * as audio from './audio.js';
import { rng, clamp, damp } from './util.js';
import { initSurfaces, surface, lookFor } from './surface.js';

const M = 'assets/models/', E = M + 'env/', PR = M + 'props/', TX = 'assets/textures/', AU = 'assets/audio/';
const tex = (id, repeat, ao = true) => ({ map: TX + id + '/diff.jpg', normalMap: TX + id + '/nor.jpg', roughnessMap: ao ? TX + id + '/arm.jpg' : null, repeat });
const mp3 = (...names) => names.map(n => AU + n + '.mp3');
export const MANIFEST = {
  soldier: M + 'character/soldier_mx.glb',
  // fallback soldier. It faces +Z; yawOffset turns it to the game's -Z
  character: { url: M + 'character/soldier.glb', scale: 1, yawOffset: Math.PI, height: 1.8, clipPrefix: 'CharacterArmature|',
    clips: { idle: 'Idle', idleGun: 'Idle_Gun', fire: 'Idle_Gun_Shoot', walk: 'Walk', run: 'Run', back: 'Run_Back', left: 'Run_Left', right: 'Run_Right', hit: 'HitRecieve', death: 'Death' } },
  // the guns are modelled in code (guns.js): muzzle and sight height are metres from the trigger grip
  weapons: GUN_SPECS,
  props: {
    rock: { url: PR + 'rock_07/rock_07_1k.gltf', size: [2, 1.7, 2], decimate: 900 },
    rock2: { url: PR + 'rock_09/rock_09_1k.gltf', size: [2, 1.4, 2], decimate: 900 },
    crate: { url: PR + 'wooden_crate_02/wooden_crate_02_1k.gltf', cube: true, decimate: 1100 },
    barrel: { url: PR + 'barrel_03/barrel_03_1k.gltf', scale: 1.18 },
    milcrate: { url: PR + 'old_military_crate/old_military_crate_1k.gltf', scale: 1, decimate: 4000 },
    barrier: { url: PR + 'concrete_road_barrier_02/concrete_road_barrier_02_1k.gltf', scale: 1, decimate: 2500 },
    sandbag: { url: E + 'sandbags_small.glb', size: [2.6, 1.05, 0.75] },
    fencemetal: { url: E + 'fence_metal.glb', scale: 0.85 },
    wreck: { url: E + 'car_broken.glb', scale: 0.85, rotY: Math.PI / 2 },
    frame: { url: E + 'container_structure.glb', scale: 1.2 },
    shed_a: { url: E + 'shed_a.glb', scale: 8 }, shed_b: { url: E + 'shed_b.glb', scale: 8 },
    house_a: { url: E + 'house_a.glb', scale: 2.4 }, house_b: { url: E + 'house_b.glb', scale: 2.2 },
    oak: { url: null }, grass: { url: null }, fence: { url: null },
  },
  // PBR sets: { map, normalMap, roughnessMap (an ARM texture), repeat: metres per tile }
  terrain: {
    grass: tex('aerial_grass_rock', 5, false), dirt: tex('brown_mud_leaves_01', 4, false), rock: tex('rocky_terrain_02', 7, false), sand: tex('coast_sand_01', 4, false),
    plaster: tex('painted_plaster_wall', 2.6), concrete: tex('concrete_floor_worn_001', 3), brick: tex('red_brick_03', 2.0),
    wood: tex('wood_planks_dirt', 2), metal: tex('corrugated_iron', 2.4), roof: tex('grey_roof_tiles_02', 2.0), rust: tex('rusty_corrugated_iron', 2.4),
  },
  // ground layers that are stacked into the terrain's texture arrays
  ground: { leafy: tex('leafy_grass', 3.2), forest: tex('forest_ground_04', 3), gravel: tex('gravel_road', 3.4) },
  // far stand-ins for the trees; size is the quad in metres with its bottom edge on the ground
  billboards: {
    firTall: { url: M + 'nature/tree_fir_tall_billboard.png', size: [6.67, 14] },
    pineMedium: { url: M + 'nature/tree_pine_medium_billboard.png', size: [5.46, 9] },
    firYoung: { url: M + 'nature/tree_fir_young_billboard.png', size: [2.83, 4.6] },
  },
  // scenery models. scale / rotY bring them to the game's footprints; later: loaded after the title screen
  models: {
    firTall: { url: M + 'nature/tree_fir_tall.glb' }, pineMedium: { url: M + 'nature/tree_pine_medium.glb' }, firYoung: { url: M + 'nature/tree_fir_young.glb' },
    grassA: { url: M + 'nature/grass_a.glb' }, grassB: { url: M + 'nature/grass_b.glb' },
    fern: { url: M + 'nature/fern.glb', later: true }, shrubA: { url: M + 'nature/shrub_a.glb', later: true }, shrubB: { url: M + 'nature/shrub_b.glb', later: true },
    boulder: { url: M + 'nature/boulder.glb' }, moss: { url: M + 'nature/rocks_moss.glb' },
    face1: { url: M + 'nature/rock_face_01.glb' }, face2: { url: M + 'nature/rock_face_02.glb' },
    covercar: { url: M + 'props2/covered_car.glb', rotY: Math.PI / 2, scale: [1.03, 1.03, 1.03] },
    drum: { url: M + 'props2/barrel.glb', scale: [1.3, 1.26, 1.3] },
    longcrate: { url: M + 'props2/military_crate_long.glb' }, jerrycan: { url: M + 'props2/jerrycan.glb' },
    ammobox: { url: M + 'props2/ammo_box.glb' }, tyre: { url: M + 'props2/tyre.glb', scale: [1.15, 1.15, 1.15] }, cement: { url: M + 'props2/cement_bag.glb', scale: [1.2, 1.2, 1.2] },
    bedframe: { url: M + 'interior/bed_frame.glb' }, sofa: { url: M + 'interior/sofa.glb' }, chair: { url: M + 'interior/chair.glb' },
    lowtable: { url: M + 'interior/table.glb', scale: [0.75, 0.85, 1] }, steelshelf: { url: M + 'interior/shelves.glb', rotY: Math.PI / 2, scale: [1, 0.9, 1.3] },
    shutter: { url: M + 'interior/rollershutter_door.glb', scale: [2.3, 1, 0.7] },
  },
  sky: { url: 'assets/sky/kloofendal_48d_partly_cloudy_puresky_2k.hdr', intensity: 1 },
  sounds: {
    shot_pistol: mp3('shot_pistol'), shot_smg: mp3('shot_smg'), shot_ar: mp3('shot_rifle'), shot_shotgun: mp3('shot_shotgun'), shot_dmr: mp3('shot_marksman'),
    explosion: mp3('explosion'), reload: mp3('reload_rifle'), reload_pistol: mp3('reload_pistol'), pump: mp3('shotgun_pump'), shell: mp3('shotgun_shell'),
    step_grass: mp3('step_grass_1', 'step_grass_2', 'step_grass_3', 'step_grass_4'), step_hard: mp3('step_hard_1', 'step_hard_2', 'step_hard_3', 'step_hard_4'),
    impact_dirt: mp3('impact_dirt_1', 'impact_dirt_2'), impact_wood: mp3('impact_wood_1', 'impact_wood_2'), impact_metal: mp3('impact_metal_1', 'impact_metal_2'),
    hit: mp3('hit_confirm'), kill: mp3('kill_confirm'), pickup: mp3('pickup'), ui_click: mp3('ui_click'), wind: mp3('wind_loop'),
  },
};

const cache = { soldier: null, character: null, props: {}, textures: {}, sky: null, models: {}, billboards: {} };
const pending = {}; // models that arrive after the title screen
let skinClone = null;
export const failed = [];

/** Load everything in MANIFEST; a file that fails leaves its placeholder in place. */
export async function preload(onProgress = () => {}) {
  const jobs = [];
  let done = 0;
  const guard = (url, p) => jobs.push(p.catch(e => { failed.push(url); console.warn('대체 에셋 사용:', url, e.message); }).then(() => onProgress(++done, jobs.length)));
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  skinClone = (await import('three/addons/utils/SkeletonUtils.js')).clone;
  const gltf = new GLTFLoader(), tl = new THREE.TextureLoader();
  const model = (url, set) => url && guard(url, gltf.loadAsync(url).then(set));
  // the textured soldier; the flat-coloured one only where that file is not served
  guard(MANIFEST.soldier, gltf.loadAsync(MANIFEST.soldier).then(g => { cache.soldier = g; }).catch(e => {
    failed.push(MANIFEST.soldier); console.warn('대체 에셋 사용:', MANIFEST.soldier, e.message);
    return gltf.loadAsync(MANIFEST.character.url).then(g => { cache.character = g; }).catch(e2 => {
      failed.push(MANIFEST.character.url); console.warn('대체 에셋 사용:', MANIFEST.character.url, e2.message);
    });
  }));
  for (const id in MANIFEST.props) model(MANIFEST.props[id].url, g => cache.props[id] = g);
  const shared = {};
  const texture = (url, srgb) => shared[url] ||= tl.loadAsync(url).then(t => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  });
  const sets = { ...MANIFEST.terrain, ...MANIFEST.ground };
  for (const name in sets) for (const slot of ['map', 'normalMap', 'roughnessMap']) {
    const url = sets[name][slot];
    if (url) guard(url, texture(url, slot === 'map').then(t => { (cache.textures[name] ||= {})[slot] = t; }));
  }
  for (const id in MANIFEST.billboards) guard(MANIFEST.billboards[id].url, texture(MANIFEST.billboards[id].url, true).then(t => { t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; cache.billboards[id] = t; }));
  for (const id in MANIFEST.models) if (!MANIFEST.models[id].later) model(MANIFEST.models[id].url, g => cache.models[id] = g);
  if (MANIFEST.sky.url) {
    const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
    guard(MANIFEST.sky.url, new HDRLoader().loadAsync(MANIFEST.sky.url).then(t => { t.mapping = THREE.EquirectangularReflectionMapping; cache.sky = t; }));
  }
  for (const id in MANIFEST.sounds) (MANIFEST.sounds[id] || []).forEach((url, i) =>
    guard(url, fetch(url).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); }).then(d => audio.addSoundData(id, i, d))));
  await Promise.all(jobs);
  initSurfaces(cache.textures);
  // small undergrowth is not worth waiting for
  for (const id in MANIFEST.models) if (MANIFEST.models[id].later) {
    pending[id] = gltf.loadAsync(MANIFEST.models[id].url).then(g => { cache.models[id] = g; return true; })
      .catch(e => { failed.push(MANIFEST.models[id].url); console.warn('대체 에셋 사용:', MANIFEST.models[id].url, e.message); return false; });
  }
}
/** Resolves once a late model is in (true) or has failed (false). */
export const whenModel = id => pending[id] || Promise.resolve(!!cache.models[id]);
export const hasModel = id => !!cache.models[id];
export const textureSet = name => cache.textures[name] || null;
export const billboardTexture = id => cache.billboards[id] || null;

/** A loaded scenery model as [{ name, parts: [{ geometry, material }] }], one entry per node, every attribute kept. */
export function modelNodes(id) {
  const g = cache.models[id], def = MANIFEST.models[id];
  if (!g) return null;
  if (g.nodes) return g.nodes;
  g.scene.updateMatrixWorld(true);
  const byName = new Map();
  g.scene.traverse(o => {
    if (!o.isMesh) return;
    // a mesh with several materials arrives as a group of primitives: keep them as one node
    const node = o.parent !== g.scene && o.parent.children.every(c => c.isMesh) ? o.parent : o;
    const geo = o.geometry.clone();
    for (const k of Object.keys(geo.attributes)) { // quantised or interleaved data would not survive a transform
      const a = geo.attributes[k];
      if (a.array instanceof Float32Array && !a.isInterleavedBufferAttribute) continue;
      const f = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let j = 0; j < a.itemSize; j++) f[i * a.itemSize + j] = a.getComponent(i, j);
      geo.setAttribute(k, new THREE.BufferAttribute(f, a.itemSize));
    }
    geo.applyMatrix4(o.matrixWorld);
    if (def.rotY) geo.rotateY(def.rotY);
    if (def.scale) geo.scale(...def.scale);
    geo.computeBoundingBox();
    if (!byName.has(node.name)) byName.set(node.name, []);
    byName.get(node.name).push({ geometry: geo, material: o.material });
  });
  return (g.nodes = [...byName].map(([name, parts]) => ({ name, parts })));
}

export const playSound = (id, position) => audio.play(id, position);

// ---------------------------------------------------------------- textures and materials
function noiseTexture(seed, base, vary, draw) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), r = rng(seed);
  g.fillStyle = `rgb(${base},${base},${base})`; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    const v = base + (r() - 0.5) * vary | 0, s = 1 + r() * r() * 9;
    g.fillStyle = `rgba(${v},${v},${v},0.55)`;
    g.fillRect(r() * 256, r() * 256, s, s);
  }
  if (draw) draw(g, r);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

let materials = null;
export function getTerrainMaterials() {
  if (materials) return materials;
  const lines = (dy, dx, a) => (g) => {
    g.fillStyle = `rgba(0,0,0,${a})`;
    for (let y = 0; y < 256; y += dy) {
      g.fillRect(0, y, 256, 2);
      if (dx) for (let x = (y / dy % 2) * dx / 2; x < 256; x += dx) g.fillRect(x, y, 2, dy);
    }
  };
  const mk = (name, color, seed, vary, draw, tint = 0xffffff) => {
    const set = cache.textures[name];
    let m;
    if (set) {
      const arm = set.roughnessMap;
      m = new THREE.MeshStandardMaterial({ color: tint, map: set.map, normalMap: set.normalMap, roughnessMap: arm || null, aoMap: arm || null, roughness: arm ? 1 : 0.92, metalness: 0 });
      // a little self-light stands in for bounced light indoors
      m.emissive.copy(m.color); m.emissiveMap = set.map; m.emissiveIntensity = name === 'wood' ? 0.12 : 0.08;
    } else m = new THREE.MeshLambertMaterial({ color, map: noiseTexture(seed, 214, vary, draw) });
    m.userData.repeat = MANIFEST.terrain[name].repeat;
    return m;
  };
  const detail = noiseTexture(5, 218, 90);
  materials = {
    detail,
    terrain: splat => terrainMaterial(splat),
    glass: new THREE.MeshStandardMaterial({ color: 0x44586a, roughness: 0.04, metalness: 0.9, transparent: true, opacity: 0.84, depthWrite: false, envMapIntensity: 1.7 }),
    water: new THREE.MeshStandardMaterial({ color: 0x2f4a50, roughness: 0.18, metalness: 0.2, transparent: true, opacity: 0.9 }),
    plaster: mk('plaster', 0xcdbfa4, 11, 50, null, 0xf4e6cc),
    plaster2: mk('plaster', 0xa9b0a6, 12, 50, null, 0xc8d0c4),
    brick: mk('brick', 0xa57058, 13, 70, lines(24, 48, 0.3)),
    wood: mk('wood', 0x8d6c4a, 14, 70, lines(32, 0, 0.35), 0xe4d8c8),
    metal: mk('metal', 0x7d8688, 15, 40, lines(256, 22, 0.18), 0xb4bcbc),
    rust: mk('rust', 0x8a5a3e, 16, 90, lines(256, 22, 0.22), 0xd8c4b4),
    concrete: mk('concrete', 0x9b978d, 17, 55, lines(128, 128, 0.15), 0xc9c5ba),
    roof: mk('roof', 0x7d4636, 18, 60, lines(20, 40, 0.35), 0xe08f70),
    roof2: mk('roof', 0x4d5a60, 19, 60, lines(20, 40, 0.35), 0xc4ced4),
  };
  return materials;
}

let macroTex = null;
/** Tileable smooth value noise for breaking up repetition. */
function macroTexture() {
  if (macroTex) return macroTex;
  const N = 128, data = new Uint8Array(N * N * 4), r = rng(41);
  const lat = [8, 16, 32].map(n => ({ n, v: Array.from({ length: n * n }, () => r()) }));
  const at = ({ n, v }, x, y) => {
    const fx = x * n / N, fy = y * n / N, i = fx | 0, j = fy | 0, a = fx - i, b = fy - j, sa = a * a * (3 - 2 * a), sb = b * b * (3 - 2 * b);
    const p = (u, w) => v[((w % n) * n) + (u % n)];
    return (p(i, j) * (1 - sa) + p(i + 1, j) * sa) * (1 - sb) + (p(i, j + 1) * (1 - sa) + p(i + 1, j + 1) * sa) * sb;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = clamp(at(lat[0], x, y) * 0.55 + at(lat[1], x, y) * 0.3 + at(lat[2], x, y) * 0.15, 0, 1) * 255, k = (y * N + x) * 4;
    data[k] = data[k + 1] = data[k + 2] = v; data[k + 3] = 255;
  }
  const t = new THREE.DataTexture(data, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return (macroTex = t);
}

const GROUND = ['grass', 'dirt', 'rock', 'sand', 'leafy', 'forest', 'gravel'];
/** Stacks same-sized images into one array texture, so seven ground layers cost two samplers. */
function textureArray(textures, srgb, averages) {
  const n = 1024, data = new Uint8Array(n * n * 4 * textures.length);
  const c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.translate(0, n); g.scale(1, -1); // same orientation as a flipped 2D texture
  textures.forEach((t, i) => {
    g.drawImage(t.image, 0, 0, n, n);
    const d = g.getImageData(0, 0, n, n).data;
    data.set(d, i * n * n * 4);
    if (averages) {
      const sum = [0, 0, 0], col = new THREE.Color();
      let count = 0;
      for (let k = 0; k < d.length; k += 4 * 257) { col.setRGB(d[k] / 255, d[k + 1] / 255, d[k + 2] / 255, THREE.SRGBColorSpace); sum[0] += col.r; sum[1] += col.g; sum[2] += col.b; count++; }
      averages.push(new THREE.Vector3(sum[0] / count, sum[1] / count, sum[2] / count));
    }
  });
  const out = new THREE.DataArrayTexture(data, n, n, textures.length);
  out.wrapS = out.wrapT = THREE.RepeatWrapping; out.magFilter = THREE.LinearFilter; out.minFilter = THREE.LinearMipmapLinearFilter;
  out.generateMipmaps = true; out.anisotropy = 8; if (srgb) out.colorSpace = THREE.SRGBColorSpace; out.needsUpdate = true;
  return out;
}

/** Filled by the terrain material; the grass reads the same textures so blades and soil agree. */
export const ground = { uniforms: null };
/** Layer weights, hue and light of the ground at a world position. Used by the terrain and by the grass on it. */
export const GROUND_GLSL = (origin, span) => `
  uniform sampler2D splatMap, tintMap, auxMap, macroMap;
  uniform vec3 avgC[7];
  void groundMix(vec2 xz, out float wt[7], out vec3 hue, out float light, out float bare, out float two) {
    float n1 = texture2D(macroMap, xz / 23.0).r, n2 = texture2D(macroMap, xz.yx / 71.0 + 0.31).r, n3 = texture2D(macroMap, xz / 233.0 + 0.62).r;
    float fine = texture2D(macroMap, xz / 6.3).r, edge = texture2D(macroMap, xz / 2.3 + 0.17).r, edge2 = texture2D(macroMap, xz.yx / 4.7 + 0.53).r;
    // wobble the baked boundaries so they never run straight
    vec2 suv = (xz + (vec2(fine, edge2) - 0.5) * 4.5 - vec2(${origin.toFixed(1)})) / ${span.toFixed(1)};
    vec4 sw = texture2D(splatMap, suv);
    sw /= max(dot(sw, vec4(1.0)), 0.001);
    vec4 ax = texture2D(auxMap, suv);
    float road = clamp(ax.g, 0.0, 1.0);
    bare = max(road, clamp(sw.y * 1.1, 0.0, 1.0));
    bare = mix(bare, smoothstep(0.32, 0.68, bare + (edge - 0.5) * 0.9 + (edge2 - 0.5) * 0.5), smoothstep(0.03, 0.18, bare));
    float rest = 1.0 - bare, sum = sw.x + sw.z + sw.w;
    float g = sum > 0.001 ? sw.x / sum : 1.0, r = sum > 0.001 ? sw.z / sum : 0.0, s = sum > 0.001 ? sw.w / sum : 0.0;
    float forest = clamp(ax.r * 1.15 + (fine - 0.5) * 0.5 * step(0.05, ax.r), 0.0, 1.0);
    float meadow = g * ax.b, open = rest * (1.0 - forest);
    float gravel = bare * road * 0.4; // forest_ground is the gritty earth; the road scan is mostly smooth clay
    wt[0] = (g - meadow) * open; wt[1] = 0.0; wt[2] = r * open; wt[3] = s * open; wt[4] = meadow * open;
    wt[5] = forest * rest + bare - gravel; wt[6] = gravel;
    float fresh = wt[4] + wt[5];
    hue = mix(texture2D(tintMap, suv).rgb * 2.0, vec3(1.0), clamp(fresh * 0.75 + bare, 0.0, 1.0));
    hue *= mix(vec3(1.0), vec3(0.8, 0.9, 0.74), wt[0] + wt[4]);
    hue *= mix(vec3(0.92, 1.0, 0.9), vec3(1.08, 1.0, 0.94), smoothstep(0.32, 0.68, n2));
    light = (1.0 - forest * rest * 0.12) * (1.0 + (n1 - 0.5) * 0.45 + (n2 - 0.5) * 0.4 + (n3 - 0.5) * 0.5 + (fine - 0.5) * 0.2);
    two = clamp(0.5 + (n1 - 0.5) * 1.6, 0.18, 0.82);
  }
  /** trodden earth and gravel are greyer than the scans */
  vec3 soil(vec3 c, float bare) { return mix(c, vec3(dot(c, vec3(0.3, 0.55, 0.15))) * vec3(1.07, 1.0, 0.89), bare * 0.6) * (1.0 - bare * 0.08); }
`;

/** Ground layers splatted by baked weight textures, tinted by the macro colour, with two tiling scales. */
function terrainMaterial({ weights, tint, aux, color, span, origin }) {
  const has = n => cache.textures[n]?.map && cache.textures[n]?.normalMap;
  if (!['grass', 'dirt', 'rock', 'sand'].every(has)) return new THREE.MeshLambertMaterial({ map: color });
  const sets = { ...MANIFEST.terrain, ...MANIFEST.ground };
  const names = GROUND.map(n => has(n) ? n : 'grass');
  const averages = [];
  const albedo = textureArray(names.map(n => cache.textures[n].map), true, averages);
  const normals = textureArray(names.map(n => cache.textures[n].normalMap), false);
  const m = new THREE.MeshStandardMaterial({ roughness: 0.96, metalness: 0 });
  m.envMapIntensity = 0.75;
  if (!cache.sky) m.color.setScalar(1.45); // no sky to bounce light up from the ground
  const U = { macroMap: { value: macroTexture() }, splatMap: { value: weights }, tintMap: { value: tint }, auxMap: { value: aux }, avgC: { value: averages } };
  ground.uniforms = { ...U, glsl: GROUND_GLSL(origin, span) };
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, U, { dArr: { value: albedo }, nArr: { value: normals }, tileM: { value: names.map(n => sets[n].repeat) } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWorld;\nvarying float vGrade;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorld = position;\nvGrade = length(normal.xz) / max(normal.y, 0.05);');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      ${GROUND_GLSL(origin, span)}
      uniform highp sampler2DArray dArr, nArr;
      uniform float tileM[7];
      varying vec3 vWorld;
      varying float vGrade;
      vec3 groundN;`)
      .replace('#include <map_fragment>', `
        float wt[7]; vec3 hue; float light, bare, two;
        groundMix(vWorld.xz, wt, hue, light, bare, two);
        float dist = length(vViewPosition);
        float farMix = smoothstep(14.0, 95.0, dist), flatten = smoothstep(55.0, 260.0, dist) * 0.65;
        mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
        vec2 gx = dFdx(vWorld.xz), gy = dFdy(vWorld.xz);
        float nk = 1.0 - smoothstep(25.0, 110.0, dist);
        vec3 alb = vec3(0.0);
        groundN = vec3(0.0);
        for (int i = 0; i < 7; i++) {
          if (wt[i] < 0.012) continue;
          float r = tileM[i], layer = float(i);
          vec3 near = textureGrad(dArr, vec3(vWorld.xz / r, layer), gx / r, gy / r).rgb;
          vec3 wide = textureGrad(dArr, vec3(turn * vWorld.xz / (r * 4.3) + 0.37, layer), turn * gx / (r * 4.3), turn * gy / (r * 4.3)).rgb;
          alb += mix(mix(near, wide, mix(two * (1.0 - bare * 0.7), 0.85, farMix)), avgC[i], flatten) * wt[i];
          if (nk > 0.0) groundN += (textureGrad(nArr, vec3(vWorld.xz / r, layer), gx / r, gy / r).xyz * 2.0 - 1.0) * wt[i];
        }
        float fresh = wt[4] + wt[5];
        alb = mix(vec3(dot(alb, vec3(0.3, 0.55, 0.15))), alb, 0.76 + 0.2 * fresh);
        alb = soil(alb, bare);
        // grit at the feet: the same scans at a third of the size, as brightness and relief only
        float close = 1.0 - smoothstep(4.0, 18.0, dist);
        if (close > 0.0) {
          vec2 q = turn * vWorld.xz / 1.15, qx = turn * gx / 1.15, qy = turn * gy / 1.15;
          float layer = 5.0;
          vec3 d = textureGrad(dArr, vec3(q, layer), qx, qy).rgb;
          float k = dot(d, vec3(0.33)) / max(dot(avgC[int(layer)], vec3(0.33)), 0.01);
          alb *= mix(1.0, clamp(k, 0.45, 1.75), close * (0.3 + 0.35 * bare));
          groundN.xy += (textureGrad(nArr, vec3(q, layer), qx, qy).xy * 2.0 - 1.0) * close * (0.35 + 0.5 * bare);
        }
        alb *= hue * light;
        // cuttings: steep ground sheds its turf for broken rock and scree, ragged at the edges and banded by height
        float brk = texture2D(macroMap, vWorld.xz / 9.0 + 0.11).r, brk2 = texture2D(macroMap, vWorld.xz / 2.6 + 0.71).r;
        float steep = smoothstep(0.4, 0.62, vGrade + (brk - 0.5) * 0.5 + (brk2 - 0.5) * 0.3);
        if (steep > 0.0) {
          vec2 q = turn * vWorld.xz / 5.5, qx = turn * gx / 5.5, qy = turn * gy / 5.5;
          vec3 stone = textureGrad(dArr, vec3(q, 2.0), qx, qy).rgb, scree = textureGrad(dArr, vec3(vWorld.xz / 1.9, 6.0), gx / 1.9, gy / 1.9).rgb;
          float k = dot(stone, vec3(0.33)) / max(dot(avgC[2], vec3(0.33)), 0.01), k2 = dot(scree, vec3(0.33)) / max(dot(avgC[6], vec3(0.33)), 0.01);
          float band = texture2D(macroMap, vec2((vWorld.x + vWorld.z) / 90.0, vWorld.y / 5.0)).r;
          vec3 face = mix(vec3(0.082, 0.062, 0.043), vec3(0.105, 0.088, 0.068), brk) * clamp(k * k, 0.35, 2.0) * mix(1.0, clamp(k2, 0.6, 1.5), 0.6) * (0.25 + band * 1.5);
          alb = mix(alb, face, steep * 0.94);
          groundN.xy += (textureGrad(nArr, vec3(q, 2.0), qx, qy).xy * 2.0 - 1.0) * steep * 1.2;
        }
        diffuseColor.rgb *= alb;
        groundN *= nk;`)
      .replace('#include <normal_fragment_maps>', `
        normal = normalize(normal + mat3(viewMatrix) * vec3(groundN.x, 0.0, -groundN.y) * 0.95);`);
  };
  return m;
}

// ---------------------------------------------------------------- sky
function proceduralSky() {
  const sunDirection = new THREE.Vector3(-0.55, 0.48, 0.42).normalize();
  const fogColor = new THREE.Color(0xc3bdae);
  let object3D;
  if (cache.sky) {
    object3D = new THREE.Object3D();
  } else {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { sun: { value: sunDirection }, horizon: { value: fogColor }, zenith: { value: new THREE.Color(0x5b7fa6) } },
      vertexShader: 'varying vec3 d; void main(){ d = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }',
      fragmentShader: `uniform vec3 sun, horizon, zenith; varying vec3 d;
        float h(vec2 p){ return fract(sin(dot(p, vec2(41.3,289.1)))*45758.5453); }
        float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
        void main(){
          vec3 v = normalize(d);
          vec3 c = mix(horizon, zenith, pow(clamp(v.y,0.0,1.0),0.55));
          float s = max(dot(v, sun), 0.0);
          c += vec3(1.0,0.72,0.42) * (pow(s,6.0)*0.22 + pow(s,800.0)*2.5);
          vec2 q = v.xz / (v.y + 0.18) * 1.6;
          float cl = n(q)*0.55 + n(q*2.7)*0.3 + n(q*6.3)*0.15;
          c = mix(c, vec3(0.93,0.87,0.78), smoothstep(0.52,0.82,cl) * smoothstep(0.02,0.25,v.y) * 0.7);
          gl_FragColor = vec4(c,1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    object3D = new THREE.Mesh(new THREE.SphereGeometry(1500, 24, 16), mat);
    object3D.frustumCulled = false; object3D.renderOrder = -1;
  }
  return {
    object3D, sunDirection, fogColor,
    sunColor: 0xffe2bd, sunIntensity: 3.3, hemiSky: 0xc4d6ec, hemiGround: 0x9a8a68, hemiIntensity: 2.3,
    background: cache.sky, environment: cache.sky,
    update(camera) { object3D.position.copy(camera.position); },
  };
}

/** Sun direction and horizon colour are measured from the HDR so light, haze and sky agree. */
export function getSky() {
  if (!cache.sky) return proceduralSky();
  const { data, width, height } = cache.sky.image;
  const half = data instanceof Uint16Array, val = i => half ? THREE.DataUtils.fromHalfFloat(data[i]) : data[i];
  const stride = data.length / (width * height);
  let best = 0, bx = 0, by = 0;
  const hz = [0, 0, 0];
  let hn = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * stride, r = val(i), g = val(i + 1), b = val(i + 2), l = r + g + b;
    if (l > best) { best = l; bx = x; by = y; }
    if (y > height * 0.44 && y < height * 0.49 && l < 12) { hz[0] += r; hz[1] += g; hz[2] += b; hn++; }
  }
  const theta = ((bx + 0.5) / width - 0.5) * Math.PI * 2, phi = (0.5 - (by + 0.5) / height) * Math.PI;
  const sunDirection = new THREE.Vector3(Math.cos(phi) * Math.cos(theta), Math.sin(phi), Math.cos(phi) * Math.sin(theta)).normalize();
  const fogColor = new THREE.Color(hz[0] / hn, hz[1] / hn, hz[2] / hn).multiplyScalar(0.8).lerp(new THREE.Color(0.52, 0.5, 0.45), 0.35);
  return {
    object3D: new THREE.Object3D(), sunDirection, fogColor,
    sunColor: 0xffe2bd, sunIntensity: 2.5, hemiSky: 0xc4d4e6, hemiGround: 0xa08f6e, hemiIntensity: 1.15,
    background: cache.sky, environment: cache.sky, environmentIntensity: 0.62, backgroundIntensity: 0.85,
    update() {},
  };
}

// ---------------------------------------------------------------- shipping container
/** Trapezoid-corrugated sheet from x0 to x1, y0 to y1, ribs standing out towards +z around z = 0. */
function corrugated(x0, x1, y0, y1, depth = 0.05, period = 0.28) {
  const pos = [], uv = [], pts = [];
  for (let x = x0; x < x1 - 1e-6; x += period) for (const [f, z] of [[0, 0], [0.18, depth], [0.5, depth], [0.68, 0]]) if (x + f * period < x1) pts.push([x + f * period, z]);
  pts.push([x1, 0]);
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, za] = pts[i], [b, zb] = pts[i + 1];
    for (const [x, y, z] of [[a, y0, za], [b, y0, zb], [b, y1, zb], [a, y0, za], [b, y1, zb], [a, y1, za]]) { pos.push(x, y, z); uv.push(x / 2.6, y / 2.6); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
/** Weathered paint: rust creeping up from the foot, down from the roof edge, and in scratches. */
function paintTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d'), r = rng(91);
  g.fillStyle = '#e4e2de'; g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 2600; i++) { const v = 170 + r() * 80 | 0; g.fillStyle = `rgba(${v},${v - 4},${v - 10},${0.05 + r() * 0.2})`; g.fillRect(r() * 512, r() * 512, 1 + r() * 14, 1 + r() * 26); }
  const rust = (x, y, w, h, a) => { // ragged blot: a few soft overlapping dots
    g.fillStyle = `rgba(${112 + r() * 45 | 0},${58 + r() * 26 | 0},${28 + r() * 18 | 0},${a * 0.7})`;
    for (let k = 0; k < 4; k++) { g.beginPath(); g.ellipse(x + (r() - 0.5) * w, y + (r() - 0.5) * h, w * (0.2 + r() * 0.3), h * (0.2 + r() * 0.35), r() * 3, 0, 6.29); g.fill(); }
  };
  for (let i = 0; i < 900; i++) rust(r() * 512, 512 - Math.pow(r(), 2.2) * 80, 2 + r() * 9, 2 + r() * 9, 0.3 + r() * 0.6);
  for (let i = 0; i < 260; i++) rust(r() * 512, Math.pow(r(), 3) * 30, 2 + r() * 8, 2 + r() * 6, 0.3 + r() * 0.55);
  for (let i = 0; i < 46; i++) { const x = r() * 512, y = r() < 0.6 ? 0 : r() * 300, h = 30 + r() * 170; const gr = g.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, 'rgba(120,62,30,.55)'); gr.addColorStop(1, 'rgba(120,62,30,0)'); g.fillStyle = gr; g.fillRect(x, y, 1.5 + r() * 4, h); }
  for (let i = 0; i < 60; i++) rust(r() * 512, r() * 512, 1 + r() * 5, 1 + r() * 4, 0.7);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  return t;
}
/** 6 x 2.6 x 2.4 m: painted part takes the instance colour, the steelwork does not. */
/** Stand-in for a stock building: walls, plinth, gable roof with overhang, framed windows and a door. */
function stockHouse(kind) {
  const house = kind.startsWith('house'), w = kind === 'house_b' ? 8 : 9, d = 7, eave = 3.6, ridge = 5;
  const box = (sx, sy, sz, x, y, z) => new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z);
  const shape = new THREE.Shape([new THREE.Vector2(-d / 2, eave), new THREE.Vector2(d / 2, eave), new THREE.Vector2(0, ridge - 0.08)]);
  const gables = [-1, 1].map(k => new THREE.ShapeGeometry(shape).rotateY(k * Math.PI / 2).translate(k * w / 2, 0, 0));
  const pitch = Math.atan2(ridge - eave, d / 2), slope = Math.hypot(ridge - eave, d / 2) + 0.45;
  const roof = [-1, 1].map(k => new THREE.BoxGeometry(w + 0.7, 0.14, slope).rotateX(k * pitch)
    .translate(0, (ridge + eave) / 2 - Math.sin(pitch) * 0.22, k * (d / 4 + Math.cos(pitch) * 0.22)));
  const glass = [], frames = [];
  // an opening on a wall: u along it, side +-1; alongX for the long walls
  const opening = (alongX, side, u, y, ow, oh, pane) => {
    const at = (du, dy, sx, sy, depth, out) => {
      const off = side * ((alongX ? d : w) / 2 + out);
      return alongX ? box(sx, sy, depth, u + du, y + dy, off) : box(depth, sy, sx, off, y + dy, u + du);
    };
    pane.push(at(0, 0, ow, oh, 0.04, 0.01));
    frames.push(at(0, oh / 2 + 0.06, ow + 0.3, 0.12, 0.14, 0.05), at(0, -oh / 2 - 0.06, ow + 0.3, 0.12, 0.2, 0.08),
      at(-ow / 2 - 0.06, 0, 0.12, oh, 0.12, 0.04), at(ow / 2 + 0.06, 0, 0.12, oh, 0.12, 0.04));
    if (pane === glass) frames.push(at(0, 0, 0.06, oh, 0.07, 0.03), at(0, 0, ow, 0.06, 0.07, 0.03));
  };
  const door = [];
  for (const side of [-1, 1]) {
    for (const u of [-w * 0.3, w * 0.3]) opening(true, side, u, 1.9, 1.1, 1.1, glass);
    opening(false, side, 0, 1.9, 1.2, 1.1, glass);
  }
  opening(true, 1, 0, house ? 1.3 : 1.45, house ? 1.2 : 2.4, house ? 2.2 : 2.5, door);
  const P = (list, color) => ({ geometry: merge(list), material: lam(color), castShadow: true });
  return [P([box(w, eave, d, 0, eave / 2, 0), ...gables], house ? 0xb4a892 : 0x87908f), P([box(w + 0.12, 0.45, d + 0.12, 0, 0.22, 0)], 0x5c574e),
    P(roof, house ? 0x8a4536 : 0x59544e), P(glass, 0x27323a), P(frames, house ? 0x6e5238 : 0x6a3f2c), P(door, 0x4a3626)];
}
function containerParts() {
  const paint = [], steel = [];
  const box = (list, w, h, d, x, y, z) => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(), u = g.attributes.uv; for (let i = 0; i < u.count; i++) u.setXY(i, u.getX(i) * Math.max(w, d) / 2.6, u.getY(i) * h / 2.6 + (y - h / 2) / 2.6); list.push(g.translate(x, y, z)); };
  for (const k of [0, Math.PI]) paint.push(corrugated(-2.9, 2.9, 0.16, 2.46).translate(0, 0, 1.13).rotateY(k));
  paint.push(corrugated(-1.08, 1.08, 0.16, 2.46).translate(0, 0, 2.91).rotateY(-Math.PI / 2)); // blind end at -x
  paint.push(corrugated(-2.9, 2.9, -1.1, 1.1, 0.03, 0.4).rotateX(-Math.PI / 2).translate(0, 2.52, 0)); // roof
  // two door leaves at +x, with a pair of locking bars each
  for (const z of [-0.555, 0.555]) {
    box(paint, 0.06, 2.3, 1.07, 2.92, 1.31, z);
    for (const y of [0.55, 1.31, 2.07]) box(paint, 0.03, 0.09, 0.95, 2.96, y, z);
    for (const dz of [-0.26, 0.2]) {
      steel.push(new THREE.CylinderGeometry(0.022, 0.022, 2.42, 8).toNonIndexed().translate(2.995, 1.31, z + dz));
      for (const y of [0.2, 0.62, 2.0, 2.42]) box(steel, 0.06, 0.06, 0.09, 2.98, y, z + dz);
      box(steel, 0.035, 0.045, 0.3, 3.02, 1.12, z + dz + (dz < 0 ? 0.12 : -0.12));
    }
    for (const y of [0.45, 1.3, 2.15]) box(steel, 0.05, 0.14, 0.06, 2.95, y, z * 2.02);
  }
  box(steel, 0.02, 2.3, 0.025, 2.955, 1.31, 0);
  // frame: corner posts with castings, top and bottom rails, sill beams
  for (const x of [-2.93, 2.93]) for (const z of [-1.13, 1.13]) {
    box(steel, 0.14, 2.6, 0.14, x, 1.3, z);
    for (const y of [0.075, 2.525]) box(steel, 0.18, 0.15, 0.18, x, y, z);
  }
  for (const z of [-1.15, 1.15]) { box(steel, 5.74, 0.12, 0.09, 0, 2.52, z); box(steel, 5.74, 0.17, 0.09, 0, 0.085, z); }
  for (const x of [-2.93, 2.93]) { box(steel, 0.09, 0.12, 2.14, x, 2.52, 0); box(steel, 0.09, 0.17, 2.14, x, 0.085, 0); }
  box(steel, 5.8, 0.04, 2.2, 0, 0.04, 0);
  const rust = cache.textures.rust || {};
  const paintMat = new THREE.MeshStandardMaterial({ map: paintTexture(), roughness: 0.6, metalness: 0.22, side: THREE.DoubleSide });
  const steelMat = new THREE.MeshStandardMaterial({ color: rust.map ? 0x9a8c84 : 0x574a44, map: rust.map || null, normalMap: rust.normalMap || null, roughness: 0.68, metalness: 0.4 });
  return [{ geometry: mergeGeometries(paint), material: paintMat, castShadow: true }, { geometry: mergeGeometries(steel), material: steelMat, castShadow: true, plain: true }];
}

// ---------------------------------------------------------------- props (instancing parts)
const lam = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
const BOX = (w, h, d, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const CYL = (rt, rb, h, seg, y = 0) => new THREE.CylinderGeometry(rt, rb, h, seg).translate(0, y, 0);
function lumpy(geo, amt, seed) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + (Math.sin(x * 7.1 + seed) * Math.cos(y * 5.3 - seed) * Math.sin(z * 6.7 + 2)) * amt;
    p.setXYZ(i, x * k, y * k, z * k);
  }
  geo.computeVertexNormals();
  return geo;
}
const flat = g => { const n = g.index ? g.toNonIndexed() : g; n.computeVertexNormals(); return n; };
const merge = list => mergeGeometries(list.map(flat));

/** Muted, matte versions of flat low-poly colours so they sit with the photographic ground. */
function natural(m, desat = 0.35, lift = 0) {
  const o = m.clone();
  const c = o.color, l = c.r * 0.3 + c.g * 0.55 + c.b * 0.15;
  if (!o.map) c.setRGB(c.r + (l - c.r) * desat + lift, c.g + (l - c.g) * desat + lift, c.b + (l - c.b) * desat + lift);
  if (!o.roughnessMap) { o.roughness = 0.92; o.metalness = 0; }
  if (o.transparent) { o.transparent = false; o.alphaTest = 0.45; o.depthWrite = true; o.side = THREE.DoubleSide; }
  return o;
}

/** Procedural grime in object space, so flat low-poly colours stop looking like plastic. freq: blotches per unit. */
function grime(m, freq) {
  m.onBeforeCompile = sh => {
    sh.uniforms.uFreq = { value: freq };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uFreq;\nvarying vec3 vGp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGp = position * uFreq;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vGp;
      float gh(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
      float gn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(gh(i), gh(i + vec3(1,0,0)), f.x), mix(gh(i + vec3(0,1,0)), gh(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(gh(i + vec3(0,0,1)), gh(i + vec3(1,0,1)), f.x), mix(gh(i + vec3(0,1,1)), gh(i + vec3(1,1,1)), f.x), f.y), f.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float dirt = gn(vGp) * 0.65 + gn(vGp * 4.3) * 0.35;
        diffuseColor.rgb *= 0.6 + 0.62 * dirt;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + (gn(vGp * 2.1) - 0.5) * 0.4, 0.2, 1.0);`);
  };
  m.customProgramCacheKey = () => 'grime';
  return m;
}
const spanOf = geo => { geo.computeBoundingBox(); const s = geo.boundingBox.getSize(new THREE.Vector3()); return Math.max(s.x, s.y, s.z) || 1; };

/** Vertex clustering: cheap enough to run on load, good enough for rocks and crates. */
function decimate(geo, budget) {
  const pos = geo.attributes.position, uv = geo.attributes.uv, index = geo.index;
  const count = index ? index.count : pos.count;
  if (count / 3 <= budget) return geo;
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox, extent = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  for (let res = 48; ; res *= 0.8) {
    const cell = extent / res, map = new Map(), sums = [], remap = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const key = `${(pos.getX(i) - min.x) / cell | 0},${(pos.getY(i) - min.y) / cell | 0},${(pos.getZ(i) - min.z) / cell | 0},${uv ? uv.getX(i) * 5 | 0 : 0},${uv ? uv.getY(i) * 5 | 0 : 0}`;
      let k = map.get(key);
      if (k === undefined) { k = sums.length; map.set(key, k); sums.push([0, 0, 0, 0, 0, 0]); }
      const s = sums[k];
      s[0] += pos.getX(i); s[1] += pos.getY(i); s[2] += pos.getZ(i); if (uv) { s[3] += uv.getX(i); s[4] += uv.getY(i); } s[5]++;
      remap[i] = k;
    }
    const out = [];
    for (let i = 0; i < count; i += 3) {
      const a = remap[index ? index.getX(i) : i], b = remap[index ? index.getX(i + 1) : i + 1], c = remap[index ? index.getX(i + 2) : i + 2];
      if (a !== b && b !== c && a !== c) out.push(a, b, c);
    }
    if (out.length / 3 > budget && res > 6) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(sums.flatMap(s => [s[0] / s[5], s[1] / s[5], s[2] / s[5]]), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(sums.flatMap(s => [s[3] / s[5], s[4] / s[5]]), 2));
    g.setIndex(out);
    g.computeVertexNormals();
    return g;
  }
}

/**
 * Vertex clustering for closed scans: every vertex in a cell shares one position (so no cracks open), while
 * UV islands within the cell keep their own coordinates (so the texture does not smear across seams).
 */
function decimateSolid(geo, budget) {
  const pos = geo.attributes.position, uv = geo.attributes.uv, index = geo.index, count = index ? index.count : pos.count;
  if (count / 3 <= budget) return geo;
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox, extent = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  for (let res = 64; ; res *= 0.85) {
    const cell = extent / res, cells = new Map(), verts = new Map(), at = [], sums = [], owner = [], remap = new Int32Array(pos.count), cellOf = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const key = `${(pos.getX(i) - min.x) / cell | 0},${(pos.getY(i) - min.y) / cell | 0},${(pos.getZ(i) - min.z) / cell | 0}`;
      let c = cells.get(key);
      if (c === undefined) { c = at.length; cells.set(key, c); at.push([0, 0, 0, 0]); }
      const p = at[c]; p[0] += pos.getX(i); p[1] += pos.getY(i); p[2] += pos.getZ(i); p[3]++;
      const vk = c + ':' + Math.floor(uv.getX(i) * 9) + ':' + Math.floor(uv.getY(i) * 9);
      let v = verts.get(vk);
      if (v === undefined) { v = sums.length; verts.set(vk, v); sums.push([0, 0, 0]); owner.push(c); }
      const s = sums[v]; s[0] += uv.getX(i); s[1] += uv.getY(i); s[2]++;
      remap[i] = v; cellOf[i] = c;
    }
    const out = [];
    for (let i = 0; i < count; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => index ? index.getX(i + k) : i + k);
      if (cellOf[a] !== cellOf[b] && cellOf[b] !== cellOf[c] && cellOf[a] !== cellOf[c]) out.push(remap[a], remap[b], remap[c]);
    }
    if (out.length / 3 > budget && res > 6) continue;
    // normals are summed per cell, so both sides of a UV seam are lit alike
    const n = at.map(() => new THREE.Vector3()), A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), point = (v, t) => t.set(at[owner[v]][0], at[owner[v]][1], at[owner[v]][2]).divideScalar(at[owner[v]][3]);
    for (let i = 0; i < out.length; i += 3) {
      point(out[i], A); point(out[i + 1], B); point(out[i + 2], C);
      const face = C.sub(B).cross(A.sub(B));
      for (let k = 0; k < 3; k++) n[owner[out[i + k]]].add(face);
    }
    n.forEach(v => v.normalize());
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(owner.flatMap(c => [at[c][0] / at[c][3], at[c][1] / at[c][3], at[c][2] / at[c][3]]), 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(owner.flatMap(c => n[c].toArray()), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(sums.flatMap(s => [s[0] / s[2], s[1] / s[2]]), 2));
    g.setIndex(out);
    return g;
  }
}

/** Flatten a loaded model (skinned or not) into static geometry per material, in model space. */
function bake(root) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    let g = o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) {
      if (!(o.isSkinnedMesh && (k === 'skinIndex' || k === 'skinWeight'))) g.deleteAttribute(k);
    }
    if (o.isSkinnedMesh) {
      o.skeleton.update();
      const p = g.attributes.position, v = new THREE.Vector3(), out = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(o.geometry.attributes.position, i); o.applyBoneTransform(i, v); v.toArray(out, i * 3); }
      g.setAttribute('position', new THREE.BufferAttribute(out, 3));
      g.deleteAttribute('skinIndex'); g.deleteAttribute('skinWeight');
    }
    // quantised attributes would not survive a transform
    for (const k of Object.keys(g.attributes)) {
      const a = g.attributes[k];
      if (a.array instanceof Float32Array && !a.isInterleavedBufferAttribute) continue;
      const f = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let j = 0; j < a.itemSize; j++) f[i * a.itemSize + j] = a.getComponent(i, j);
      g.setAttribute(k, new THREE.BufferAttribute(f, a.itemSize));
    }
    g.applyMatrix4(o.matrixWorld);
    if (o.isSkinnedMesh) g.computeVertexNormals();
    parts.push({ geometry: g, material: o.material });
  });
  return parts;
}

function loadedProp(kind) {
  const def = MANIFEST.props[kind], parts = bake(cache.props[kind].scene);
  if (def.rotY) for (const p of parts) p.geometry.rotateY(def.rotY);
  const box = new THREE.Box3();
  for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  for (const p of parts) {
    const g = p.geometry;
    if (!def.keepOrigin) g.translate(-mid.x, -box.min.y, -mid.z);
    if (def.size) g.scale(def.size[0] / size.x, def.size[1] / size.y, def.size[2] / size.z);
    else if (def.cube) g.scale(1 / size.x * 0.5, 1 / size.y * 0.5, 1 / size.z);
    else g.scale(def.scale, def.scale, def.scale);
    if (def.decimate) p.geometry = decimate(g, def.decimate / parts.length);
    p.material = natural(p.material, kind.startsWith('house') || kind.startsWith('shed') || kind === 'container' || kind === 'frame' || kind === 'wreck' ? 0.55 : 0.1);
    p.material.vertexColors = false;
    const c = p.material.color, name = p.material.name;
    if (kind.startsWith('house') || kind.startsWith('shed')) c.multiplyScalar(0.92);
    // containers are coloured per instance, so the model itself stays pale
    if (kind === 'container') c.setScalar(name === 'Grey' ? 0.55 : 1.0);
    if (kind === 'sandbag') c.setRGB(0.36, 0.29, 0.17);
    const look = lookFor(kind, name);
    if (look) {
      const textured = surface(p.material, look);
      // without the texture sets the old procedural grime still applies
      p.material = textured === p.material && (kind.startsWith('house') || kind.startsWith('shed')) ? grime(p.material, 22 / spanOf(p.geometry)) : textured;
    }
    p.castShadow = true;
  }
  // four long crates make one cube
  if (def.cube) for (const p of parts) p.geometry = mergeGeometries([-0.25, 0.25].flatMap(x => [0, 0.5].map(y => p.geometry.clone().translate(x, y, 0))));
  const out = new THREE.Box3();
  for (const p of parts) { p.geometry.computeBoundingBox(); out.union(p.geometry.boundingBox); }
  return { parts, size: out.getSize(new THREE.Vector3()) };
}

const propCache = {};
/** Returns { parts: [{ geometry, material, castShadow }], size? } for InstancedMesh use. */
export function getProp(kind, lowDetail = false) {
  const key = kind + (lowDetail ? ':low' : '');
  if (propCache[key]) return propCache[key];
  if (cache.props[kind] && !lowDetail) return propCache[key] = loadedProp(kind);
  const rock = /^(boulder|moss)(\d)$/.exec(kind);
  if (rock || cache.models[kind]) {
    const node = modelNodes(rock ? rock[1] : kind)[rock ? +rock[2] : 0];
    return propCache[key] = { parts: node.parts.map(p => {
      let geometry = p.geometry;
      if (rock || kind.startsWith('face')) {
        if (rock) { // centred, and as wide as the unit boulder the colliders were sized for
          const size = geometry.boundingBox.getSize(new THREE.Vector3()), mid = geometry.boundingBox.getCenter(new THREE.Vector3()), k = 4 / (size.x + size.z);
          geometry = geometry.clone().translate(-mid.x, -geometry.boundingBox.min.y, -mid.z).scale(k, k, k);
        }
        if (lowDetail) geometry = decimateSolid(geometry, kind.startsWith('face') ? 2200 : 800);
      }
      const material = p.material;
      material.side = rock || kind.startsWith('face') ? THREE.DoubleSide : THREE.FrontSide; material.envMapIntensity = 0.8;
      return { geometry, material, castShadow: !lowDetail && !['ammobox', 'jerrycan'].includes(kind) };
    }) };
  }
  const P = (geometry, material, castShadow = true) => ({ geometry, material, castShadow });
  let parts;
  switch (kind) {
    case 'pine': parts = [P(CYL(0.12, 0.24, 3.4, 6, 1.7), lam(0x4a3b2d)),
      P(merge([lumpy(new THREE.ConeGeometry(2.6, 3.8, 9), 0.14, 1).translate(0, 3.8, 0), lumpy(new THREE.ConeGeometry(1.9, 3.2, 9), 0.14, 2).translate(0, 5.7, 0), lumpy(new THREE.ConeGeometry(1.15, 2.6, 8), 0.12, 3).translate(0, 7.4, 0)]), lam(0x34482f))]; break;
    case 'oak': parts = [P(merge([CYL(0.18, 0.3, 3.2, 6, 1.6), BOX(0.12, 1.4, 0.12).rotateZ(0.7).translate(-0.45, 3, 0)]), lam(0x5c4a37)),
      P(merge([lumpy(new THREE.IcosahedronGeometry(1.7, 1), 0.22, 4).translate(0, 4.3, 0), lumpy(new THREE.IcosahedronGeometry(1.2, 1), 0.22, 5).translate(1.1, 3.6, 0.3), lumpy(new THREE.IcosahedronGeometry(1.15, 1), 0.22, 6).translate(-1, 3.8, -0.5)]), lam(0x66713d))]; break;
    case 'rock': parts = [P(flat(lumpy(new THREE.IcosahedronGeometry(1, 1), 0.28, 9)), lam(0x8b877c, { flatShading: true }))]; break;
    case 'grass': {
      const blades = [], r = rng(3);
      for (let i = 0; i < 9; i++) {
        const h = 0.16 + r() * 0.24, g = new THREE.BufferGeometry(), tx = (r() - 0.5) * 0.2, tz = (r() - 0.5) * 0.2;
        // both windings with upward normals, so neither side renders black
        g.setAttribute('position', new THREE.Float32BufferAttribute([-0.022, 0, 0, 0.022, 0, 0, tx, h, tz, 0.022, 0, 0, -0.022, 0, 0, tx, h, tz], 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
        g.rotateY(r() * 6.3).translate((r() - 0.5) * 0.5, 0, (r() - 0.5) * 0.5);
        blades.push(g);
      }
      parts = [P(mergeGeometries(blades), lam(0xffffff), false)]; break;
    }
    case 'crate': parts = [P(BOX(1, 1, 1, 0, 0.5, 0), lam(0x8a6c45)),
      P(merge([-0.46, 0.46].flatMap(x => [-0.46, 0.46].map(z => BOX(0.1, 1.02, 0.1, x, 0.5, z))).concat([BOX(1.02, 0.1, 1.02, 0, 0.95, 0), BOX(1.02, 0.1, 1.02, 0, 0.05, 0)])), lam(0x5f4a30))]; break;
    case 'barrel': parts = [P(CYL(0.36, 0.36, 1.1, 10, 0.55), lam(0x56655a)), P(merge([CYL(0.38, 0.38, 0.06, 10, 0.3), CYL(0.38, 0.38, 0.06, 10, 0.8)]), lam(0x3c433c))]; break;
    case 'sandbag': { const bags = [];
      for (let row = 0; row < 3; row++) for (let i = 0; i < 4 - (row & 1); i++) bags.push(new THREE.SphereGeometry(0.3, 8, 6).scale(1.15, 0.65, 0.9).translate(-1 + i * 0.66 + (row & 1) * 0.33, 0.18 + row * 0.34, 0));
      parts = [P(merge(bags), lam(0x99895f))]; break; }
    case 'fence': parts = [P(merge([BOX(0.14, 1.15, 0.14, -1.4, 0.57, 0), BOX(0.14, 1.15, 0.14, 0, 0.57, 0), BOX(0.14, 1.15, 0.14, 1.4, 0.57, 0), BOX(3, 0.14, 0.07, 0, 0.95, 0), BOX(3, 0.14, 0.07, 0, 0.55, 0)]), lam(0x77603f))]; break;
    case 'wreck': parts = [P(merge([BOX(4.2, 0.7, 1.9, 0, 0.75, 0), BOX(2.1, 0.75, 1.8, -0.35, 1.45, 0)]), lam(0x77543f)),
      P(merge([BOX(1.7, 0.5, 1.82, -0.35, 1.5, 0), ...[-1.4, 1.4].flatMap(x => [-0.95, 0.95].map(z => new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10).rotateX(Math.PI / 2).translate(x, 0.42, z)))]), lam(0x2c2b29))]; break;
    case 'container': parts = containerParts(); break;
    case 'rock2': return propCache[key] = getProp('rock');
    case 'fencemetal': parts = [P(merge([BOX(3, 0.08, 0.06, 0, 2.35, 0), BOX(3, 0.08, 0.06, 0, 0.1, 0), ...[-1.45, -0.5, 0.5, 1.45].map(x => BOX(0.07, 2.4, 0.07, x, 1.2, 0))]), lam(0x6d7270))]; break;
    case 'milcrate': parts = [P(BOX(1.8, 0.3, 0.98, 0, 0.15, 0), lam(0x5a5f45))]; break;
    case 'barrier': parts = [P(BOX(1.56, 1.1, 0.44, 0, 0.55, 0), lam(0x9b978d))]; break;
    case 'frame': parts = [P(BOX(9.3, 5.2, 5.2, 0, 2.6, 0), lam(0x6b5a4a)), // ribbed steel walls between posts
      P(merge([...Array.from({ length: 22 }, (_, i) => -4.4 + i * 0.42).flatMap(x => [-2.64, 2.64].map(z => BOX(0.14, 4.9, 0.1, x, 2.6, z))),
        ...[-4.68, 4.68].flatMap(x => [-2.63, 2.63].map(z => BOX(0.22, 5.4, 0.22, x, 2.7, z))), BOX(9.5, 0.2, 5.45, 0, 5.3, 0), BOX(9.5, 0.3, 5.45, 0, 0.15, 0)]), lam(0x4a3d33))]; break;
    case 'shed_a': case 'shed_b': case 'house_a': case 'house_b': parts = stockHouse(kind); break;
    default: parts = [P(BOX(1, 1, 1, 0, 0.5, 0), lam(0x888888))];
  }
  return propCache[key] = { parts };
}

// ---------------------------------------------------------------- weapons
/** Merge [{ geometry, color }] into one geometry with a colour attribute, keeping only what every part has. */
function mergeByColor(list) {
  const names = Object.keys(list[0].geometry.attributes).filter(n => n !== 'color' && list.every(p => p.geometry.attributes[n]));
  return mergeGeometries(list.map(({ geometry, color }) => {
    const g = new THREE.BufferGeometry();
    for (const n of names) g.setAttribute(n, geometry.attributes[n]);
    const count = g.attributes.position.count, data = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) color.toArray(data, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(data, 3));
    g.setIndex(geometry.index);
    return g.index ? g.toNonIndexed() : g;
  }));
}
export const ARM = {
  upper: 0.3, fore: 0.26, reach: 0.549, near: 0.2,
  shoulder: { r: [0.19, -0.2, 0.05], l: [-0.19, -0.2, 0.05] },
  forearm: { r: [-0.2, 0.5, -0.84], l: [0.1, 0.52, -0.85] }, // elbow to wrist when at ease: from below and behind the hand
  upperArm: { r: [0.3, -0.7, 0.65], l: [-0.3, -0.7, 0.65] }, // elbow to shoulder: down and back, out of shot
};
const PALM = 0.086;
// x of each knuckle (right hand, thumb on -x), its y, the three segment lengths and the radius
const FINGERS = [[-0.0315, 0.098, [0.038, 0.027, 0.021], 0.0098], [-0.0105, 0.1, [0.04, 0.028, 0.022], 0.01], [0.0105, 0.097, [0.038, 0.027, 0.021], 0.0097], [0.0312, 0.09, [0.031, 0.022, 0.019], 0.0088]];
const THUMB = { base: [-0.028, 0.028, -0.008], lengths: [0.044, 0.031, 0.027], radius: [0.0135, 0.0115, 0.0105] };
// finger poses: [knuckle, middle, tip] bend in degrees for index to little; thumb: the direction of its three segments
const wrap4 = c => [c, c, c, c];
const POSES = {
  trigger: { f: [[18, 22, 14], [72, 82, 48], [76, 84, 48], [80, 84, 48]], t: [[-0.5, 0.72, -0.48], [0.05, 0.72, -0.69], [0.15, 0.8, -0.58]] },
  guard: { f: wrap4([52, 56, 38]), t: [[-0.85, 0.5, -0.12], [-0.97, 0.22, 0.04], [-0.98, 0.16, 0.1]] },
  cup: { f: wrap4([56, 60, 40]), t: [[-0.5, 0.82, -0.28], [-0.12, 0.97, -0.2], [-0.05, 0.98, -0.18]] },
  mag: { f: wrap4([66, 70, 42]), t: [[-0.45, 0.62, -0.64], [-0.05, 0.6, -0.8], [0.15, 0.6, -0.79]] },
  bolt: { f: [[62, 72, 45], [74, 82, 50], [78, 84, 50], [80, 84, 50]], t: [[-0.3, 0.75, -0.59], [0, 0.65, -0.76], [0.2, 0.6, -0.77]] },
  pinch: { f: [[46, 48, 28], [66, 76, 46], [72, 80, 48], [76, 82, 48]], t: [[-0.35, 0.72, -0.6], [0, 0.68, -0.73], [0.2, 0.7, -0.69]] },
};

// Where a hand takes each gun, in that gun's metres from its trigger grip. at: centre of what is held. axis: down a
// grip. w, h: half width and half height of the handguard or pump, measured from the model.
const GRIPS = {
  ar: { grip: [0, -0.004, 0.002], axis: [0, -1, 0.35], fore: [0, 0.087, -0.235], w: 0.018, h: 0.036, mag: [0, -0.055, -0.14], bolt: [-0.028, 0.092, -0.11] },
  smg: { grip: [0, 0.022, 0], axis: [0, -1, 0.08], fore: [0, 0.098, -0.16], w: 0.027, h: 0.033, mag: [0, -0.092, 0.006], bolt: [-0.024, 0.125, -0.03] },
  shotgun: { grip: [0, -0.002, -0.008], axis: [0, -1, 0.35], fore: [0, 0.028, -0.28], w: 0.03, h: 0.032, mag: [-0.022, -0.03, -0.13] },
  dmr: { grip: [0, 0.008, 0.002], axis: [0, -0.89, 0.45], fore: [0, 0.124, -0.24], w: 0.024, h: 0.031, mag: [0, -0.015, -0.165], bolt: [-0.034, 0.15, -0.06] },
  sniper: { grip: [0, -0.008, 0.006], axis: [0, -1, 0.33], fore: [0, 0.028, -0.18], w: 0.024, h: 0.027, mag: [0, -0.042, -0.098] },
  pistol: { grip: [0, 0, 0.002], axis: [0, -1, 0.25], mag: [0, -0.054, 0.012], bolt: [-0.008, 0.09, 0.012] },
};
const vec = a => new THREE.Vector3(...a);
/** Wrist position and orientation (gun space) for a hand: fingers along f, back of the hand towards b, holding what is at `at`. */
function frameAt(at, f, b, pose, c = [0, 0.082, -0.034]) {
  const y = vec(f).normalize(), z = vec(b);
  z.addScaledVector(y, -z.dot(y)).normalize();
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z));
  return { p: vec(at).sub(vec(c).applyQuaternion(q)), q, pose };
}
/**
 * Lays a left thumb through the given points (gun space, from `at`), as far as its three segments reach: returns
 * their directions as a pose holds them (mirrored again when posed).
 */
function thumbTo(hand, at, points) {
  const inverse = hand.q.clone().invert(), here = vec([-THUMB.base[0], THUMB.base[1], THUMB.base[2]]).applyQuaternion(hand.q).add(hand.p);
  return points.map((p, n) => {
    const d = vec(at).add(vec(p)).sub(here).normalize();
    here.addScaledVector(d, THUMB.lengths[n]);
    d.applyQuaternion(inverse);
    return [-d.x, d.y, d.z];
  });
}
// each hand settled on its gun so that no finger is inside it: [dx, dy, dz (cm), curl of index..little, thumb dx, dz, index tip]
const FIT = {
  ar: { r: [-0.15, -3.2, 1.93, 1.14, 0.86, 1.35, 0.74, -0.28, -0.04, 1.5], l: [-2.6, -2.46, 2.8, 0.75, 1.35, 1.09, 0.95, 0.41, -0.03], aim: [-1.3, -2.8, 0.51, 0.78, 1.35, 1.03, 0.75, 0.17, -0.03], mag: [-0.01, -0.01, -2.35, 1.33, 1.01, 0.96, 0.96, 0, 1.1], bolt: [0.54, 0.09, 1.4, 1.12, 0.5, 1.23, 0.87, -0.05, 0.61] },
  smg: { r: [1.4, -1.5, -1.96, 0.67, 1.02, 0.8, 1.02, 0.6, 0.63], l: [-0.79, 0, -2.35, 1.1, 0.69, 0.75, 0.78, 0.04, -0.01], aim: [-0.36, -1.14, -1.99, 1.12, 0.55, 1.14, 0.92, 0.01, -0.01], mag: [-0.15, -0.31, 0.69, 0.99, 1.03, 0.95, 0.69, 0.31, 0.17], bolt: [1.6, 1.6, 1.5, 0.97, 1.14, 0.99, 1.28, 0.04, -0.01] },
  shotgun: { r: [2, -0.95, 0, 0.3, 0.99, 0.99, 0.55, -0.04, 0.97, 0.37], l: [-0.97, -1.31, -2.65, 0.5, 0.5, 1.18, 0.98, 0.07, -0.02], aim: [0.13, -1.18, -2.75, 0.52, 0.5, 1.06, 0.71, -0.02, -0.01], mag: [-0.31, 2.5, 2.4, 1.22, 0.9, 0.73, 1, -0.09, 0.03] },
  dmr: { r: [0.31, -2, 1.9, 0.99, 0.81, 0.85, 0.69, 0.19, -0.67], l: [-0.42, -2.8, -2.48, 1.33, 0.53, 0.87, 0.9, 0, -0.01], mag: [0.04, -1.85, -2.5, 0.93, 0.99, 0.94, 0.76, -0.01, 1.07], bolt: [0.83, -0.07, 1.1, 1.1, 1.05, 1, 0.81, -0.47, 0.08] },
  sniper: { r: [2, -3.2, -1.06, 0.34, 1, 1.01, 0.98, 0.43, 0.59, 0.41], l: [-0.8, -2.36, -1.55, 1.23, 0.52, 0.8, 0.94, 0.11, -0.04], mag: [-1.36, 0.69, -2.15, 1.19, 0.88, 1, 0.95, 0.48, 1.1], knob: [-0.29, 1.2, 1.45, 1.32, 1.2, 0.95, 0.79, -0.38, 0.1] },
  pistol: { r: [-0.2, -2, 1.63, 1.01, 0.88, 0.9, 0.8, -0.01, 0], l: [2.25, 0, 0.05, 0.97, 1.18, 1.15, 1.02, -0.02, 0.59], aim: [1.84, 0.48, -0.09, 0.99, 1, 1.14, 1.03, -0.03, 0.42], mag: [-0.12, 2.5, 1.3, 0.92, 0.99, 0.93, 0.99, 0, -0.01], bolt: [0, -1.6, -0.45, 1, 0.69, 1.33, 1, 0.31, 0] },
};
function settle(frame, F) {
  if (!frame || !F) return frame;
  const [dx, dy, dz, ...curl] = F;
  frame.p.x += dx * 0.01; frame.p.y += dy * 0.01; frame.p.z += dz * 0.01;
  const tx = curl[4], tz = curl[5], tip = curl[6] ?? 1; // tip: the trigger finger's last joints, on their own
  frame.pose = {
    f: frame.pose.f.map((a, i) => a.map((d, j) => d * curl[i] * (i === 0 && j ? tip : 1))),
    t: frame.pose.t.map((a, n) => [a[0] + tx * (n + 1) / 3, a[1], a[2] + tz * (n + 1) / 3]),
  };
  return frame;
}
// the support hand: fingers forward, up and across under the handguard, back of the hand to the left
const UNDER = [[0.42, 0.2, -0.89], [-0.3, -0.95, 0]];
/** { r, l, mag, bolt }: the hand frames for one gun */
export function gripsFor(id) {
  const g = GRIPS[id] || GRIPS.smg;
  // the trigger hand: fingers forward. It stays near level rather than square to a raked grip, as a wrist does
  const r = frameAt(g.grip, [-0.16, 0.18, -0.97], [1, 0, 0], POSES.trigger);
  const l = id === 'pistol'
    ? frameAt(g.grip.map((v, i) => v + [-0.004, -0.012, -0.004][i]), [0.35, 0.1, -0.93], [-1, -0.1, -0.2], POSES.cup, [0, 0.086, -0.052])
    : frameAt(g.fore, ...UNDER, POSES.guard, [0, 0.07, -(0.015 + g.h)]);
  // the support hand wraps: palm under the handguard, fingers up the far side, thumb hooked up the near side
  if (id !== 'pistol') l.pose = { f: wrap4([76, 62, 42]), t: thumbTo(l, g.fore, [[-(g.w + 0.016), -0.02, -0.022], [-(g.w + 0.011), -0.008, -0.052], [-(g.w + 0.008), 0, -0.082]]) };
  // the hold when shouldered: straight under the gun, hand and forearm hidden behind it
  let aim = null;
  if (id === 'ar' || id === 'smg' || id === 'shotgun') {
    const fore = [g.fore[0], g.fore[1] - 0.012, g.fore[2]];
    aim = frameAt(fore, [0.12, 0.45, -0.89], [-0.12, -0.99, 0], POSES.guard, [0, 0.07, -(0.015 + g.h)]);
    aim.pose = { f: l.pose.f, t: thumbTo(aim, fore, [[-(g.w + 0.017), -0.02, -0.012], [-(g.w + 0.014), -0.008, -0.034], [-(g.w + 0.008), 0.008, -0.056]]) };
  }
  // shouldering the handgun, the cup hand comes round to mirror the trigger hand, so the two frame the gun evenly
  if (id === 'pistol') aim = frameAt(g.grip.map((v, i) => v + [-0.004, -0.014, -0.004][i]), [0.18, 0.16, -0.97], [-1, -0.12, -0.18], POSES.cup, [0, 0.086, -0.05]);
  const mag = id === 'shotgun' ? frameAt(g.mag, [0.45, 0.42, -0.79], [-0.75, -0.66, -0.05], POSES.pinch, [0.022, 0.115, -0.045]) : frameAt(g.mag, [0.35, 0.05, -0.94], [-1, -0.25, -0.3], POSES.mag);
  const F = FIT[id] || {};
  return {
    r: settle(r, F.r), l: settle(l, F.l), mag: settle(mag, F.mag),
    // the trigger hand on the bolt knob: its place is measured from the knob, which moves
    knob: id === 'sniper' ? settle(frameAt([0, 0, 0], [-0.36, 0.42, -0.83], [0.93, 0.05, -0.37], POSES.pinch, [-0.022, 0.1, -0.038]), F.knob) : null,
    aim: settle(aim, F.aim),
    // reaching up from the lower left
    bolt: g.bolt && settle(frameAt(g.bolt, [0.6, 0.62, -0.5], [-0.8, 0.56, -0.24], POSES.bolt, [-0.01, 0.1, -0.035]), F.bolt),
  };
}

let armLooks = null;
const withSurf = g => g.setAttribute('aSurf', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1)); // 0 = uniform cloth
/** A sleeve along +y from radius profile [[radius, y]], creased between the two ends. */
function sleeve(profile, length, folds) {
  const rings = [];
  for (let i = 0; i <= 24; i++) {
    const y = i / 24 * length, k = Math.max(1, profile.findIndex(p => p[1] >= y)), [r0, y0] = profile[k - 1], [r1, y1] = profile[k];
    rings.push(new THREE.Vector2(r0 + (r1 - r0) * (y - y0) / (y1 - y0), y));
  }
  const g = new THREE.LatheGeometry(rings, 20), P = g.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i), t = Math.atan2(x, z);
    if (y < 0.02 || y > length - 0.035) continue;
    const k = 1 + folds * (Math.max(0, Math.sin(y * 110 + 2 * Math.sin(t + y * 9))) - 0.5 + 0.5 * Math.sin(y * 47 - 2 * t));
    P.setX(i, x * k); P.setZ(i, z * k);
  }
  g.computeVertexNormals();
  return withSurf(g);
}
/** Pebbled leather as a normal map, for the glove's reinforcements. */
function grain() {
  const n = 128, h = new Float32Array(n * n), data = new Uint8Array(n * n * 4);
  const hash = (x, y) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let sum = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) sum += hash((x + i + n) % n, (y + j + n) % n);
    h[y * n + x] = sum / 9;
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const at = (u, v) => h[((v + n) % n) * n + (u + n) % n], dx = (at(x + 1, y) - at(x - 1, y)) * 4, dy = (at(x, y + 1) - at(x, y - 1)) * 4, l = Math.hypot(dx, dy, 1), k = (y * n + x) * 4;
    data[k] = (-dx / l * 0.5 + 0.5) * 255; data[k + 1] = (-dy / l * 0.5 + 0.5) * 255; data[k + 2] = (1 / l * 0.5 + 0.5) * 255; data[k + 3] = 255;
  }
  const t = new THREE.DataTexture(data, n, n);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}
/** Paints a colour multiplier per vertex: shade(position, normal). */
function paint(geo, shade) {
  const P = geo.attributes.position, N = geo.attributes.normal, c = new Float32Array(P.count * 3), p = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < P.count; i++) c.fill(shade(p.fromBufferAttribute(P, i), n.fromBufferAttribute(N, i)), i * 3, i * 3 + 3);
  return geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
}
function looks() {
  const leather = (color, roughness) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, normalMap: grain(), normalScale: new THREE.Vector2(0.7, 0.7) });
  const fabric = color => surface(new THREE.MeshStandardMaterial({ name: 'Glove', color, roughness: 0.9, metalness: 0, vertexColors: true }), 'cloth', { space: 'object', scale: 9 });
  return armLooks ||= {
    glove: fabric(0x34372c), // olive black
    pad: leather(0x4a4c3d, 0.6),
    palm: leather(0x2a2a24, 0.55),
    band: leather(0x34362c, 0.62),
    sleeve: surface(new THREE.MeshStandardMaterial({ name: 'Sleeve', color: 0x565a3c, roughness: 0.92, metalness: 0, side: THREE.DoubleSide }), 'cloth', { space: 'object', scale: 2, soldier: true }),
    // lengths along +y: elbow to wrist, and shoulder to elbow. Width 0.11 near the elbow, 0.087 at the cuff
    fore: sleeve([[0.052, 0], [0.056, 0.045], [0.051, 0.13], [0.043, 0.215], [0.0435, 0.235], [0.0435, ARM.fore]], ARM.fore, 0.055),
    upper: sleeve([[0.064, 0], [0.06, 0.1], [0.056, 0.22], [0.054, ARM.upper]], ARM.upper, 0.05),
    elbow: withSurf(new THREE.SphereGeometry(0.0535, 16, 12)),
    // the glove's gauntlet lies over the end of the sleeve: a hem at the wrist, a strap behind it
    cuff: new THREE.TorusGeometry(0.0432, 0.0032, 8, 32).rotateX(Math.PI / 2),
    gauntlet: new THREE.CylinderGeometry(0.0442, 0.0456, 0.036, 32, 1, true).translate(0, -0.018, 0),
    strap: new THREE.TorusGeometry(0.0458, 0.0034, 8, 32).rotateX(Math.PI / 2).translate(0, -0.034, 0),
    lining: new THREE.RingGeometry(0.024, 0.044, 24).rotateX(-Math.PI / 2),
  };
}
const solid = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; return m; };
const SIDES = 24, STEPS = 44;
/**
 * A finger: one tube through its joints, tapering from r0 to r1, round at the tip. With `jointed`, each segment
 * swells a little and creases at the joints, with a pale seam down each side.
 */
function digit(mat, jointed = true) {
  const geo = new THREE.BufferGeometry(), count = (STEPS + 1) * SIDES + 1;
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  const index = [];
  for (let i = 0; i < STEPS; i++) for (let k = 0; k < SIDES; k++) {
    const a = i * SIDES + k, b = i * SIDES + (k + 1) % SIDES;
    index.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
  }
  for (let k = 0; k < SIDES; k++) index.push(STEPS * SIDES + k, STEPS * SIDES + (k + 1) % SIDES, count - 1);
  geo.setIndex(index);
  for (let i = 0; i < count; i++) geo.attributes.uv.setXY(i, (i % SIDES) / SIDES, Math.floor(i / SIDES) / STEPS * 3);
  const mesh = solid(geo, mat), P = geo.attributes.position, C = geo.attributes.color;
  const at = new THREE.Vector3(), tan = new THREE.Vector3(), nx = new THREE.Vector3(), ny = new THREE.Vector3(), REF = new THREE.Vector3(1, 0, 0);
  /** points: root, joints, tip */
  mesh.shape = (points, r0, r1) => {
    // straight bones with the corners rounded off
    const path = new THREE.CurvePath(), joints = [];
    let from = points[0];
    for (let n = 1; n < points.length - 1; n++) {
      const a = points[n].clone().lerp(points[n - 1], 0.3), b = points[n].clone().lerp(points[n + 1], 0.3);
      path.add(new THREE.LineCurve3(from, a)); path.add(new THREE.QuadraticBezierCurve3(a, points[n], b));
      joints.push(points[n].clone().multiplyScalar(2).add(a).add(b).multiplyScalar(0.25));
      from = b;
    }
    // the last ring stops short of the tip, which the end cap reaches
    const tip = points[points.length - 1], end = tip.clone().addScaledVector(tan.subVectors(tip, from).normalize(), -r1 * 0.75);
    path.add(new THREE.LineCurve3(from, end));
    nx.copy(REF);
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      path.getPointAt(t, at); path.getTangentAt(t, tan);
      nx.addScaledVector(tan, -nx.dot(tan)).normalize(); ny.crossVectors(tan, nx); // ny: the palm side
      let r = r0 + (r1 - r0) * t, crease = 0;
      if (jointed) {
        const near = Math.min(...joints.slice(1).map(j => at.distanceTo(j)));
        crease = Math.max(0, 1 - near / 0.0045);
        r *= 1 + 0.07 * clamp((near - 0.003) / 0.009, 0, 1) - 0.13 * crease; // padded between the joints
        r *= 1 + 0.1 * Math.max(0, 1 - at.distanceTo(joints[0]) / 0.009); // the knuckle
      }
      if (i === STEPS) r *= 0.78;
      for (let k = 0; k < SIDES; k++) {
        const c = Math.cos(k / SIDES * Math.PI * 2), s = Math.sin(k / SIDES * Math.PI * 2);
        P.setXYZ(i * SIDES + k, at.x + (nx.x * c + ny.x * s) * r, at.y + (nx.y * c + ny.y * s) * r, at.z + (nx.z * c + ny.z * s) * r);
        if (!jointed) continue;
        const seam = k === 0 || k === SIDES / 2;
        let v = seam ? 3 : s > 0 ? 0.8 : 1.15; // seam, palm side, back
        if (!seam) v *= 1 - 0.65 * crease;
        if (t > 0.86) v *= 0.7; // fingertip reinforcement
        C.setXYZ(i * SIDES + k, v, v, v);
      }
    }
    end.addScaledVector(tan, r1 * 0.75);
    P.setXYZ(count - 1, end.x, end.y, end.z);
    P.needsUpdate = C.needsUpdate = true; geo.computeVertexNormals();
  };
  return mesh;
}
/** One glove, wrist at the origin, fingers along +y, palm towards -z. side: 1 right, -1 left. */
function gloveHand(side) {
  const L = looks(), group = new THREE.Group();
  const palm = new RoundedBoxGeometry(PALM, 0.094, 0.03, 6, 0.0145).translate(0, 0.055, 0);
  const P = palm.attributes.position;
  for (let i = 0; i < P.count; i++) P.setX(i, P.getX(i) * (0.72 + 0.28 * clamp((P.getY(i) - 0.01) / 0.06, 0, 1))); // narrower at the wrist
  palm.computeVertexNormals();
  group.add(solid(paint(palm, (p, n) => Math.abs(n.z) < 0.3 ? 2.6 : 1), L.glove)); // a seam round the edge
  const thenar = solid(paint(new THREE.SphereGeometry(0.017, 14, 12).scale(1, 1.8, 0.8), () => 1), L.glove);
  thenar.position.set(-0.019 * side, 0.042, -0.007); group.add(thenar);
  const patch = (w, h, d, x, y, z, mat) => { const m = solid(new RoundedBoxGeometry(w, h, d, 3, Math.min(w, h, d) * 0.45), mat); m.position.set(x, y, z); group.add(m); };
  FINGERS.forEach(([x, y, , r]) => patch(r * 1.85, 0.02, 0.01, x * side, y - 0.003, 0.0145, L.pad)); // knuckle pads
  patch(0.064, 0.011, 0.006, 0, 0.066, 0.0148, L.band);
  patch(0.058, 0.03, 0.006, 0, 0.042, 0.0138, L.pad);
  patch(0.064, 0.046, 0.006, 0, 0.064, -0.0138, L.palm);
  const fingers = FINGERS.map(() => digit(L.glove)), thumb = digit(L.glove);
  group.add(...fingers, thumb);
  const dir = new THREE.Vector3();
  let posed = '';
  /** Blend from pose a to pose b by k. */
  function pose(a, b = a, k = 0) {
    const bend = a.f.map((f, i) => f.map((d, n) => d + (b.f[i][n] - d) * k));
    const reach = a.t.map((t, n) => vec(t).lerp(vec(b.t[n]), k).normalize());
    const key = bend.flat().map(Math.round) + ':' + reach.map(v => v.toArray().map(x => x.toFixed(2)));
    if (key === posed) return;
    posed = key;
    FINGERS.forEach(([x, y, lengths, r], i) => {
      const points = [new THREE.Vector3(x * side * 0.8, y - 0.035, 0), new THREE.Vector3(x * side, y, 0)];
      let turn = 0;
      lengths.forEach((len, n) => {
        turn += bend[i][n] * Math.PI / 180;
        points.push(points[points.length - 1].clone().add(dir.set(0, Math.cos(turn), -Math.sin(turn)).multiplyScalar(len)));
      });
      fingers[i].shape(points, r * 1.08, r * 0.88);
    });
    const points = [new THREE.Vector3(-0.012 * side, 0.018, -0.002), vec(THUMB.base)];
    points[1].x *= side;
    reach.forEach((d, n) => { d.x *= side; points.push(points[points.length - 1].clone().addScaledVector(d, THUMB.lengths[n])); });
    thumb.shape(points, THUMB.radius[0] * 1.12, THUMB.radius[2] * 0.9);
  }
  pose(POSES.guard);
  return { group, pose };
}

/** The code-built glove and sleeve, for where the textured soldier is not served. */
function gloveArm(side) {
  const L = looks(), object3D = new THREE.Group(), UP = new THREE.Vector3(0, 1, 0), hand = gloveHand(side);
  const wristband = digit(L.band, false), upper = solid(L.upper, L.sleeve), fore = solid(L.fore, L.sleeve), joint = solid(L.elbow, L.sleeve), cuff = solid(L.cuff, L.band);
  cuff.add(solid(L.lining, L.palm), solid(paint(L.gauntlet.clone(), () => 1), L.glove), solid(L.strap, L.pad));
  object3D.add(upper, fore, joint, cuff, hand.group, wristband);
  const d = new THREE.Vector3(), p = new THREE.Vector3();
  function draw(shoulder, elbow, wrist, quat) {
    upper.position.copy(shoulder); upper.quaternion.setFromUnitVectors(UP, d.subVectors(elbow, shoulder).normalize());
    joint.position.copy(elbow);
    fore.position.copy(elbow); fore.quaternion.setFromUnitVectors(UP, d.subVectors(wrist, elbow).normalize());
    cuff.position.copy(wrist).addScaledVector(d, -0.002); cuff.quaternion.copy(fore.quaternion);
    hand.group.position.copy(wrist); hand.group.quaternion.copy(quat);
    // the glove's wrist bends smoothly from the heel of the hand into the cuff
    p.set(0, 0.026, 0).applyQuaternion(quat).add(wrist);
    wristband.shape([p.clone(), wrist.clone(), wrist.clone().addScaledVector(d, -0.026)], 0.0245, 0.031);
  }
  return { object3D, hand, draw, lengths: { upper: ARM.upper, fore: ARM.fore } };
}

const WRIST = 12 * Math.PI / 180; // the most a wrist bends off the line of its forearm

/** Both arms, in camera space. Add object3D to the viewmodel scene and call set() for each hand every frame. */
export function getArms() {
  const object3D = new THREE.Group(), textured = !!cache.soldier;
  const arm = side => {
    const s = side > 0 ? 'r' : 'l', part = textured ? mixamoArm(cache.soldier, side) : gloveArm(side);
    object3D.add(part.object3D);
    return {
      shoulder: vec(ARM.shoulder[s]), root: new THREE.Vector3(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3(),
      hand: part.hand, draw: part.draw, upper: part.lengths.upper, fore: part.lengths.fore, reach: part.lengths.upper + part.lengths.fore - 0.011,
    };
  };
  const arms = { r: arm(1), l: arm(-1) };
  const d = new THREE.Vector3(), fore = new THREE.Vector3(), want = new THREE.Vector3(), axis = new THREE.Vector3(), upper = new THREE.Vector3(), turn = new THREE.Quaternion();
  /** The nearest wrist position the gun may ask of this arm, written into out. */
  function fit(s, target, out) {
    const a = arms[s];
    d.subVectors(target, a.shoulder);
    return out.copy(a.shoulder).addScaledVector(d, clamp(d.length(), ARM.near, a.reach) / (d.length() || 1));
  }
  /**
   * The hand goes where the gun wants it and the arm follows the hand: the forearm runs on from the hand, bent at the
   * wrist by WRIST at most, towards where the elbow is comfortable. The upper arm is out of shot, so the real shoulder
   * (root) goes wherever it then lands.
   */
  function set(s, target, quat) {
    const a = arms[s];
    fit(s, target, a.wrist);
    fore.set(0, 1, 0).applyQuaternion(quat);
    want.fromArray(ARM.forearm[s]).normalize();
    const off = fore.angleTo(want);
    if (off > 1e-4) fore.applyQuaternion(turn.setFromAxisAngle(axis.crossVectors(fore, want).normalize(), Math.min(off, WRIST)));
    a.elbow.copy(a.wrist).addScaledVector(fore, -a.fore);
    a.root.copy(a.elbow).addScaledVector(upper.fromArray(ARM.upperArm[s]).normalize(), a.upper);
    a.draw(a.root, a.elbow, a.wrist, quat);
  }
  return { object3D, arms, fit, set, textured };
}

/** Returns { object3D, muzzle: Object3D, sightHeight, parts, butt }. rigged: full first-person detail and moving parts. */
export function getWeaponModel(id, rigged = false) {
  return buildGun(id, rigged);
}

// ---------------------------------------------------------------- characters
let CG = null;
function charGeo() {
  const cap = (r, l, dy) => new THREE.CapsuleGeometry(r, l, 3, 8).translate(0, dy, 0);
  return {
    torso: cap(0.19, 0.3, 0.3).scale(1.15, 1, 0.8), vest: new THREE.BoxGeometry(0.42, 0.38, 0.34).translate(0, 0.33, 0),
    pack: new THREE.BoxGeometry(0.3, 0.36, 0.17).translate(0, 0.32, 0.22), hips: new THREE.BoxGeometry(0.34, 0.18, 0.23),
    head: new THREE.SphereGeometry(0.125, 12, 10), helmet: new THREE.SphereGeometry(0.155, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
    hair: new THREE.SphereGeometry(0.133, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.45),
    uarm: cap(0.062, 0.2, -0.14), farm: cap(0.052, 0.2, -0.13), thigh: cap(0.088, 0.26, -0.2), shin: cap(0.07, 0.27, -0.2),
    boot: new THREE.BoxGeometry(0.13, 0.09, 0.24).translate(0, -0.42, -0.04),
  };
}
const SKIN = [0xc99a72, 0xa97a56, 0xe0b48c, 0x8a5f42];

// ---- glTF soldier: clips drive the body, two-bone IK puts both hands on the gun and bends the legs to crouch
const V1 = new THREE.Vector3(), V2 = new THREE.Vector3(), V3 = new THREE.Vector3(), V4 = new THREE.Vector3(), V5 = new THREE.Vector3(),
  Q1 = new THREE.Quaternion(), Q2 = new THREE.Quaternion(), Q3 = new THREE.Quaternion();
function rotateWorld(bone, q) {
  bone.parent.getWorldQuaternion(Q2);
  bone.quaternion.premultiply(Q2).premultiply(q).premultiply(Q3.copy(Q2).invert());
  bone.updateWorldMatrix(false, true);
}
function solveIK(upper, lower, end, target, pole) {
  const S = upper.getWorldPosition(V1), E = lower.getWorldPosition(V2), W = end.getWorldPosition(V3);
  const a = S.distanceTo(E), b = E.distanceTo(W);
  const d = V4.subVectors(target, S);
  const c = clamp(d.length(), Math.abs(a - b) + 0.01, a + b - 0.002);
  d.normalize();
  const x = (a * a - b * b + c * c) / (2 * c), y = Math.sqrt(Math.max(0, a * a - x * x));
  const p = V5.copy(pole).addScaledVector(d, -pole.dot(d)).normalize();
  const elbow = p.multiplyScalar(y).addScaledVector(d, x);      // relative to S
  rotateWorld(upper, Q1.setFromUnitVectors(E.sub(S).normalize(), elbow.normalize()));
  lower.getWorldPosition(E); end.getWorldPosition(W);
  rotateWorld(lower, Q1.setFromUnitVectors(W.sub(E).normalize(), V4.subVectors(target, E).normalize()));
}

const gripT = new THREE.Vector3(), foreT = new THREE.Vector3(), poleT = new THREE.Vector3(), footL = new THREE.Vector3(), footR = new THREE.Vector3(), axis = new THREE.Vector3();
const skinGeometry = new Map();
let skinShared = null;
function gltfCharacter() {
  const def = MANIFEST.character, g = cache.character;
  const object3D = new THREE.Group(), model = skinClone(g.scene);
  model.scale.setScalar(def.scale); model.rotation.y = def.yawOffset; model.position.z = 0.07; object3D.add(model);
  const mixer = new THREE.AnimationMixer(model), actions = {};
  for (const k in def.clips) {
    const clip = THREE.AnimationClip.findByName(g.animations, def.clipPrefix + def.clips[k]);
    if (!clip) continue;
    const a = actions[k] = mixer.clipAction(clip);
    a.enabled = true; a.setEffectiveWeight(0);
    if (k === 'death') { a.setLoop(THREE.LoopOnce); a.clampWhenFinished = true; }
    a.play();
  }
  // shared tinted materials per coat colour
  const meshes = [];
  model.traverse(o => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = true; o.userData.base = o.material; meshes.push(o); } });
  const bone = n => model.getObjectByName(n);
  const B = {};
  for (const n of ['Body', 'Abdomen', 'Torso', 'UpperArmR', 'LowerArmR', 'WristR', 'UpperArmL', 'LowerArmL', 'WristL', 'UpperLegL', 'LowerLegL', 'UpperLegR', 'LowerLegR']) B[n] = bone(n);
  const ankleL = B.LowerLegL.children[0], ankleR = B.LowerLegR.children[0];
  const posed = Object.values(B), saved = posed.map(b => b.quaternion.clone()), bodyPos = B.Body.position.clone();

  const gunSlot = new THREE.Group(); object3D.add(gunSlot);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.1, -0.5); gunSlot.add(muzzle);
  let gun = null, gunId = '', skinMesh = null;

  let clip = 'idle', hitT = 0, fireT = 0, kick = 0, crouch = 0, ready = 0, aimPitch = 0, alerted = false, fwd = 0, side = 0, speed = 0, first = true;
  const weights = {};
  for (const k in actions) weights[k] = k === 'idle' ? 1 : 0;

  function pick() {
    if (clip === 'death') return 'death';
    if (hitT > 0 && speed < 1) return 'hit';
    if (speed > 0.6 && clip !== 'idle' && clip !== 'aim') {
      if (Math.abs(side) > Math.abs(fwd) * 1.1) return side > 0 ? 'right' : 'left';
      if (fwd < -0.5) return 'back';
      return speed > 3.8 ? 'run' : 'walk';
    }
    if (fireT > 0) return 'fire';
    return gun ? 'idleGun' : 'idle';
  }

  return {
    object3D, muzzle, height: def.height, actions, weights, bones: B,
    play(name) {
      if (name === 'hit') { hitT = 0.45; if (actions.hit) actions.hit.time = 0; return; }
      if (name === 'fire') { fireT = 0.18; kick = 1; return; }
      if (name === 'death' && clip !== 'death') actions.death?.reset().play();
      if (name !== 'death' && clip === 'death') { actions.death?.stop().play(); first = true; }
      clip = name;
    },
    /** local-space velocity and aim, supplied by the game each frame */
    setMotion(forwardSpeed, sideSpeed, pitch, alert) { fwd = forwardSpeed; side = sideSpeed; speed = Math.hypot(fwd, side); aimPitch = pitch; alerted = alert; },
    update(dt) {
      hitT -= dt; fireT -= dt; kick = Math.max(0, kick - dt * 9);
      const want = actions[pick()] ? pick() : 'idle';
      // weights always sum to one, so no frame ever falls back to the bind pose
      let sum = 0;
      for (const k in actions) { weights[k] = first ? (k === want ? 1 : 0) : damp(weights[k], k === want ? 1 : 0, k === 'death' ? 18 : 12, dt); sum += weights[k]; }
      for (const k in actions) actions[k].setEffectiveWeight(weights[k] / sum);
      first = false;
      if (actions.walk) actions.walk.timeScale = clamp(speed / 1.9, 0.7, 2) * (fwd < -0.3 ? -1 : 1);
      for (const k of ['run', 'back', 'left', 'right']) if (actions[k]) actions[k].timeScale = clamp(speed / 4.6, 0.55, 1.35);
      // the mixer only writes bones whose value changed, so undo our pose first
      for (let i = 0; i < posed.length; i++) posed[i].quaternion.copy(saved[i]);
      B.Body.position.copy(bodyPos);
      mixer.update(dt);
      for (let i = 0; i < posed.length; i++) saved[i].copy(posed[i].quaternion);
      bodyPos.copy(B.Body.position);
      if (gun) gun.visible = clip !== 'death';
      if (clip === 'death') return;

      crouch = damp(crouch, clip === 'crouch' ? 1 : 0, 10, dt);
      const aiming = clip === 'aim' || clip === 'fire' || alerted || fireT > 0;
      ready = damp(ready, aiming || speed < 0.6 ? 1 : 0.2, 8, dt);
      object3D.updateMatrixWorld(true);
      axis.set(1, 0, 0).applyQuaternion(object3D.quaternion);   // character's right
      if (crouch > 0.01) {
        ankleL.getWorldPosition(footL); ankleR.getWorldPosition(footR);
        B.Body.parent.getWorldPosition(V1);
        const scaleY = B.Body.parent.getWorldScale(V2).y;
        B.Body.position.y -= 0.42 * crouch / scaleY;
        B.Body.updateWorldMatrix(false, true);
        poleT.set(0, 0, -1).applyQuaternion(object3D.quaternion);
        solveIK(B.UpperLegL, B.LowerLegL, ankleL, footL, poleT);
        solveIK(B.UpperLegR, B.LowerLegR, ankleR, footR, poleT);
      }
      const lean = -crouch * 0.06 + aimPitch * 0.25 * ready - (hitT > 0 ? 0.12 : 0);
      if (Math.abs(lean) > 0.005) { rotateWorld(B.Abdomen, Q1.setFromAxisAngle(axis, lean * 0.5)); rotateWorld(B.Torso, Q1.setFromAxisAngle(axis, lean * 0.5)); }
      if (!gun) return;
      // the gun floats in front of the chest, pitched at the target; hands follow it
      const pistol = gunId === 'pistol';
      const pitch = aimPitch * ready - (1 - ready) * 0.75;
      const cy = 1.4 - crouch * 0.44;
      const reach = pistol ? 0.46 : 0.2;
      const bx = pistol ? 0.06 : 0.12, by = pistol ? 0.0 : -0.13;
      gunSlot.position.set(bx, cy + by * Math.cos(pitch) + reach * Math.sin(pitch), -0.06 - reach * Math.cos(pitch) + by * Math.sin(pitch) + kick * 0.04);
      gunSlot.rotation.set(pitch + kick * 0.05, (1 - ready) * 0.55, 0, 'YXZ');
      gunSlot.updateWorldMatrix(false, true);
      gripT.set(0.01, -0.02, 0.06).applyMatrix4(gunSlot.matrixWorld);
      foreT.set(pistol ? -0.04 : -0.02, pistol ? -0.04 : 0.02, pistol ? 0.05 : gunId === 'smg' ? -0.12 : -0.27).applyMatrix4(gunSlot.matrixWorld);
      poleT.set(0.8, -0.6, 0.15).applyQuaternion(object3D.quaternion);
      solveIK(B.UpperArmR, B.LowerArmR, B.WristR, gripT, poleT);
      poleT.set(-0.7, -0.75, 0.1).applyQuaternion(object3D.quaternion);
      solveIK(B.UpperArmL, B.LowerArmL, B.WristL, foreT, poleT);
    },
    setTint(color) {
      // one skinned mesh per soldier: coat colour baked into vertex colours, one geometry per coat
      let body = skinGeometry.get(color);
      if (!body) {
        // aSurf tells the surface shader cloth (0), skin (1), leather (2) and visor (3) apart
        const KIND = { Swat: 0, Skin: 1, Swat_Black: 2, Visor: 3 }, kinds = [];
        for (const m of meshes) {
          const g = m.geometry;
          for (let i = 0, n = g.index ? g.index.count : g.attributes.position.count; i < n; i++) kinds.push(KIND[m.userData.base.name] ?? 0);
        }
        body = mergeByColor(meshes.map(m => {
          const base = m.userData.base, c = natural(base, 0.2).color;
          if (base.name === 'Swat') c.set(color);
          else if (base.name === 'Swat_Black') c.set(color).multiplyScalar(0.42);
          return { geometry: m.geometry, color: c };
        }));
        body.setAttribute('aSurf', new THREE.BufferAttribute(new Float32Array(kinds), 1));
        skinGeometry.set(color, body);
      }
      if (!skinShared) {
        const plain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
        skinShared = surface(plain, 'cloth', { space: 'object', scale: def.height / spanOf(body), soldier: true });
        if (skinShared === plain) grime(plain, 26 / spanOf(body));
      }
      const first = meshes[0];
      if (!skinMesh) {
        skinMesh = new THREE.SkinnedMesh(body, skinShared);
        skinMesh.castShadow = true;
        first.parent.add(skinMesh);
        skinMesh.position.copy(first.position); skinMesh.quaternion.copy(first.quaternion); skinMesh.scale.copy(first.scale);
        skinMesh.bind(first.skeleton, first.bindMatrix);
        // generous fixed bounds: animation never leaves them
        skinMesh.boundingSphere = new THREE.Sphere();
        object3D.updateMatrixWorld(true);
        skinMesh.boundingSphere.center.set(0, 0.9, 0).applyMatrix4(skinMesh.matrixWorld.clone().invert());
        skinMesh.boundingSphere.radius = 1.6 / skinMesh.matrixWorld.getMaxScaleOnAxis();
        for (const m of meshes) m.visible = false;
      } else skinMesh.geometry = body;
    },
    setGear(weaponId) {
      if ((weaponId || '') === gunId) return;
      gunId = weaponId || '';
      if (gun) gunSlot.remove(gun);
      gun = null;
      if (weaponId) {
        gun = getWeaponModel(weaponId).object3D;
        gun.traverse(o => { o.castShadow = true; });
        gunSlot.add(gun); muzzle.position.fromArray(MANIFEST.weapons[weaponId].muzzle);
      }
    },
  };
}

/** Animation-shaped character: { object3D, play, update, setTint, height, muzzle }. Faces -Z. */
export function getCharacter() {
  if (cache.soldier) return createSoldier(cache.soldier, { clone: skinClone, getWeaponModel, surface, muzzle: id => MANIFEST.weapons[id].muzzle });
  if (cache.character) return gltfCharacter();
  CG ||= charGeo();
  const std = c => new THREE.MeshLambertMaterial({ color: c });
  const cloth = std(0x6b6f55), pants = std(0x4a4a3c), skin = std(SKIN[Math.random() * SKIN.length | 0]), gear = std(0x3a3b30), boots = std(0x2b241d);
  const object3D = new THREE.Group();
  const node = (parent, x, y, z) => { const n = new THREE.Group(); n.position.set(x, y, z); parent.add(n); return n; };
  const mesh = (parent, geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m; };
  const body = node(object3D, 0, 0, 0);
  const hips = node(body, 0, 0.92, 0);
  mesh(hips, CG.hips, pants);
  const spine = node(hips, 0, 0.05, 0);
  mesh(spine, CG.torso, cloth); mesh(spine, CG.vest, gear); mesh(spine, CG.pack, gear);
  const neck = node(spine, 0, 0.67, 0);
  mesh(neck, CG.head, skin, 0, 0.06, 0); mesh(neck, CG.hair, boots, 0, 0.08, 0.008);
  const helmet = mesh(neck, CG.helmet, gear, 0, 0.09, 0); helmet.visible = false;
  const arm = side => { const s = node(spine, side * 0.27, 0.52, 0); mesh(s, CG.uarm, cloth); const e = node(s, 0, -0.29, 0); mesh(e, CG.farm, skin); return [s, e]; };
  const leg = side => { const h = node(hips, side * 0.11, -0.04, 0); mesh(h, CG.thigh, pants); const k = node(h, 0, -0.43, 0); mesh(k, CG.shin, pants); mesh(k, CG.boot, boots); return [h, k]; };
  const [aR, eR] = arm(1), [aL, eL] = arm(-1), [lR, kR] = leg(1), [lL, kL] = leg(-1);
  const gunSlot = node(spine, 0.14, 0.34, -0.3);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.04, -0.6); gunSlot.add(muzzle);
  let gun = null, gunId = '';

  let clip = 'idle', phase = Math.random() * 6, blend = 0, flinch = 0, kick = 0, dead = 0;
  const pose = { hipY: 0.92, lean: 0, lR: 0, lL: 0, kR: 0, kL: 0, ready: 0.35, swing: 0, crouch: 0 };
  return {
    object3D, muzzle, height: 1.8,
    play(name) {
      if (name === 'hit') { flinch = 1; return; }
      if (name === 'fire') kick = 1;
      if (name !== 'death' && clip === 'death') { dead = 0; body.rotation.set(0, 0, 0); body.position.set(0, 0, 0); }
      clip = name;
    },
    update(dt) {
      if (clip === 'death') {
        dead = Math.min(1, dead + dt * 2.2);
        const e = dead * dead;
        body.rotation.x = e * Math.PI / 2; body.position.y = e * 0.16; body.position.z = e * 0.3;
        aR.rotation.set(2.6 * e, 0, 0.5 * e); aL.rotation.set(2.4 * e, 0, -0.6 * e); eR.rotation.x = eL.rotation.x = 0.3;
        return;
      }
      const moving = clip === 'walk' || clip === 'run' || clip === 'crouchwalk';
      const rate = clip === 'run' ? 11 : 7;
      if (moving) phase += dt * rate;
      blend = damp(blend, moving ? (clip === 'run' ? 0.85 : 0.5) : 0, 10, dt);
      const crouching = clip === 'crouch' || clip === 'crouchwalk';
      pose.crouch = damp(pose.crouch, crouching ? 1 : 0, 10, dt);
      const armed = !!gun, up = armed && (clip === 'aim' || clip === 'fire' || crouching) ? 1 : armed ? 0.55 : 0;
      pose.ready = damp(pose.ready, up, 12, dt);
      flinch = Math.max(0, flinch - dt * 4); kick = Math.max(0, kick - dt * 9);
      const s = Math.sin(phase), c = pose.crouch;
      hips.position.y = 0.92 - c * 0.36 + Math.abs(Math.cos(phase)) * 0.05 * blend;
      lR.rotation.x = s * 0.8 * blend + c * 1.35; lL.rotation.x = -s * 0.8 * blend + c * 0.55;
      kR.rotation.x = -Math.max(0, -Math.cos(phase)) * 1.2 * blend - c * 1.9; kL.rotation.x = -Math.max(0, Math.cos(phase)) * 1.2 * blend - c * 1.7;
      spine.rotation.x = -(clip === 'run' ? 0.22 : 0.05) - c * 0.2 + flinch * 0.3 + kick * 0.05;
      spine.rotation.y = -s * 0.06 * blend;
      const r = pose.ready;
      if (armed) {
        aR.rotation.set(0.35 + r * 0.6, 0, -0.1); eR.rotation.x = 1.45 - r * 0.5;
        aL.rotation.set(0.55 + r * 0.8, 0, 0.45); eL.rotation.x = 0.9 - r * 0.45;
        gunSlot.position.set(0.12, 0.2 + r * 0.22, -0.26 - r * 0.04 + kick * 0.05); gunSlot.rotation.x = (1 - r) * -0.35;
      } else {
        aR.rotation.set(-s * 0.7 * blend, 0, 0.08); aL.rotation.set(s * 0.7 * blend, 0, -0.08); eR.rotation.x = eL.rotation.x = 0.3 + blend * 0.6;
      }
    },
    setTint(color) { cloth.color.set(color); pants.color.set(color).multiplyScalar(0.62); },
    // optional extras (game code checks before calling)
    setGear(weaponId, helmetLevel) {
      helmet.visible = helmetLevel > 0;
      if ((weaponId || '') === gunId) return;
      gunId = weaponId || '';
      if (gun) gunSlot.remove(gun);
      gun = null;
      if (weaponId) { gun = getWeaponModel(weaponId).object3D; gunSlot.add(gun); muzzle.position.fromArray(MANIFEST.weapons[weaponId].muzzle); }
    },
  };
}

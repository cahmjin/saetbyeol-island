// PBR looks for the flat-coloured low-poly models: projected detail albedo / normal / roughness tinted by
// the model's own colour, plus height fog for every material. Without textures, materials are left alone.
import * as THREE from 'three';
import { rng, clamp } from './util.js';

// ---------------------------------------------------------------- height fog
// Haze is thinner high up, so hills stand out of the low mist. A material may set defines.HAZE to fade sooner.
THREE.ShaderChunk.fog_pars_vertex = `#ifdef USE_FOG
  varying float vFogDepth; varying float vFogY;
#endif`;
THREE.ShaderChunk.fog_vertex = `#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogY = dot(vec3(viewMatrix[1][0], viewMatrix[1][1], viewMatrix[1][2]), mvPosition.xyz) + cameraPosition.y;
#endif`;
THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG
  uniform vec3 fogColor; varying float vFogDepth; varying float vFogY;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear; uniform float fogFar;
  #endif
#endif`;
THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogD = fogDensity * vFogDepth * mix(1.12, 0.55, smoothstep(4.0, 60.0, vFogY));
    #ifdef HAZE
      fogD *= HAZE;
    #endif
    float fogFactor = 1.0 - exp( - fogD * fogD );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;

// ---------------------------------------------------------------- detail sets
let photo = null, macro = null;
const made = {};

function dataTexture(data, n, srgb) {
  const t = new THREE.DataTexture(data, n, n);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
  return t;
}
function valueNoise(seed, cells, n) {
  const r = rng(seed), v = Array.from({ length: cells * cells }, () => r());
  return (x, y) => {
    const fx = x * cells / n, fy = y * cells / n, i = fx | 0, j = fy | 0, a = fx - i, b = fy - j, sa = a * a * (3 - 2 * a), sb = b * b * (3 - 2 * b);
    const p = (u, w) => v[(w % cells) * cells + (u % cells)];
    return (p(i, j) * (1 - sa) + p(i + 1, j) * sa) * (1 - sb) + (p(i, j + 1) * (1 - sa) + p(i + 1, j + 1) * sa) * sb;
  };
}
/** Procedural set from a height function, for the looks no photo texture covers (cloth, sacking, gun steel). */
function proceduralSet(height, shade, rough, bump) {
  const n = 256, h = new Float32Array(n * n), dif = new Uint8Array(n * n * 4), nor = new Uint8Array(n * n * 4), arm = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) h[y * n + x] = height(x, y, n);
  let sum = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const k = (y * n + x) * 4, at = (u, v) => h[((v + n) % n) * n + (u + n) % n];
    const dx = (at(x + 1, y) - at(x - 1, y)) * bump, dy = (at(x, y + 1) - at(x, y - 1)) * bump, l = Math.hypot(dx, dy, 1);
    nor[k] = (-dx / l * 0.5 + 0.5) * 255; nor[k + 1] = (-dy / l * 0.5 + 0.5) * 255; nor[k + 2] = (1 / l * 0.5 + 0.5) * 255;
    const s = clamp(shade(x, y, h[y * n + x]), 0, 1);
    dif[k] = dif[k + 1] = dif[k + 2] = s * 255; sum += new THREE.Color().setRGB(s, s, s, THREE.SRGBColorSpace).r;
    arm[k] = 255; arm[k + 1] = clamp(rough(x, y, s), 0, 1) * 255; arm[k + 2] = 0;
    dif[k + 3] = nor[k + 3] = arm[k + 3] = 255;
  }
  return { map: dataTexture(dif, n, true), normalMap: dataTexture(nor, n), arm: dataTexture(arm, n), mean: sum / (n * n) };
}
function meanOf(texture) {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(texture.image, 0, 0, 32, 32);
  const d = g.getImageData(0, 0, 32, 32).data, col = new THREE.Color();
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) { col.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, THREE.SRGBColorSpace); sum += col.r * 0.3 + col.g * 0.55 + col.b * 0.15; }
  return sum / (d.length / 4);
}

/** textures: the loaded PBR sets by name ({ map, normalMap, roughnessMap }). */
export function initSurfaces(textures) { photo = textures; }

function set(name) {
  if (made[name]) return made[name];
  const fromPhoto = id => {
    const t = photo?.[id];
    return t?.map && t.normalMap && t.roughnessMap ? { map: t.map, normalMap: t.normalMap, arm: t.roughnessMap, mean: meanOf(t.map) } : null;
  };
  if (name === 'cloth') {
    const a = valueNoise(11, 6, 256), b = valueNoise(12, 14, 256), c = valueNoise(13, 64, 256);
    const weave = (x, y) => Math.sin(x * Math.PI / 4) * Math.sin(y * Math.PI / 4);
    return made[name] = proceduralSet((x, y) => a(x, y) * 3.2 + b(x, y) * 1.3 + weave(x, y) * 0.07 + c(x, y) * 0.2,
      (x, y) => 0.72 + (b(x, y) - 0.5) * 0.24 + (c(x, y) - 0.5) * 0.22 + weave(x, y) * 0.02, () => 0.9, 2.2);
  }
  if (name === 'burlap') {
    const a = valueNoise(21, 9, 256), c = valueNoise(22, 96, 256);
    const weave = (x, y) => Math.max(Math.sin(x * Math.PI / 8), Math.sin(y * Math.PI / 8));
    return made[name] = proceduralSet((x, y) => a(x, y) * 2.5 + weave(x, y) * 0.7 + c(x, y) * 0.5,
      (x, y) => 0.66 + weave(x, y) * 0.16 + (a(x, y) - 0.5) * 0.35 + (c(x, y) - 0.5) * 0.3, () => 0.95, 2);
  }
  if (name === 'steel') {
    const a = valueNoise(31, 8, 256), c = valueNoise(32, 128, 256), r = rng(33), mark = new Float32Array(256 * 256);
    for (let i = 0; i < 130; i++) { // hairline scratches
      let x = r() * 256, y = r() * 256; const ang = (r() - 0.5) * 0.9, len = 4 + r() * r() * 40;
      for (let s = 0; s < len; s++) mark[((y + Math.sin(ang) * s) & 255) * 256 + ((x + Math.cos(ang) * s) & 255)] = 0.4 + r() * 0.6;
    }
    return made[name] = proceduralSet((x, y) => c(x, y) * 0.35 - mark[y * 256 + x] * 0.3,
      (x, y) => 0.6 + (a(x, y) - 0.5) * 0.3 + (c(x, y) - 0.5) * 0.18 + mark[y * 256 + x] * 0.4, (x, y) => 0.55 + (a(x, y) - 0.5) * 0.35 - mark[y * 256 + x] * 0.15, 0.8);
  }
  return made[name] = fromPhoto(name);
}
function macroTex() {
  if (macro) return macro;
  const n = 128, data = new Uint8Array(n * n * 4), a = valueNoise(51, 8, n), b = valueNoise(52, 16, n), c = valueNoise(53, 32, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const k = (y * n + x) * 4; data[k] = data[k + 1] = data[k + 2] = (a(x, y) * 0.55 + b(x, y) * 0.3 + c(x, y) * 0.15) * 255; data[k + 3] = 255; }
  return (macro = dataTexture(data, n));
}

// tile: metres per texture repeat. albedo / normal: how strongly the detail shows. rust: share of rusted patches.
export const LOOKS = {
  plaster: { tex: 'plaster', tile: 2.6, albedo: 0.75, normal: 0.8, rough: 0.92, metal: 0, dirt: 0.5, ground: 0.4 },
  concrete: { tex: 'concrete', tile: 2.4, albedo: 0.9, normal: 1.0, rough: 0.9, metal: 0, dirt: 0.55, ground: 0.35 },
  planks: { tex: 'wood', tile: 1.8, albedo: 0.85, normal: 1.0, rough: 0.85, metal: 0, dirt: 0.4, ground: 0.35 },
  roof: { tex: 'roof', tile: 2.0, albedo: 0.85, normal: 1.1, rough: 0.82, metal: 0, dirt: 0.45, ground: 0 },
  paint: { tex: 'steel', tile: 3.4, albedo: 0.3, normal: 0.16, rough: 0.52, metal: 0.3, dirt: 0.55, ground: 0.45, rust: 0.2 },
  rust: { tex: 'rust', tile: 2.2, albedo: 0.9, normal: 0.9, rough: 0.72, metal: 0.4, dirt: 0.6, ground: 0.25, rust: 0.35 },
  burlap: { tex: 'burlap', tile: 0.55, albedo: 0.9, normal: 1.1, rough: 0.96, metal: 0, dirt: 0.6, ground: 0.3 },
  cloth: { tex: 'cloth', tile: 0.6, albedo: 0.7, normal: 0.9, rough: 0.9, metal: 0, dirt: 0.45, ground: 0 },
  gunmetal: { tex: 'steel', tile: 0.34, albedo: 0.65, normal: 0.5, rough: 0.46, metal: 0.65, dirt: 0.3, ground: 0 },
};

const cache = new Map();
/**
 * Returns a copy of `material` with the named look. options:
 *   space: 'world' (static scenery, instanced or not) or 'object' (moving models; units of the geometry)
 *   scale: metres per geometry unit in object space
 *   soldier: read the aSurf vertex attribute (0 cloth, 1 skin, 2 leather/gear, 3 visor)
 */
export function surface(material, look, { space = 'world', scale = 1, soldier = false } = {}) {
  const L = LOOKS[look];
  if (!L || !material?.isMeshStandardMaterial) return material;
  const s = set(L.tex);
  if (!s) return material;
  const key = [material.uuid, look, space, scale, soldier].join('|');
  if (cache.has(key)) return cache.get(key);
  const m = material.clone();
  m.map = null; m.normalMap = null; m.roughnessMap = null; m.aoMap = null; m.metalnessMap = null;
  m.roughness = L.rough; m.metalness = L.metal; m.envMapIntensity = L.metal > 0.2 ? 1.25 : 1;
  const world = space === 'world', rust = L.rust || 0;
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, {
      sfMap: { value: s.map }, sfNor: { value: s.normalMap }, sfArm: { value: s.arm }, sfMacro: { value: macroTex() },
      sfMean: { value: s.mean }, sfTile: { value: L.tile }, sfAlbedo: { value: L.albedo }, sfNormal: { value: L.normal },
      sfDirt: { value: L.dirt }, sfGround: { value: L.ground }, sfRust: { value: rust }, sfScale: { value: scale },
    });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float sfScale; varying vec3 sfP, sfN; varying float sfH;
        ${soldier ? 'attribute float aSurf; varying float sfKind;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        ${world ? `mat4 sfM = modelMatrix;
        #ifdef USE_INSTANCING
          sfM = modelMatrix * instanceMatrix;
        #endif
        sfP = (sfM * vec4(position, 1.0)).xyz; sfN = normalize(mat3(sfM) * normal); sfH = position.y;`
        : 'sfP = position * sfScale; sfN = normal; sfH = 10.0;'}
        ${soldier ? 'sfKind = aSurf;' : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D sfMap, sfNor, sfArm, sfMacro;
        uniform float sfMean, sfTile, sfAlbedo, sfNormal, sfDirt, sfGround, sfRust;
        varying vec3 sfP, sfN; varying float sfH;
        ${soldier ? 'varying float sfKind;' : ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${look === 'gunmetal' ? `// brown parts are wood or bakelite, not steel
        float sfWood = smoothstep(1.6, 2.6, diffuseColor.r / max(diffuseColor.b, 0.001)) * step(0.02, diffuseColor.r);` : ''}
        vec3 sfA = abs(sfN);
        vec2 sfUv = sfA.x > sfA.y && sfA.x > sfA.z ? sfP.zy : (sfA.y > sfA.z ? sfP.xz : sfP.xy);
        sfUv /= sfTile;
        vec3 sfT = texture2D(sfMap, sfUv).rgb;
        vec3 sfR = texture2D(sfArm, sfUv).rgb;
        float sfL = dot(sfT, vec3(0.3, 0.55, 0.15)) / sfMean;
        float sfB = texture2D(sfMacro, vec2(sfP.x + sfP.z, sfP.y) * 0.11).r;
        float sfF = texture2D(sfMacro, vec2(sfP.x - sfP.z * 0.7, sfP.y * 1.3 + sfP.z * 0.4) * 0.43 + 0.3).r;
        float sfCover = 1.0, sfPatch = 0.0, sfKindW = 0.0;
        ${soldier ? `
        sfKindW = floor(sfKind + 0.5);
        sfCover = sfKindW < 0.5 ? 1.0 : (sfKindW < 1.5 ? 0.18 : (sfKindW < 2.5 ? 0.6 : 0.05));
        if (sfKindW < 0.5) { // camouflage blotches on the uniform
          float c1 = texture2D(sfMacro, vec2(sfP.x + sfP.z, sfP.y) * 0.85).r, c2 = texture2D(sfMacro, vec2(sfP.z - sfP.x, sfP.y) * 1.25 + 0.47).r;
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.52, 0.56, 0.45), smoothstep(0.52, 0.57, c1));
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.5 + vec3(0.018, 0.012, 0.0), smoothstep(0.56, 0.61, c2));
        }` : ''}
        diffuseColor.rgb *= mix(1.0, clamp(sfL, 0.35, 1.9), sfAlbedo * sfCover);
        diffuseColor.rgb *= 1.0 + ((sfB - 0.5) * 0.7 + (sfF - 0.5) * 0.45) * sfDirt * sfCover;
        if (sfRust > 0.0) { // rusted patches that run down from the edges of the blotches
          float streak = texture2D(sfMacro, vec2((sfP.x + sfP.z) * 0.9, sfP.y * 0.09) + 0.13).r;
          float v = sfB * 0.45 + sfF * 0.3 + streak * 0.35;
          sfPatch = smoothstep(0.7 - sfRust * 0.28, 0.76 - sfRust * 0.2, v);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.065, 0.028) * (0.55 + 0.9 * sfF) * clamp(sfL, 0.5, 1.5), sfPatch * 0.85);
          diffuseColor.rgb *= 1.0 - smoothstep(0.55, 0.75, streak) * 0.22;
        }
        float sfFoot = 1.0 - smoothstep(0.0, 0.9, sfH + (sfF - 0.5) * 0.9);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.66, 0.58, 0.47), sfFoot * sfGround * 1.6);
        diffuseColor.rgb *= mix(1.0, sfR.r, 0.5 * sfCover);`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = roughness + (sfR.g - 0.55) * 0.55 * sfCover + sfPatch * 0.25 + sfFoot * sfGround * 0.3;
        ${soldier ? 'if (sfKindW > 0.5) roughnessFactor = sfKindW < 1.5 ? 0.62 : (sfKindW < 2.5 ? 0.68 + (sfF - 0.5) * 0.3 : 0.12);' : ''}
        ${look === 'gunmetal' ? 'roughnessFactor = mix(roughnessFactor, 0.72, sfWood);' : ''}
        roughnessFactor = clamp(roughnessFactor, 0.1, 1.0);`)
      .replace('#include <metalnessmap_fragment>', `float metalnessFactor = metalness * (1.0 - sfPatch);
        ${soldier ? 'if (sfKindW > 2.5) metalnessFactor = 0.6;' : ''}
        ${look === 'gunmetal' ? 'metalnessFactor *= 1.0 - sfWood;' : ''}`)
      .replace('#include <normal_fragment_maps>', `{
        // tangent frame from screen derivatives, so any geometry (skinned, instanced, no uvs) works
        vec3 q0 = dFdx(- vViewPosition), q1 = dFdy(- vViewPosition);
        vec2 st0 = dFdx(sfUv), st1 = dFdy(sfUv);
        vec3 q1perp = cross(q1, normal), q0perp = cross(normal, q0);
        vec3 T = q1perp * st0.x + q0perp * st1.x, B = q1perp * st0.y + q0perp * st1.y;
        float det = max(dot(T, T), dot(B, B));
        vec3 mapN = texture2D(sfNor, sfUv).xyz * 2.0 - 1.0;
        mapN.xy *= sfNormal * sfCover * (1.0 - smoothstep(18.0, 70.0, length(vViewPosition)));
        if (det > 0.0) { float k = inversesqrt(det); normal = normalize(T * (mapN.x * k) + B * (mapN.y * k) + normal * mapN.z); }
      }`);
  };
  m.customProgramCacheKey = () => ['surface', look === 'gunmetal', world, soldier].join(':');
  cache.set(key, m);
  return m;
}

/** Material names used by the stock models, mapped to a look. */
export function lookFor(kind, name = '') {
  if (kind === 'sandbag') return 'burlap';
  if (kind === 'container' || kind === 'frame') return /Wood/.test(name) ? 'planks' : /Cardboard|Tape/.test(name) ? 'burlap' : 'paint';
  if (kind === 'wreck') return name === 'Black' ? null : /Rust/.test(name) ? 'rust' : 'paint';
  if (kind === 'fencemetal') return /Texture/.test(name) ? null : 'paint';
  if (kind.startsWith('house') || kind.startsWith('shed')) {
    if (/Wood|Brown/.test(name)) return 'planks';
    if (/Red|Main|DarkGrey/.test(name)) return 'roof';
    if (/Stone/.test(name)) return 'concrete';
    if (/Metal/.test(name)) return 'paint';
    return 'plaster';
  }
  return null;
}

/**
 * For weapons and first-person arms: gives every standard-material mesh under `root` the matching look.
 * Call once after building the model.
 */
export function surfaceViewModel(root) {
  root.traverse(o => {
    if (!o.isMesh || !o.material?.isMeshStandardMaterial) return;
    o.updateWorldMatrix(true, false);
    const name = o.material.name || '';
    if (/Skin|Bullet/.test(name)) return;
    const look = /Shirt|Glove/.test(name) ? 'cloth' : /Wood/.test(name) ? 'planks' : 'gunmetal';
    o.material = surface(o.material, look, { space: 'object', scale: o.matrixWorld.getMaxScaleOnAxis() });
  });
  return root;
}

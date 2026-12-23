// Foliage shading and the trees: real models near the viewer, cross-faded into billboards further out.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MANIFEST, modelNodes, billboardTexture, getProp } from './assets.js';
import { hash2 } from './util.js';

export const windTime = { value: 0 };
/** World direction towards the sun, set once the sky is known. */
export const sunDir = { value: new THREE.Vector3(0.4, 0.7, 0.4).normalize() };
/** Trees are full models out to NEAR metres; over the last BAND they dissolve into their billboard. */
const NEAR = 58, BAND = 8;

const DITHER = 'fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))';
const FADE_PARS = 'varying float vFade;';
const FADE_VERTEX = `vec3 io = vec3(0.0);
  #ifdef USE_INSTANCING
    io = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  #endif
  vFade = smoothstep(${(NEAR - BAND).toFixed(1)}, ${NEAR.toFixed(1)}, distance(io, cameraPosition));`;

/**
 * Lambert copy of an alpha-tested plant material. Normals are not flipped on back faces (they point out and up),
 * a little of the albedo glows so the shadow side never goes black, and thin mips are thickened with distance.
 * sway: metres of wind movement per metre of height. fade: 'near' dissolves out for the billboard swap.
 */
export function foliageMaterial(src, { sway = 0.012, fade = null, fill = 0.16, through = 0, alphaTest = 0.36, color = 0xffffff } = {}) {
  const m = new THREE.MeshLambertMaterial({ map: src.map, color, alphaTest, side: src.side === THREE.FrontSide ? THREE.FrontSide : THREE.DoubleSide, vertexColors: !!src.vertexColors });
  m.onBeforeCompile = sh => {
    sh.uniforms.uTime = windTime; sh.uniforms.uSun = sunDir;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
      uniform float uTime; ${fade ? FADE_PARS : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.23;
          float sw = (sin(uTime * 1.6 + ph) * 0.7 + sin(uTime * 3.3 + ph * 2.7 + position.y * 0.9) * 0.3) * ${sway.toFixed(4)} * max(position.y, 0.0);
          transformed.x += sw; transformed.z += sw * 0.6;
        #endif
        ${fade ? FADE_VERTEX : ''}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      uniform vec3 uSun;
      ${fade ? FADE_PARS : ''}`)
      .replace('#include <map_fragment>', `${fade ? `if (${DITHER} < vFade) discard;` : ''}
        #include <map_fragment>
        diffuseColor.a *= 1.0 + min(length(vViewPosition), 90.0) * 0.011;`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        #ifdef DOUBLE_SIDED
          normal *= faceDirection;
        #endif`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          // sky light in the crown, and sunlight coming through the needles when looking towards it
          float back = pow(max(dot(normalize(-vViewPosition), normalize(mat3(viewMatrix) * uSun)), 0.0), 3.0);
          totalEmissiveRadiance += diffuseColor.rgb * (vec3(0.86, 0.95, 1.08) * ${fill.toFixed(3)} + vec3(1.35, 1.25, 0.6) * back * ${through.toFixed(3)});
        }`);
  };
  m.customProgramCacheKey = () => ['foliage', sway, fade, fill, through].join(':');
  return m;
}

function barkMaterial(src) {
  const m = new THREE.MeshLambertMaterial({ map: src.map, color: 0xffffff, vertexColors: !!src.vertexColors });
  m.color.setRGB(1.35, 1.3, 1.25);
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${FADE_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${FADE_VERTEX}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${FADE_PARS}`)
      .replace('#include <map_fragment>', `if (${DITHER} < vFade) discard;\n#include <map_fragment>`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.5;`);
  };
  m.customProgramCacheKey = () => 'bark';
  return m;
}

/** A card that turns to the viewer (and leans back when seen from above), lit like the crown it stands for. */
function billboardMaterial(map, halfHeight) {
  const m = new THREE.MeshLambertMaterial({ map, alphaTest: 0.34, color: 0xdfe4d6, side: THREE.DoubleSide });
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${FADE_PARS}`)
      .replace('#include <beginnormal_vertex>', `
        vec3 bo = vec3(0.0);
        #ifdef USE_INSTANCING
          bo = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #endif
        vec3 toCam = cameraPosition - bo;
        vec3 flatDir = normalize(vec3(toCam.x, 0.0, toCam.z) + vec3(0.0, 0.0, 0.0001));
        vec3 objectNormal = normalize(flatDir * 0.45 + vec3(0.0, 0.9, 0.0));`)
      .replace('#include <begin_vertex>', `
        float halfH = ${halfHeight.toFixed(2)};
        float lean = clamp(atan(toCam.y - halfH, length(toCam.xz)), 0.0, 1.1) * 0.75;
        vec3 right = vec3(flatDir.z, 0.0, -flatDir.x);
        vec3 up = vec3(0.0, cos(lean), 0.0) - flatDir * sin(lean);
        vec3 transformed = right * position.x + up * (position.y - halfH) + vec3(0.0, halfH, 0.0);
        ${FADE_VERTEX}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${FADE_PARS}`)
      .replace('#include <map_fragment>', `if (${DITHER} >= vFade) discard;
        #include <map_fragment>
        diffuseColor.a *= 1.0 + min(length(vViewPosition), 500.0) * 0.0032;`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        #ifdef DOUBLE_SIDED
          normal *= faceDirection;
        #endif`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.86, 0.95, 1.08) * 0.37;`);
  };
  m.customProgramCacheKey = () => 'billboard' + halfHeight;
  return m;
}

export const TREES = {
  firTall: { trunk: 0.36, height: 10 },
  pineMedium: { trunk: 0.27, height: 7 },
  firYoung: { trunk: 0.17, height: 3.4 },
};

/** Near geometry for one tree kind: the model, else crossed billboard cards, else the procedural pine. */
function nearParts(kind) {
  const nodes = modelNodes(kind);
  if (nodes) return { parts: nodes[0].parts.map(p => ({ geometry: p.geometry, material: p.material.alphaTest || p.material.transparent ? foliageMaterial(p.material, { sway: 0.004, fade: 'near', fill: 0.62, through: 1.1 }) : barkMaterial(p.material) })), far: true };
  const map = billboardTexture(kind);
  if (!map) return { parts: getProp('pine').parts.map(p => ({ geometry: p.geometry, material: p.material })), far: false };
  const [w, h] = MANIFEST.billboards[kind].size;
  const geometry = mergeGeometries([0, 1, 2].map(k => new THREE.PlaneGeometry(w, h).translate(0, h / 2, 0).rotateY(k * Math.PI / 3)));
  const n = geometry.attributes.normal, p = geometry.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < n.count; i++) { v.set(p.getX(i) / w * 2, 0.9, p.getZ(i) / w * 2).normalize(); n.setXYZ(i, v.x, v.y, v.z); }
  return { parts: [{ geometry, material: foliageMaterial({ map, side: THREE.DoubleSide }, { sway: 0.003, fade: 'near', fill: 0.5, through: 0.8 }) }], far: true };
}

export function createForest(group) {
  const lists = { firTall: [], pineMedium: [], firYoung: [] };
  let kinds = null;
  const last = { x: 1e9, y: 0, z: 1e9, yaw: 0, steep: false };
  const Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  return {
    lists,
    add(kind, x, y, z, yaw, s) {
      const a = hash2(Math.round(x * 3), Math.round(z * 3)), b = hash2(Math.round(z * 3) + 7, Math.round(x * 3));
      lists[kind].push({
        x, y, z,
        m: new THREE.Matrix4().compose(P.set(x, y, z), Q.setFromAxisAngle(UP, yaw), S.set(s, s * (0.9 + b * 0.22), s)),
        flat: new THREE.Matrix4().compose(P.set(x, y, z), Q.identity(), S.set(s, s * (0.9 + b * 0.22), s)),
        tint: new THREE.Color(0.82 + a * 0.36, 0.86 + b * 0.26, 0.8 + (1 - a) * 0.22),
      });
    },
    build() {
      kinds = Object.entries(lists).filter(([, list]) => list.length).map(([kind, list]) => {
        const { parts, far } = nearParts(kind);
        const inst = (geometry, material, shadow) => {
          const mesh = new THREE.InstancedMesh(geometry, material, list.length);
          mesh.frustumCulled = false; mesh.castShadow = shadow; mesh.receiveShadow = true;
          mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          mesh.setColorAt(0, list[0].tint); mesh.count = 0;
          group.add(mesh);
          return mesh;
        };
        const near = parts.map(p => inst(p.geometry, p.material, true));
        let card = null;
        if (far) {
          const [w, h] = MANIFEST.billboards[kind].size, map = billboardTexture(kind);
          if (map) card = inst(new THREE.PlaneGeometry(w, h).translate(0, h / 2, 0), billboardMaterial(map, h / 2), false);
        }
        return { list, near, card };
      });
    },
    /** yaw / pitch: where the camera looks, so trees behind it are skipped */
    update(x, y, z, yaw, pitch, ground) {
      windTime.value = performance.now() * 0.001;
      const steep = pitch < -0.95 || y - ground > 40;
      const turned = Math.abs(Math.atan2(Math.sin(yaw - last.yaw), Math.cos(yaw - last.yaw)));
      if (Math.hypot(x - last.x, z - last.z) < 1.5 && Math.abs(y - last.y) < 3 && turned < 0.14 && steep === last.steep) return;
      Object.assign(last, { x, y, z, yaw, steep });
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      for (const k of kinds) {
        let n = 0, f = 0;
        for (const t of k.list) {
          const dx = t.x - x, dz = t.z - z, flat = Math.hypot(dx, dz), d = Math.hypot(flat, t.y - y);
          // close trees stay whatever the view, for their shadows
          if (!steep && flat > 28 && (dx * fx + dz * fz) / flat < 0.22) continue;
          if (d < NEAR + 2 || !k.card) { for (const m of k.near) { m.setMatrixAt(n, t.m); m.setColorAt(n, t.tint); } n++; }
          if (d >= NEAR - BAND - 2 && k.card) { k.card.setMatrixAt(f, t.flat); k.card.setColorAt(f, t.tint); f++; }
        }
        for (const m of k.near) { m.count = n; m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; }
        if (k.card) { k.card.count = f; k.card.instanceMatrix.needsUpdate = true; k.card.instanceColor.needsUpdate = true; }
      }
    },
  };
}

/**
 * Small scenery re-bucketed around the viewer: instances beyond `range` or behind the camera are not drawn,
 * and those past `lod` use the light geometry. Every instance is culled on its own, so chunks never pop.
 */
export function createScatter(group) {
  const kinds = new Map();
  const last = { x: 1e9, z: 1e9, yaw: 0, high: false };
  const entry = kind => kinds.get(kind) || kinds.set(kind, { list: [], tiers: null }).get(kind);
  return {
    add(kind, matrix, tint = null) { entry(kind).list.push({ x: matrix.elements[12], z: matrix.elements[14], m: matrix.clone(), tint }); },
    list: kind => entry(kind).list,
    /** hi / lo: [{ geometry, material }]; lo is used beyond lod metres */
    build(kind, hi, lo, { range, lod = range, shadow = false, keep = 16 }) {
      const k = entry(kind);
      if (!k.list.length || !hi) return;
      const inst = (part, cast) => {
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, k.list.length);
        mesh.frustumCulled = false; mesh.castShadow = cast; mesh.receiveShadow = true;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        if (k.list[0].tint) mesh.setColorAt(0, k.list[0].tint);
        mesh.count = 0; group.add(mesh);
        return mesh;
      };
      k.tiers = { range, lod, keep, hi: hi.map(p => inst(p, shadow)), lo: lo ? lo.map(p => inst(p, false)) : [] };
      last.x = 1e9;
    },
    update(x, z, yaw, high) {
      const turned = Math.abs(Math.atan2(Math.sin(yaw - last.yaw), Math.cos(yaw - last.yaw)));
      if (Math.hypot(x - last.x, z - last.z) < 2 && turned < 0.14 && high === last.high) return;
      Object.assign(last, { x, z, yaw, high });
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      for (const { list, tiers } of kinds.values()) {
        if (!tiers) continue;
        let a = 0, b = 0;
        const put = (meshes, i, it) => { for (const m of meshes) { m.setMatrixAt(i, it.m); if (it.tint) m.setColorAt(i, it.tint); } };
        for (const it of list) {
          const dx = it.x - x, dz = it.z - z, d = Math.hypot(dx, dz);
          if (d > tiers.range || (!high && d > tiers.keep && (dx * fx + dz * fz) / d < 0.22)) continue;
          if (d < tiers.lod || !tiers.lo.length) put(tiers.hi, a++, it); else put(tiers.lo, b++, it);
        }
        for (const [meshes, n] of [[tiers.hi, a], [tiers.lo, b]]) for (const m of meshes) {
          m.count = n; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
        }
      }
    },
  };
}

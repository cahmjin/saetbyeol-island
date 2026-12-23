// First-person arms cut from the textured soldier: the two arms of its skinned mesh, driven bone by bone from the
// viewmodel's own IK, so the player wears the same sleeves and gloves as the bots.
import * as THREE from 'three';
import { clamp } from './util.js';

const V = THREE.Vector3, Q = THREE.Quaternion;
const FINGER = ['Index', 'Middle', 'Ring', 'Pinky'];
/** how far along the forearm each roll bone sits (0 elbow, 1 wrist) */
const ROLL = [0, 0.33, 0.67, 1];
const HOSE = 0.084; // metres from the upper arm's axis

const cuts = new WeakMap();
/** One side of the model at rest: its joints and the triangles that belong to the arm, skinned to a flat skeleton. */
function cut(gltf, side) {
  const scene = gltf.scene, S = side > 0 ? 'Right' : 'Left';
  scene.updateMatrixWorld(true);
  const node = n => scene.getObjectByName(`mixamorig${S}${n}`);
  const joint = n => {
    const o = node(n), p = new V(), q = new Q(), s = new V();
    o.matrixWorld.decompose(p, q, s);
    return { p, q };
  };
  const names = ['Arm', 'ForeArm', 'Hand'];
  for (const f of ['Thumb', ...FINGER]) for (let i = 1; i <= 4; i++) names.push(`Hand${f}${i}`);
  const J = Object.fromEntries(names.map(n => [n, joint(n)]));
  // output bones: upper arm, four forearm roll bones, hand, three segments per finger
  const bones = [J.Arm, ...ROLL.map(t => ({ p: J.ForeArm.p.clone().lerp(J.Hand.p, t), q: J.ForeArm.q })), J.Hand];
  const HAND = bones.length - 1, slot = {};
  for (const f of ['Thumb', ...FINGER]) for (let i = 1; i <= 3; i++) { slot[`Hand${f}${i}`] = bones.length; bones.push(J[`Hand${f}${i}`]); }
  const along = J.Hand.p.clone().sub(J.ForeArm.p), len2 = along.lengthSq(), reach = J.ForeArm.p.clone().sub(J.Arm.p);

  const meshes = [];
  scene.traverse(mesh => {
    if (!mesh.isSkinnedMesh) return;
    const g = mesh.geometry, count = g.attributes.position.count, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
    // what each source bone is: a chain name on this side, or anything else
    const role = mesh.skeleton.bones.map(b => {
      const m = new RegExp(`^mixamorig${S}(Arm|ForeArm|Hand(?:(?:Thumb|Index|Middle|Ring|Pinky)\\d)?)$`).exec(b.name);
      return m ? m[1] : null;
    });
    const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), idx = new Uint16Array(count * 4), wgt = new Float32Array(count * 4), share = new Float32Array(count);
    const p = new V(), n = new V(), tip = new V(), normal = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    for (let i = 0; i < count; i++) {
      mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld);
      n.fromBufferAttribute(g.attributes.normal, i).applyMatrix3(normal).normalize();
      p.toArray(pos, i * 3); n.toArray(nor, i * 3);
      const w = new Map(), add = (b, x) => w.set(b, (w.get(b) || 0) + x);
      for (let k = 0; k < 4; k++) {
        const x = SW.getComponent(i, k);
        if (!x) continue;
        const r = role[SI.getComponent(i, k)];
        if (!r) { add(0, x); continue; } // shoulder and chest weights ride the upper arm
        share[i] += x;
        if (r === 'Arm') add(0, x);
        else if (r === 'ForeArm') {
          const t = clamp(tip.subVectors(p, J.ForeArm.p).dot(along) / len2, 0, 1);
          let a = 0; while (a < ROLL.length - 2 && t > ROLL[a + 1]) a++;
          const f = (t - ROLL[a]) / (ROLL[a + 1] - ROLL[a]);
          add(1 + a, x * (1 - f)); add(2 + a, x * f);
        } else if (r === 'Hand') add(HAND, x);
        else add(slot[r.replace(/4$/, '3')], x);
      }
      const top = [...w].sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((s, e) => s + e[1], 0) || 1;
      top.forEach(([b, x], k) => { idx[i * 4 + k] = b; wgt[i * 4 + k] = x / sum; });
    }
    // the hose that ran on to the pack on the back would hang in the air: what stands clear of the upper sleeve goes
    const stray = v => {
      p.fromArray(pos, v * 3).sub(J.Arm.p);
      const t = p.dot(reach) / reach.lengthSq();
      return t < 0.5 && p.addScaledVector(reach, -t).length() > HOSE;
    };
    const src = g.index, keep = [];
    for (let t = 0; t < (src ? src.count : count); t += 3) {
      const tri = src ? [src.getX(t), src.getX(t + 1), src.getX(t + 2)] : [t, t + 1, t + 2];
      if (tri.every(v => share[v] > 0.5 && !stray(v))) keep.push(...tri);
    }
    if (!keep.length) return;
    // only the vertices in use
    const map = new Map(), used = [];
    const index = keep.map(v => { if (!map.has(v)) { map.set(v, used.length); used.push(v); } return map.get(v); });
    const geo = new THREE.BufferGeometry();
    const take = (name, array, size, Type) => { const out = new Type(used.length * size); used.forEach((v, k) => { for (let c = 0; c < size; c++) out[k * size + c] = array[v * size + c]; }); geo.setAttribute(name, new THREE.BufferAttribute(out, size)); };
    take('position', pos, 3, Float32Array); take('normal', nor, 3, Float32Array);
    take('skinIndex', idx, 4, Uint16Array); take('skinWeight', wgt, 4, Float32Array);
    const uv = g.attributes.uv, uvs = new Float32Array(used.length * 2);
    used.forEach((v, k) => { uvs[k * 2] = uv.getX(v); uvs[k * 2 + 1] = uv.getY(v); });
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(index);
    const material = mesh.material.clone();
    material.side = THREE.DoubleSide; // the sleeve is open where it was cut from the shoulder
    meshes.push({ geo, material });
  });
  return { J, bones, meshes, HAND, slot };
}

/**
 * One arm. side: 1 right, -1 left. draw(shoulder, elbow, wrist, handQuat) places it; hand.pose(a, b, k) bends the
 * fingers (the pose tables of the code-built glove); hand.group rides the wrist for things held in the fingers.
 */
export function mixamoArm(gltf, side) {
  let byside = cuts.get(gltf);
  if (!byside) cuts.set(gltf, byside = {});
  const data = byside[side] ||= cut(gltf, side), { J, HAND, slot } = data;

  const object3D = new THREE.Group();
  const bones = data.bones.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; });
  const inverses = data.bones.map(b => new THREE.Matrix4().compose(b.p, b.q, new V(1, 1, 1)).invert());
  const skeleton = new THREE.Skeleton(bones, inverses);
  for (const { geo, material } of data.meshes) {
    const mesh = new THREE.SkinnedMesh(geo, material);
    mesh.frustumCulled = false;
    object3D.add(mesh);
    mesh.bind(skeleton, new THREE.Matrix4());
  }
  object3D.add(...bones);
  const group = new THREE.Group(); object3D.add(group);

  // ---- the hand's own frame at rest: fingers along +y, back of the hand +z, thumb on -x for the right hand
  const wrist0 = J.Hand.p;
  const y = J.HandMiddle1.p.clone().sub(wrist0).normalize();
  const x = J.HandPinky1.p.clone().sub(J.HandIndex1.p).multiplyScalar(side);
  x.addScaledVector(y, -x.dot(y)).normalize();
  const frame = new Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, new V().crossVectors(x, y)));
  const unframe = frame.clone().invert();
  const local = (p, from) => p.clone().sub(from).applyQuaternion(unframe);
  const chains = ['Thumb', ...FINGER].map(f => {
    const at = [1, 2, 3, 4].map(i => J[`Hand${f}${i}`].p);
    const rest = [0, 1, 2].map(i => local(at[i + 1], at[i]));
    return { name: f, root: local(at[0], wrist0), len: rest.map(v => v.length()), dir: rest.map(v => v.normalize()), slot: slot[`Hand${f}1`] };
  });
  let bend = null, thumb = null;
  const vec = a => new V(...a);
  function pose(a, b = a, k = 0) {
    bend = a.f.map((f, i) => f.map((d, n) => (d + (b.f[i][n] - d) * k) * Math.PI / 180));
    thumb = a.t.map((t, n) => { const d = vec(t).lerp(vec(b.t[n]), k).normalize(); d.x *= side; return d; });
  }

  // ---- arm frames
  const FRONT = new V(0, 0, 1);
  const upper0 = J.ForeArm.p.clone().sub(J.Arm.p), fore0 = J.Hand.p.clone().sub(J.ForeArm.p);
  const lengths = { upper: upper0.length(), fore: fore0.length() };
  upper0.normalize(); fore0.normalize();
  const basis = (dir, hinge) => new Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(dir, hinge, new V().crossVectors(dir, hinge)));
  // at rest the elbow would bend the forearm forward
  const hinge0 = new V().crossVectors(upper0, FRONT).normalize(), upperRest = basis(upper0, hinge0).invert();
  const one = new V(1, 1, 1);
  const u = new V(), f = new V(), hinge = new V(), p = new V(), d = new V();
  const qUpper = new Q(), qWrist = new Q(), qHand = new Q(), q = new Q(), r = new Q(), align = new Q(), flex = new Q(), X = new V(1, 0, 0), Y = new V(0, 1, 0);
  const place = (i, at, delta) => { bones[i].matrix.compose(at, r.copy(delta).multiply(data.bones[i].q), one); bones[i].matrixWorldNeedsUpdate = true; };

  function draw(shoulder, elbow, wrist, quat) {
    u.subVectors(elbow, shoulder).normalize(); f.subVectors(wrist, elbow).normalize();
    hinge.crossVectors(u, f);
    if (hinge.lengthSq() < 1e-6) hinge.crossVectors(u, FRONT);
    hinge.normalize();
    qUpper.copy(basis(u, hinge)).multiply(upperRest);
    place(0, shoulder, qUpper);
    // the whole forearm rolls with the hand, so sleeve and cuff never wring: the twist is left at the elbow, out of shot
    qHand.copy(quat).multiply(unframe);
    qWrist.setFromUnitVectors(d.copy(fore0).applyQuaternion(qHand), f).multiply(qHand);
    ROLL.forEach((t, i) => place(1 + i, p.copy(elbow).lerp(wrist, t), qWrist));
    place(HAND, wrist, qHand);
    chains.forEach((c, n) => {
      p.copy(c.root).applyQuaternion(quat).add(wrist);
      let turn = 0;
      for (let i = 0; i < 3; i++) {
        if (n === 0) align.setFromUnitVectors(c.dir[i], thumb[i]);
        else {
          turn += bend[n - 1][i];
          align.setFromUnitVectors(c.dir[i], Y).premultiply(flex.setFromAxisAngle(X, -turn));
        }
        q.copy(quat).multiply(align).multiply(unframe);
        place(c.slot + i, p, q);
        p.addScaledVector(d.copy(c.dir[i]).applyQuaternion(align).applyQuaternion(quat), c.len[i]);
      }
    });
    group.position.copy(wrist); group.quaternion.copy(quat);
  }
  const triangles = data.meshes.reduce((s, m) => s + m.geo.index.count / 3, 0);
  return { object3D, hand: { group, pose }, draw, lengths, triangles, bones, chains };
}

// The textured soldier that bots wear: layered clips (legs and upper body apart), procedural aim on the spine, the gun
// held at the right hand with the left hand on the fore-end, and hit shapes that follow the skeleton.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lerp, damp, smooth, angDiff } from './util.js';
import { heightAt } from './terrain.js';

// physics.js reaches world.js, which reaches assets.js and so this file: the game hands the query in instead of an import cycle
let groundAt = (x, z) => heightAt(x, z);
export const bindGround = fn => { groundAt = fn; };

const PI = Math.PI, V = THREE.Vector3, Q = THREE.Quaternion;
const UP = new V(0, 1, 0), ZERO = new V(), FWD_MODEL = new V(0, 0, 1);
const LOWER = /^mixamorig(Hips|LeftUpLeg|LeftLeg|LeftFoot|LeftToe|RightUpLeg|RightLeg|RightFoot|RightToe)/;
const ONCE = new Set(['Reload', 'Hit', 'DeathFront', 'DeathBack', 'DeathHead', 'DeathCrouch', 'Land', 'Jump']);
/** locomotion sets: direction (radians, right positive) to clip */
const DIRS = [['', 0], ['StrafeR', PI / 2], ['Back', PI], ['StrafeL', -PI / 2]];
const WALK = ['Walk', 'StrafeR', 'WalkBack', 'StrafeL'], RUN = ['Run', 'RunStrafeR', 'RunBack', 'RunStrafeL'];
/** metres of ground covered per cycle, measured from the planted foot of each clip */
export const STRIDE = { walk: 1.91, run: 2.35, crouch: 2.04 };
/** how far the chest is turned away from the line of the rifle when it is shouldered */
const BLADE = 0.55;
/** third-person hold per weapon, in gun space: the middle of the grip and where the left palm goes under the fore-end */
const HOLD = {
  ar: { grip: [0, -0.01, 0.012], fore: [0, 0.052, -0.27], reach: 0.27 },
  smg: { grip: [0, -0.005, 0.004], fore: [0, 0.064, -0.17], reach: 0.25 },
  shotgun: { grip: [0, -0.01, 0.01], fore: [0, -0.003, -0.28], reach: 0.23 },
  dmr: { grip: [0, -0.005, 0.012], fore: [0, 0.092, -0.26], reach: 0.27 },
  sniper: { grip: [0, -0.02, 0.022], fore: [0, 0.0, -0.27], reach: 0.25 },
  pistol: { grip: [0, -0.02, 0], fore: [-0.02, -0.035, 0] },
};
const BONES = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'HeadTop_End', 'RightArm', 'RightForeArm', 'RightHand', 'RightHandMiddle1',
  'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandMiddle1', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase'];
const POSED = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'RightArm', 'RightForeArm', 'RightHand', 'LeftArm', 'LeftForeArm', 'LeftHand'];

const v1 = new V(), v2 = new V(), v3 = new V(), v4 = new V(), v5 = new V(), aimDir = new V(), right = new V(), pole = new V(), target = new V(), palm = new V(), mid = new V();
const q1 = new Q(), q2 = new Q(), q3 = new Q(), qAim = new Q(), qCarry = new Q(), m4 = new THREE.Matrix4();
const heading = v => Math.atan2(-v.x, -v.z);

function rotateWorld(bone, q) {
  bone.parent.getWorldQuaternion(q2);
  bone.quaternion.premultiply(q2).premultiply(q).premultiply(q3.copy(q2).invert());
  bone.updateWorldMatrix(false, true);
}
const turn = (bone, axis, angle) => { if (Math.abs(angle) > 0.002) rotateWorld(bone, q1.setFromAxisAngle(axis, angle)); };
function solveIK(upper, lower, end, goal, bend) {
  const S = upper.getWorldPosition(v1), E = lower.getWorldPosition(v2), W = end.getWorldPosition(v3);
  const a = S.distanceTo(E), b = E.distanceTo(W), d = v4.subVectors(goal, S);
  const c = clamp(d.length(), Math.abs(a - b) + 0.01, a + b - 0.002);
  d.normalize();
  const x = (a * a - b * b + c * c) / (2 * c), y = Math.sqrt(Math.max(0, a * a - x * x));
  const p = v5.copy(bend).addScaledVector(d, -bend.dot(d)).normalize();
  const elbow = p.multiplyScalar(y).addScaledVector(d, x);
  rotateWorld(upper, q1.setFromUnitVectors(E.sub(S).normalize(), elbow.normalize()));
  lower.getWorldPosition(E); end.getWorldPosition(W);
  rotateWorld(lower, q1.setFromUnitVectors(W.sub(E).normalize(), v4.subVectors(goal, E).normalize()));
}

/** Which death plays for a combatant. */
function deathClip(c) {
  const d = c.death || {};
  const behind = d.from && (d.from.x - c.pos.x) * -Math.sin(c.yaw) + (d.from.z - c.pos.z) * -Math.cos(c.yaw) < 0;
  return d.part === 'head' ? 'DeathHead' : d.crouch ? 'DeathCrouch' : behind ? 'DeathBack' : 'DeathFront';
}
// where the joints of each death end up, seen from above: [x, z] in the combatant's own space
const footprints = {};
const OUTLINE = ['Hips', 'Spine2', 'Head', 'HeadTop_End', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase'];
/** World [x, z] points the fallen body will cover once its death has played out, known from the moment of death. */
export function deathFootprint(c) {
  const list = footprints[deathClip(c)];
  if (!list || !c.model?.skeletal) return null;
  const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw);
  return list.map(([x, z]) => [c.pos.x + x * cos + z * sin, c.pos.z - x * sin + z * cos]);
}

// ---------------------------------------------------------------- data shared by every soldier
const libraries = new WeakMap();
function library(gltf, clone) {
  let lib = libraries.get(gltf);
  if (lib) return lib;
  lib = { lower: {}, upper: {}, dur: {}, phase: {}, tints: new Map(), chestRest: new Q(), headRest: new Q() };
  for (const clip of gltf.animations) {
    const part = lower => new THREE.AnimationClip(clip.name + (lower ? '_l' : '_u'), clip.duration, clip.tracks.filter(t => LOWER.test(t.name) === lower));
    lib.lower[clip.name] = part(true); lib.upper[clip.name] = part(false); lib.dur[clip.name] = clip.duration;
  }
  // measure the clips once on a scratch copy: where each gait cycle starts, and where the rifle hold points
  const m = clone(gltf.scene), mixer = new THREE.AnimationMixer(m), bone = n => m.getObjectByName('mixamorig' + n);
  m.updateMatrixWorld(true);
  bone('Spine2').getWorldQuaternion(lib.chestRest).invert(); bone('Head').getWorldQuaternion(lib.headRest).invert();
  const pose = (name, t) => {
    mixer.stopAllAction();
    const a = mixer.clipAction(THREE.AnimationClip.findByName(gltf.animations, name)); a.play(); a.time = t; mixer.update(0); m.updateMatrixWorld(true);
  };
  for (const name of [...WALK, ...RUN, 'CrouchWalk']) {
    if (!lib.dur[name]) continue;
    let s = 0, c = 0;
    for (let i = 0; i < 24; i++) {
      pose(name, lib.dur[name] * i / 24);
      const y = bone('LeftFoot').getWorldPosition(v1).y;
      s += y * Math.sin(i / 24 * PI * 2); c += y * Math.cos(i / 24 * PI * 2);
    }
    lib.phase[name] = (Math.atan2(s, c) / (PI * 2) + 1) % 1;
  }
  for (const name of ['DeathFront', 'DeathBack', 'DeathHead', 'DeathCrouch']) {
    if (!lib.dur[name]) continue;
    pose(name, lib.dur[name] - 0.001);
    footprints[name] = OUTLINE.map(n => { bone(n).getWorldPosition(v1); return [-v1.x, -v1.z]; }); // the model faces +Z, the game -Z
  }
  libraries.set(gltf, lib);
  return lib;
}

// third-person guns: one mesh per material, built once per weapon
const guns = {};
function thirdGun(id, deps) {
  if (!guns[id]) {
    const source = deps.getWeaponModel(id).object3D, byMat = new Map(), root = new THREE.Group();
    source.updateMatrixWorld(true);
    source.traverse(o => {
      if (!o.isMesh) return;
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);
      if (!byMat.has(o.material)) byMat.set(o.material, []);
      byMat.get(o.material).push(g);
    });
    for (const [material, list] of byMat) {
      const names = Object.keys(list[0].attributes).filter(n => list.every(g => g.attributes[n]));
      for (const g of list) for (const n of Object.keys(g.attributes)) if (!names.includes(n)) g.deleteAttribute(n);
      const merged = list.length > 1 ? mergeGeometries(list) : list[0];
      root.add(new THREE.Mesh(merged, material));
    }
    guns[id] = root;
  }
  return guns[id].clone();
}

/** Ray (unit) against the capsule a-b of radius r: distance along the ray, or Infinity. */
function rayCapsule(o, d, a, b, r) {
  const u = v1.subVectors(b, a), w = v2.subVectors(o, a);
  const uu = u.dot(u), ud = u.dot(d), uw = u.dot(w), dw = d.dot(w);
  const den = uu - ud * ud;
  let s = den > 1e-9 ? clamp((uw - ud * dw) / den, 0, 1) : 0;    // nearest point on the segment
  const centre = v3.copy(a).addScaledVector(u, s).sub(o);
  const along = centre.dot(d), miss = centre.lengthSq() - along * along;
  if (miss > r * r || along < 0) return Infinity;
  return Math.max(0, along - Math.sqrt(r * r - miss));
}

export function createSoldier(gltf, deps) {
  const lib = library(gltf, deps.clone);
  const object3D = new THREE.Group(), model = deps.clone(gltf.scene);
  model.rotation.y = PI; object3D.add(model); // the model faces +Z, the game -Z
  const meshes = [];
  model.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    // fixed generous bounds: no animation leaves them, deaths included
    if (o.isSkinnedMesh) o.boundingSphere = new THREE.Sphere(new V(0, 0.9, 0), 2.2);
    o.userData.base = o.material; meshes.push(o);
  });
  const B = {};
  for (const n of BONES) B[n] = model.getObjectByName('mixamorig' + n);
  const posed = POSED.map(n => B[n]), saved = posed.map(b => b.quaternion.clone());

  const mixer = new THREE.AnimationMixer(model);
  const layer = clips => Object.fromEntries(Object.entries(clips).map(([name, clip]) => {
    const a = mixer.clipAction(clip); a.play(); a.enabled = false; a.setEffectiveWeight(0);
    return [name, { a, w: 0, want: 0, t: 0 }];
  }));
  const lower = layer(lib.lower), upper = layer(lib.upper);

  const gunSlot = new THREE.Group(); object3D.add(gunSlot);
  const muzzle = new THREE.Object3D(); gunSlot.add(muzzle);
  let gun = null, gunId = '', shadow = true;

  const s = { last: -1, phase: Math.random(), aim: 0, residual: 0, dir: 0, run: 0, lift: 0, landT: 0, wasAir: false, settled: false, death: '', clips: ['Idle', 'Idle'] };

  let shapedAt = -1;
  function reset() {
    Object.assign(s, { last: -1, aim: 0, residual: 0, landT: 0, wasAir: false, settled: false, death: '' });
    object3D.quaternion.identity();
    shapedAt = -1;
  }
  const want = (set, name, weight) => { set[name].want += weight; };
  function blend(set, dt, snap) {
    let sum = 0;
    for (const k in set) { const c = set[k]; c.w = snap ? c.want : damp(c.w, c.want, 13, dt); if (c.w < 0.004 && !c.want) c.w = 0; sum += c.w; }
    for (const k in set) {
      const c = set[k];
      c.a.enabled = c.w > 0;
      c.a.setEffectiveWeight(c.w / (sum || 1));
      if (c.w > 0) c.a.time = ONCE.has(k) ? clamp(c.t, 0, lib.dur[k] - 0.001) : ((c.t % lib.dur[k]) + lib.dur[k]) % lib.dur[k];
      c.want = 0;
    }
  }
  const both = (name, t, weight = 1) => { want(lower, name, weight); want(upper, name, weight); lower[name].t = upper[name].t = t; };

  function place(c) {
    object3D.position.copy(c.pos); object3D.rotation.set(0, c.yaw, 0);
  }

  /** Brings the skeleton and gun up to date with the combatant. Cheap to repeat within one tick. */
  function pose(G, c) {
    const now = G.time;
    if (s.last === now) return;
    if (s.last > now || (c.alive && s.death)) reset();
    const snap = s.last < 0;
    const dt = snap ? 0 : Math.min(now - s.last, 0.25);
    s.last = now;

    if (!c.alive) { die(G, c, dt, snap); return; }
    place(c);
    for (let i = 0; i < posed.length; i++) posed[i].quaternion.copy(saved[i]);

    const speed = Math.hypot(c.vel.x, c.vel.z);
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
    const forward = c.vel.x * fx + c.vel.z * fz, side = -c.vel.x * fz + c.vel.z * fx;
    const crouch = c.crouch || c.healT > 0;
    const firing = now - c.lastShot < 0.3, reloading = c.reloadT > 0;
    const alerted = !!(c.ai?.target && c.ai.visible) || now - c.lastShot < 2.5;
    const airborne = c.air || (!c.grounded && c.vel.y < -3.5);
    if (s.wasAir && !airborne) s.landT = 0.75;
    s.wasAir = airborne;
    s.landT = Math.max(0, s.landT - dt);
    let aimTo = 0, residualTo = 0, moving = false, fullBody = false;

    if (airborne) { both('Fall', now + c.id); fullBody = true; }
    else if (!c.grounded && c.vel.y > 2) { both('Jump', 0.9 + (4.6 - c.vel.y) * 0.1); fullBody = true; }
    else if (s.landT > 0 && speed < 1) {
      both('Land', 0.32 + (0.75 - s.landT)); fullBody = true;
      if (gun) {
        // the landing clip's arms are empty handed: with a weapon only the legs take the landing
        const up = alerted ? 'AimIdle' : 'Idle';
        upper.Land.want = 0; want(upper, up, 1); upper[up].t = now + c.id * 0.37;
        aimTo = alerted ? 1 : 0; fullBody = false;
      }
    }
    else {
      moving = speed > 0.35;
      // legs
      if (moving) {
        const angle = Math.atan2(side, forward);
        if (crouch) {
          // one crouch gait: play it backwards when retreating, and turn the legs toward the way of travel
          const back = Math.abs(angle) > PI * 0.6;
          residualTo = back ? angDiff(PI, angle) : angle;
          s.phase += (back ? -1 : 1) * dt * speed / STRIDE.crouch;
          want(lower, 'CrouchWalk', 1); lower.CrouchWalk.t = (s.phase + lib.phase.CrouchWalk) * lib.dur.CrouchWalk;
        } else {
          // nearest of four gaits, with a little reluctance to leave the current one
          let best = s.dir, bd = Math.abs(angDiff(DIRS[s.dir][1], angle)) - 0.17;
          DIRS.forEach(([, a], i) => { const d = Math.abs(angDiff(a, angle)); if (d < bd) { bd = d; best = i; } });
          s.dir = best;
          residualTo = angDiff(DIRS[best][1], angle);
          s.run = smooth(2.3, 3.4, speed);
          s.phase += dt * speed / lerp(STRIDE.walk, STRIDE.run, s.run);
          for (const [set, weight] of [[WALK, 1 - s.run], [RUN, s.run]]) {
            const name = set[best];
            if (weight <= 0) continue;
            want(lower, name, weight); lower[name].t = (s.phase + lib.phase[name]) * lib.dur[name];
          }
        }
      } else {
        const name = crouch ? 'CrouchIdle' : alerted || reloading ? 'AimIdle' : 'Idle';
        want(lower, name, 1); lower[name].t = now + c.id * 0.37;
      }
      // chest, arms and head. The kneeling fire clip only reads right as a whole: its chest is posed against its own hips
      const kneel = crouch && !moving && (firing || alerted) && !reloading;
      if (kneel) { lower.CrouchIdle.want = 0; want(lower, 'CrouchFire', 1); lower.CrouchFire.t = firing ? now - c.lastShot : 0; }
      let up = '';
      if (reloading) { up = 'Reload'; upper.Reload.t = (1 - c.reloadT / c.reloadDur) * lib.dur.Reload; }
      else if (kneel) { up = 'CrouchFire'; upper[up].t = lower.CrouchFire.t; }
      else if (firing) { up = 'Fire'; upper[up].t = now - c.lastShot; }
      else if (alerted) { up = 'AimIdle'; upper[up].t = now + c.id * 0.37; }
      else if (crouch) { up = 'CrouchIdle'; upper[up].t = now; }
      if (firing || alerted) aimTo = 1;
      else if (reloading) aimTo = 0.6;
      if (up) want(upper, up, 1);
      else {
        // relaxed: the arms follow the legs' own clip
        for (const k in lower) if (lower[k].want) { want(upper, k, lower[k].want); upper[k].t = lower[k].t; }
      }
      // flinch over whatever the upper body is doing
      const hurt = now - c.lastHurt;
      if (hurt >= 0 && hurt < 0.45) {
        const w = 0.6 * Math.sin(PI * hurt / 0.45);
        for (const k in upper) upper[k].want *= 1 - w;
        want(upper, 'Hit', w); upper.Hit.t = 0.1 + hurt;
      }
    }
    blend(lower, dt, snap); blend(upper, dt, snap);
    mixer.update(0);
    for (let i = 0; i < posed.length; i++) saved[i].copy(posed[i].quaternion);

    s.aim = snap ? aimTo : damp(s.aim, aimTo, 11, dt);
    s.residual = snap ? residualTo : damp(s.residual, residualTo, 12, dt);
    // clips that start above the ground are brought down onto it
    s.lift = airborne ? -0.33 : 0;
    model.position.y = s.lift;
    if (!c.grounded && c.vel.y > 2) model.position.y = -0.25;
    object3D.updateMatrixWorld(true);
    if (gun) gun.visible = !airborne;

    // legs turn toward travel; the chest turns back, and onto the target when aiming
    turn(B.Hips, UP, -s.residual);
    right.set(Math.cos(c.yaw), 0, -Math.sin(c.yaw));
    if (!fullBody) {
      v1.copy(FWD_MODEL).applyQuaternion(lib.chestRest).applyQuaternion(B.Spine2.getWorldQuaternion(q1));
      const toAim = clamp(angDiff(heading(v1), c.yaw - BLADE), -1.8, 1.8);
      const yaw = lerp(s.residual, toAim, s.aim);
      for (const n of ['Spine', 'Spine1', 'Spine2']) turn(B[n], UP, yaw / 3);
      // level the chest whatever the legs' clip leans it to, then tip it to the target
      v1.copy(FWD_MODEL).applyQuaternion(lib.chestRest).applyQuaternion(B.Spine2.getWorldQuaternion(q1));
      const pitch = (c.pitch - 0.08 - Math.asin(clamp(v1.y, -1, 1))) * s.aim;
      for (const n of ['Spine', 'Spine1', 'Spine2']) turn(B[n], right, pitch * 0.29);
      // eyes stay on the target
      v1.copy(FWD_MODEL).applyQuaternion(lib.headRest).applyQuaternion(B.Head.getWorldQuaternion(q1));
      const look = clamp(angDiff(heading(v1), c.yaw), -1, 1);
      turn(B.Neck, UP, look * 0.4); turn(B.Head, UP, look * 0.5);
      v1.copy(FWD_MODEL).applyQuaternion(lib.headRest).applyQuaternion(B.Head.getWorldQuaternion(q1));
      const nod = clamp(c.pitch - 0.1 - Math.asin(clamp(v1.y, -1, 1)), -0.9, 0.9) * s.aim;
      turn(B.Neck, right, nod * 0.45); turn(B.Head, right, nod * 0.55);
    }
    if (gun && !airborne) hold(c, reloading);
  }

  /** Places the gun at the right palm, along the aim when alert, and brings the left hand to it. */
  function hold(c, reloading) {
    const h = HOLD[gunId], pistol = gunId === 'pistol';
    const pitch = c.pitch * s.aim - (reloading ? 0.12 : 0);
    aimDir.set(-Math.sin(c.yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(c.yaw) * Math.cos(pitch));
    qAim.setFromRotationMatrix(m4.lookAt(ZERO, aimDir, UP));
    const palmOf = (hand, knuckle, out) => hand.getWorldPosition(out).lerp(knuckle.getWorldPosition(v5), 0.6);

    if (pistol) {
      // both hands on it, out in front of the eyes when aiming and lowered toward the ground when not;
      // while reloading it comes in close and the clip has the other hand
      const low = reloading ? 0.4 : 1 - s.aim;
      aimDir.y -= low * 0.85; aimDir.normalize();
      qAim.setFromRotationMatrix(m4.lookAt(ZERO, aimDir, UP));
      B.RightArm.getWorldPosition(mid).add(B.LeftArm.getWorldPosition(v2)).multiplyScalar(0.5);
      mid.addScaledVector(aimDir, reloading ? 0.3 : 0.43 - low * 0.04).y -= 0.02;
      const arms = [['RightArm', 'RightForeArm', 'RightHand', 'RightHandMiddle1', 1, 0], ['LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandMiddle1', -1, -0.035]];
      for (const [arm, fore, hand, knuckle, sx, dy] of reloading ? [arms[0]] : arms) {
        for (let pass = 0; pass < 2; pass++) {
          target.copy(mid).addScaledVector(right, sx * 0.022).sub(palmOf(B[hand], B[knuckle], v1).sub(B[hand].getWorldPosition(v2))); target.y += dy - 0.015;
          pole.set(sx * 0.7, -0.75, 0).applyQuaternion(object3D.quaternion);
          solveIK(B[arm], B[fore], B[hand], target, pole);
          v1.copy(B[knuckle].getWorldPosition(v5)).sub(B[hand].getWorldPosition(v2)).normalize();
          v3.copy(aimDir).addScaledVector(right, -sx * 0.25).normalize();
          rotateWorld(B[hand], q1.setFromUnitVectors(v1, v3));
        }
      }
    }
    if (!pistol && s.aim > 0.02) {
      // shoulder the rifle: the grip hangs a butt's length ahead of the right shoulder, whatever the clip is doing
      B.RightArm.getWorldPosition(mid).addScaledVector(aimDir, h.reach).addScaledVector(right, -0.045);
      mid.y -= 0.055;
      for (let i = 0; i < 2; i++) {
        palmOf(B.RightHand, B.RightHandMiddle1, v1).sub(B.RightHand.getWorldPosition(v2));
        target.copy(mid).sub(v1);
        B.RightHand.getWorldPosition(v2).lerp(target, s.aim);
        target.copy(v2);
        pole.set(0.8, -0.65, 0).applyQuaternion(object3D.quaternion);
        solveIK(B.RightArm, B.RightForeArm, B.RightHand, target, pole);
        v1.copy(B.RightHandMiddle1.getWorldPosition(v5)).sub(B.RightHand.getWorldPosition(v2)).normalize();
        v3.copy(aimDir).addScaledVector(right, -0.35).normalize();
        rotateWorld(B.RightHand, q1.identity().slerp(q2.setFromUnitVectors(v1, v3), s.aim));
      }
    }
    palmOf(B.RightHand, B.RightHandMiddle1, palm);
    // carried: from the right hand toward the left
    palmOf(B.LeftHand, B.LeftHandMiddle1, v1).sub(palm);
    if (v1.lengthSq() < 0.02) v1.set(-Math.sin(c.yaw), 0, -Math.cos(c.yaw));
    v1.normalize().y -= 0.3; // muzzle low while carried
    v1.normalize();
    qCarry.setFromRotationMatrix(m4.lookAt(ZERO, v1, UP));
    qCarry.slerp(qAim, pistol ? 1 : reloading ? 0.75 : s.aim);
    // grip into the palm
    target.fromArray(h.grip).applyQuaternion(qCarry);
    palm.sub(target);
    gunSlot.position.copy(object3D.worldToLocal(palm));
    gunSlot.quaternion.copy(object3D.getWorldQuaternion(q1).invert().multiply(qCarry));
    gunSlot.updateWorldMatrix(false, true);

    if (reloading || pistol) return; // the clip moves the free hand; a pistol is already placed
    // left palm under the fore-end
    const goal = mid.fromArray(h.fore).applyMatrix4(gunSlot.matrixWorld);
    for (let i = 0; i < 3; i++) {
      palmOf(B.LeftHand, B.LeftHandMiddle1, v1).sub(B.LeftHand.getWorldPosition(v2));
      target.copy(goal).sub(v1); target.y -= 0.02;
      pole.set(-0.75, -0.65, 0.1).applyQuaternion(object3D.quaternion);
      solveIK(B.LeftArm, B.LeftForeArm, B.LeftHand, target, pole);
      // fingers across under the fore-end and up its far side
      v1.copy(B.LeftHandMiddle1.getWorldPosition(v5)).sub(B.LeftHand.getWorldPosition(v2)).normalize();
      v3.copy(aimDir).multiplyScalar(0.55).addScaledVector(right, 0.8).y += 0.15;
      rotateWorld(B.LeftHand, q1.setFromUnitVectors(v1, v3.normalize()));
    }
  }

  // ---------------------------------------------------------------- death
  const low = [['Hips', 0.12], ['Spine2', 0.14], ['Head', 0.11], ['HeadTop_End', 0.06], ['LeftHand', 0.035], ['RightHand', 0.035], ['LeftForeArm', 0.045], ['RightForeArm', 0.045], ['LeftLeg', 0.07], ['RightLeg', 0.07], ['LeftFoot', 0.07], ['RightFoot', 0.07], ['LeftToeBase', 0.025], ['RightToeBase', 0.025]];
  function die(G, c, dt, snap) {
    if (s.settled) return;
    s.death ||= deathClip(c);
    const name = s.death, t = G.time - c.diedAt, k = smooth(0, lib.dur[name] * 0.75, t);
    for (let i = 0; i < posed.length; i++) posed[i].quaternion.copy(saved[i]);
    both(name, t);
    blend(lower, dt, snap); blend(upper, dt, snap);
    mixer.update(0);
    for (let i = 0; i < posed.length; i++) saved[i].copy(posed[i].quaternion);
    if (gun) gun.visible = false;
    model.position.y = 0;

    // settle onto whatever is underneath: a floor where the body fell, else the slope of the land
    const under = groundAt(c.pos.x, c.pos.z, c.radius, c.pos.y + 0.1), onFloor = under > heightAt(c.pos.x, c.pos.z) + 0.08;
    const base = Math.min(c.pos.y, under);
    object3D.position.set(c.pos.x, base, c.pos.z); object3D.rotation.set(0, c.yaw, 0);
    object3D.updateMatrixWorld(true);
    B.Hips.getWorldPosition(v1);
    if (!onFloor) {
      const x = (v1.x + B.Head.getWorldPosition(v2).x) / 2, z = (v1.z + v2.z) / 2, e = 0.5;
      const n = v3.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
      // turn the whole body onto the slope about the ground under its middle
      q1.identity().slerp(q2.setFromUnitVectors(UP, n), k);
      const pivot = v4.set(x, heightAt(x, z), z);
      object3D.position.sub(pivot).applyQuaternion(q1).add(pivot);
      object3D.quaternion.premultiply(q1);
      object3D.updateMatrixWorld(true);
    }
    // shift so the lowest point of the body just touches
    let lift = -Infinity;
    for (const [bone, r] of low) {
      B[bone].getWorldPosition(v2);
      const g = onFloor ? under : heightAt(v2.x, v2.z);
      lift = Math.max(lift, g - (v2.y - r));
    }
    object3D.position.y += lift * smooth(0.15, 0.6, t / lib.dur[name]);
    object3D.updateMatrixWorld(true);
    if (t > lib.dur[name] + 0.1) s.settled = true;
  }

  // ---------------------------------------------------------------- hit shapes
  const at = {}, head = new V(), origin = new V(), ray = new V();
  for (const n of BONES) at[n] = new V();
  // hips, belly, chest and the line of the shoulders; none reaches up over the head
  const TRUNK = [['Hips', 'Spine1', 0.17], ['Spine1', 'Spine2', 0.19], ['LeftArm', 'RightArm', 0.1]];
  const ARMS = [['LeftArm', 'LeftForeArm', 0.065], ['LeftForeArm', 'LeftHand', 0.055], ['RightArm', 'RightForeArm', 0.065], ['RightForeArm', 'RightHand', 0.055]];
  const LEGS = [['LeftUpLeg', 'LeftLeg', 0.1], ['LeftLeg', 'LeftFoot', 0.075], ['LeftFoot', 'LeftToeBase', 0.065], ['RightUpLeg', 'RightLeg', 0.1], ['RightLeg', 'RightFoot', 0.075], ['RightFoot', 'RightToeBase', 0.065]];
  function shapes(G, c) {
    pose(G, c);
    if (shapedAt === s.last) return;
    shapedAt = s.last;
    object3D.updateMatrixWorld(true);
    for (const n of BONES) B[n].getWorldPosition(at[n]);
    head.lerpVectors(at.Head, at.HeadTop_End, 0.45);
  }
  function nearest(list) {
    let t = Infinity;
    for (const [a, b, r] of list) t = Math.min(t, rayCapsule(origin, ray, at[a], at[b], r));
    return t;
  }
  /** Fills out = { t, part } for a unit ray; false on a miss. Arms in front of the body only count when well clear of it. */
  function raycast(G, c, ox, oy, oz, dx, dy, dz, maxT, out) {
    shapes(G, c);
    origin.set(ox, oy, oz); ray.set(dx, dy, dz);
    let best = maxT, part = '';
    const h = rayCapsule(origin, ray, head, head, 0.135);
    if (h < best) { best = h; part = 'head'; }
    const body = nearest(TRUNK);
    if (body < best) { best = body; part = 'torso'; }
    const leg = nearest(LEGS);
    if (leg < best) { best = leg; part = 'limb'; }
    const arm = nearest(ARMS);
    if (arm < maxT && (part ? arm < best - 0.12 : arm < best)) { best = arm; part = 'limb'; }
    if (!part) return false;
    out.t = best; out.part = part;
    return true;
  }

  return {
    object3D, muzzle, height: 1.8, skeletal: true, state: s, bones: B,
    pose, raycast, reset,
    /** follow position and facing on frames where the skeleton is not re-posed */
    follow(c) { if (c.alive) place(c); },
    /** the points the hit shapes are built from, for checks */
    hitPoints(G, c) { shapes(G, c); return { head: head.clone(), chest: at.Spine2.clone(), hips: at.Hips.clone(), leg: at.LeftLeg.clone(), rightLeg: at.RightLeg.clone(), arm: at.LeftForeArm.clone() }; },
    /** the clips carrying weight right now */
    active() { const of = set => Object.entries(set).filter(([, c]) => c.w > 0).map(([k]) => k); return { lower: of(lower), upper: of(upper) }; },
    muzzleWorld(G, c, out) {
      if (!gun) return false;
      pose(G, c);
      muzzle.getWorldPosition(out);
      return true;
    },
    setShadow(on) {
      if (on === shadow) return;
      shadow = on;
      object3D.traverse(o => { if (o.isMesh) o.castShadow = on; });
    },
    setTint(color) {
      // a faint cast of the team colour over the camouflage, so squads read a little differently
      let set = lib.tints.get(color);
      if (!set) {
        const tint = new THREE.Color(0xffffff).lerp(new THREE.Color(color), 0.3);
        set = new Map();
        for (const m of meshes) { const copy = m.userData.base.clone(); copy.color.multiply(tint); set.set(m.userData.base, copy); }
        lib.tints.set(color, set);
      }
      for (const m of meshes) m.material = set.get(m.userData.base);
    },
    setGear(weaponId) {
      if ((weaponId || '') === gunId) return;
      gunId = weaponId || '';
      if (gun) gunSlot.remove(gun);
      gun = null;
      if (!weaponId) return;
      gun = thirdGun(weaponId, deps);
      gun.traverse(o => { if (o.isMesh) o.castShadow = shadow; });
      gunSlot.add(gun); muzzle.position.fromArray(deps.muzzle(weaponId));
      s.last = Math.max(-1, s.last - 1e-6); // pose again so the new gun is placed
    },
    play() {},
    update() {},
  };
}

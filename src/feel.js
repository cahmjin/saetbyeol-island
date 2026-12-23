// Weight and give: the springs that move the viewmodel and the eye. Everything here is for show: aim and bullets are
// untouched, and every spring comes to rest at zero, so the sights and the screen centre are exact when nothing happens.
import { clamp, lerp } from './util.js';

/** every number that shapes the feel. w: spring rate (rad/s), z: damping (1 is no overshoot) */
export const FEEL = {
  // per gun [stiffness, lag]: heavy guns answer late and settle slowly
  weight: { pistol: [1.25, 0.7], smg: [1.15, 0.8], ar: [1, 1], shotgun: [0.82, 1.3], dmr: [0.8, 1.35], sniper: [0.72, 1.5] },
  ads: 0.2, // share of the gun's movement left when aiming
  // the gun trails the view: radians of lag per radian a second of turning, and its limit
  sway: { w: 11, z: 0.55, lag: 0.026, max: 0.065, shift: 0.11, roll: 0.8 },
  strafe: { w: 10, z: 0.75, roll: 0.055 }, // gun roll at walking pace
  lurch: { w: 12, z: 0.5, ahead: 0.085, side: 0.06 }, // spring speed per m/s of speed gained
  jump: { w: 13, z: 0.5, take: 0.22, fall: 0.0035, max: 0.022, land: 0.62 },
  crouch: { kick: 0.13 },
  bob: { x: 0.008, y: 0.01, roll: 2, sprint: 1.2, sprintRoll: 0.03 },
  breathe: { x: 0.0016, y: 0.0028, roll: 0.004, ads: 0.0012 }, // aiming: in depth only, so the sights stay centred
  recoil: { w: 19, z: 0.68, yaw: 0.014, roll: 0.035, rise: 0.22, max: 1.8 },
  punch: { w: 22, z: 0.72, side: 0.3 },
  // the eye
  eye: { w: 15, z: 0.72, bob: 0.034 },
  land: { w: 13, z: 0.55, kick: 0.85, pitch: 0.18 },
  camRoll: { w: 9, z: 0.9, strafe: 0.011 },
  sprintFov: { w: 9, z: 1, add: 4 },
  flinch: { w: 14, z: 0.55, pitch: 0.34, yaw: 0.22, roll: 0.5, max: 0.03 },
  blast: { dip: 0.7, pitch: 0.35, shake: 0.028 },
  // under and before the canopy
  swing: { w: 2.6, z: 0.14, roll: 0.085, pitch: 0.075, open: 1.1 },
  bank: { w: 3.4, z: 0.7, roll: 0.0032 },
  buffet: 0.0035,
  // the body: how fast speed follows the keys (1/s); 90% of the way takes 2.3 / rate seconds
  move: { start: 16, stop: 19, slide: 11, air: 1.5, ease: 10 },
};

/** exact step of a damped spring towards `to`: the same motion whatever the frame rate */
export function spring(s, to, w, z, h) {
  if (!(h > 0)) return s.x;
  const x = s.x - to, v = s.v;
  if (z < 0.999) {
    const wd = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * h), c = Math.cos(wd * h), n = Math.sin(wd * h), b = (v + z * w * x) / wd;
    s.x = to + e * (x * c + b * n);
    s.v = e * (-z * w * (x * c + b * n) + wd * (b * c - x * n));
  } else {
    const e = Math.exp(-w * h), b = v + w * x;
    s.x = to + e * (x + b * h); s.v = e * (v - w * b * h);
  }
  return s.x;
}
/** the speed that makes an idle spring peak at 1 */
export const impulse = (w, z) => w / Math.exp(-z * Math.acos(z) / Math.sqrt(1 - z * z));

const make = () => ({ x: 0, v: 0 });

export function createFeel() {
  // the gun
  const yaw = make(), pitch = make(), tilt = make(), lx = make(), lz = make(), jy = make();
  const back = make(), kickYaw = make(), kickRoll = make();
  // the eye
  const camLand = make(), camRoll = make(), fov = make(), punchUp = make(), punchSide = make();
  const hitPitch = make(), hitYaw = make(), hitRoll = make(), swingRoll = make(), swingPitch = make(), bank = make();
  const all = [yaw, pitch, tilt, lx, lz, jy, back, kickYaw, kickRoll, camLand, camRoll, fov, punchUp, punchSide, hitPitch, hitYaw, hitRoll, swingRoll, swingPitch, bank];
  let last = null, shook = 0;
  const gun = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 };
  const cam = { y: 0, rx: 0, ry: 0, rz: 0, fov: 0 };

  return {
    gun, cam, back, springs: { yaw, pitch, tilt, lx, lz, jy, back, kickYaw, kickRoll, camLand, camRoll, punchUp, hitPitch, hitRoll, swingRoll, bank, fov },
    reset() {
      for (const s of all) s.x = s.v = 0;
      last = null; shook = 0;
      for (const o of [gun, cam]) for (const k in o) o[k] = 0;
    },
    /** another gun in the hands: nothing of the last one's kick carries over */
    swapped() { for (const s of [back, kickYaw, kickRoll, tilt]) s.x = s.v = 0; },
    shot(id, ads, punch) {
      const R = FEEL.recoil, [stiff, lag] = FEEL.weight[id] || FEEL.weight.ar, w = R.w * stiff, side = Math.random() * 2 - 1;
      back.v += impulse(w, R.z);
      kickYaw.v += impulse(w, R.z) * side * R.yaw * lag;
      kickRoll.v += impulse(w, R.z) * (Math.random() < 0.5 ? -1 : 1) * R.roll * lag * (0.5 + Math.random() * 0.5);
      const P = FEEL.punch, k = impulse(P.w, P.z) * punch * (1 - 0.35 * ads);
      punchUp.v += k; punchSide.v += k * side * P.side;
    },
    /** off the ground, or back on it at vertical speed vy */
    jumped() { jy.v -= FEEL.jump.take; },
    landed(vy) {
      const k = Math.min(1.2, Math.abs(vy) / 7);
      jy.v -= FEEL.jump.land * k; camLand.v -= FEEL.land.kick * k;
    },
    crouched(down) { jy.v -= (down ? 1 : -0.6) * FEEL.crouch.kick; },
    opened() {
      const S = FEEL.swing;
      camLand.v -= S.open; hitPitch.v += 0.35;
      swingRoll.v += S.roll * (Math.random() < 0.5 ? -1 : 1); swingPitch.v += S.pitch;
    },
    /** hit for `amount` from a bearing: ahead and right are the parts of the direction to the shooter */
    flinch(amount, ahead, right) {
      const F = FEEL.flinch, k = clamp(amount / 40, 0.25, 1);
      hitPitch.v += F.pitch * k * (ahead >= 0 ? 1 : -1) * (0.4 + 0.6 * Math.abs(ahead));
      hitYaw.v += F.yaw * k * right;
      hitRoll.v += F.roll * k * right;
    },

    /** move the gun. c: the body; a: how far into the sights 0..1; run: sprint pose 0..1; bob: stride phase and amount */
    weapon(c, id, a, run, bob, amount, time, dt) {
      const [stiff, lag] = FEEL.weight[id] || FEEL.weight.ar;
      const sin = Math.sin(c.yaw), cos = Math.cos(c.yaw);
      const ahead = -c.vel.x * sin - c.vel.z * cos, right = c.vel.x * cos - c.vel.z * sin;
      let turnY = 0, turnX = 0;
      if (last && dt > 0) {
        turnY = Math.atan2(Math.sin(c.yaw - last.yaw), Math.cos(c.yaw - last.yaw)) / dt;
        turnX = (c.pitch - last.pitch) / dt;
        // speed gained since the last frame pushes the gun the other way
        const L = FEEL.lurch;
        lz.v += (ahead - last.ahead) * L.ahead * lag; lx.v -= (right - last.right) * L.side * lag;
      }
      if (dt > 0) last = { yaw: c.yaw, pitch: c.pitch, ahead, right };
      const S = FEEL.sway, J = FEEL.jump;
      spring(yaw, clamp(turnY * S.lag * lag, -S.max, S.max), S.w * stiff, S.z, dt);
      spring(pitch, clamp(turnX * S.lag * lag, -S.max * 0.7, S.max * 0.7), S.w * stiff, S.z, dt);
      spring(tilt, -right / 4.5 * FEEL.strafe.roll, FEEL.strafe.w * stiff, FEEL.strafe.z, dt);
      spring(lx, 0, FEEL.lurch.w * stiff, FEEL.lurch.z, dt); spring(lz, 0, FEEL.lurch.w * stiff, FEEL.lurch.z, dt);
      spring(jy, c.grounded ? 0 : clamp(-c.vel.y * J.fall, -J.max, J.max), J.w * stiff, J.z, dt);
      const R = FEEL.recoil;
      spring(back, 0, R.w * stiff, R.z, dt); spring(kickYaw, 0, R.w * stiff, R.z, dt); spring(kickRoll, 0, R.w * stiff, R.z, dt);
      back.x = Math.min(back.x, R.max);

      const k = lerp(1, FEEL.ads, a), hip = 1 - a;
      const B = FEEL.bob, step = amount * hip * (1 + run * B.sprint);
      const bx = Math.cos(bob) * B.x * step, by = Math.abs(Math.sin(bob)) * B.y * step;
      const Br = FEEL.breathe;
      gun.x = bx + (yaw.x * S.shift + lx.x) * k + Math.sin(time * 0.9) * Br.x * hip;
      gun.y = by + (-pitch.x * S.shift + jy.x) * k + Math.sin(time * 1.6) * Br.y * hip;
      gun.z = lz.x * k + Math.sin(time * 1.6) * Br.ads * a;
      gun.rx = -pitch.x * k + jy.x * 1.4 * k;
      gun.ry = -yaw.x * k + kickYaw.x * k;
      gun.rz = bx * B.roll + Math.sin(bob) * B.sprintRoll * run * amount * hip + (yaw.x * S.roll + tilt.x) * k + kickRoll.x * k + Math.sin(time * 0.9 + 1) * Br.roll * hip;
      return gun;
    },

    /** move the eye */
    eye(c, ads, sprinting, shake, time, dt) {
      const sin = Math.sin(c.yaw), cos = Math.cos(c.yaw), right = c.vel.x * cos - c.vel.z * sin;
      // a new blast nearby: one shove on top of the shake
      if (shake > shook + 0.05) { camLand.v -= (shake - shook) * FEEL.blast.dip; hitPitch.v += (shake - shook) * FEEL.blast.pitch; }
      shook = shake;
      spring(camLand, 0, FEEL.land.w, FEEL.land.z, dt);
      spring(camRoll, c.air ? 0 : clamp(-right / 4.5, -1, 1) * FEEL.camRoll.strafe, FEEL.camRoll.w, FEEL.camRoll.z, dt);
      spring(fov, sprinting ? 1 : 0, FEEL.sprintFov.w, FEEL.sprintFov.z, dt);
      spring(punchUp, 0, FEEL.punch.w, FEEL.punch.z, dt); spring(punchSide, 0, FEEL.punch.w, FEEL.punch.z, dt);
      const F = FEEL.flinch;
      spring(hitPitch, 0, F.w, F.z, dt); spring(hitYaw, 0, F.w, F.z, dt); spring(hitRoll, 0, F.w, F.z, dt);
      for (const s of [hitPitch, hitYaw, hitRoll]) s.x = clamp(s.x, -F.max, F.max);
      spring(swingRoll, 0, FEEL.swing.w, FEEL.swing.z, dt); spring(swingPitch, 0, FEEL.swing.w, FEEL.swing.z, dt);
      spring(bank, c.air && c.chute ? -right * FEEL.bank.roll : 0, FEEL.bank.w, FEEL.bank.z, dt);
      const buffet = c.air && !c.chute ? FEEL.buffet * clamp(-c.vel.y / 40, 0, 1) : 0;
      cam.y = camLand.x;
      cam.rx = camLand.x * FEEL.land.pitch + punchUp.x + hitPitch.x + swingPitch.x + Math.sin(time * 37) * buffet;
      cam.ry = punchSide.x + hitYaw.x + Math.sin(time * 29) * buffet * 0.7;
      cam.rz = camRoll.x + hitRoll.x + swingRoll.x + bank.x + punchSide.x * 1.5 + Math.sin(time * 23) * buffet * 1.4;
      cam.fov = fov.x * FEEL.sprintFov.add * (1 - ads);
      return cam;
    },
    get swing() { return { roll: swingRoll.x + bank.x, pitch: swingPitch.x }; },
  };
}

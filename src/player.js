// Player controller: input, movement, shooting, items, camera and the first-person weapon.
import * as THREE from 'three';
import { moveEntity, groundAt, ceilingAt, raycast } from './physics.js';
import { AMMO_NAME, BEATS, shoot, startReload, tickGun, gunOf, eyeHeight, forward, throwGrenade, stepGrenade, throwVelocity, FUSE, explode } from './combat.js';
import { startHeal, tickHeal } from './character.js';
import { getWeaponModel, getArms, gripsFor, SNIPER_BOLT, playSound } from './assets.js';
import * as loot from './loot.js';
import { FEEL, createFeel, spring } from './feel.js';
import { heightAt } from './terrain.js';
import { clamp, damp, lerp, rand, angDiff, smooth, DEG } from './util.js';

export const BASE_FOV = 75;
// The viewmodel's framing, per gun, in camera space. hip: where the trigger grip sits, then yaw (kept 0: the bore is parallel to the eye,
// so the barrel points at the crosshair), roll and pitch. ads: how far ahead the grip is when aiming. r, l / ar, al: where each arm is reckoned to hang from; the gun
// is only pulled in where a wrist would be out of reach from there (the drawn arm follows the hand: see getArms)
const FRAME = {
  ar: { hip: [0.13, -0.17, -0.225, 0, 0.06, 0], ads: -0.225, r: [0.32, -0.55, 0], l: [0.05, -0.52, -0.22], ar: [0.3, -0.42, -0.1], al: [-0.14, -0.46, -0.28] },
  smg: { hip: [0.125, -0.19, -0.255, 0, 0.06, 0], ads: -0.215, r: [0.32, -0.55, 0], l: [0.05, -0.52, -0.18], ar: [0.3, -0.42, -0.1], al: [-0.16, -0.48, -0.14] },
  shotgun: { hip: [0.13, -0.15, -0.23, 0, 0.05, 0], ads: -0.21, r: [0.32, -0.55, 0], l: [0.05, -0.5, -0.26], ar: [0.3, -0.42, -0.1], al: [-0.14, -0.44, -0.3] },
  dmr: { hip: [0.12, -0.255, -0.33, 0, 0.04, 0], ads: -0.32, r: [0.32, -0.6, -0.05], l: [0.05, -0.58, -0.3] },
  sniper: { hip: [0.12, -0.18, -0.345, 0, 0.04, 0], ads: -0.32, r: [0.32, -0.55, -0.05], l: [0.05, -0.52, -0.3] },
  pistol: { hip: [0.12, -0.15, -0.38, 0, 0.06, 0], ads: -0.215, fov: 45, r: [0.27, -0.45, -0.08], l: [-0.08, -0.45, -0.12], ar: [0.16, -0.42, -0.06], al: [-0.12, -0.42, -0.06] },
};
/** how far each gun comes up to reload, so the magazine leaves it on screen */
const RAISE = { ar: 0.035, smg: 0.045, pistol: 0.03, dmr: 0.07, shotgun: 0.02, sniper: 0.04 };
/** and how far it is held out from the eye meanwhile: at the hip it is too close to show what the hands are doing */
const PUSH = { ar: 0.12, smg: 0.11, pistol: 0.06, dmr: 0.11, shotgun: 0.12, sniper: 0.09 };
/** how far the old magazine is drawn out (metres): the short guns sit low, so less, or the hand leaves the screen */
const DROP = { ar: 0.1, smg: 0.07, pistol: 0.065, dmr: 0.09, sniper: 0.09 };
/** visual recoil per weapon: metres back, radians of muzzle climb, camera punch in radians */
const RECOIL = { pistol: [0.028, 0.14, 0.004], smg: [0.018, 0.035, 0.0022], ar: [0.024, 0.03, 0.0028], shotgun: [0.085, 0.16, 0.011], dmr: [0.065, 0.09, 0.008], sniper: [0.085, 0.11, 0.013] };
export function createPlayerControl(scene) {
  const keys = {};
  const vm = new THREE.Scene(), vmCam = new THREE.PerspectiveCamera(60, 1, 0.01, 5);
  // same colours as the world's sky fill and sun; the sun is turned into view space every frame
  const sky = new THREE.HemisphereLight(0xcfd4da, 0xa08f6e, 0.8); vm.add(sky);
  // 0..1, eased: standing in the open sun, and under a roof
  let sunlit = 1, indoor = 0;
  const vl = new THREE.DirectionalLight(0xffe2bd, 2.0); vl.position.set(-1, 1.5, 0.8); vm.add(vl);
  // sky light from ahead and above: it glances off rails and bevels towards the eye. Stronger out of the sun, where a
  // window or the open sky is all there is to give the gun a shape
  const rim = new THREE.DirectionalLight(0xf2f1ee, 0.8); rim.position.set(-0.5, 0.9, -0.7); vm.add(rim);
  const toView = new THREE.Quaternion(), envTurn = new THREE.Euler();
  let worldSun = null;
  const holder = new THREE.Group(); vm.add(holder);
  const reflex = new THREE.Group();
  reflex.add(new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.003, 6, 24), new THREE.MeshLambertMaterial({ color: 0x25262a })),
    new THREE.Mesh(new THREE.CircleGeometry(0.0012, 8), new THREE.MeshBasicMaterial({ color: 0xff6a3a })));
  // the stem it stands on, down to the top of the gun
  const stem = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.016, 0.006), reflex.children[0].material); stem.position.y = -0.033; reflex.add(stem);
  const models = {};
  const hands = getArms();
  hands.object3D.visible = false; vm.add(hands.object3D);
  const muzzleLight = new THREE.PointLight(0xffb45a, 0, 1.6, 2); vm.add(muzzleLight);
  const model = id => {
    if (!models[id]) {
      const m = models[id] = getWeaponModel(id, true);
      m.object3D.visible = false; holder.add(m.object3D); m.object3D.updateMatrixWorld(true);
      m.grips = gripsFor(id);
      // remember where the moving parts rest, and which local direction means "down" and "back"
      m.move = Object.entries(m.parts).map(([name, bone]) => {
        const q = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert(), s = bone.parent.getWorldScale(new THREE.Vector3()).x;
        const holderQ = m.object3D.getWorldQuaternion(new THREE.Quaternion());
        const dir = v => v.applyQuaternion(holderQ).applyQuaternion(q).divideScalar(s);
        return { name, bone, rest: bone.position.clone(), down: dir(new THREE.Vector3(0, -1, 0)), back: dir(new THREE.Vector3(0, 0, 1)) };
      });
    }
    return models[id];
  };
  let seenShot = -9;
  // own muzzle flash and smoke wisp live in the viewmodel scene, so they sit on the barrel
  let flash = null, flashT = 0, wisp = null, wispT = 1;
  const tip = new THREE.Vector3();

  const arc = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(40 * 3), 3)),
    new THREE.LineBasicMaterial({ color: 0xf2e8c8, transparent: true, opacity: 0.8 }));
  arc.frustumCulled = false; arc.visible = false; scene.add(arc);
  const feel = createFeel(), recoil = feel.back, eyeSpring = { x: 1.62, v: 0 };
  const muzzleAt = new THREE.Vector3();
  // hand targets: the trigger hand (r) and the support hand (l), in camera space
  const target = { r: { p: new THREE.Vector3(), q: new THREE.Quaternion() }, l: { p: new THREE.Vector3(), q: new THREE.Quaternion() } };
  const trigger = new THREE.Vector3(), triggerTurn = new THREE.Quaternion(), knob = new THREE.Vector3();
  const local = new THREE.Vector3(), other = new THREE.Vector3(), turn = new THREE.Quaternion(), turnTo = new THREE.Quaternion(), shift = new THREE.Vector3(), fitted = new THREE.Vector3();
  // a shell for the shotgun reload, held in the support hand
  const shell = new THREE.Group();
  shell.add(new THREE.Mesh(new THREE.CylinderGeometry(0.0125, 0.0125, 0.055, 10).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x8c2318, roughness: 0.55 })),
    new THREE.Mesh(new THREE.CylinderGeometry(0.0135, 0.0135, 0.016, 10).rotateX(Math.PI / 2).translate(0, 0, 0.034), new THREE.MeshStandardMaterial({ color: 0xc69c4a, roughness: 0.35, metalness: 0.5 })));
  shell.visible = false;
  // across the finger tips, between them and the thumb
  shell.position.set(0.022, 0.115, -0.045);
  hands.arms.l.hand.group.add(shell);
  const aim = new THREE.Vector3(), vel = new THREE.Vector3(), pos = new THREE.Vector3();

  const P = {
    keys, vm, vmCam, hands, feel, frames: FRAME, ads: 0, rp: 0, ry: 0, rmb: false, lmb: false, pressed: false, cooking: -1, bob: 0, bobAmp: 0, kick: 0, step: 0, stepSmooth: 0, swap: 0, curId: '',
    prompt: '', target: null, scoped: false, scopeK: 0, speed: 4.5, wasCrouch: false,
    shownId: '', sprinting: false, run: 0, tilt: 0, rl: {}, rackAt: -9, shellT: false,
    reset() {
      P.ads = P.rp = P.ry = P.bob = P.bobAmp = P.kick = P.stepSmooth = 0;
      P.cooking = -1; P.lmb = P.rmb = P.pressed = false; P.prompt = ''; P.target = null; P.curId = ''; arc.visible = false;
      P.shownId = ''; P.sprinting = P.shellT = false; P.run = P.tilt = 0; P.rackAt = -9;
      feel.reset(); eyeSpring.x = P.eye = 1.62; eyeSpring.v = 0; P.speed = 4.5; P.wasCrouch = false; muzzleLight.intensity = 0;
      P.swap = P.step = 0; P.scoped = false; P.scopeK = 0; seenShot = -9;
      // every cached viewmodel, or the last match's gun stays attached to the camera
      for (const id in models) models[id].object3D.visible = false;
      holder.visible = false; holder.position.set(0, 0, 0); holder.rotation.set(0, 0, 0);
      hands.object3D.visible = shell.visible = false;
      reflex.visible = false; reflex.removeFromParent();
      flashT = 0; wispT = 1; if (flash) flash.visible = wisp.visible = false;
      for (const k in keys) keys[k] = false;
    },
    zoomOf(c) {
      const g = gunOf(c);
      if (!g) return 1;
      return c.sight2x && (g.def.id === 'smg' || g.def.id === 'ar') ? 2 : g.def.zoom;
    },
    look(c, dx, dy, sens) {
      const k = sens * 0.0022 / (1 + (P.zoomOf(c) - 1) * P.ads * 0.85);
      c.yaw -= dx * k; c.pitch = clamp(c.pitch - dy * k, -1.5, 1.5);
    },
    mouse(c, button, down) {
      if (button === 0) { P.lmb = down; if (down) P.pressed = true; }
      if (button === 2) P.rmb = down;
    },
    key(G, code, down) {
      const c = G.player;
      keys[code] = down;
      if (!c.alive) return;
      if (code === 'KeyG') {
        if (down && P.cooking < 0 && c.grenades > 0 && !c.air) { P.cooking = 0; c.healT = 0; }
        else if (!down && P.cooking >= 0) P.release(G);
        return;
      }
      if (!down || c.air) return;
      if (code === 'Space' && c.grounded) { c.vel.y = 5.4; c.grounded = false; c.crouch = false; feel.jumped(); }
      else if (code === 'KeyR') startReload(G, c);
      else if (code === 'Digit1' || code === 'Digit2' || code === 'Digit3') P.select(c, +code[5] - 1);
      else if (code === 'KeyF') P.interact(G);
      else if (code === 'KeyH' || code === 'Digit4') { if (startHeal(c)) playSound('heal'); else G.toast(c.hp >= 100 ? '체력이 가득합니다' : c.bandages ? '붕대는 75까지만 회복합니다' : '회복 아이템이 없습니다'); }
    },
    select(c, i) {
      if (i === c.cur || !c.slots[i]) return;
      c.cur = i; c.reloadT = 0; c.healT = 0; c.cooldown = 0.35; P.ads = 0;
    },
    release(G) {
      const c = G.player, fuse = FUSE - P.cooking;
      P.cooking = -1; arc.visible = false;
      if (c.grenades <= 0) return;
      c.grenades--;
      throwVelocity(c.yaw, c.pitch, vel);
      forward(c.yaw, 0, aim);
      throwGrenade(G, c, c.pos.x + aim.x * 0.3, c.pos.y + eyeHeight(c), c.pos.z + aim.z * 0.3, vel, Math.max(0.05, fuse));
      c.cooldown = 0.4;
    },
    findTarget(c) {
      let best = null, bs = 1e9;
      forward(c.yaw, c.pitch, aim);
      const ey = c.pos.y + eyeHeight(c);
      loot.nearby(c.pos.x, c.pos.z, 2.4, it => {
        if ((it.type !== 'weapon' && it.type !== 'box') || Math.abs(it.y - c.pos.y) > 1.4) return;
        const dx = it.x - c.pos.x, dy = it.y + 0.2 - ey, dz = it.z - c.pos.z, d = Math.hypot(dx, dy, dz) || 1;
        const s = d * (2 - (dx * aim.x + dy * aim.y + dz * aim.z) / d);
        if (s < bs) { bs = s; best = it; }
      });
      return best;
    },
    interact(G) {
      const c = G.player, it = P.findTarget(c);
      if (!it) return;
      if (loot.hooks.request) { it.asked = 0; loot.hooks.request(it); return; }
      if (it.type === 'weapon') { loot.takeWeapon(c, it); loot.removeItem(it); } else loot.lootBox(c, it, true);
      playSound('pickup');
    },
    update(G, dt) {
      const c = G.player;
      if (!c.alive) { P.ads = P.scopeK = 0; return; }
      const ix = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0), iz = (keys.KeyS ? 1 : 0) - (keys.KeyW ? 1 : 0);
      const s = Math.sin(c.yaw), co = Math.cos(c.yaw), l = Math.hypot(ix, iz) || 1;
      const wx = (ix * co + iz * s) / l, wz = (-ix * s + iz * co) / l;
      if (c.air) { P.ads = P.scopeK = 0; P.fall(G, dt, wx, wz, ix || iz); return; }

      const wantCrouch = !!keys.KeyC;
      if (wantCrouch) c.crouch = true;
      else if (c.crouch && ceilingAt(c.pos.x, c.pos.z, c.radius, c.pos.y + 1.2) > c.pos.y + 1.8) c.crouch = false;
      c.height = c.crouch ? 1.3 : 1.8;
      if (c.crouch !== P.wasCrouch) feel.crouched(P.wasCrouch = c.crouch);

      tickGun(G, c, dt);
      if (tickHeal(c, dt)) { playSound('heal'); G.net?.healed(c); }
      const gun = gunOf(c);
      // a bolt gun comes off the eye to be worked, once the shot has been seen, and goes back after
      const working = gun?.def.bolt && gun.boltT > 0 && gun.boltT < gun.def.interval - 0.16;
      const canAds = P.rmb && gun && c.reloadT <= 0 && c.healT <= 0 && P.cooking < 0 && !working;
      P.ads = damp(P.ads, canAds ? 1 : 0, 16, dt);
      const sprint = (keys.ShiftLeft || keys.ShiftRight) && iz < 0 && !c.crouch && P.ads < 0.3 && !P.lmb && c.healT <= 0;
      const speed = c.healT > 0 ? 2 : c.crouch ? 2.3 : P.ads > 0.5 ? 2.7 : sprint ? 6.6 : 4.5;
      // the body has mass: a change of pace is eased in, and a sprint slides a little before it stops
      const M = FEEL.move, moving = ix || iz;
      // from a standstill there is no old pace to ease from
      P.speed = Math.hypot(c.vel.x, c.vel.z) < 0.5 ? speed : damp(P.speed, speed, M.ease, dt);
      const rate = !c.grounded ? M.air : moving ? M.start : lerp(M.stop, M.slide, clamp((Math.hypot(c.vel.x, c.vel.z) - 4.5) / 2.1, 0, 1));
      if (c.grounded || moving) {
        c.vel.x = damp(c.vel.x, moving ? wx * P.speed : 0, rate, dt);
        c.vel.z = damp(c.vel.z, moving ? wz * P.speed : 0, rate, dt);
      }
      const y0 = c.pos.y, wasGrounded = c.grounded, vy = c.vel.y;
      moveEntity(c, dt);
      if (!wasGrounded && c.grounded && vy < -2.5) feel.landed(vy);
      if (wasGrounded && c.grounded && Math.abs(c.pos.y - y0) > 0.06) P.stepSmooth = clamp(P.stepSmooth + y0 - c.pos.y, -0.5, 0.5);
      loot.walkOver(c);

      const sp = Math.hypot(c.vel.x, c.vel.z);
      P.sprinting = sprint && sp > 4.8;
      P.bobAmp = damp(P.bobAmp, c.grounded ? Math.min(1, sp / 4.5) : 0, 8, dt);
      if (c.grounded && sp > 1) {
        const before = Math.floor(P.bob / Math.PI);
        P.bob += dt * sp * 1.6;
        if (Math.floor(P.bob / Math.PI) !== before && !c.crouch) playSound(G.surface(c.pos));
        if (sp > 3 && (P.step += dt) > 0.4) { P.step = 0; G.noise(c, sp > 5.5 ? 40 : 22); }
      }

      // firing
      const wantFire = gun && (gun.def.auto ? P.lmb : P.pressed);
      if (P.pressed && !gun) G.toast('무기가 없습니다. 건물 안을 뒤져 보세요');
      if (P.pressed && c.healT > 0) c.healT = 0;
      if (wantFire && P.cooking < 0 && !sprint) {
        const d = gun.def, acc = d.bolt ? (P.ads > 0.95 ? d.ads : d.hip) : lerp(d.hip, d.ads, P.ads); // a sniper is only true through the scope
        const spread = (acc + d.move * Math.min(1.4, sp / 4.5) * (1 - 0.6 * P.ads) + (c.grounded ? 0 : 3)) * (c.crouch ? 0.7 : 1);
        forward(c.yaw + P.ry, c.pitch + P.rp, aim);
        if (shoot(G, c, c.pos.x, c.pos.y + eyeHeight(c), c.pos.z, aim, spread)) {
          feel.shot(d.id, P.ads, (RECOIL[d.id] || RECOIL.smg)[2]);
          const k = (c.crouch ? 0.7 : 1) * (1 - 0.15 * P.ads);
          P.rp += d.kick * DEG * k; P.ry += rand(-d.side, d.side) * DEG * k; P.kick = Math.min(1.6, P.kick + 0.5 + d.kick * 0.15);
          if (gun.mag === 0) startReload(G, c);
        }
      }
      P.pressed = false;
      if (G.time - c.lastShot > 0.12) { P.rp = damp(P.rp, 0, 7, dt); P.ry = damp(P.ry, 0, 7, dt); }

      if (P.cooking >= 0) {
        P.cooking += dt;
        if (P.cooking >= FUSE) {
          P.cooking = -1; arc.visible = false; c.grenades--;
          // held too long: a guest hands the host a grenade at its feet with no fuse left
          if (G.net?.client) throwGrenade(G, c, c.pos.x, c.pos.y + 1.2, c.pos.z, vel.set(0, 0, 0), 0.02);
          else explode(G, c.pos.x, c.pos.y + 1.2, c.pos.z, c);
        }
        else {
          forward(c.yaw, 0, aim);
          pos.set(c.pos.x + aim.x * 0.3, c.pos.y + eyeHeight(c), c.pos.z + aim.z * 0.3); throwVelocity(c.yaw, c.pitch, vel);
          const a = arc.geometry.attributes.position;
          let left = FUSE - P.cooking;
          for (let i = 0; i < 40; i++) {
            a.setXYZ(i, pos.x, pos.y, pos.z);
            for (let k = 0; k < 3 && left > 0; k++) { stepGrenade(pos, vel, 1 / 60); left -= 1 / 60; }
          }
          a.needsUpdate = true; arc.visible = true;
        }
      }
      if (c.got) { // rounds just picked up
        G.toast(Object.entries(c.got).map(([k, n]) => `${AMMO_NAME[k]} +${n}`).join(' · '));
        c.got = null;
      }
      P.target = P.findTarget(c);
      P.prompt = P.target ? `F  ${loot.label(P.target)}${P.target.type === 'box' ? ' 뒤지기' : ' 줍기'}` : '';
    },
    fall(G, dt, wx, wz, moving) {
      const c = G.player, ground = heightAt(c.pos.x, c.pos.z), alt = c.pos.y - ground;
      if (!c.chute && alt < 55) { c.chute = true; playSound('chute'); feel.opened(); }
      const dive = clamp(-c.pitch, 0, 1.2);
      const hs = c.chute ? 11 : 22 - dive * 8, vs = c.chute ? -8 : -(20 + dive * 22);
      c.vel.x = damp(c.vel.x, moving ? wx * hs : 0, 1.8, dt); c.vel.z = damp(c.vel.z, moving ? wz * hs : 0, 1.8, dt);
      c.vel.y = damp(c.vel.y, vs, c.chute ? 4 : 1.5, dt);
      c.grounded = false;
      const sinking = c.vel.y;
      moveEntity(c, dt, 0);
      if (c.grounded || c.pos.y <= groundAt(c.pos.x, c.pos.z, c.radius, c.pos.y + 0.05) + 0.05) {
        c.air = c.chute = false; c.grounded = true; c.vel.set(0, 0, 0); playSound(G.surface(c.pos));
        feel.landed(sinking); G.onLanded();
      } else if (c.pos.y < 0.2) { c.air = c.chute = false; c.pos.y = heightAt(c.pos.x, c.pos.z); }
    },
    /** the bearing of whatever hurt the player, for the flinch */
    hurt(c, amount, from) {
      if (!from) return;
      const dx = from.x - c.pos.x, dz = from.z - c.pos.z, l = Math.hypot(dx, dz) || 1;
      feel.flinch(amount, (-dx * Math.sin(c.yaw) - dz * Math.cos(c.yaw)) / l, (dx * Math.cos(c.yaw) - dz * Math.sin(c.yaw)) / l);
    },
    camera(G, camera, dt) {
      const c = G.player;
      const eye = c.alive ? (c.crouch ? 1.12 : 1.62) : 0.35;
      if (c.alive) P.eye = spring(eyeSpring, eye, FEEL.eye.w, FEEL.eye.z, dt);
      else { P.eye = damp(P.eye ?? 1.62, eye, 3, dt); eyeSpring.x = P.eye; eyeSpring.v = 0; }
      P.stepSmooth = damp(P.stepSmooth, 0, 12, dt);
      const t = performance.now() * 0.001, f = feel.eye(c, P.ads, c.alive && P.sprinting, G.fx.shake, t, dt);
      camera.position.set(c.pos.x, c.pos.y + P.eye + P.stepSmooth + Math.abs(Math.sin(P.bob)) * FEEL.eye.bob * P.bobAmp * (1 - P.ads) + f.y, c.pos.z);
      // shake from nearby blasts
      const q = G.fx.shake ** 2, k = FEEL.blast.shake;
      camera.position.x += Math.sin(t * 47) * 0.06 * q; camera.position.y += Math.sin(t * 61) * 0.05 * q;
      // the punch is only on screen: aim and bullets follow c.pitch + P.rp
      camera.rotation.set(clamp(c.pitch + P.rp, -1.55, 1.55) + f.rx + Math.sin(t * 53) * k * q, c.yaw + P.ry + f.ry + Math.sin(t * 39) * k * 0.7 * q, (c.alive ? 0 : 0.35) + f.rz + Math.sin(t * 29) * k * q);
      const zoom = P.zoomOf(c);
      const target = 2 * Math.atan(Math.tan((BASE_FOV + f.fov) * DEG / 2) / lerp(1, zoom, P.ads)) / DEG;
      if (Math.abs(camera.fov - target) > 0.001) { camera.fov = target; camera.updateProjectionMatrix(); }
    },
    /** where the barrel's end appears in the world, so a tracer leaves from it; false when the gun is not in view */
    muzzleFrom(G, out) {
      const m = models[P.curId], cam = G.camera;
      if (!m || !holder.visible) return false;
      holder.updateMatrixWorld(true);
      m.muzzle.getWorldPosition(out);
      // the viewmodel has its own, narrower lens: keep the place on screen, not the angle
      const k = Math.tan(cam.fov * DEG / 2) / Math.tan(vmCam.fov * DEG / 2);
      out.x *= k; out.y *= k;
      out.applyQuaternion(cam.quaternion).add(cam.position);
      return true;
    },
    viewmodel(G, dt) {
      const c = G.player, gun = gunOf(c);
      const scoping = c.alive && !c.air && !!gun && !!gun.def.scope;
      // the sniper's glass fades in as the rifle reaches the eye; the marksman's simply appears
      P.scopeK = !scoping ? 0 : gun.def.bolt ? smooth(0.6, 0.92, P.ads) : P.ads > 0.85 ? 1 : 0;
      P.scoped = scoping && P.ads > (gun.def.bolt ? 0.8 : 0.85);
      const want = gun?.def.id || '';
      // holster the old gun, swap at the bottom, then draw the new one
      if (want !== P.shownId && P.shownId && P.swap < 1) P.swap = Math.min(1, P.swap + dt / 0.12);
      else {
        if (want !== P.shownId) { P.shownId = want; P.swap = want ? 1 : 0; feel.swapped(); P.tilt = 0; P.shellT = false; P.rackAt = -9; }
        P.swap = Math.max(0, P.swap - dt / 0.24);
      }
      const id = P.shownId;
      if (id !== P.curId) {
        if (id) model(id);
        for (const k in models) models[k].object3D.visible = k === id;
        P.curId = id;
      }
      const held = id === want;
      P.kick = damp(P.kick, 0, 14, dt);
      const shown = c.alive && !c.air && !P.scoped;
      holder.visible = hands.object3D.visible = shown && !!id;
      const fired = held && c.lastShot !== seenShot && G.time - c.lastShot < 0.1;
      seenShot = c.lastShot;
      const rc = RECOIL[id] || RECOIL.smg;
      const zoomed = !!id && c.sight2x && (id === 'smg' || id === 'ar');
      const a = smooth(0, 1, P.ads);
      const reloading = held && c.reloadT > 0, p = reloading ? clamp(1 - c.reloadT / c.reloadDur, 0, 1) : 0;
      const heal = c.healT > 0 ? 1 : 0;
      P.run = damp(P.run, P.sprinting && !reloading ? 1 : 0, 9, dt);
      const run = P.run * (1 - a);
      const f = feel.weapon(c, id, a, run, P.bob, P.bobAmp, G.time, dt);
      const out = smooth(0, 1, P.swap), drop = out * 0.22 + heal * 0.25;
      const climb = recoil.x * rc[1] * (1 - 0.65 * a), back = recoil.x * rc[0] * (1 - 0.35 * a), rise = recoil.x * rc[0] * FEEL.recoil.rise * (1 - a);
      // reload: the gun comes up and rolls inward, the support hand swaps the magazine (or feeds shells) in view,
      // then works the charging handle or slide. Marks are the ones the sounds start on.
      const pump = id === 'shotgun';
      P.tilt = pump ? damp(P.tilt, reloading ? 1 : 0, 9, dt) : reloading ? smooth(0, 0.14, p) * (1 - smooth(0.86, 1, p)) : 0;
      const tilt = P.tilt, rl = P.rl;
      rl.reach = rl.drop = rl.toBolt = rl.pull = 0;
      let nudge = 0;
      if (reloading && !pump) {
        rl.reach = id === 'sniper' ? smooth(0.14, 0.23, p) * (1 - smooth(0.64, 0.72, p)) : smooth(0.07, 0.2, p) * (1 - smooth(0.66, 0.73, p));
        rl.drop = smooth(BEATS.out, 0.36, p) * (1 - smooth(0.44, BEATS.in, p)) * (DROP[id] || 0.1);
        rl.toBolt = id === 'sniper' ? 0 : smooth(0.66, 0.74, p) * (1 - smooth(0.85, 0.95, p)); // its bolt is the other hand's work
        rl.pull = smooth(0.73, 0.79, p) * (1 - smooth(BEATS.bolt - 0.015, BEATS.bolt + 0.015, p)) * 0.055;
        const jolt = at => Math.max(0, 1 - Math.abs(p - at) / 0.05);
        nudge = jolt(BEATS.in + 0.02) * 0.016 - jolt(BEATS.bolt + 0.02) * 0.01;
      } else if (reloading) nudge = Math.max(0, 1 - Math.abs(p - 0.65) / 0.15) * 0.012;
      // shared by both kinds of viewmodel
      const px = f.x - run * 0.035 - tilt * (pump ? 0.05 : 0.06), py = f.y + rise - drop - run * 0.045 + tilt * (RAISE[id] || 0.035) + nudge;
      const rx = f.rx + climb - heal * 0.6 - out * 0.7 - run * 0.12 + tilt * (pump ? 0.2 : 0.16);
      const ry = f.ry + run * 0.6 + tilt * 0.14, rz = f.rz + run * 0.18 - tilt * (pump ? 0.45 : 0.4);
      if (id) {
        const m = model(id), sh = m.sightHeight, g = m.grips;
        if (zoomed && reflex.parent !== m.object3D) m.object3D.add(reflex);
        reflex.visible = zoomed;
        if (zoomed) reflex.position.set(0, sh + 0.028, -0.05);

        if (pump) {
          if (P.shellT && held && c.reloadT <= 0 && c.lastShot < G.time - 0.6) P.rackAt = G.time;
          P.shellT = reloading;
        }
        // pump stroke after a shot and after the last shell
        const since = [G.time - c.lastShot, G.time - P.rackAt].find(t => t > 0.18 && t < 0.58);
        const rack = pump && held && since !== undefined ? Math.sin((since - 0.18) / 0.4 * Math.PI) : 0;

        const fr = FRAME[id] || FRAME.smg, [hx, hy, hz, yaw, roll, pitch] = fr.hip;
        holder.position.set(lerp(hx, 0, a) + px, lerp(hy, -(sh + (zoomed ? 0.028 : 0)), a) + py,
          lerp(hz, fr.ads, a) + back + f.z);
        // working the bolt, the gun goes down and out, so the near arm does not fill the view
        holder.position.x += rl.toBolt * 0.015; holder.position.y -= rl.toBolt * 0.02; holder.position.z -= rl.toBolt * 0.03;
        holder.position.z -= tilt * (PUSH[id] || 0.1) * (1 - a);
        holder.rotation.set(lerp(pitch || 0, 0, a) + rx - rack * 0.05, lerp(yaw, 0, a) + ry, lerp(roll, 0, a) + rz);
        m.butt?.(a > 0.5 || id === 'smg'); // the SMG's wire stock stays folded: its rods would point into the eye
        for (const part of m.move) {
          part.bone.position.copy(part.rest);
          if (part.name === 'Pump') part.bone.position.addScaledVector(part.back, rack * 0.085);
          // the slide stays locked back through the swap
          else if (part.name === 'Slide') part.bone.position.addScaledVector(part.back, reloading ? smooth(0.04, 0.12, p) * (p < BEATS.bolt ? 0.03 : 0) : clamp(recoil.x, 0, 1) * 0.035);
          else if (part.name === 'Magazine') part.bone.position.addScaledVector(part.down, rl.drop);
          else if (part.name === 'Bolt') part.bone.position.addScaledVector(part.back, rl.pull + (reloading ? 0 : clamp(recoil.x, 0, 1) * 0.03));
          // shouldered, the stock is behind the eye: fold it away so it does not block the view
          else if (part.name === 'Stock') part.bone.scale.setScalar(1 - 0.999 * smooth(0.5, 1, a));
        }

        // working the bolt: lift, draw back, push home, turn down; the trigger hand goes to the knob and returns
        const held2 = held && gun?.def.bolt;
        let hand = 0, lift2 = 0, draw = 0;
        if (held2 && reloading) {
          hand = smooth(0.01, 0.07, p) * (1 - smooth(0.19, 0.25, p)) + smooth(0.7, 0.76, p) * (1 - smooth(0.91, 0.97, p));
          lift2 = smooth(0.07, 0.1, p) * (1 - smooth(0.87, 0.91, p));
          draw = smooth(0.1, 0.16, p) * (1 - smooth(0.79, 0.85, p));
        } else if (held2 && gun.boltT > 0) {
          const q = 1 - gun.boltT / gun.def.interval;
          hand = smooth(0.1, 0.24, q) * (1 - smooth(0.74, 0.92, q));
          lift2 = smooth(0.24, 0.34, q) * (1 - smooth(0.64, 0.73, q));
          draw = smooth(0.34, 0.48, q) * (1 - smooth(0.5, 0.64, q));
        }
        trigger.copy(g.r.p); triggerTurn.copy(g.r.q);
        const work = m.move.find(part => part.name === 'SniperBolt');
        if (work) {
          const turn2 = lift2 * SNIPER_BOLT.lift;
          work.bone.rotation.z = turn2; work.bone.position.z = work.rest.z + draw * SNIPER_BOLT.pull;
          knob.set(Math.cos(SNIPER_BOLT.angle + turn2), Math.sin(SNIPER_BOLT.angle + turn2), 0).multiplyScalar(SNIPER_BOLT.arm).add(work.bone.position);
          trigger.lerp(knob.add(g.knob.p), hand); triggerTurn.slerp(g.knob.q, hand);
          // the rifle rolls a little to show the action, and eases forward so the elbow has room behind the knob
          holder.rotation.z += hand * 0.16; holder.position.x -= hand * 0.015; holder.position.z -= hand * 0.11; holder.position.y -= hand * 0.015;
          hands.arms.r.shoulder.z -= hand * 0.1;
        }

        // the support hand in gun space: its grip, the magazine or a shell at the port, the charging handle
        local.copy(g.l.p); turn.copy(g.l.q);
        let from = g.l.pose, to = from, blend = 0, holding = 1;
        shell.visible = false;
        if (g.aim && a > 0) { local.lerp(g.aim.p, a); turn.slerp(g.aim.q, a); to = g.aim.pose; blend = a; }
        local.z += rack * 0.085;
        if (pump && tilt > 0.01) {
          // each shell comes up from below, goes into the port and is pushed home
          const up = reloading ? smooth(0, 0.45, p) * (1 - smooth(0.78, 1, p)) : 0, push = reloading ? smooth(0.5, 0.72, p) * (1 - smooth(0.8, 1, p)) : 0;
          other.copy(g.mag.p); other.x -= (1 - up) * 0.02; other.y -= (1 - up) * 0.1; other.z += (1 - up) * 0.05 - push * 0.04;
          const k = smooth(0, 1, tilt);
          local.lerp(other, k); turn.slerp(g.mag.q, k); to = g.mag.pose; blend = k; holding = 1 - k;
          shell.visible = reloading && p < 0.7 && k > 0.5;
          shell.quaternion.copy(g.mag.q).invert().multiply(turnTo.setFromAxisAngle(other.set(0, 1, 0), -0.6)); // nose in towards the port
        } else if (!pump && reloading) {
          other.copy(g.mag.p); other.y -= rl.drop; other.x -= rl.drop * 0.25;
          local.lerp(other, rl.reach); turn.slerp(g.mag.q, rl.reach);
          local.y -= Math.sin(Math.PI * rl.reach) * 0.09; // the hand travels to the magazine under the gun, clear of the view
          to = g.mag.pose; blend = rl.reach;
          if (rl.toBolt > 0) {
            other.copy(g.bolt.p); other.z += rl.pull;
            local.lerp(other, rl.toBolt); turn.slerp(g.bolt.q, rl.toBolt);
            from = rl.reach > 0.5 ? g.mag.pose : from; to = g.bolt.pose; blend = rl.toBolt;
          }
          holding = 1 - Math.max(rl.reach, rl.toBolt);
        }
        // shoulders are part of the body: only the walk and a trace of the gun.s own movement shift them
        for (const s of ['r', 'l']) hands.arms[s].shoulder.fromArray(fr[s]).lerp(shift.fromArray(fr['a' + s] || fr[s]), a).add(other.set(f.x * 0.4, f.y * 0.4 + tilt * (RAISE[id] || 0.035), -(tilt * (PUSH[id] || 0.1) + rl.toBolt * 0.03) * (1 - a)));
        // both wrists must be within reach of their shoulders: where one is not, the gun comes to it, bones never stretch
        for (let n = 0; n < 4; n++) {
          holder.updateMatrixWorld(true);
          m.object3D.getWorldQuaternion(turnTo);
          m.object3D.localToWorld(target.r.p.copy(trigger)); target.r.q.copy(turnTo).multiply(triggerTurn);
          m.object3D.localToWorld(target.l.p.copy(local)); target.l.q.copy(turnTo).multiply(turn);
          shift.set(0, 0, 0);
          for (const [s, k] of [['r', 1], ['l', holding]]) {
            const want = target[s].p, arm = hands.arms[s];
            hands.fit(s, want, fitted).sub(want);
            // aiming, the gun may only come straight back: any other way would take the sights off the centre
            const off = (want.x - arm.shoulder.x) ** 2 + (want.y - arm.shoulder.y) ** 2, reach = arm.reach ** 2;
            if (a > 0 && fitted.lengthSq() > 0 && want.distanceTo(arm.shoulder) > arm.reach && off < reach)
              fitted.lerp(other.set(0, 0, arm.shoulder.z - Math.sqrt(reach - off) - want.z), a);
            shift.addScaledVector(fitted, k);
          }
          if (shift.lengthSq() < 1e-8) break;
          holder.position.add(shift);
        }
        hands.arms.r.hand.pose(g.r.pose, g.knob?.pose || g.r.pose, hand);
        hands.arms.l.hand.pose(from, to, blend);
        hands.set('r', target.r.p, target.r.q);
        hands.set('l', target.l.p, target.l.q);
      }
      if (!flash) {
        flash = G.fx.makeFlash(); vm.add(flash);
        wisp = new THREE.Sprite(new THREE.SpriteMaterial({ map: G.fx.smokeTex, color: 0xb9b4aa, transparent: true, depthWrite: false })); wisp.visible = false; vm.add(wisp);
      }
      const barrel = id ? model(id).muzzle : null;
      if (fired && shown && barrel) {
        barrel.getWorldPosition(tip);
        flash.position.copy(tip); flash.rotation.set(0, Math.PI, Math.random() * 6.28); flash.scale.setScalar((id === 'shotgun' ? 0.42 : id === 'sniper' ? 0.42 : id === 'pistol' ? 0.24 : 0.32) * rand(0.8, 1.2)); flashT = 0.045; wispT = 0;
      }
      flashT -= dt; flash.visible = shown && flashT > 0;
      muzzleLight.intensity = flash.visible ? rand(0.12, 0.26) : 0;
      muzzleLight.position.set(tip.x, tip.y + 0.04, tip.z + 0.02);
      wispT += dt; wisp.visible = shown && wispT < 0.5;
      if (wisp.visible) { wisp.position.set(tip.x, tip.y + wispT * 0.08, tip.z - wispT * 0.05); wisp.scale.setScalar(0.04 + wispT * 0.24); wisp.material.opacity = 0.2 * (1 - wispT * 2); }
      worldSun ||= G.scene.children.find(o => o.isDirectionalLight);
      toView.copy(G.camera.quaternion).invert();
      // the viewmodel scene has no shadows: ask the world whether the sun reaches the eye and whether a roof is overhead
      const eye = G.camera.position, under = ceilingAt(c.pos.x, c.pos.z, 0.2, c.pos.y + 1.2) < c.pos.y + 7;
      indoor = damp(indoor, under ? 1 : 0, 8, dt);
      if (worldSun) {
        vl.position.subVectors(worldSun.position, worldSun.target.position).normalize();
        sunlit = damp(sunlit, raycast(eye.x, eye.y, eye.z, vl.position.x, vl.position.y, vl.position.z, 40) < 40 ? 0 : 1, 8, dt);
        vl.intensity = 2.0 * lerp(0.12, 1, sunlit);
        sky.intensity = 0.8 * lerp(1, 1.5, indoor);
        rim.intensity = lerp(0.9, 1.5, Math.max(indoor, 1 - sunlit));
        vl.position.applyQuaternion(toView);
        // never fully behind the hands, or they read as silhouettes
        vl.position.y = Math.max(vl.position.y, 0.35); vl.position.z = Math.max(vl.position.z, 0.2);
      }
      // reflections turn with the view, like the world's
      envTurn.setFromQuaternion(G.camera.quaternion);
      vm.environmentRotation.set(-envTurn.x, -envTurn.y, -envTurn.z, envTurn.order);
      vm.environmentIntensity = G.scene.environmentIntensity * 1.15 * lerp(1, 0.8, indoor);
      // close to the eye's own view, so perspective does not stretch the forearms
      const fov = lerp(54, FRAME[id]?.fov || 45, a); // shouldering draws the gun in: nearer, and the view of it tighter
      if (vmCam.aspect !== G.camera.aspect || Math.abs(vmCam.fov - fov) > 0.01) { vmCam.aspect = G.camera.aspect; vmCam.fov = fov; vmCam.updateProjectionMatrix(); }
    },
  };
  return P;
}

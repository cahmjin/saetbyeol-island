// Weapons, projectiles, grenades and damage. Shared by the player and the bots.
import * as THREE from 'three';
import { raycast, hit, groundAt } from './physics.js';
import { playSound } from './assets.js';
import { clamp, lerp, rand, DEG } from './util.js';

export const WEAPONS = {
  pistol: { id: 'pistol', name: '참새 권총', ammo: 'light', mag: 12, interval: 0.17, reload: 1.4, damage: 24, pellets: 1, speed: 320, auto: false, hip: 1.5, ads: 0.45, move: 1.2, kick: 1.3, side: 0.5, near: 18, far: 70, min: 0.5, zoom: 1.25, pref: 14 },
  smg: { id: 'smg', name: '말벌 기관단총', ammo: 'light', mag: 30, interval: 0.075, reload: 2.0, damage: 19, pellets: 1, speed: 360, auto: true, hip: 2.0, ads: 0.75, move: 0.9, kick: 0.6, side: 0.45, near: 22, far: 90, min: 0.5, zoom: 1.35, pref: 18 },
  ar: { id: 'ar', name: '담비 소총', ammo: 'medium', mag: 30, interval: 0.105, reload: 2.4, damage: 27, pellets: 1, speed: 640, auto: true, hip: 2.6, ads: 0.3, move: 1.8, kick: 0.85, side: 0.4, near: 60, far: 260, min: 0.65, zoom: 1.45, pref: 40 },
  shotgun: { id: 'shotgun', name: '멧돼지 산탄총', ammo: 'shell', mag: 5, interval: 0.95, reload: 0.55, perShell: true, damage: 11, pellets: 9, speed: 300, auto: false, hip: 3.6, ads: 2.6, move: 0.6, kick: 4.2, side: 1.0, near: 10, far: 45, min: 0.25, zoom: 1.2, pref: 8 },
  dmr: { id: 'dmr', name: '왜가리 지정사수총', ammo: 'heavy', mag: 8, interval: 0.42, reload: 2.8, damage: 56, pellets: 1, speed: 800, auto: false, hip: 4.0, ads: 0.07, move: 3, kick: 2.6, side: 0.8, near: 140, far: 420, min: 0.75, zoom: 4, scope: true, pref: 80 },
  // bolt action: interval is the bolt cycle. A head hit beats a level 2 helmet at any range; a body hit leaves a sliver
  sniper: { id: 'sniper', name: '흰꼬리수리 저격총', ammo: 'heavy', mag: 5, interval: 1.3, reload: 3.4, damage: 92, pellets: 1, speed: 950, auto: false, bolt: true, hip: 7, ads: 0, move: 4, kick: 4.6, side: 0.7, near: 220, far: 500, min: 0.95, zoom: 6, scope: true, pref: 90 },
};
export const AMMO_NAME = { light: '권총탄', medium: '소총탄', heavy: '저격탄', shell: '산탄' };
export const AMMO_CAP = { light: 180, medium: 180, heavy: 40, shell: 30 };
export const makeGun = (id, mag) => ({ def: WEAPONS[id], mag: mag ?? WEAPONS[id].mag });
export const gunOf = c => c.slots[c.cur];
export const eyeHeight = c => c.crouch ? 1.12 : 1.62;

// ---- damage ----
const ARMOR = { helmet: [0, 0.3, 0.45], vest: [0, 0.25, 0.4] };
export const ARMOR_DUR = { helmet: [0, 60, 100], vest: [0, 90, 150] };
export function mitigate(victim, amount, part) {
  const key = part === 'head' ? 'helmet' : part === 'torso' ? 'vest' : null;
  if (!key || !victim[key].lvl) return amount;
  const a = victim[key], absorbed = Math.min(a.dur, amount * ARMOR[key][a.lvl]);
  a.dur -= absorbed;
  if (a.dur <= 0.01) a.lvl = 0;
  return amount - absorbed;
}

export function applyDamage(G, victim, attacker, amount, part, from, weapon) {
  // a guest never decides damage: the host does, and says so
  if (!victim.alive || G.over || G.net?.client) return 0;
  if (part) amount = mitigate(victim, amount, part);
  const person = c => c.isPlayer || c.human;
  if (attacker && person(victim) && !person(attacker)) amount *= G.botDamageScale;
  if (victim.isPlayer && G.god) return 0;
  if (attacker && !person(attacker) && !person(victim) && attacker !== victim) amount *= G.pace();
  const dealt = Math.min(victim.hp, amount);
  victim.hp -= dealt;
  if (attacker && attacker !== victim) attacker.damage += dealt;
  victim.lastHurt = G.time;
  if (victim.isPlayer) G.onPlayerHurt(dealt, from);
  else if (victim.human) G.net?.hurt(victim, dealt, from);
  else if (victim.ai && attacker && attacker !== victim) G.onBotHurt(victim, attacker);
  if (attacker?.isPlayer && victim !== attacker) G.onPlayerHit(part, victim.hp <= 0);
  if (victim.hp <= 0.001) {
    victim.hp = 0;
    victim.death = { part, from: from && { x: from.x, z: from.z }, crouch: victim.crouch || victim.healT > 0 }; // picks the death clip
    G.kill(victim, attacker, weapon, part);
  }
  return dealt;
}

// ---- hit boxes ----
function rayCyl(ox, oy, oz, dx, dy, dz, cx, cz, r, y0, y1, best) {
  const rx = ox - cx, rz = oz - cz, a = dx * dx + dz * dz;
  if (a > 1e-9) {
    const b = rx * dx + rz * dz, disc = b * b - a * (rx * rx + rz * rz - r * r);
    if (disc < 0) return best;
    const t = (-b - Math.sqrt(disc)) / a;
    if (t >= 0 && t < best) { const y = oy + dy * t; if (y >= y0 && y <= y1) return t; }
  }
  if (Math.abs(dy) > 1e-9) {
    const t = ((dy < 0 ? y1 : y0) - oy) / dy;
    if (t >= 0 && t < best && (rx + dx * t) ** 2 + (rz + dz * t) ** 2 <= r * r) return t;
  }
  return best;
}
export const hitResult = { t: 0, part: '' };
/** Unit ray against a character's head / torso / limbs. */
export function rayCharacter(c, ox, oy, oz, dx, dy, dz, maxT, G) {
  // a skinned soldier is hit where its skeleton is; otherwise upright cylinders
  if (G && c.model?.raycast) return c.model.raycast(G, c, ox, oy, oz, dx, dy, dz, maxT, hitResult);
  const { x, y, z } = c.pos, headY = y + (c.crouch ? 1.14 : 1.66), hip = y + (c.crouch ? 0.55 : 0.92), shoulder = headY - 0.14;
  let best = maxT, part = '';
  const hx = x - ox, hy = headY - oy, hz = z - oz, along = hx * dx + hy * dy + hz * dz;
  const d2 = hx * hx + hy * hy + hz * hz - along * along;
  if (along > 0 && d2 < 0.0225) { const t = along - Math.sqrt(0.0225 - d2); if (t < best) { best = t; part = 'head'; } }
  let t = rayCyl(ox, oy, oz, dx, dy, dz, x, z, 0.25, hip, shoulder, best);
  if (t < best) { best = t; part = 'torso'; }
  t = rayCyl(ox, oy, oz, dx, dy, dz, x, z, 0.36, hip, shoulder - 0.05, best);
  if (t < best - 0.12) { best = t; part = 'limb'; }
  t = rayCyl(ox, oy, oz, dx, dy, dz, x, z, 0.22, y, hip, best);
  if (t < best) { best = t; part = 'limb'; }
  if (!part) return false;
  hitResult.t = best; hitResult.part = part;
  return true;
}

// ---- projectiles ----
export const projectiles = Array.from({ length: 320 }, () => ({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, owner: null, def: null, dist: 0, age: 0 }));
let nextP = 0;
export const forward = (yaw, pitch, out) => out.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
const from = new THREE.Vector3(), tip = new THREE.Vector3(), dir = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3();

/** what one round does at this range to this part of a body, before armour */
export function hitDamage(def, dist, part) {
  return def.damage * lerp(1, def.min, clamp((dist - def.near) / (def.far - def.near), 0, 1)) * (part === 'head' ? 2.1 : part === 'limb' ? 0.75 : 1);
}
function spawn(owner, def, ox, oy, oz, d, shot = 0, pellet = 0) {
  const p = projectiles[nextP]; nextP = (nextP + 1) % projectiles.length;
  p.shot = shot; p.pellet = pellet;
  p.active = true; p.x = ox; p.y = oy; p.z = oz; p.owner = owner; p.def = def; p.dist = 0; p.age = 0; p.whizzed = false;
  p.vx = d.x * def.speed; p.vy = d.y * def.speed; p.vz = d.z * def.speed;
  p.mx = from.x; p.my = from.y; p.mz = from.z; // tracer starts at the muzzle and converges onto the true path
}

/** Fire the current gun from an eye position along aim (unit) with a cone of `spread` degrees. */
export function shoot(G, c, ox, oy, oz, aim, spread) {
  const gun = gunOf(c);
  if (!gun || c.cooldown > 0 || c.healT > 0 || gun.boltT > 0) return false;
  if (gun.mag <= 0) { if (c.reloadT <= 0) { if (c.isPlayer) playSound('empty'); startReload(G, c); c.cooldown = 0.25; } return false; }
  if (c.reloadT > 0) { if (!gun.def.perShell) return false; c.reloadT = 0; }
  const def = gun.def;
  gun.mag--; c.cooldown = def.interval; c.lastShot = G.time;
  // the bolt has to be worked before the next round; the state stays on the gun, so swapping away does not skip it
  if (def.bolt && gun.mag > 0) gun.boltT = def.interval;
  side.crossVectors(aim, UP).normalize(); up.crossVectors(side, aim);
  // a skinned soldier's flash and tracers come from the gun it is seen holding
  const seen = !c.isPlayer && c.model?.muzzleWorld?.(G, c, tip);
  // the player's own tracer leaves the muzzle as it is seen on screen, and closes on the true path
  const own = c.isPlayer && G.control?.muzzleFrom(G, tip);
  if (seen || own) from.set(tip.x - ox, tip.y - oy, tip.z - oz); else from.set(0, 0, 0);
  const sid = G.net ? G.net.nextShot() : 0, sent = G.net && [];
  for (let i = 0; i < def.pellets; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * Math.tan(spread * DEG);
    dir.copy(aim).addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
    spawn(c, def, ox, oy, oz, dir, sid, i);
    sent?.push([+dir.x.toFixed(4), +dir.y.toFixed(4), +dir.z.toFixed(4)]);
  }
  G.net?.shot(c, def, sid, { x: ox, y: oy, z: oz }, sent);
  playSound('shot_' + def.id, c.isPlayer ? undefined : c.pos);
  if (def.perShell && gun.mag > 0) c.pumpAt = G.time + 0.2; // heard as the hand draws the pump back
  if (seen) G.fx.muzzle(tip.x, tip.y, tip.z, false, aim, side);
  else G.fx.muzzle(ox + aim.x * 0.9 + side.x * 0.15, oy + aim.y * 0.9 - 0.12, oz + aim.z * 0.9 + side.z * 0.15, c.isPlayer, aim, side);
  G.noise(c, def.id === 'pistol' || def.id === 'smg' ? 130 : 200);
  return true;
}

/** A shot fired on another machine: its flash, sound and tracers here. It never does damage by itself. */
export function remoteShot(G, c, id, o, dirs) {
  const def = WEAPONS[id];
  c.lastShot = G.time;
  const seen = c.model?.muzzleWorld?.(G, c, tip);
  if (seen) from.set(tip.x - o[0], tip.y - o[1], tip.z - o[2]); else from.set(0, 0, 0);
  for (const d of dirs.slice(0, def.pellets)) spawn(c, def, o[0], o[1], o[2], dir.set(d[0], d[1], d[2]));
  playSound('shot_' + def.id, c.pos);
  side.crossVectors(dir, UP).normalize();
  if (seen) G.fx.muzzle(tip.x, tip.y, tip.z, false, dir, side);
  G.noise(c, def.id === 'pistol' || def.id === 'smg' ? 130 : 200);
}

export function startReload(G, c) {
  const gun = gunOf(c);
  if (!gun || c.reloadT > 0 || gun.mag >= gun.def.mag || (c.ammo[gun.def.ammo] | 0) <= 0) return false;
  c.reloadT = c.reloadDur = gun.def.reload;
  return true;
}
/** Where in a reload (0..1 of its duration) each sound starts; the viewmodel moves to the same marks. */
export const BEATS = { out: 0.22, in: 0.62, bolt: 0.82, shell: 0.45 };
function cues(def) {
  if (def.perShell) return [[BEATS.shell, 'shell']];
  // bolt open, magazine out and in, bolt closed
  if (def.bolt) return [[0.08, 'pistol_slide'], [BEATS.out, 'mag_out'], [BEATS.in, 'mag_in'], [0.8, 'bolt']];
  if (def.id === 'pistol') return [[BEATS.out, 'pistol_out'], [BEATS.in, 'pistol_in'], [BEATS.bolt, 'pistol_slide']];
  // the bolt is loudest 0.15 s into its slice, which is when it should slam home
  return [[BEATS.out, 'mag_out'], [BEATS.in, 'mag_in'], [BEATS.bolt - 0.15 / def.reload, 'bolt']];
}
export function tickGun(G, c, dt) {
  c.cooldown = Math.max(0, c.cooldown - dt);
  const gun = gunOf(c);
  if (gun?.boltT > 0 && c.reloadT <= 0) {
    const at = () => 1 - gun.boltT / gun.def.interval, was = at();
    gun.boltT = Math.max(0, gun.boltT - dt);
    for (const [mark, id] of [[0.34, 'pistol_slide'], [0.5, 'bolt']]) if (was < mark && at() >= mark) playSound(id, c.isPlayer ? undefined : c.pos);
  }
  if (c.pumpAt && G.time >= c.pumpAt) { c.pumpAt = 0; if (gun?.def.perShell) playSound('pump', c.isPlayer ? undefined : c.pos); }
  if (c.reloadT <= 0) return;
  const before = 1 - c.reloadT / c.reloadDur;
  c.reloadT -= dt;
  if (gun) for (const [at, id] of cues(gun.def)) if (before < at && 1 - c.reloadT / c.reloadDur >= at) playSound(id, c.isPlayer ? undefined : c.pos);
  if (c.reloadT > 0) return;
  if (!gun) return;
  const n = Math.min(gun.def.perShell ? 1 : gun.def.mag - gun.mag, c.ammo[gun.def.ammo] | 0);
  gun.mag += n; c.ammo[gun.def.ammo] -= n; c.reloadT = 0; gun.boltT = 0;
  if (!gun.def.perShell) return;
  // next shell, or rack the pump once the tube is done
  if (gun.mag >= gun.def.mag || !startReload(G, c)) c.pumpAt = G.time + 0.2;
}

export function updateProjectiles(G, dt) {
  for (const p of projectiles) {
    if (!p.active) continue;
    const ny = p.vy - 9.8 * dt;
    const sx = p.vx * dt, sy = (p.vy + ny) / 2 * dt, sz = p.vz * dt;
    p.vy = ny;
    const len = Math.hypot(sx, sy, sz), dx = sx / len, dy = sy / len, dz = sz / len;
    let t = raycast(p.x, p.y, p.z, dx, dy, dz, len), victim = null, part = '';
    for (const c of G.chars) {
      if (!c.alive || c === p.owner || c.air) continue;
      const rx = c.pos.x - p.x, rz = c.pos.z - p.z, along = clamp(rx * dx + rz * dz, 0, len);
      if ((rx - dx * along) ** 2 + (rz - dz * along) ** 2 > 4) continue;
      if (rayCharacter(c, p.x, p.y, p.z, dx, dy, dz, t, G)) { t = hitResult.t; part = hitResult.part; victim = c; }
    }
    // near miss on the player
    const pl = G.player;
    if (p.owner !== pl && !p.whizzed && pl.alive) {
      const rx = pl.pos.x - p.x, ry = pl.pos.y + 1.4 - p.y, rz = pl.pos.z - p.z, al = clamp(rx * dx + ry * dy + rz * dz, 0, t);
      if (al > 0 && al < t && (rx - dx * al) ** 2 + (ry - dy * al) ** 2 + (rz - dz * al) ** 2 < 6) { p.whizzed = true; G.onNearMiss(p.owner); }
    }
    const hx = p.x + dx * t, hy = p.y + dy * t, hz = p.z + dz * t;
    if (victim) {
      const d = p.def, dist = p.dist + t;
      const amount = hitDamage(d, dist, part);
      const worn = part === 'head' ? victim.helmet : part === 'torso' ? victim.vest : null;
      if (G.blood) G.blood.hit(G, victim, part, hx, hy, hz, dx, dy, dz, amount, !!worn?.lvl);
      else G.fx.hit(hx, hy, hz);
      // someone else's round is only for show; a guest's own is reported to the host, which decides
      if (!G.net?.ghost(p.owner)) {
        if (G.net?.client) { G.net.claim(victim, p, part, Math.hypot(victim.pos.x - p.owner.pos.x, victim.pos.y - p.owner.pos.y, victim.pos.z - p.owner.pos.z)); victim.lastHurt = G.time; G.onPlayerHit(part, false); }
        else applyDamage(G, victim, p.owner, amount, part, p.owner.pos, d.name);
      }
      p.active = false;
    } else if (t < len) {
      G.fx.impact(hx, hy, hz, hit.nx, hit.ny, hit.nz, hit.kind);
      playSound(hit.kind === 'ground' || hit.kind === 'rock' || hit.kind === 'sandbag' ? 'impact_dirt' : hit.kind === 'metal' ? 'impact_metal' : 'impact_wood', { x: hx, y: hy, z: hz });
      p.active = false;
    } else {
      p.x = hx; p.y = hy; p.z = hz; p.dist += len; p.age += dt;
      if (p.age > 2.2 || p.y < -2) p.active = false;
    }
  }
}

// ---- grenades ----
export const FUSE = 4, BLAST = 9;
export const grenades = Array.from({ length: 16 }, () => ({ active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), fuse: 0, owner: null, mesh: null }));
export function initGrenades(scene) {
  const geo = new THREE.SphereGeometry(0.11, 10, 8), mat = new THREE.MeshLambertMaterial({ color: 0x3f4a32 });
  for (const g of grenades) { g.mesh = new THREE.Mesh(geo, mat); g.mesh.visible = false; g.mesh.castShadow = true; scene.add(g.mesh); }
}
/** One integration step with bounces; used by live grenades and by the aiming arc. */
export function stepGrenade(pos, vel, dt) {
  vel.y -= 12 * dt;
  const len = vel.length() * dt;
  if (len < 1e-5) return false;
  v.copy(vel).normalize();
  const t = raycast(pos.x, pos.y, pos.z, v.x, v.y, v.z, len);
  if (t < len) {
    pos.addScaledVector(v, Math.max(0, t - 0.05));
    const n = vel.x * hit.nx + vel.y * hit.ny + vel.z * hit.nz;
    vel.x -= 1.45 * n * hit.nx; vel.y -= 1.45 * n * hit.ny; vel.z -= 1.45 * n * hit.nz;
    vel.multiplyScalar(0.62);
    return true;
  }
  pos.addScaledVector(vel, dt);
  const g = groundAt(pos.x, pos.z, 0.05, pos.y + 0.3);
  if (pos.y < g + 0.08) { pos.y = g + 0.08; vel.y = Math.abs(vel.y) * 0.3; vel.x *= 0.7; vel.z *= 0.7; }
  return false;
}
export function throwGrenade(G, c, ox, oy, oz, vel, fuse) {
  const g = grenades.find(q => !q.active);
  if (!g) return;
  g.active = true; g.owner = c; g.fuse = fuse; g.pos.set(ox, oy, oz); g.vel.copy(vel);
  g.mesh.visible = true; g.mesh.position.copy(g.pos);
  G.net?.threw(c, g.pos, vel, fuse);
  playSound('throw', c.isPlayer ? undefined : c.pos);
}
export function explode(G, x, y, z, owner) {
  G.fx.explosion(x, y, z);
  playSound('explosion', { x, y, z });
  G.noise(owner, 220);
  for (const c of G.chars) {
    if (!c.alive || c.air) continue;
    const dx = c.pos.x - x, dy = c.pos.y + 1 - y, dz = c.pos.z - z, d = Math.hypot(dx, dy, dz);
    if (d > BLAST) continue;
    const len = d || 1;
    if (d > 0.8 && raycast(x, y + 0.25, z, dx / len, (dy - 0.25) / len, dz / len, len) < len - 0.35) continue;
    applyDamage(G, c, owner, 120 * (1 - d / BLAST) + 8, 'torso', { x, y, z }, '수류탄');
  }
}
export function updateGrenades(G, dt) {
  for (const g of grenades) {
    if (!g.active) continue;
    g.fuse -= dt;
    if (stepGrenade(g.pos, g.vel, dt) && g.vel.lengthSq() > 4) playSound('bounce', g.pos);
    g.mesh.position.copy(g.pos);
    if (g.fuse <= 0) { g.active = false; g.mesh.visible = false; explode(G, g.pos.x, g.pos.y, g.pos.z, g.owner); }
  }
}
export const throwVelocity = (yaw, pitch, out) => forward(yaw, clamp(pitch + 0.18, -1.4, 1.4), out).multiplyScalar(17);
export const randomSpread = () => rand(-1, 1);

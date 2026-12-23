// Bot brains: landing, looting, rotating, fighting, and a cheap stand-in for bots far from the player.
import * as THREE from 'three';
import { createCombatant, resetCombatant, startHeal, tickHeal } from './character.js';
import { getCharacter, playSound } from './assets.js';
import { WEAPONS, makeGun, gunOf, shoot, startReload, tickGun, applyDamage, eyeHeight, forward, throwGrenade, ARMOR_DUR } from './combat.js';
import { moveEntity, lineOfSight, groundAt } from './physics.js';
import { bindGround } from './soldier.js';
import { walkable, nearestFree, localPath, coarsePath } from './nav.js';
import { heightAt, LOCATIONS } from './terrain.js';
import { BUILDINGS } from './world.js';
import * as loot from './loot.js';
import { rand, clamp, angDiff, damp, DEG } from './util.js';

const NAMES = ['노을', '바람', '솔개', '너구리', '반달', '청솔', '여울', '갈대', '먹구름', '고라니', '들불', '자갈', '새벽', '두루미', '억새', '물수리', '서리', '오소리', '풀잎', '돌담', '파도', '삵', '안개'];
const SKILLS = {
  sharp: { react: 0.38, err: 1.25, turn: 7, view: 150, lead: 0.9, burst: [3, 7], pause: [0.25, 0.6], smart: 0.85 },
  normal: { react: 0.65, err: 2.3, turn: 5, view: 115, lead: 0.55, burst: [2, 6], pause: [0.4, 1.0], smart: 0.5 },
  weak: { react: 1.0, err: 3.8, turn: 3.6, view: 85, lead: 0.2, burst: [2, 9], pause: [0.6, 1.4], smart: 0.2 },
};
const COATS = [0x565a3c, 0x877556, 0x55595b, 0x3c4658, 0x4c5540, 0x6e6450];
const FAR = 230, NEAR = 205;
let pathBudget = 0;

export function createBots(scene) {
  bindGround(groundAt);
  const chuteGeo = new THREE.SphereGeometry(2.1, 16, 6, 0, Math.PI * 2, 0, Math.PI * 0.3).scale(1, 0.75, 0.7);
  const lineGeo = new THREE.BufferGeometry().setFromPoints([[-1.6, 1.25, 0], [1.6, 1.25, 0], [0, 1.1, 1.1], [0, 1.1, -1.1]].flatMap(p => [new THREE.Vector3(...p), new THREE.Vector3(0, -2.4, 0)]));
  const lineMat = new THREE.LineBasicMaterial({ color: 0x35302a });
  const chuteColors = [0xa95f43, 0xb59a55, 0x5d7180, 0x77805c];
  const makeChute = i => {
    const g = new THREE.Group();
    const canopy = new THREE.Mesh(chuteGeo, new THREE.MeshLambertMaterial({ color: chuteColors[i % 4], side: THREE.DoubleSide, emissive: chuteColors[i % 4], emissiveIntensity: 0.22 })); // daylight through the cloth
    g.add(canopy, new THREE.LineSegments(lineGeo, lineMat));
    g.visible = false; scene.add(g);
    return g;
  };
  const list = NAMES.map((name, i) => {
    const c = createCombatant(i + 1, name, false);
    c.model = getCharacter(); c.model.setTint(COATS[i % COATS.length]);
    scene.add(c.model.object3D);
    c.chuteMesh = makeChute(i);
    return c;
  });
  list.forEach((c, i) => { c.botName = c.name; c.slot = i + 1; });
  /**
   * Who each of these soldiers is this match. Alone: the 23 bots. In a room: every slot but this machine's own,
   * humans first (driven from elsewhere), then bots; slots nobody fills are left out of the game.
   */
  const assign = (roster, mySlot) => {
    const slots = [...Array(24).keys()].filter(s => s !== mySlot);
    list.forEach((c, i) => {
      const s = slots[i], who = roster?.find(r => r.slot === s);
      c.id = s; c.inGame = !roster || !!who;
      c.human = !!who?.human; c.remote = !!who?.human;
      c.name = c.human ? who.name : NAMES[(s + 22) % 23];
    });
  };
  return { list, playerChute: makeChute(2), assign, reset: (flight) => list.forEach((c, i) => resetBot(c, i, flight)) };
}

function resetBot(c, i, flight) {
  resetCombatant(c);
  const skillName = i < 5 ? 'sharp' : i < 17 ? 'normal' : 'weak';
  // where to jump and where to land
  const t = rand(0.06, 0.95), jx = flight.x0 + (flight.x1 - flight.x0) * t, jz = flight.z0 + (flight.z1 - flight.z0) * t;
  const choices = LOCATIONS.filter(l => Math.hypot(l.x - jx, l.z - jz) < 230);
  const l = choices.length && Math.random() < 0.93 ? choices[Math.random() * choices.length | 0] : null;
  let land = null;
  for (let k = 0; k < 40 && !land; k++) {
    const cx = l ? l.x : clamp(jx, -240, 240), cz = l ? l.z : clamp(jz, -240, 240), r = l ? l.r : 90;
    const x = cx + rand(-r, r), z = cz + rand(-r, r);
    if (heightAt(x, z) > 1.5 && walkable(x, z, 0.6)) land = { x, z };
  }
  land ||= { x: l ? l.x : 0, z: l ? l.z : 40 };
  const jumpT = t * flight.duration, airT = rand(17, 24);
  c.air = true; c.pos.set(jx, flight.y, jz);
  c.ai = {
    skillName, skill: SKILLS[skillName], land, jx, jz, jy: flight.y, jumpT, airT, state: 'drop', far: false,
    target: null, visible: false, notice: 0, candidate: null, lastSeen: -99, lastX: 0, lastZ: 0, track: 0, tvx: 0, tvz: 0,
    think: Math.random() * 0.25, decide: 0, move: null, speed: 0, path: [], coarse: [], goalX: 1e9, goalZ: 1e9,
    errX: 0, errY: 0, errTX: 0, errTY: 0, errT: 0, burst: 0, pause: 0, lootItem: null, lootT: 0, ignore: new Set(), wander: null, wanderT: 0,
    rotate: null, rotatePhase: -1, heard: null, stuckT: 0, stuckX: 0, stuckZ: 0, stuck: 0, escape: 0, ex: 0, ez: 0, cover: null, inCover: 0,
    landedAt: 0, roof: null, climb: null, climber: Math.random() < 0.65, dieAnim: 0, nade: rand(8, 20), farT: Math.random(), foe: null, foeT: 0,
  };
  c.model.reset?.();
  c.model.object3D.visible = false; c.chuteMesh.visible = false;
}

// ---------------------------------------------------------------- navigation
function setMove(ai, x, z, speed) {
  if (!ai.move || Math.hypot(x - ai.goalX, z - ai.goalZ) > 2.5) { ai.path.length = 0; ai.coarse.length = 0; ai.goalX = x; ai.goalZ = z; }
  ai.move = true; ai.speed = speed;
}
const stop = ai => { ai.move = null; ai.speed = 0; ai.path.length = 0; ai.coarse.length = 0; };

/** Direction to walk this tick, following coarse then fine waypoints. */
function steer(c, out) {
  const ai = c.ai;
  if (!ai.path.length) {
    const dx = ai.goalX - c.pos.x, dz = ai.goalZ - c.pos.z, d = Math.hypot(dx, dz);
    if (d < 0.6) return false;
    if (pathBudget <= 0) { out.x = 0; out.z = 0; return true; }
    pathBudget--;
    if (d > 36 || ai.coarse.length) {
      if (!ai.coarse.length) ai.coarse = coarsePath(c.pos.x, c.pos.z, ai.goalX, ai.goalZ);
      while (ai.coarse.length > 1 && Math.hypot(ai.coarse[0].x - c.pos.x, ai.coarse[0].z - c.pos.z) < 20) ai.coarse.shift();
      const w = ai.coarse[0];
      ai.path = localPath(c.pos.x, c.pos.z, w.x, w.z);
    } else ai.path = localPath(c.pos.x, c.pos.z, ai.goalX, ai.goalZ);
    if (!ai.path.length) return false;
  }
  const w = ai.path[0];
  const dx = w.x - c.pos.x, dz = w.z - c.pos.z, d = Math.hypot(dx, dz);
  if (d < 0.35) { ai.path.shift(); if (!ai.path.length && ai.coarse.length === 1) ai.coarse.length = 0; return steer(c, out); }
  out.x = dx / d; out.z = dz / d;
  return true;
}

const clearWalk = (x0, z0, x1, z1) => {
  const d = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(d / 0.5);
  for (let i = 1; i <= n; i++) if (!walkable(x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n, 0.34)) return false;
  return true;
};

function findCover(c, ex, ey, ez) {
  let best = null, bd = 1e9;
  const a0 = Math.random() * 6.28;
  for (let i = 0; i < 18; i++) {
    const a = a0 + i * 2.4, r = 2 + (i % 6) * 1.7;
    const x = c.pos.x + Math.cos(a) * r, z = c.pos.z + Math.sin(a) * r;
    if (r >= bd || !walkable(x, z, 0.4)) continue;
    const g = heightAt(x, z);
    if (lineOfSight(ex, ey, ez, x, g + 1.0, z)) continue;
    best = { x, z }; bd = r;
  }
  return best;
}

// ---------------------------------------------------------------- equipment
const RANK = { sniper: 4.8, dmr: 4.5, ar: 5, smg: 3.5, shotgun: 3, pistol: 1 };
const primaries = c => (c.slots[0] ? 1 : 0) + (c.slots[1] ? 1 : 0);
const armed = c => c.slots.some(Boolean);
function giveGun(c, id) {
  const slot = id === 'pistol' ? 2 : !c.slots[0] ? 0 : 1;
  c.slots[slot] = makeGun(id); c.ammo[WEAPONS[id].ammo] = Math.max(c.ammo[WEAPONS[id].ammo], WEAPONS[id].mag * 3);
  c.cur = slot;
}
function chooseGun(c, d) {
  let best = -1, bs = 1e9;
  for (let i = 0; i < 3; i++) {
    const g = c.slots[i];
    if (!g || (g.mag <= 0 && c.ammo[g.def.ammo] <= 0)) continue;
    const s = Math.abs(Math.log((d + 3) / (g.def.pref + 3))) + (i === 2 ? 0.8 : 0) + (g.mag <= 0 ? 0.6 : 0);
    if (s < bs) { bs = s; best = i; }
  }
  if (best >= 0 && best !== c.cur) { c.cur = best; c.reloadT = 0; c.cooldown = 0.5; }
}
function itemValue(c, it) {
  if (it.type === 'weapon') {
    if (it.id === 'pistol') return c.slots[2] ? 0 : armed(c) ? 1 : 12;
    if (c.slots.some(g => g && g.def.id === it.id)) return 0;
    if (primaries(c) < 2) return primaries(c) ? 6 + RANK[it.id] : 14 + RANK[it.id];
    return RANK[it.id] > Math.min(RANK[c.slots[0].def.id], RANK[c.slots[1].def.id]) + 1 ? 5 : 0;
  }
  if (it.type === 'ammo') return c.slots.some(g => g && g.def.ammo === it.id) && c.ammo[it.id] < 60 ? 6 : 0;
  if (it.type === 'helmet' || it.type === 'vest') return it.lvl > c[it.type].lvl ? 7 : 0;
  if (it.type === 'bandage') return c.bandages < 5 ? 4 : 0;
  if (it.type === 'medkit') return c.medkits < 2 ? 4 : 0;
  if (it.type === 'grenade') return c.grenades < 2 ? 2 : 0;
  if (it.type === 'box') return it.contents.some(i => i.type === 'weapon' ? itemValue(c, i) > 0 : i.type !== 'ammo') ? 8 : 0;
  return 0;
}

// ---------------------------------------------------------------- stairs
function startClimb(c, it) {
  const b = BUILDINGS[it.b], s = b.stair;
  stop(c.ai);
  c.ai.climb = { b, item: it, route: [s.a0, s.a1, s.top, s.landing, { x: it.x, z: it.z }], i: 0, phase: 'up', t: 0, from: null, stuck: 0, hold: 0, age: 0 };
}
function descend(c) {
  const cl = c.ai.climb, s = cl.b.stair, y = c.pos.y - cl.b.base;
  stop(c.ai);
  if (y < 0.3) { c.ai.climb = null; return; }
  Object.assign(cl, { route: y > 2.8 ? [s.landing, s.top, s.a1, s.a0] : [s.a1, s.a0], i: 0, phase: 'down', t: 0, from: null, stuck: 0 });
}
/** Walk the stair route. Returns false when the normal mover should take over. */
function climbStep(G, c, dt, want) {
  const ai = c.ai, cl = ai.climb, y = c.pos.y - cl.b.base;
  cl.age += dt;
  if (ai.state === 'engage') {
    if (y < 0.4 && cl.phase === 'up') { ai.climb = null; return false; }
    if (y > 2.8) return true;                       // hold the upper floor and shoot from it
  }
  if (cl.phase === 'hold') { if ((cl.hold -= dt) <= 0) descend(c); return true; }
  const w = cl.route[cl.i], dx = w.x - c.pos.x, dz = w.z - c.pos.z, d = Math.hypot(dx, dz);
  if (d < (cl.phase === 'up' && cl.i === 0 ? 0.55 : 0.3)) {
    cl.i++; cl.t = 0; cl.from = null; stop(ai);
    if (cl.i < cl.route.length) return true;
    if (cl.phase === 'down') { ai.climb = null; return true; }
    if (cl.item.active && itemValue(c, cl.item)) takeLoot(c, cl.item);
    ai.ignore.add(cl.item); ai.lootItem = null;
    cl.phase = 'hold'; cl.hold = rand(6, 16);
    G.climbs++;
    return true;
  }
  if (cl.phase === 'up' && cl.i === 0) {             // still on the ground floor: use the nav grid
    setMove(ai, w.x, w.z, 4.4);
    if (!steer(c, want)) { want.x = dx / d; want.z = dz / d; }
  } else { want.x = dx / d; want.z = dz / d; }
  cl.speed = cl.i === 0 ? 4.4 : 3.2;
  cl.t += dt;
  if (cl.t >= 2) {
    // progress is ground covered: the way to the door can lead away from the stairs at first
    const moved = cl.from ? Math.hypot(c.pos.x - cl.from.x, c.pos.z - cl.from.z) : 9;
    cl.from = { x: c.pos.x, z: c.pos.z };
    if (moved < 0.5 || cl.age > 45 && cl.phase === 'up') {
      cl.stuck++; G.stairStuck++;
      if (c.grounded) c.vel.y = 4.6;
      if (cl.stuck > 2 || cl.age > 45 && cl.phase === 'up' || cl.age > 90) {
        if (cl.phase === 'up') { ai.ignore.add(cl.item); ai.lootItem = null; descend(c); }
        else if (toHumans(G, c.pos) > 25) { c.pos.set(cl.route[cl.route.length - 1].x, cl.b.base + 0.05, cl.route[cl.route.length - 1].z); ai.climb = null; }
        else cl.stuck = 0;
      }
    }
    cl.t = 0;
  }
  return true;
}

// ---------------------------------------------------------------- perception
function canSee(a, b) {
  const ey = a.pos.y + eyeHeight(a);
  return lineOfSight(a.pos.x, ey, a.pos.z, b.pos.x, b.pos.y + (b.crouch ? 0.8 : 1.25), b.pos.z)
    || lineOfSight(a.pos.x, ey, a.pos.z, b.pos.x, b.pos.y + eyeHeight(b) + 0.08, b.pos.z);
}
function perceive(G, c, dt) {
  const ai = c.ai, sk = ai.skill;
  let best = null, bs = 1e9;
  for (const o of G.chars) {
    if (o === c || !o.alive || o.air) continue;
    const dx = o.pos.x - c.pos.x, dz = o.pos.z - c.pos.z, d = Math.hypot(dx, dz);
    if (d > sk.view) continue;
    const off = Math.abs(angDiff(c.yaw, Math.atan2(-dx, -dz)));
    if (o !== ai.target && d > 6 && off > 1.15) continue;
    const s = d * (o === ai.target ? 0.55 : 1);
    if (s < bs && canSee(c, o)) { bs = s; best = o; }
  }
  if (!best) { ai.visible = false; ai.notice = Math.max(0, ai.notice - dt); return; }
  const d = Math.hypot(best.pos.x - c.pos.x, best.pos.z - c.pos.z);
  if (best !== ai.target) {
    if (best !== ai.candidate) { ai.candidate = best; ai.notice = 0; }
    ai.notice += dt;
    const moving = Math.hypot(best.vel.x, best.vel.z) > 1 ? 1 : 1.35;
    let need = sk.react * (0.5 + d / 70) * (best.crouch ? 1.5 : 1) * moving;
    if (ai.heard && G.time - ai.heard.time < 4) need *= 0.55;
    if (ai.notice < need) { ai.visible = false; return; }
    ai.target = best; ai.track = 0; ai.pause = sk.react * 0.5; ai.burst = 0;
    ai.tvx = best.vel.x; ai.tvz = best.vel.z;
  }
  ai.visible = true; ai.lastSeen = G.time; ai.lastX = best.pos.x; ai.lastZ = best.pos.z;
}

export function botHear(G, source, range) {
  for (const c of G.bots.list) {
    if (c === source || !c.alive || c.air || c.ai.far || c.remote) continue;
    const d = Math.hypot(c.pos.x - source.pos.x, c.pos.z - source.pos.z);
    if (d > range || c.ai.visible) continue;
    const fuzz = d * 0.07;
    c.ai.heard = { x: source.pos.x + rand(-fuzz, fuzz), z: source.pos.z + rand(-fuzz, fuzz), time: G.time, d };
  }
}
export function botHurt(G, c, attacker) {
  const ai = c.ai;
  if (ai.far) return;
  ai.heard = { x: attacker.pos.x, z: attacker.pos.z, time: G.time, d: 0 };
  if (!ai.visible) { ai.lastX = attacker.pos.x; ai.lastZ = attacker.pos.z; ai.lastSeen = G.time; ai.target = attacker; ai.track = 0; ai.pause = ai.skill.react; ai.decide = 0; }
  if (c.healT > 0) c.healT = 0;
}

// ---------------------------------------------------------------- behaviour
const tmp = { x: 0, z: 0 }, aim = new THREE.Vector3(), nadeVel = new THREE.Vector3();

function fight(G, c, dt) {
  const ai = c.ai, sk = ai.skill, t = ai.target;
  const dx = t.pos.x - c.pos.x, dz = t.pos.z - c.pos.z, d = Math.hypot(dx, dz);
  ai.track = ai.visible ? ai.track + dt : Math.max(0, ai.track - dt * 2);
  chooseGun(c, d);
  const gun = gunOf(c);
  if (gun && gun.mag <= 0 && c.reloadT <= 0) {
    if (c.ammo[gun.def.ammo] <= 0) c.ammo[gun.def.ammo] = gun.def.mag; // bots never hunt for their last rounds
    startReload(G, c);
  }
  // ---- movement
  ai.decide -= dt;
  if (ai.decide <= 0) {
    ai.decide = rand(0.6, 1.5);
    c.crouch = false;
    const ex = ai.lastX, ez = ai.lastZ, ey = t.pos.y + 1.6;
    const hurt = c.hp < 45, exposed = G.time - c.lastHurt < 1.5;
    const pref = gun ? gun.def.pref : 2;
    if (!gun) {
      // unarmed: run away
      setMove(ai, c.pos.x - dx / d * 14, c.pos.z - dz / d * 14, 5.4);
    } else if ((hurt || c.reloadT > 0.5 || (exposed && Math.random() < sk.smart * 0.6)) && Math.random() < 0.35 + sk.smart * 0.6) {
      const cv = findCover(c, ex, ey, ez);
      if (cv) { setMove(ai, cv.x, cv.z, 5.2); ai.cover = cv; ai.decide = rand(1.4, 3); }
      else strafe(c, dx / d, dz / d, 3.4);
    } else if (!ai.visible) {
      if (G.time - ai.lastSeen > 1.2 && (c.hp > 55 || Math.random() < 0.3)) setMove(ai, ex, ez, 4.4); else { stop(ai); c.crouch = Math.random() < 0.3; }
    } else if (d > pref * 1.6 && (c.hp > 50 && Math.random() < 0.6)) {
      setMove(ai, c.pos.x + dx / d * 9 + rand(-4, 4), c.pos.z + dz / d * 9 + rand(-4, 4), 4.6);
    } else if (d < pref * 0.4 && gun.def.id !== 'shotgun') strafe(c, dx / d, dz / d, 3.6, -0.7);
    else if (d > 35 && Math.random() < 0.45) { stop(ai); c.crouch = Math.random() < 0.7; }
    else strafe(c, dx / d, dz / d, 2.6 + sk.smart * 1.2);
    // the target is hiding: lob a grenade
    ai.nade -= 1;
    if (!ai.visible && c.grenades > 0 && d > 9 && d < 30 && G.time - ai.lastSeen > 1.5 && ai.nade <= 0 && Math.random() < 0.5) {
      ai.nade = rand(10, 18); c.grenades--;
      const hd = Math.hypot(ex - c.pos.x, ez - c.pos.z), pitch = 0.5 * Math.asin(clamp(hd * 12 / (15.5 * 15.5), 0, 1));
      forward(Math.atan2(-(ex - c.pos.x), -(ez - c.pos.z)) + rand(-0.08, 0.08), pitch + rand(-0.05, 0.1), nadeVel).multiplyScalar(15.5);
      throwGrenade(G, c, c.pos.x, c.pos.y + 1.7, c.pos.z, nadeVel, 3);
      c.cooldown = 0.8;
    }
  }
  if (c.hp < 55 && !ai.visible && G.time - c.lastHurt > 3 && !c.healT && (c.medkits || c.bandages) && startHeal(c)) stop(ai);

  // ---- aiming and firing
  if (!ai.visible) { ai.tx = ai.lastX; ai.ty = t.pos.y + 1.2; ai.tz = ai.lastZ; aimAt(c, ai.tx, ai.ty, ai.tz, dt); return; }
  ai.tvx = damp(ai.tvx, t.vel.x, 4, dt); ai.tvz = damp(ai.tvz, t.vel.z, 4, dt);
  const lead = gun ? d / gun.def.speed * sk.lead : 0;
  const off = aimAt(c, t.pos.x + ai.tvx * lead, t.pos.y + (t.crouch ? 0.8 : 1.15), t.pos.z + ai.tvz * lead, dt);
  if (!gun || c.healT > 0) return;
  ai.errT -= dt;
  if (ai.errT <= 0) {
    ai.errT = rand(0.12, 0.3);
    const speedT = Math.hypot(t.vel.x, t.vel.z), speedS = Math.hypot(c.vel.x, c.vel.z);
    let sigma = sk.err * (1 + 2.2 * Math.max(0, 1 - ai.track / 1.8)) * (1 + speedT * 0.17) * (1 + speedS * 0.1) * (c.crouch ? 0.8 : 1);
    if (G.time - c.lastHurt < 0.6) sigma *= 1.5;
    if (d < 10) sigma *= 1.3;
    if (gun.def.bolt) sigma *= d < 25 ? 2.6 : 1.5; // a long, heavy rifle is slow to bring onto a target, above all up close
    ai.errTX = rand(-1, 1) * sigma * DEG * 1.3; ai.errTY = rand(-1, 1) * sigma * DEG * 0.9;
  }
  ai.errX = damp(ai.errX, ai.errTX, 9, dt); ai.errY = damp(ai.errY, ai.errTY, 9, dt);
  ai.pause -= dt;
  if (ai.pause > 0 || off > 0.2 || c.cooldown > 0 || c.reloadT > 0) return;
  if (gun.def.bolt && ai.track < 0.8 + sk.react) return; // lines the shot up before the first round
  if (ai.burst <= 0) ai.burst = Math.round(rand(...sk.burst));
  forward(c.yaw + ai.errX, c.pitch + ai.errY, aim);
  if (shoot(G, c, c.pos.x, c.pos.y + eyeHeight(c), c.pos.z, aim, gun.def.pellets > 1 ? gun.def.ads : gun.def.ads * 0.8 + 0.2)) {
    if (!gun.def.auto) c.cooldown += rand(0.08, 0.35);
    if (gun.def.bolt) c.cooldown += rand(0.3, 0.9);
    if (--ai.burst <= 0) ai.pause = rand(...sk.pause) * (1 + d / 120);
  }
}
function strafe(c, fx, fz, speed, forwardAmt = 0) {
  const side = Math.random() < 0.5 ? 1 : -1;
  for (let k = 0; k < 2; k++) {
    const s = k ? -side : side, len = rand(2, 4.5);
    const x = c.pos.x + (-fz * s + fx * forwardAmt) * len, z = c.pos.z + (fx * s + fz * forwardAmt) * len;
    if (clearWalk(c.pos.x, c.pos.z, x, z)) { setMove(c.ai, x, z, speed); c.ai.path = [{ x, z }]; return; }
  }
  stop(c.ai);
}
function aimAt(c, x, y, z, dt) {
  const dx = x - c.pos.x, dy = y - c.pos.y - eyeHeight(c), dz = z - c.pos.z;
  const yaw = Math.atan2(-dx, -dz), pitch = Math.atan2(dy, Math.hypot(dx, dz));
  const step = c.ai.skill.turn * dt, a = angDiff(c.yaw, yaw), b = pitch - c.pitch;
  c.yaw += clamp(a, -step, step); c.pitch += clamp(b, -step, step);
  return Math.hypot(a, b);
}

function pickLoot(G, c) {
  const ai = c.ai;
  let best = null, bs = 0;
  const z = G.zone;
  loot.nearby(c.pos.x, c.pos.z, armed(c) ? 45 : 75, it => {
    if (it.upper && !(ai.climber && it.b !== undefined && !G.bots.list.some(o => o !== c && o.alive && o.ai.climb?.b === BUILDINGS[it.b]))) return;
    if (ai.ignore.has(it) || (it.claimed && it.claimed !== c && it.claimed.alive) || Math.abs(it.y - c.pos.y) > (it.upper ? 3.8 : 3)) return;
    const v = itemValue(c, it);
    if (!v || (z.phase > 0 && Math.hypot(it.x - z.next.x, it.z - z.next.z) > z.next.r + 20)) return;
    const s = v * (it.upper ? 1.5 : 1) / (Math.hypot(it.x - c.pos.x, it.z - c.pos.z) + 8);
    if (s > bs) { bs = s; best = it; }
  });
  return best;
}

function takeLoot(c, it) {
  if (it.type === 'weapon') { if (itemValue(c, it)) { loot.takeWeapon(c, it); const g = gunOf(c); c.ammo[g.def.ammo] = Math.max(c.ammo[g.def.ammo], g.def.mag * 2); loot.removeItem(it); } }
  else if (it.type === 'box') loot.lootBox(c, it, true);
  else if (loot.autoTake(c, it)) loot.removeItem(it);
}

function randomInCircle(x, z, r) {
  for (let k = 0; k < 20; k++) {
    const a = Math.random() * 6.28, d = Math.sqrt(Math.random()) * r, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d;
    if (heightAt(px, pz) > 1) { const f = nearestFree(px, pz, 4); if (f) return f; }
  }
  return { x, z };
}

/** Decide what to do when nobody is being fought. */
function roam(G, c, dt) {
  const ai = c.ai, z = G.zone;
  c.crouch = false;
  if (!c.healT && c.hp < 80 && (c.medkits || c.bandages) && G.time - c.lastHurt > 4 && (!z.outside(c.pos) || c.hp < 25)) startHeal(c);
  if (c.healT > 0) { stop(ai); c.crouch = true; return; }
  const g = gunOf(c);
  if (g && c.reloadT <= 0 && g.mag < g.def.mag * 0.5) { c.ammo[g.def.ammo] ||= g.def.mag; startReload(G, c); }
  if (!armed(c) && G.time - ai.landedAt > 35) giveGun(c, 'pistol');

  // get to safety in time
  const goal = z.next, dist = Math.hypot(c.pos.x - goal.x, c.pos.z - goal.z);
  const travel = Math.max(0, dist - goal.r * 0.7) / 4.2;
  const needed = z.outside(c.pos) || (dist > goal.r * 0.92 && (z.mode !== 'wait' || z.t < travel + 22 + ai.skill.smart * 20));
  if (ai.climb) {
    if (needed && ai.climb.phase !== 'down') descend(c);
    if (ai.climb) { ai.state = 'upstairs'; return; }
  }
  if (needed) {
    if (!ai.rotate || ai.rotatePhase !== z.phase || Math.hypot(ai.rotate.x - goal.x, ai.rotate.z - goal.z) > goal.r) { ai.rotate = randomInCircle(goal.x, goal.z, goal.r * 0.65); ai.rotatePhase = z.phase; }
    ai.state = 'rotate'; ai.lootItem = null;
    setMove(ai, ai.rotate.x, ai.rotate.z, 5.6);
    return;
  }
  // investigate gunfire
  const h = ai.heard;
  if (h && G.time - h.time < 9 && armed(c) && h.d < 40 + ai.skill.smart * 90 && c.hp > 40) {
    ai.state = 'hunt'; ai.lootItem = null;
    setMove(ai, h.x, h.z, 4.2);
    if (Math.hypot(h.x - c.pos.x, h.z - c.pos.z) < 6) ai.heard = null;
    return;
  }
  // loot
  ai.lootT -= dt;
  if (ai.lootItem && (!ai.lootItem.active || !itemValue(c, ai.lootItem))) ai.lootItem = null;
  if (!ai.lootItem && ai.lootT <= 0) { ai.lootT = 1.2; ai.lootItem = pickLoot(G, c); if (ai.lootItem) { ai.lootItem.claimed = c; ai.lootStart = G.time; ai.wander = null; } }
  const it = ai.lootItem;
  if (it) {
    ai.state = 'loot';
    if (Math.hypot(it.x - c.pos.x, it.z - c.pos.z) < 1.4 && Math.abs(it.y - c.pos.y) < 1.5) { takeLoot(c, it); ai.ignore.add(it); ai.lootItem = null; ai.lootT = 0.4; stop(ai); return; }
    if (G.time - ai.lootStart > 25) { ai.ignore.add(it); ai.lootItem = null; return; }
    if (it.upper) startClimb(c, it); else setMove(ai, it.x, it.z, 4.6);
    return;
  }
  // wander: nearby buildings first, otherwise somewhere inside the next circle
  ai.state = 'patrol';
  ai.wanderT -= dt;
  if (!ai.wander || ai.wanderT <= 0 || Math.hypot(ai.wander.x - c.pos.x, ai.wander.z - c.pos.z) < 2) {
    const near = BUILDINGS.filter(b => { const d = Math.hypot(b.x - c.pos.x, b.z - c.pos.z); return d > 8 && d < 60 && Math.hypot(b.x - goal.x, b.z - goal.z) < goal.r; });
    if (near.length && Math.random() < 0.55 && !z.phase) { const b = near[Math.random() * near.length | 0]; ai.wander = nearestFree(b.x, b.z, 4) || { x: b.x, z: b.z }; }
    else if (dist > goal.r * 0.8) ai.wander = randomInCircle(goal.x, goal.z, goal.r * 0.6);
    else {
      const r = clamp(goal.r * 0.5, 7, 45);
      ai.wander = randomInCircle(c.pos.x + rand(-r, r), c.pos.z + rand(-r, r), 4);
      if (Math.hypot(ai.wander.x - goal.x, ai.wander.z - goal.z) > goal.r) ai.wander = randomInCircle(goal.x, goal.z, goal.r * 0.8);
    }
    ai.wanderT = rand(10, 24);
  }
  setMove(ai, ai.wander.x, ai.wander.z, 3.2);
}

const want = { x: 0, z: 0 };
function move(G, c, dt) {
  const ai = c.ai;
  let speed = 0; want.x = want.z = 0;
  if (ai.climb && climbStep(G, c, dt, want)) {
    const sp = want.x || want.z ? ai.climb?.speed || 3.2 : 0;
    c.vel.x = damp(c.vel.x, want.x * sp, 12, dt); c.vel.z = damp(c.vel.z, want.z * sp, 12, dt);
    moveEntity(c, dt);
    return;
  }
  if (ai.escape > 0) { ai.escape -= dt; want.x = ai.ex; want.z = ai.ez; speed = 3.5; }
  else if (ai.move) {
    if (steer(c, want)) speed = ai.speed * (c.crouch ? 0.45 : 1) * (c.healT > 0 ? 0.35 : 1);
    else stop(ai);
  }
  c.vel.x = damp(c.vel.x, want.x * speed, 10, dt); c.vel.z = damp(c.vel.z, want.z * speed, 10, dt);
  moveEntity(c, dt);
  // stuck recovery
  ai.stuckT += dt;
  if (ai.stuckT >= 1.5) {
    const moved = Math.hypot(c.pos.x - ai.stuckX, c.pos.z - ai.stuckZ);
    ai.stuckT = 0; ai.stuckX = c.pos.x; ai.stuckZ = c.pos.z;
    if (ai.move && moved < 0.6) {
      ai.stuck++;
      const a = Math.random() * 6.28;
      ai.ex = Math.cos(a); ai.ez = Math.sin(a); ai.escape = 0.5; ai.path.length = 0; ai.coarse.length = 0;
      if (ai.stuck > 1 && c.grounded) c.vel.y = 5;
      if (ai.stuck > 3) { if (ai.lootItem) { ai.ignore.add(ai.lootItem); ai.lootItem = null; } ai.wander = null; ai.rotate = null; ai.heard = null; stop(ai); }
      // last resort, only when the player cannot be watching
      if (ai.stuck > 6 && toHumans(G, c.pos) > 40) {
        const f = nearestFree(c.pos.x + rand(-4, 4), c.pos.z + rand(-4, 4), 8);
        if (f) { c.pos.set(f.x, heightAt(f.x, f.z), f.z); ai.stuck = 0; }
      }
    } else if (moved > 2) ai.stuck = 0;
  }
}

function think(G, c, dt) {
  const ai = c.ai;
  ai.think -= dt;
  if (ai.think <= 0) { ai.think += 0.2; perceive(G, c, 0.2); }
  const t = ai.target;
  if (t && (!t.alive || G.time - ai.lastSeen > 8)) { ai.target = null; ai.visible = false; }
  const z = G.zone, desperate = z.outside(c.pos) && (z.phase >= 2 || c.hp < 40);
  const engage = ai.target && armed(c) || ai.target && ai.visible && Math.hypot(ai.target.pos.x - c.pos.x, ai.target.pos.z - c.pos.z) < 12;
  if (engage && !desperate) {
    ai.state = 'engage';
    fight(G, c, dt);
  } else {
    roam(G, c, dt);
    if (ai.target && ai.visible) fight(G, c, dt); // shoot back while running
    if (ai.target && ai.visible && desperate) { const g = z.next; setMove(ai, g.x, g.z, 5.6); }
    else if (ai.move && !ai.visible) {
      // look where we are going
      tmp.x = c.vel.x; tmp.z = c.vel.z;
      let yaw = Math.hypot(tmp.x, tmp.z) > 0.5 ? Math.atan2(-tmp.x, -tmp.z) : c.yaw;
      yaw += Math.sin(G.time * 0.8 + c.id * 2) * 0.7;
      c.yaw += clamp(angDiff(c.yaw, yaw), -4 * dt, 4 * dt); c.pitch = damp(c.pitch, 0, 5, dt);
    } else if (ai.heard && G.time - ai.heard.time < 4) c.yaw += clamp(angDiff(c.yaw, Math.atan2(-(ai.heard.x - c.pos.x), -(ai.heard.z - c.pos.z))), -5 * dt, 5 * dt);
    else c.yaw += dt * 0.5;
  }
  move(G, c, dt);
  loot.walkOver(c);
}

// ---------------------------------------------------------------- far simulation
function farThink(G, c, dt) {
  const ai = c.ai, z = G.zone;
  ai.farT += dt;
  if (ai.farT < 0.5) return;
  const step = ai.farT; ai.farT = 0;
  // abstract looting
  if (!primaries(c) && G.time - ai.landedAt > 14 + c.id % 9) giveGun(c, ['smg', 'ar', 'shotgun', 'ar', 'smg', 'dmr'][Math.random() * 6 | 0]);
  if (Math.random() < 0.012 * step) { const k = Math.random() < 0.5 ? 'helmet' : 'vest'; if (!c[k].lvl) c[k] = { lvl: 1, dur: ARMOR_DUR[k][1] }; }
  if (c.hp < 100 && !ai.foe && G.time - c.lastHurt > 8) c.hp = Math.min(100, c.hp + 2.5 * step);
  // abstract firefight
  if (ai.foe) {
    const f = ai.foe; ai.foeT -= step;
    if (!f.alive || ai.foeT <= 0 || Math.hypot(f.pos.x - c.pos.x, f.pos.z - c.pos.z) > 90 || !f.ai.far) ai.foe = null;
    else {
      const g = gunOf(c) || c.slots.find(Boolean);
      if (g && Math.random() < 0.22 * step * (ai.skillName === 'sharp' ? 1.5 : ai.skillName === 'weak' ? 0.6 : 1)) {
        applyDamage(G, f, c, g.def.damage * (g.def.pellets > 1 ? 3 : 1) * rand(0.8, 2.2), Math.random() < 0.15 ? 'head' : 'torso', c.pos, g.def.name);
        G.noise(c, 180);
      }
      c.yaw = Math.atan2(-(f.pos.x - c.pos.x), -(f.pos.z - c.pos.z));
      return;
    }
  } else if (armed(c) && Math.random() < 0.03 * G.pace() * step) {
    for (const o of G.bots.list) {
      if (o === c || !o.alive || o.air || !o.ai.far || Math.hypot(o.pos.x - c.pos.x, o.pos.z - c.pos.z) > 65) continue;
      ai.foe = o; ai.foeT = rand(8, 20); o.ai.foe ||= c; o.ai.foeT = ai.foeT;
      break;
    }
  }
  // drift toward safety along the coarse grid
  const goal = z.next;
  if (!ai.rotate || ai.rotatePhase !== z.phase || Math.hypot(c.pos.x - ai.rotate.x, c.pos.z - ai.rotate.z) < 5) {
    ai.rotate = randomInCircle(goal.x, goal.z, goal.r * 0.7); ai.rotatePhase = z.phase; ai.coarse.length = 0;
  }
  if (!ai.coarse.length && pathBudget > 0) { pathBudget--; ai.coarse = coarsePath(c.pos.x, c.pos.z, ai.rotate.x, ai.rotate.z); }
  let left = (z.outside(c.pos) ? 5 : 2.4) * step;
  while (left > 0 && ai.coarse.length) {
    const w = ai.coarse[0], dx = w.x - c.pos.x, dz = w.z - c.pos.z, d = Math.hypot(dx, dz);
    if (d <= left) { c.pos.x = w.x; c.pos.z = w.z; left -= d; ai.coarse.shift(); }
    else { c.pos.x += dx / d * left; c.pos.z += dz / d * left; c.yaw = Math.atan2(-dx, -dz); left = 0; }
  }
  c.pos.y = heightAt(c.pos.x, c.pos.z);
}

function drop(G, c) {
  const ai = c.ai, t = G.matchTime - ai.jumpT;
  if (t < 0) return;
  const k = Math.min(1, t / ai.airT), land = ai.land;
  const h = 1 - (1 - k) * (1 - k);
  c.pos.x = ai.jx + (land.x - ai.jx) * h; c.pos.z = ai.jz + (land.z - ai.jz) * h;
  const ground = heightAt(land.x, land.z), above = c.pos.y;
  c.pos.y = k < 0.55 ? ai.jy + (ground + 55 - ai.jy) * (k / 0.55) : ground + 55 * (1 - (k - 0.55) / 0.45);
  c.chute = k >= 0.55;
  c.yaw = Math.atan2(-(land.x - ai.jx), -(land.z - ai.jz));
  // a roof or anything else solid on the way down is where the jump ends, as it is for the player
  const floor = c.chute ? groundAt(c.pos.x, c.pos.z, c.radius, above + 0.6) : -Infinity;
  if (c.pos.y <= floor + 0.05 || k >= 1) {
    c.air = c.chute = false; c.pos.y = k >= 1 && floor === -Infinity ? ground : Math.max(floor, heightAt(c.pos.x, c.pos.z));
    c.vel.set(0, 0, 0); c.grounded = true;
    ai.state = 'loot'; ai.landedAt = G.time; ai.stuckX = c.pos.x; ai.stuckZ = c.pos.z;
    if (c.pos.y > heightAt(c.pos.x, c.pos.z) + 1.5) ai.roof = { a: roofExit(c), t: 0 };
  }
}
/** Heading that leads off a roof soonest: away from the middle of the building underneath. */
function roofExit(c) {
  let best = null, bd = 1e9;
  for (const b of BUILDINGS) { const d = Math.hypot(b.x - c.pos.x, b.z - c.pos.z); if (d < bd) { bd = d; best = b; } }
  return best && bd > 0.5 && bd < 20 ? Math.atan2(c.pos.z - best.z, c.pos.x - best.x) : Math.random() * 6.28;
}
/** Walks a bot that came down on a roof to the edge and lets it drop. False once it is down. */
function offRoof(G, c, dt) {
  const ai = c.ai, r = ai.roof;
  if (c.grounded && c.pos.y < heightAt(c.pos.x, c.pos.z) + 0.8) { ai.roof = null; ai.path.length = 0; ai.coarse.length = 0; ai.stuckT = 0; return false; }
  const x = c.pos.x, z = c.pos.z;
  c.yaw = Math.atan2(-Math.cos(r.a), -Math.sin(r.a)); c.pitch = 0;
  c.vel.x = damp(c.vel.x, Math.cos(r.a) * 2.6, 10, dt); c.vel.z = damp(c.vel.z, Math.sin(r.a) * 2.6, 10, dt);
  moveEntity(c, dt);
  r.t += dt;
  // against a chimney or a parapet: try another way, hopping
  if (r.t > 0.5 && Math.hypot(c.pos.x - x, c.pos.z - z) < dt * 0.8) { r.a += 1.6 + Math.random(); r.t = 0; if (c.grounded) c.vel.y = 4.6; }
  if (r.t > 8 && toHumans(G, c.pos) > 40) { const f = nearestFree(c.pos.x, c.pos.z, 10); if (f) c.pos.set(f.x, heightAt(f.x, f.z), f.z); r.t = 0; }
  return true;
}

/** flat distance to the closest living human */
function toHumans(G, p) {
  let d = Infinity;
  for (const h of G.chars) if (h.alive && (h.isPlayer || h.human)) d = Math.min(d, Math.hypot(p.x - h.pos.x, p.z - h.pos.z));
  // alone, the distance is to the player even once it is down
  return G.net ? d : Math.hypot(p.x - G.player.pos.x, p.z - G.player.pos.z);
}

export function updateBots(G, dt) {
  pathBudget = 3;
  const list = G.bots.list;
  for (let i = 0; i < list.length; i++) {
    const c = list[i], ai = c.ai;
    if (!c.alive || c.remote) continue;
    if (c.air) { drop(G, c); continue; }
    const d = toHumans(G, c.pos);
    if (!ai.far && d > FAR && !(ai.target?.isPlayer || ai.target?.human)) { ai.far = true; ai.target = null; ai.visible = false; ai.climb = null; stop(ai); c.healT = c.reloadT = 0; c.crouch = false; }
    else if (ai.far && d < NEAR) {
      ai.far = false; ai.foe = null; stop(ai); ai.rotate = null;
      const f = nearestFree(c.pos.x, c.pos.z, 10);
      if (f) c.pos.set(f.x, heightAt(f.x, f.z), f.z);
      c.grounded = true; c.vel.set(0, 0, 0);
    }
    if (ai.far) farThink(G, c, dt);
    else if (ai.roof && offRoof(G, c, dt)) tickGun(G, c, dt);
    else { tickGun(G, c, dt); tickHeal(c, dt); think(G, c, dt); }
  }
}

let visualTick = 0;
const view = new THREE.Frustum(), viewM = new THREE.Matrix4(), ball = new THREE.Sphere(new THREE.Vector3(), 2.2);

export function updateBotVisuals(G, dt, camPos) {
  visualTick++; // counts drawn frames, so posing keeps going even when the simulation is not stepped
  const cam = G.camera;
  cam.updateMatrixWorld();
  view.setFromProjectionMatrix(viewM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  const zoom = Math.tan(cam.fov * DEG / 2) / Math.tan(37.5 * DEG); // a scope brings far bots close
  for (const c of G.bots.list) {
    const m = c.model, o = m.object3D, ai = c.ai;
    const dx = c.pos.x - camPos.x, dz = c.pos.z - camPos.z, d = Math.hypot(dx, dz);
    c.chuteMesh.visible = c.alive && c.chute && d < 600;
    if (c.chuteMesh.visible) c.chuteMesh.position.set(c.pos.x, c.pos.y + 4.2, c.pos.z);
    const dead = !c.alive;
    o.visible = d * Math.min(1, zoom) < 320 && (dead ? G.time - c.diedAt < 25 : !c.air || (G.matchTime > ai.jumpT));
    if (!o.visible) continue;
    const speed = Math.hypot(c.vel.x, c.vel.z);
    // footsteps
    if (!dead && speed > 2.5 && d < 30 && c.grounded && (c.stepT = (c.stepT || 0) - dt) <= 0) { c.stepT = 2 / speed; playSound(G.surface(c.pos), c.pos); }
    if (m.skeletal) {
      // pose less often with distance, and rarely when out of view
      ball.center.set(c.pos.x, c.pos.y + 0.9, c.pos.z);
      const near = d * zoom, every = !view.intersectsSphere(ball) ? 8 : near < 30 ? 1 : near < 70 ? 2 : near < 150 ? 4 : 8;
      m.setGear(gunOf(c)?.def.id);
      // one that has just come into view or been scoped onto is posed at once
      if (m.state.last < 0 || every < c.lod || (visualTick + c.id) % every === 0) m.pose(G, c); else m.follow(c);
      c.lod = every;
      m.setShadow(d < 45);
      continue;
    }
    o.position.copy(c.pos); o.rotation.y = c.yaw;
    let clip = 'idle';
    if (dead) clip = 'death';
    else if (c.air) clip = 'idle';
    else if (c.healT > 0) clip = 'crouch';
    else if (c.crouch) clip = 'crouch';
    else if (speed > 4.4) clip = 'run';
    else if (speed > 0.6) clip = 'walk';
    else if (ai.target) clip = 'aim';
    m.setGear?.(gunOf(c)?.def.id, c.helmet.lvl);
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
    m.setMotion?.(c.vel.x * fx + c.vel.z * fz, -c.vel.x * fz + c.vel.z * fx, c.pitch, !!ai.target || G.time - c.lastShot < 2);
    m.play(clip, { fade: 0.15 });
    if (!dead && G.time - c.lastShot < 0.05) m.play('fire', { fade: 0.05 });
    if (!dead && G.time - c.lastHurt < 0.05) m.play('hit', { fade: 0.05 });
    if (d < 90 || (G.frame + c.id) % 3 === 0 || !c.alive && d < 90) m.update(d < 90 ? dt : dt * 3);
    const shadow = d < 45;
    if (c.shadowOn !== shadow) { c.shadowOn = shadow; o.traverse(q => { if (q.isMesh) q.castShadow = shadow; }); }
  }
}


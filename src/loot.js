// Ground loot, death boxes and picking things up.
import * as THREE from 'three';
import { LOOT_SPOTS } from './world.js';
import { heightAt } from './terrain.js';
import { lineOfSight, groundAt, query, overlap } from './physics.js';
import { deathFootprint } from './soldier.js';
import { getWeaponModel, playSound, getProp, hasModel } from './assets.js';
import { surface } from './surface.js';
import { WEAPONS, AMMO_CAP, AMMO_NAME, ARMOR_DUR, makeGun } from './combat.js';

const BUCKET = 10;
export const items = [];
const buckets = new Map();
const key = (x, z) => (Math.floor(x / BUCKET) + 100) * 1000 + Math.floor(z / BUCKET) + 100;
let root = null, shared = null;

// a death box: a small military crate, long side on x
const CRATE = { l: 0.6, h: 0.35, d: 0.4 };
let crateProto = null, strap = null;
/** The crate's own wood grain and ironwork under a coat of olive paint. */
function painted(material) {
  const map = material.map, img = map?.image;
  if (!img) return material;
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  g.globalCompositeOperation = 'saturation'; g.fillStyle = '#808080'; g.fillRect(0, 0, c.width, c.height); // to grey
  g.globalCompositeOperation = 'screen'; g.fillStyle = '#404040'; g.fillRect(0, 0, c.width, c.height);      // lifted
  g.globalCompositeOperation = 'multiply'; g.fillStyle = '#aab574'; g.fillRect(0, 0, c.width, c.height);    // olive
  const paint = map.clone(); paint.source = new THREE.Source(c); paint.needsUpdate = true;
  const out = material.clone(); out.map = paint;
  return out;
}
function crate() {
  if (crateProto) return crateProto.clone();
  const g = new THREE.Group();
  if (hasModel('longcrate')) {
    const parts = getProp('longcrate').parts, bounds = new THREE.Box3();
    for (const p of parts) { p.geometry.computeBoundingBox(); bounds.union(p.geometry.boundingBox); }
    const size = bounds.getSize(new THREE.Vector3()), mid = bounds.getCenter(new THREE.Vector3()), turned = size.z > size.x;
    const body = new THREE.Group();
    for (const p of parts) {
      const m = new THREE.Mesh(p.geometry, painted(p.material));
      m.position.set(-mid.x, -bounds.min.y, -mid.z);
      m.castShadow = m.receiveShadow = true; body.add(m);
    }
    const pivot = new THREE.Group(); pivot.add(body);
    pivot.rotation.y = turned ? Math.PI / 2 : 0;
    const fit = new THREE.Group(); fit.add(pivot);
    fit.scale.set(CRATE.l / (turned ? size.z : size.x), CRATE.h / size.y, CRATE.d / (turned ? size.x : size.z));
    g.add(fit);
  } else {
    const olive = surface(new THREE.MeshStandardMaterial({ color: 0x6b7046, roughness: 0.85, metalness: 0 }), 'paint', { space: 'object' });
    const m = new THREE.Mesh(new THREE.BoxGeometry(CRATE.l, CRATE.h, CRATE.d), olive);
    m.position.y = CRATE.h / 2; m.castShadow = m.receiveShadow = true; g.add(m);
  }
  // a pale band over the lid marks it out as something to open
  strap ||= { geo: new THREE.BoxGeometry(0.07, 0.012, CRATE.d + 0.012), mat: new THREE.MeshLambertMaterial({ color: 0xd8c47a, emissive: 0x3a3218 }) };
  const band = new THREE.Mesh(strap.geo, strap.mat); band.position.y = CRATE.h + 0.004; g.add(band);
  crateProto = g;
  return g.clone();
}

function visualFor(it) {
  shared ||= {
    box: new THREE.BoxGeometry(1, 1, 1), dome: new THREE.SphereGeometry(0.2, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2),
    ring: new THREE.RingGeometry(0.34, 0.4, 20).rotateX(-Math.PI / 2),
    ringMat: new THREE.MeshBasicMaterial({ color: 0xe9ddb4, transparent: true, opacity: 0.45, depthWrite: false }),
    mats: {},
  };
  const mat = c => shared.mats[c] ||= new THREE.MeshLambertMaterial({ color: c });
  const g = new THREE.Group();
  const box = (c, w, h, d, x = 0, y = h / 2, z = 0) => { const m = new THREE.Mesh(shared.box, mat(c)); m.scale.set(w, h, d); m.position.set(x, y, z); g.add(m); };
  if (it.type === 'weapon') {
    const w = getWeaponModel(it.id).object3D;
    w.rotation.z = Math.PI / 2; w.position.y = 0.07; w.scale.setScalar(1.25); g.add(w);
  } else if (it.type === 'ammo') { box({ light: 0xa8914c, medium: 0x6e7f46, heavy: 0x51627a, shell: 0x9a5544 }[it.id], 0.26, 0.16, 0.18); box(0x2e2c28, 0.27, 0.03, 0.19, 0, 0.11); }
  else if (it.type === 'bandage') { box(0xd8d3c2, 0.26, 0.12, 0.2); box(0xa9463c, 0.08, 0.01, 0.2, 0, 0.125); }
  else if (it.type === 'medkit') { box(0x9d4239, 0.42, 0.18, 0.3); box(0xe6e0d0, 0.2, 0.01, 0.06, 0, 0.19); box(0xe6e0d0, 0.06, 0.012, 0.2, 0, 0.19); }
  else if (it.type === 'helmet') { const m = new THREE.Mesh(shared.dome, mat(it.lvl > 1 ? 0x3c4536 : 0x7a745c)); g.add(m); }
  else if (it.type === 'vest') { box(it.lvl > 1 ? 0x3c4536 : 0x7a745c, 0.42, 0.14, 0.5); box(0x2e2c28, 0.12, 0.02, 0.5, 0, 0.15); }
  else if (it.type === 'grenade') { box(0x45532f, 0.14, 0.18, 0.14); box(0x2e2c28, 0.06, 0.06, 0.06, 0, 0.21); }
  else if (it.type === 'sight') { box(0x25262a, 0.1, 0.09, 0.2); }
  else g.add(crate());
  const r = new THREE.Mesh(shared.ring, shared.ringMat); r.position.y = 0.02; if (it.type === 'box') r.scale.setScalar(1.15); g.add(r);
  return g;
}

/** multiplayer: the host is told of every change; a guest asks instead of taking, and never drops things itself */
export const hooks = { added: null, removed: null, changed: null, request: null, mirror: false };
let nextId = 1;
export function addItem(data) {
  const it = { n: 1, active: true, claimed: null, upper: false, nid: nextId++, ...data };
  it.mesh = visualFor(it);
  it.mesh.position.set(it.x, it.y, it.z);
  it.mesh.rotation.y = Math.random() * 6.28;
  root.add(it.mesh);
  items.push(it);
  const k = key(it.x, it.z);
  if (!buckets.has(k)) buckets.set(k, []);
  buckets.get(k).push(it);
  if (hooks.added) queueMicrotask(() => it.active && hooks.added?.(it)); // once it has been laid down as it will lie
  return it;
}
/** an item as the host described it */
export function addRemote(data) {
  const { q, ...rest } = data, it = addItem(rest);
  if (q) it.mesh.quaternion.fromArray(q);
  return it;
}
export function loadItems(group, list) {
  clear(group);
  for (const d of list) addRemote(d);
}
function clear(group) {
  if (root) { for (const it of items.slice()) removeItem(it); } else { root = new THREE.Group(); group.add(root); }
}
/** give a character what one item holds, as picking it up would (the item is a copy, not one on the ground) */
export function apply(c, item, slot) {
  const it = { n: 1, ...item, contents: item.contents?.map(i => ({ ...i })), active: false };
  const was = hooks.mirror;
  hooks.mirror = true;
  if (it.type === 'weapon') takeWeapon(c, it, slot);
  else if (it.type === 'box') lootBox(c, it, true, slot);
  else autoTake(c, it);
  hooks.mirror = was;
}
export function removeItem(it) {
  if (!it.active) return;
  it.active = false;
  root.remove(it.mesh);
  const b = buckets.get(key(it.x, it.z));
  b.splice(b.indexOf(it), 1);
  items.splice(items.indexOf(it), 1);
  hooks.removed?.(it);
}
export function nearby(x, z, r, fn) {
  for (let i = Math.floor((x - r) / BUCKET); i <= Math.floor((x + r) / BUCKET); i++)
    for (let j = Math.floor((z - r) / BUCKET); j <= Math.floor((z + r) / BUCKET); j++) {
      const b = buckets.get((i + 100) * 1000 + j + 100);
      if (b) for (let k = b.length - 1; k >= 0; k--) { const it = b[k]; if (Math.hypot(it.x - x, it.z - z) <= r) fn(it); }
    }
}

const pick = list => {
  let total = 0;
  for (const [, w] of list) total += w;
  let r = Math.random() * total;
  for (const [v, w] of list) if ((r -= w) <= 0) return v;
  return list[0][0];
};
const WEIGHTS = [
  [['pistol', 36], ['smg', 30], ['ar', 17], ['shotgun', 22], ['dmr', 3], ['sniper', 1]],
  [['pistol', 14], ['smg', 26], ['ar', 34], ['shotgun', 16], ['dmr', 12], ['sniper', 4]],
  [['pistol', 4], ['smg', 18], ['ar', 40], ['shotgun', 10], ['dmr', 28], ['sniper', 9]],
];
const BOXES = { light: 30, medium: 30, heavy: 10, shell: 10 };

export function spawnLoot(group) {
  clear(group);
  for (const s of LOOT_SPOTS) {
    const tier = Math.max(0, Math.min(2, s.tier - 1));
    const at = (dx, dz, o) => addItem({ ...o, x: s.x + dx, y: s.y, z: s.z + dz, upper: s.upper, b: s.b });
    const r = Math.random();
    if (r < 0.52) {
      const id = pick(WEIGHTS[tier]), ammo = WEAPONS[id].ammo;
      at(0, 0, { type: 'weapon', id, mag: WEAPONS[id].mag });
      at(0.55, 0.15, { type: 'ammo', id: ammo, n: BOXES[ammo] * 2 });
    } else {
      const kind = pick([['ammo', 24], ['helmet', 14], ['vest', 14], ['bandage', 20], ['medkit', 7], ['grenade', 12], ['sight', 6]]);
      if (kind === 'ammo') { const id = pick([['light', 4], ['medium', 4], ['heavy', 1.2], ['shell', 2]]); at(0, 0, { type: 'ammo', id, n: BOXES[id] }); }
      else if (kind === 'helmet' || kind === 'vest') { const lvl = Math.random() < 0.18 + tier * 0.2 ? 2 : 1; at(0, 0, { type: kind, lvl, dur: ARMOR_DUR[kind][lvl] }); }
      else at(0, 0, { type: kind, n: kind === 'bandage' ? 3 : 1 });
    }
  }
}

export function label(it) {
  if (it.type === 'weapon') return WEAPONS[it.id].name;
  if (it.type === 'ammo') return `${AMMO_NAME[it.id]} ${it.n}발`;
  return { bandage: '붕대', medkit: '구급상자', grenade: '수류탄', sight: '2배율 조준경', helmet: `방탄모 ${it.lvl}단계`, vest: `방탄조끼 ${it.lvl}단계`, box: '전리품 상자' }[it.type];
}

const better = (cur, it) => it.lvl > cur.lvl || (it.lvl === cur.lvl && it.dur > cur.dur + 10);
/** Take ammo / heals / armour into a character. Returns true if the item was used up. */
export function autoTake(c, it) {
  if (it.type === 'ammo') {
    // the player's reserve has no limit; bots keep theirs
    const n = c.isPlayer || c.human ? it.n : Math.min(it.n, AMMO_CAP[it.id] - c.ammo[it.id]);
    if (n <= 0) return false;
    c.ammo[it.id] += n; it.n -= n;
    if (it.n > 0 && it.active) hooks.changed?.(it);
    if (c.isPlayer) (c.got ||= {})[it.id] = (c.got[it.id] || 0) + n; // announced by the player controller
    return it.n <= 0;
  }
  if (it.type === 'bandage' || it.type === 'medkit' || it.type === 'grenade') {
    const field = it.type === 'bandage' ? 'bandages' : it.type === 'medkit' ? 'medkits' : 'grenades';
    const n = Math.min(it.n, { bandage: 10, medkit: 3, grenade: 4 }[it.type] - c[field]);
    if (n <= 0) return false;
    c[field] += n; it.n -= n;
    if (it.n > 0 && it.active) hooks.changed?.(it);
    return it.n <= 0;
  }
  if (it.type === 'helmet' || it.type === 'vest') {
    if (!better(c[it.type], it)) return false;
    c[it.type] = { lvl: it.lvl, dur: it.dur }; return true;
  }
  if (it.type === 'sight') {
    if (c.sight2x || !c.slots.some(g => g && (g.def.id === 'smg' || g.def.id === 'ar'))) return false;
    c.sight2x = true; return true;
  }
  return false;
}
/** Put a weapon item into the right slot, dropping whatever was there. */
export function takeWeapon(c, it, into) {
  let slot = 2;
  if (it.id !== 'pistol') slot = into === 0 || into === 1 ? into : !c.slots[0] ? 0 : !c.slots[1] ? 1 : c.cur < 2 ? c.cur : 0;
  const old = c.slots[slot];
  c.slots[slot] = makeGun(it.id, it.mag);
  c.cur = slot; c.reloadT = 0; c.cooldown = 0.35;
  if (old && !hooks.mirror) addItem({ type: 'weapon', id: old.def.id, mag: old.mag, x: c.pos.x + Math.random() - 0.5, y: c.pos.y, z: c.pos.z + Math.random() - 0.5 });
  return slot;
}

export function walkOver(c) {
  nearby(c.pos.x, c.pos.z, 1.3, it => {
    if (it.type === 'weapon' || it.type === 'box' || Math.abs(it.y - c.pos.y) > 1.2) return;
    const before = it.n;
    if (hooks.request && c.isPlayer) {
      // a guest only asks, and only for what it could use
      const probe = { ...c, ammo: { ...c.ammo }, got: null };
      const copy = { ...it, active: false };
      if (autoTake(probe, copy) || copy.n !== it.n) hooks.request(it);
      return;
    }
    const used = autoTake(c, it);
    if ((used || it.n !== before) && c.isPlayer) playSound('pickup');
    if (used) removeItem(it);
  });
}

/** Everything a fallen combatant carried, as one box. */
export function dropBox(c) {
  const contents = [];
  for (const g of c.slots) if (g) contents.push({ type: 'weapon', id: g.def.id, mag: g.mag });
  for (const id in c.ammo) if (c.ammo[id] > 0) contents.push({ type: 'ammo', id, n: c.ammo[id] });
  for (const k of ['helmet', 'vest']) if (c[k].lvl) contents.push({ type: k, lvl: c[k].lvl, dur: c[k].dur });
  if (c.bandages) contents.push({ type: 'bandage', n: c.bandages });
  if (c.medkits) contents.push({ type: 'medkit', n: c.medkits });
  if (c.grenades) contents.push({ type: 'grenade', n: c.grenades });
  if (c.sight2x) contents.push({ type: 'sight', n: 1 });
  const spot = c.isPlayer || c.air ? null : besideBody(c);
  const y = c.air ? heightAt(c.pos.x, c.pos.z) : c.pos.y;
  const it = addItem({ type: 'box', contents, x: c.pos.x, y, z: c.pos.z, owner: c.name, ...spot });
  // long side along the body, lying flat on whatever slope is there
  const yaw = spot ? spot.yaw : c.yaw;
  it.mesh.rotation.set(0, yaw, 0);
  if (Math.abs(it.y - heightAt(it.x, it.z)) < 0.05) {
    const e = 0.4, n = new THREE.Vector3(heightAt(it.x - e, it.z) - heightAt(it.x + e, it.z), 2 * e, heightAt(it.x, it.z - e) - heightAt(it.x, it.z + e)).normalize();
    it.mesh.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n));
  }
}

/** Clear floor next to where the body will lie: either flank first, then beyond the head or feet. */
function besideBody(c) {
  // bodies without a skeleton: assume the length of one lying either way from where they stood
  const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
  const pts = deathFootprint(c) || [-1.1, -0.5, 0, 0.5, 1.1].map(k => [c.pos.x + fx * k, c.pos.z + fz * k]);
  let mx = 0, mz = 0;
  for (const [x, z] of pts) { mx += x / pts.length; mz += z / pts.length; }
  // the long axis of the footprint
  let xx = 0, zz = 0, xz = 0;
  for (const [x, z] of pts) { xx += (x - mx) ** 2; zz += (z - mz) ** 2; xz += (x - mx) * (z - mz); }
  const a = Math.atan2(2 * xz, xx - zz) / 2, ux = Math.cos(a), uz = Math.sin(a);
  const reach = (dx, dz) => Math.max(...pts.map(([x, z]) => (x - mx) * dx + (z - mz) * dz));
  const flesh = 0.14, y0 = c.pos.y, yaw = Math.atan2(-uz, ux);
  const ex = Math.cos(yaw), ez = -Math.sin(yaw); // the crate's long side
  // open floor between the crate's outline and the nearest part of the body
  const clearOf = (x, z) => Math.min(...pts.map(([px, pz]) => {
    const rx = px - x, rz = pz - z;
    return Math.hypot(Math.max(0, Math.abs(rx * ex + rz * ez) - CRATE.l / 2), Math.max(0, Math.abs(rz * ex - rx * ez) - CRATE.d / 2));
  })) - flesh;
  const fit = (x, z, gap) => {
    const y = groundAt(x, z, 0.2, y0 + 0.6);
    // the middle of the body may be past a wall the death carries it into, so sight is taken from where they stood
    if (Math.abs(y - y0) > 0.8 || clearOf(x, z) < gap || blocked(x, y, z)) return null;
    return lineOfSight(c.pos.x, y0 + 0.5, c.pos.z, x, y + 0.5, z) || lineOfSight(c.pos.x, y0 + 1.4, c.pos.z, x, y + 0.5, z) ? { x, y, z, yaw } : null;
  };
  for (const gap of [0.36, 0.12]) {
    for (const [dx, dz, half] of [[-uz, ux, CRATE.d / 2], [uz, -ux, CRATE.d / 2], [ux, uz, CRATE.l / 2], [-ux, -uz, CRATE.l / 2]]) {
      const off = reach(dx, dz) + flesh + gap + 0.01 + half;
      const spot = fit(mx + dx * off, mz + dz * off, gap);
      if (spot) return spot;
    }
    // cramped (a stairway, a corner): the nearest free place anywhere around
    for (let r = 0.6; r <= 2.6; r += 0.2) {
      for (let k = 0; k < 16; k++) {
        const spot = fit(c.pos.x + Math.cos(k * Math.PI / 8) * r, c.pos.z + Math.sin(k * Math.PI / 8) * r, gap);
        if (spot) return spot;
      }
    }
  }
  return null;
}
function blocked(x, y, z) {
  for (const o of query(x, z, 0.4)) {
    if (!o.walkOnly && o.y0 < y + 0.35 && (o.top ? o.top(x, z) : o.y1) > y + 0.2 && overlap(o, x, z, 0.3)) return true;
  }
  return false;
}
/** Take from a box: all passive supplies, plus one weapon if asked. */
export function lootBox(c, box, withWeapon = true, into) {
  let slot;
  const rank = id => ({ sniper: 6, dmr: 5, ar: 4, smg: 3, shotgun: 2, pistol: 1 })[id];
  if (withWeapon) {
    const guns = box.contents.filter(i => i.type === 'weapon' && !c.slots.some(g => g && g.def.id === i.id)).sort((a, b) => rank(b.id) - rank(a.id));
    if (guns[0]) {
      const before = items.length;
      slot = takeWeapon(c, guns[0], into);
      box.contents.splice(box.contents.indexOf(guns[0]), 1);
      // a swapped-out weapon goes back into the box rather than onto the ground
      if (items.length > before && !hooks.mirror) { const d = items[items.length - 1]; box.contents.push({ type: 'weapon', id: d.id, mag: d.mag }); removeItem(d); }
    }
  }
  for (let i = box.contents.length - 1; i >= 0; i--) if (box.contents[i].type !== 'weapon' && autoTake(c, box.contents[i])) box.contents.splice(i, 1);
  if (!box.contents.length) removeItem(box); else if (box.active) hooks.changed?.(box);
  return slot;
}

export function updateItemVisibility(x, z) {
  for (const it of items) it.mesh.visible = Math.abs(it.x - x) < 70 && Math.abs(it.z - z) < 70;
}

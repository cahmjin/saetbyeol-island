// Multiplayer rules on top of net.js. The host's browser runs the world (bots, loot, zone, damage, deaths); every
// player runs their own movement. Messages:
//   client -> host  hello{v,nick,world} fire{s,w,o,d} claim{s,k,v,p,dist} take{n,cur} inv{k,slots,cur,ammo,b,m,g,s2}
//                   heal{item} nade{o,v,f} bye
//   host -> client  welcome lobby{players,fill,live} full{why} start{seed,you,roster,loot,skip} loot+{items} loot-{n}
//                   loot~{n,left,contents} took{k,item,slot,h,v} hurt{a,from,hp,h,v} fire{c,w,o,d} nade{c,o,v,f}
//                   death{c,by,w,part,from,alive,crouch,rank} end{list}
//   fast, both ways: [1, time, record] up at 20 Hz; [2, time, matchTime, alive, zone, n x (slot, age, record)] down at 15 Hz
import * as THREE from 'three';
import { openRoom, writeRec, readRec, createClock, createTrack, F, GUNS, REC, VERSION } from './net.js';
import { WEAPONS, makeGun, gunOf, applyDamage, hitDamage, remoteShot, throwGrenade } from './combat.js';
import { tickHeal } from './character.js';
import { lineOfSight, COLLIDERS_HASH } from './physics.js';
import { playSound } from './assets.js';
import * as loot from './loot.js';

export const MAX_HUMANS = 6;
const STATE_HZ = 20, SNAP_HZ = 15, ZONE_MODES = ['wait', 'shrink', 'done'];
const ZONE_BYTES = 2 + 7 * 4;
// guest messages that can overtake the much larger `start`
const EARLY = new Set(['loot+', 'loot-', 'loot~', 'took', 'hurt', 'fire', 'nade', 'death', 'end']);
const unit = d => vec(d) && Math.abs(Math.hypot(...d) - 1) < 0.01;
const inWorld = r => Object.values(r).every(Number.isFinite) && Math.abs(r.x) < 600 && Math.abs(r.z) < 600 && r.y > -50 && r.y < 400;
/** Is this timestamp believable? A lasting jump (a machine that slept) is taken up after a second of agreement. */
function timely(s, t) {
  if (!Number.isFinite(t) || t < 0 || t > 1e11) return false;
  const ahead = s.clock.known ? t - s.clock.now() : 0;
  if (ahead < 1500 && ahead > -5000) { s.odd = null; return true; }
  const drift = t - performance.now();
  if (s.odd && Math.abs(drift - s.odd.drift) < 1000) s.odd.n++; else s.odd = { drift, n: 1 };
  if (s.odd.n < 20) return false;
  s.odd = null; s.clock.reset(); s.clear?.();
  return true;
}
export const cleanNick = (s, fallback) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12) || fallback;
const num = (v, d = 0) => Number.isFinite(v) ? v : d;
const vec = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const round = (v, k = 100) => Math.round(v * k) / k;

/**
 * app: { G, newMatch(opts), finishNet(result), toTitle(message), lobbyChanged(), showLobby() }
 */
export function createNet(app) {
  const G = app.G;
  let room = null, role = null, hostId = null, timer = null, joinTimer = null;
  let peers = new Map(); // host: peer id -> player record
  const lobby = { code: '', nick: '', players: [], fill: true, live: false, joined: false };
  let inMatch = false, mySlot = 0, endT = 0, shotSeq = 0, sendT = 0, snapT = 0, invT = 0, invSent = '', grants = 0, pingT = 0, lastHeard = 0;
  let snapMatch = 0, snapAt = 0, epoch = 0, early = [], histAt = 0;
  let host = { clock: createClock() }; // what a guest knows of the host's time
  const rejects = {};
  const counters = { claims: 0, accepted: 0 };
  const bySlot = [];
  const reject = why => { rejects[why] = (rejects[why] || 0) + 1; };

  const net = {
    get role() { return role; }, get host() { return role === 'host'; }, get client() { return role === 'client'; },
    get inMatch() { return inMatch; }, get slot() { return mySlot; }, get room() { return room; },
    lobby, rejects, counters, peers: () => peers, charAt: s => bySlot[s],

    // ------------------------------------------------------------ room
    async create(nick, opts = {}) {
      const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      const code = opts.code || Array.from({ length: 5 }, () => letters[Math.random() * letters.length | 0]).join('');
      role = 'host'; Object.assign(lobby, { code, nick: cleanNick(nick, '플레이어1'), fill: true, live: false, joined: true });
      if (!await open(code, opts)) return;
      publish();
      return code;
    },
    async join(code, nick, opts = {}) {
      role = 'client'; hostId = null; early = []; snapAt = 0;
      host = { clock: createClock() };
      Object.assign(lobby, { code: String(code).toUpperCase(), nick: cleanNick(nick, ''), players: [], live: false, joined: false });
      if (!await open(lobby.code, opts)) return;
      joinTimer = setTimeout(() => { if (!lobby.joined) net.leave('방을 찾을 수 없습니다. 코드를 확인해 주세요. (상대와 연결할 수 없는 네트워크일 수도 있습니다)'); }, opts.timeout || 8000);
    },
    leave(message = '') {
      if (!role) return;
      try { if (role === 'client') room?.send({ t: 'bye' }, hostId); } catch {}
      clearTimeout(joinTimer); clearInterval(timer); timer = null; epoch++; early = [];
      room?.leave(); room = null; role = null; hostId = null; inMatch = false; peers = new Map(); lobby.joined = false; lobby.players = [];
      loot.hooks.added = loot.hooks.removed = loot.hooks.changed = null; loot.hooks.request = null; loot.hooks.mirror = false;
      G.net = null;
      app.toTitle(message);
    },
    setFill(on) { lobby.fill = !!on; publish(); },

    // ------------------------------------------------------------ match
    start({ skipDrop = false } = {}) {
      if (role !== 'host' || inMatch) return false;
      const humans = [...peers.values()].filter(p => p.ready).slice(0, MAX_HUMANS - 1);
      if (!lobby.fill && !humans.length) return false;
      const seed = Math.random() * 2 ** 31 | 0;
      const roster = [{ slot: 0, name: lobby.nick, human: true }];
      humans.forEach((p, i) => roster.push({ slot: i + 1, name: p.nick, human: true }));
      for (let s = roster.length; s < 24 && lobby.fill; s++) roster.push({ slot: s, bot: true });
      mySlot = 0; inMatch = true; lobby.live = true; endT = 0;
      loot.hooks.added = loot.hooks.removed = loot.hooks.changed = null;
      app.newMatch({ skipDrop, net: { seed, roster, slot: 0, client: false } });
      assign();
      humans.forEach((p, i) => {
        const c = bySlot[i + 1];
        Object.assign(p, { slot: i + 1, c, track: createTrack(), clock: createClock(), odd: null, guns: new Set(), rounds: {}, fired: {}, shots: new Map(), buckets: {}, diedAt: -1e9, grants: 0, last: performance.now() });
        c.peer = p.id;
      });
      const list = loot.items.map(wire);
      for (const p of humans) room.send({ t: 'start', seed, you: p.slot, roster, loot: list, skip: skipDrop }, p.id);
      for (const p of peers.values()) p.playing = humans.includes(p);
      loot.hooks.added = it => toPlayers({ t: 'loot+', items: [wire(it)] });
      loot.hooks.removed = it => toPlayers({ t: 'loot-', n: it.nid });
      loot.hooks.changed = it => toPlayers({ t: 'loot~', n: it.nid, left: it.n, contents: it.contents });
      publish();
      return true;
    },
    /** host: the match is decided when one is left, or nobody human is */
    check(dt) {
      if (role !== 'host' || !inMatch) return;
      // where everyone has just been, for judging hits that arrive a moment late
      const now = performance.now();
      if (now - histAt >= 50) {
        histAt = now;
        for (const c of G.chars) if (c.alive && c.inGame) {
          (c.hist ||= []).push({ t: now, x: c.pos.x, y: c.pos.y, z: c.pos.z });
          while (now - c.hist[0].t > 350) c.hist.shift();
        }
      }
      const humans = G.chars.some(c => c.alive && (c.isPlayer || c.human));
      if (G.alive > 1 && humans) { endT = 0; return; }
      endT += dt;
      if (endT < 2.5) return;
      const survivors = G.chars.filter(c => c.alive).sort((a, b) => b.kills - a.kills || b.hp - a.hp);
      survivors.forEach((c, i) => { c.rank = i + 1; });
      const list = G.chars.filter(c => c.inGame).sort((a, b) => a.rank - b.rank)
        .map(c => ({ slot: c.id, n: c.name, rank: c.rank, k: c.kills, d: Math.round(c.damage), time: Math.round(c.alive ? G.matchTime : c.survived), h: !!(c.isPlayer || c.human) }));
      toPlayers({ t: 'end', list });
      over(list);
    },
    toLobby() { app.showLobby(); },

    // ------------------------------------------------------------ hooks from the game
    ghost: owner => role === 'client' ? owner !== G.player : !!owner.human,
    nextShot: () => ++shotSeq,
    /** a shot was fired here: by this player, or on the host by a bot */
    shot(c, def, sid, o, dirs) {
      const msg = { w: def.id, o: [round(o.x), round(o.y), round(o.z)], d: dirs };
      if (role === 'host') toPlayers({ t: 'fire', c: c.id, ...msg });
      else if (c === G.player) room.send({ t: 'fire', s: sid, ...msg }, hostId);
    },
    /** client: this player's round struck someone */
    claim(victim, p, part, dist) {
      room.send({ t: 'claim', s: p.shot, k: p.pellet, v: victim.id, p: part, dist: round(dist) }, hostId);
    },
    threw(c, o, v, fuse) {
      const msg = { o: [round(o.x), round(o.y), round(o.z)], v: [round(v.x), round(v.y), round(v.z)], f: round(fuse) };
      if (role === 'host') toPlayers({ t: 'nade', c: c.id, ...msg }, c.peer);
      else if (c === G.player) room.send({ t: 'nade', ...msg }, hostId);
    },
    healed(c) { if (role === 'client' && c === G.player) room.send({ t: 'heal', item: c.healType }, hostId); },
    /** host: a remote player took damage */
    hurt(c, amount, from) {
      room?.send({ t: 'hurt', a: round(amount), from: from ? { x: round(from.x), z: round(from.z) } : null, hp: round(c.hp), h: c.helmet, v: c.vest }, c.peer);
    },
    /** host: someone died */
    killed(victim, by, weapon, part) {
      if (role !== 'host') return;
      const p = [...peers.values()].find(q => q.c === victim);
      if (p) p.diedAt = performance.now();
      toPlayers({ t: 'death', c: victim.id, by: by ? by.id : -1, w: weapon, part, from: victim.death?.from || null, crouch: !!victim.death?.crouch, alive: G.alive, rank: victim.rank });
    },
    /** host test helper and pickup bookkeeping: hand a gun and ammunition to a remote player */
    give(slot, id) {
      const c = bySlot[slot], p = [...peers.values()].find(q => q.c === c);
      if (!p) return false;
      grant(p, { type: 'weapon', id, mag: WEAPONS[id].mag, n: 1 });
      grant(p, { type: 'ammo', id: WEAPONS[id].ammo, n: 90 });
      return true;
    },

    // ------------------------------------------------------------ every simulation step
    /** move everyone run elsewhere to where they were a moment ago */
    apply(dt) {
      if (!inMatch) return;
      if (role === 'client') {
        const now = host.clock.now();
        for (const c of G.bots.list) if (c.inGame) place(c, c.track.read(now), dt);
      } else for (const p of peers.values()) {
        const c = p.c;
        if (!p.playing || !c?.alive) continue;
        place(c, p.track.read(p.clock.now()), dt);
        // bots hear a remote player's running as they do the host's
        if (!c.air && Math.hypot(c.vel.x, c.vel.z) > 3 && (c.noiseT = (c.noiseT || 0) - dt) <= 0) { c.noiseT = 0.4; G.noise(c, Math.hypot(c.vel.x, c.vel.z) > 5.5 ? 40 : 22); }
      }
    },
    /** client: the host's match clock, carried forward between snapshots */
    matchTime() { return snapAt ? snapMatch + Math.max(0, host.clock.now() - snapAt) / 1000 : G.matchTime; },
    /** called every frame, and by a worker timer when the tab is hidden */
    pump() {
      if (!room || !inMatch) return;
      const now = performance.now();
      if (role === 'client') {
        if (now - sendT >= 1000 / STATE_HZ - 2) { sendT = now; sendState(); }
        if (now - invT > 250) { invT = now; sendInventory(); }
        if (now - lastHeard > 10000) net.leave('방장과의 연결이 끊어졌습니다.');
      } else {
        if (now - snapT >= 1000 / SNAP_HZ - 2) { snapT = now; sendSnapshot(); }
        for (const p of peers.values()) if (p.playing && p.c?.alive && now - p.last > 12000) drop(p.id);
      }
    },
  };

  async function open(code, opts) {
    G.net = net;
    const mine = ++epoch, live = fn => (...a) => { if (mine === epoch) fn(...a); };
    try {
      const made = await openRoom(code, { join: live(onJoin), leave: live(onLeave), message: live(onMessage), fast: live(onFast), error: live(onError) }, opts);
      if (mine !== epoch) { made.leave(); return false; }
      room = made;
      for (const id of room.peers) onJoin(id);
    } catch (e) {
      if (mine !== epoch) return false;
      console.warn('room failed', e);
      net.leave('멀티플레이 연결 모듈을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.');
      throw e;
    }
    // lobby upkeep: pings and, for a guest, introducing itself until welcomed
    timer = setInterval(() => {
      if (role === 'host') {
        for (const p of peers.values()) room.ping(p.id).then(ms => { p.ping = Math.round(ms); }).catch(() => {});
        if (++pingT % 2 === 0) publish();
      } else if (!lobby.joined) for (const id of room.peers) hello(id);
    }, 1000);
    return true;
  }
  const hello = id => room.send({ t: 'hello', v: VERSION, nick: lobby.nick, world: COLLIDERS_HASH() }, id);
  function onError(code) {
    if (code === 'relay-failed') net.leave('신호 중계 서버에 연결할 수 없습니다. 잠시 뒤 다시 시도해 주세요.');
    else if (code === 'peer-connect-failed') { if (role === 'client' && !lobby.joined) net.leave('상대와 직접 연결할 수 없습니다. 네트워크(방화벽)를 확인해 주세요.'); }
    else console.warn('room error', code);
  }
  function onJoin(id) { if (room && role === 'client' && !lobby.joined) hello(id); }
  function onLeave(id) {
    if (role === 'host') drop(id);
    else if (id === hostId) net.leave('방장이 나가 방이 닫혔습니다.');
  }
  /** host: a player has gone; in a match their soldier falls where it stands */
  function drop(id) {
    const p = peers.get(id);
    if (!p) return;
    peers.delete(id);
    if (inMatch && p.playing && p.c?.alive) {
      applyDamage(G, p.c, null, 1e4, null, null, '연결 끊김');
    }
    publish();
  }

  function publish() {
    if (role !== 'host' || !room) return;
    lobby.players = [{ nick: lobby.nick, ping: 0, host: true }, ...[...peers.values()].filter(p => p.ready).map(p => ({ nick: p.nick, ping: p.ping ?? null, id: p.id }))];
    const msg = { t: 'lobby', players: lobby.players.map(p => ({ nick: p.nick, ping: p.ping, host: p.host, id: p.id })), fill: lobby.fill, live: inMatch };
    for (const p of peers.values()) if (p.ready) room.send(msg, p.id);
    app.lobbyChanged();
  }
  const toPlayers = (msg, except) => { for (const p of peers.values()) if (p.playing && p.id !== except) room.send(msg, p.id); };

  // ---------------------------------------------------------------- messages
  function onMessage(m, from) {
    if (!m || typeof m.t !== 'string') return;
    try {
      if (role === 'host') fromClient(m, from);
      else if (role === 'client') fromHost(m, from);
    } catch (e) { console.warn('bad message', m.t, e); }
  }

  function fromClient(m, from) {
    if (m.t === 'hello') {
      let p = peers.get(from);
      if (!p) {
        if (m.v !== VERSION) return room.send({ t: 'full', why: '게임 버전이 다릅니다. 새로고침해 주세요.' }, from);
        if (peers.size >= MAX_HUMANS - 1) return room.send({ t: 'full', why: '방이 가득 찼습니다. (최대 6명)' }, from);
        const nick = cleanNick(m.nick, `플레이어${peers.size + 2}`);
        p = { id: from, nick, ready: true, playing: false, ping: null, world: m.world };
        peers.set(from, p);
        if (m.world !== COLLIDERS_HASH()) console.warn('world differs from host for', nick);
      }
      room.send({ t: 'welcome', world: COLLIDERS_HASH() }, from);
      publish();
      return;
    }
    const p = peers.get(from);
    if (!p) return;
    if (m.t === 'bye') return drop(from);
    const c = p.c;
    // rounds already in the air when their owner fell still count
    const late = m.t === 'claim' && performance.now() - p.diedAt < 2500;
    if (!p.playing || !inMatch || !(c?.alive || late)) return;
    p.last = performance.now();
    if (m.t === 'fire') fire(p, c, m);
    else if (m.t === 'claim') claim(p, c, m);
    else if (m.t === 'take') take(p, c, m.n, m.cur);
    else if (m.t === 'inv') inventory(p, c, m);
    else if (m.t === 'heal') {
      if ((m.item === 'medkit' && c.medkits > 0) || (m.item === 'bandage' && c.bandages > 0)) { c.healType = m.item; c.healT = 0.001; tickHeal(c, 1); }
    } else if (m.t === 'nade') {
      if (c.grenades <= 0 || !vec(m.o) || !vec(m.v) || Math.hypot(m.o[0] - c.pos.x, m.o[2] - c.pos.z) > 5 || Math.abs(m.o[1] - c.pos.y) > 5 || Math.hypot(...m.v) > 20) return reject('nade');
      c.grenades--;
      throwGrenade(G, c, ...m.o, new THREE.Vector3(...m.v), Math.min(4, Math.max(0.02, num(m.f, 4))));
    }
  }

  /** host: is this shot one the player could have fired? Then show it, and remember it for its claims. */
  function fire(p, c, m) {
    const def = WEAPONS[m.w], now = performance.now();
    if (!def || !Number.isInteger(m.s) || !vec(m.o) || !Array.isArray(m.d) || m.d.length !== def.pellets || !m.d.every(unit) || p.shots.has(m.s)) return reject('fire-shape');
    if (!p.guns.has(def.id)) return reject('fire-gun');
    // the average rate is the gun's own; the depth lets two seconds of fire arrive at once after a stall
    const cap = Math.max(3, Math.ceil(2 / def.interval)), b = p.buckets[def.id] ||= { tokens: cap, at: now };
    b.tokens = Math.min(cap, b.tokens + (now - b.at) / (def.interval * 1000)); b.at = now;
    if (b.tokens < 0.85) return reject('fire-rate');
    b.tokens -= 1;
    if ((p.fired[def.ammo] || 0) >= (p.rounds[def.ammo] || 0)) return reject('fire-ammo');
    // a delayed shot left from where they were then, not where their newest state puts them
    const from = at => Math.hypot(m.o[0] - at.x, m.o[2] - at.z) <= 4 && Math.abs(m.o[1] - at.y) <= 4;
    if (!(p.track.size ? p.track.some(2000, from) : from(c.pos))) return reject('fire-origin');
    p.fired[def.ammo] = (p.fired[def.ammo] || 0) + 1;
    const gun = c.slots.find(g => g?.def.id === def.id);
    if (gun && gun.mag > 0) gun.mag--;
    p.shots.set(m.s, { w: def.id, o: m.o, d: m.d, claimed: new Set() });
    if (p.shots.size > 60) p.shots.delete(p.shots.keys().next().value);
    pickGun(c, def.id);
    remoteShot(G, c, def.id, m.o, m.d);
    toPlayers({ t: 'fire', c: c.id, w: def.id, o: m.o, d: m.d }, p.id);
  }
  function claim(p, c, m) {
    counters.claims++;
    const shot = p.shots.get(m.s), v = bySlot[m.v];
    if (!shot) return reject('claim-shot');
    if (!Number.isInteger(m.k) || m.k < 0 || m.k >= shot.d.length || shot.claimed.has(m.k)) return reject('claim-twice');
    if (!v || v === c || !v.alive || v.air || !v.inGame) return reject('claim-target');
    if (!['head', 'torso', 'limb'].includes(m.p)) return reject('claim-part');
    const def = WEAPONS[shot.w], [ox, oy, oz] = shot.o, [dx, dy, dz] = shot.d[m.k];
    // the shooter saw them a moment ago: any place they have been since will do
    const places = [v.pos, ...(v.hist || [])];
    const near = places.filter(at => {
      const d = Math.hypot(at.x - ox, at.y + 1.1 - oy, at.z - oz);
      return d <= Math.min(560, def.speed * 2.2) && Math.abs(d - num(m.dist)) <= 10;
    });
    if (!near.length) return reject('claim-range');
    // the round must have been sent roughly at them (with slack for delay and for drop)
    const aimed = near.filter(at => {
      const tx = at.x - ox, ty = at.y + 1.1 - oy, tz = at.z - oz, d2 = tx * tx + ty * ty + tz * tz, along = tx * dx + ty * dy + tz * dz;
      return along >= 0 && Math.sqrt(Math.max(0, d2 - along * along)) <= 3.5 + 4.9 * d2 / (def.speed * def.speed);
    });
    if (!aimed.length) return reject('claim-aim');
    // an arm or shoulder showing is enough: the middle of the body and a hand's breadth to either side
    const flat = Math.hypot(dx, dz) || 1, sx = -dz / flat * 0.35, sz = dx / flat * 0.35;
    if (!aimed.some(at => [1.6, 1.1, 0.4].some(h => [0, 1, -1].some(k => lineOfSight(ox, oy, oz, at.x + sx * k, at.y + h, at.z + sz * k))))) return reject('claim-cover');
    const dist = Math.hypot(v.pos.x - ox, v.pos.y + 1.1 - oy, v.pos.z - oz);
    shot.claimed.add(m.k);
    counters.accepted++;
    const amount = hitDamage(def, dist, m.p), worn = m.p === 'head' ? v.helmet : m.p === 'torso' ? v.vest : null;
    G.blood.hit(G, v, m.p, v.pos.x, v.pos.y + (m.p === 'head' ? 1.6 : m.p === 'torso' ? 1.2 : 0.6), v.pos.z, dx, dy, dz, amount, !!worn?.lvl);
    applyDamage(G, v, c, amount, m.p, c.pos, def.name);
  }

  // ---------------------------------------------------------------- loot
  const wire = it => ({ nid: it.nid, type: it.type, id: it.id, mag: it.mag, n: it.n, lvl: it.lvl, dur: it.dur, x: round(it.x), y: round(it.y), z: round(it.z), upper: it.upper, b: it.b, owner: it.owner, contents: it.contents, q: it.mesh.quaternion.toArray().map(v => round(v, 1000)) });
  const snapshotItem = it => ({ type: it.type, id: it.id, mag: it.mag, n: it.n, lvl: it.lvl, dur: it.dur, contents: it.contents?.map(i => ({ ...i })) });
  /** the rounds one item holds, added to a tally */
  const tally = (out, type, id, mag, n) => {
    const ammo = type === 'weapon' ? WEAPONS[id].ammo : type === 'ammo' ? id : null;
    if (ammo) out[ammo] = (out[ammo] || 0) + (type === 'weapon' ? mag ?? WEAPONS[id].mag : n);
    return out;
  };
  /**
   * Run a pickup on the host's copy of the player and tell them to do the same, into the same slot. `gained` counts
   * the rounds that left the item (not what the host's copy of the player happens to hold).
   */
  function record(p, c, item, action, gained) {
    const slot = action();
    const got = gained();
    for (const k in got) p.rounds[k] = (p.rounds[k] || 0) + got[k];
    for (const g of c.slots) if (g) p.guns.add(g.def.id);
    p.grants++;
    room.send({ t: 'took', item, slot, k: p.grants, h: c.helmet, v: c.vest }, p.id);
  }
  function take(p, c, nid, cur) {
    const it = loot.items.find(i => i.nid === nid);
    if (!it || !it.active) return reject('take-gone');
    const at = p.track.last() || c.pos;
    if (Math.hypot(it.x - at.x, it.z - at.z) > 4 || Math.abs(it.y - at.y) > 3) return reject('take-far');
    // which gun is in their hands decides which one is given up, and theirs is the newer word on that
    if (cur === 0 || cur === 1 || cur === 2) c.cur = cur;
    const item = snapshotItem(it);
    if (it.type === 'weapon') {
      record(p, c, item, () => { const slot = loot.takeWeapon(c, it); loot.removeItem(it); return slot; }, () => tally({}, 'weapon', it.id, it.mag));
    } else if (it.type === 'box') {
      const held = it.contents.map(i => [i, i.n]);
      record(p, c, item, () => loot.lootBox(c, it, true), () => held.reduce((out, [i, n]) => {
        if (i.type === 'ammo') return tally(out, 'ammo', i.id, 0, n - (it.contents.includes(i) ? i.n : 0));
        return i.type === 'weapon' && !it.contents.includes(i) ? tally(out, 'weapon', i.id, i.mag) : out;
      }, {}));
    } else {
      let used = false;
      const n = it.n, probe = { ...c, ammo: { ...c.ammo }, got: null }, copy = { ...it, active: false };
      if (!loot.autoTake(probe, copy) && copy.n === it.n) return reject('take-full');
      record(p, c, item, () => { used = loot.autoTake(c, it); }, () => it.type === 'ammo' ? tally({}, 'ammo', it.id, 0, n - it.n) : {});
      if (used) loot.removeItem(it);
    }
  }
  function grant(p, item) {
    const c = p.c;
    record(p, c, item, () => loot.apply(c, item), () => tally({}, item.type, item.id, item.mag, item.n));
  }
  function inventory(p, c, m) {
    // one written before the latest pickup arrived would undo it
    if (m.k !== p.grants || !Array.isArray(m.slots)) return;
    c.slots = [0, 1, 2].map(i => {
      const s = m.slots[i];
      if (!s || !WEAPONS[s[0]] || !p.guns.has(s[0])) return null;
      const g = c.slots.find(q => q?.def.id === s[0]) || makeGun(s[0]);
      g.mag = Math.max(0, Math.min(WEAPONS[s[0]].mag, num(s[1]) | 0));
      return g;
    });
    if (m.cur >= 0 && m.cur < 3) c.cur = m.cur;
    for (const k in c.ammo) c.ammo[k] = Math.max(0, Math.min(p.rounds[k] || 0, num(m.ammo?.[k]) | 0));
    c.bandages = Math.max(0, Math.min(c.bandages, num(m.b) | 0)); c.medkits = Math.max(0, Math.min(c.medkits, num(m.m) | 0)); c.grenades = Math.max(0, Math.min(c.grenades, num(m.g) | 0));
    c.sight2x = c.sight2x && !!m.s2;
  }
  function sendInventory() {
    const c = G.player;
    if (!c.alive) return;
    const m = { t: 'inv', k: grants, slots: c.slots.map(g => g && [g.def.id, g.mag]), cur: c.cur, ammo: { ...c.ammo }, b: c.bandages, m: c.medkits, g: c.grenades, s2: c.sight2x };
    const s = JSON.stringify(m);
    if (s !== invSent) { invSent = s; room.send(m, hostId); }
  }

  // ---------------------------------------------------------------- the client's side
  function fromHost(m, from) {
    if (m.t === 'welcome') {
      hostId = from; lobby.joined = true; clearTimeout(joinTimer);
      if (m.world !== COLLIDERS_HASH()) console.warn('world differs from the host');
      app.showLobby();
      return;
    }
    if (m.t === 'full') return net.leave(String(m.why).slice(0, 60));
    if (from !== hostId) return;
    lastHeard = performance.now();
    if (m.t === 'lobby') {
      lobby.players = (m.players || []).slice(0, MAX_HUMANS).map(p => ({ nick: cleanNick(p.nick, '플레이어'), ping: p.ping, host: !!p.host, you: p.id === room.id }));
      lobby.fill = !!m.fill; lobby.live = !!m.live;
      app.lobbyChanged();
    } else if (m.t === 'start') {
      mySlot = m.you; inMatch = true; grants = 0; invSent = ''; snapAt = 0;
      loot.hooks.mirror = true;
      loot.hooks.request = it => { const now = performance.now(); if (!(now - it.asked < 800)) { it.asked = now; room.send({ t: 'take', n: it.nid, cur: G.player.cur }, hostId); } };
      app.newMatch({ skipDrop: !!m.skip, net: { seed: m.seed, roster: m.roster, slot: m.you, client: true, loot: m.loot } });
      assign();
      const waiting = early; early = [];
      for (const e of waiting) fromHost(e, from);
    } else if (!inMatch) { if (EARLY.has(m.t) && early.length < 500) early.push(m); }
    else if (m.t === 'loot+') { for (const d of m.items) loot.addRemote(d); }
    else if (m.t === 'loot-') { const it = loot.items.find(i => i.nid === m.n); if (it) loot.removeItem(it); }
    else if (m.t === 'loot~') { const it = loot.items.find(i => i.nid === m.n); if (it) { it.n = m.left; it.contents = m.contents; } }
    else if (m.t === 'took') {
      grants = m.k; invSent = '';
      const c = G.player;
      loot.apply(c, m.item, m.slot);
      c.helmet = { ...m.h }; c.vest = { ...m.v };
      playSound('pickup');
    } else if (m.t === 'hurt') {
      const c = G.player;
      if (!c.alive) return;
      c.hp = num(m.hp, c.hp); c.helmet = { ...m.h }; c.vest = { ...m.v }; c.lastHurt = G.time;
      G.onPlayerHurt(num(m.a), m.from);
    } else if (m.t === 'fire') {
      const c = bySlot[m.c];
      if (c && c !== G.player && WEAPONS[m.w]) { pickGun(c, m.w); remoteShot(G, c, m.w, m.o, m.d); }
    } else if (m.t === 'nade') {
      const c = bySlot[m.c];
      if (c && c !== G.player) throwGrenade(G, c, ...m.o, new THREE.Vector3(...m.v), m.f);
    } else if (m.t === 'death') {
      const v = bySlot[m.c], by = bySlot[m.by];
      if (!v || !v.alive) return;
      v.hp = 0; v.death = { part: m.part, from: m.from, crouch: m.crouch };
      G.alive = m.alive + 1;
      G.kill(v, by || null, m.w, m.part);
      v.rank = m.rank;
      if (by === G.player && v !== G.player) G.onPlayerHit(m.part, true);
    } else if (m.t === 'end') over(m.list);
  }

  function over(list) {
    inMatch = false; lobby.live = false; early = [];
    loot.hooks.added = loot.hooks.removed = loot.hooks.changed = null; loot.hooks.request = null;
    if (role === 'host') for (const p of peers.values()) p.playing = false;
    app.finishNet(list, mySlot);
    publish();
  }

  // ---------------------------------------------------------------- state records
  const gunIndex = c => Math.max(0, GUNS.indexOf(gunOf(c)?.def.id ?? null));
  function recordOf(c, inPlane, ads) {
    return {
      x: c.pos.x, y: c.pos.y, z: c.pos.z, yaw: c.yaw, pitch: c.pitch, vx: c.vel.x, vy: c.vel.y, vz: c.vel.z, gun: gunIndex(c), hp: c.hp, helmet: c.helmet.lvl, vest: c.vest.lvl,
      flags: (c.alive && F.alive) | (c.crouch && F.crouch) | (c.air && F.air) | (c.chute && F.chute) | (ads && F.ads) | (c.reloadT > 0 && F.reload) | (c.healT > 0 && F.heal) | (inPlane && F.plane) | (c.grounded && F.grounded),
    };
  }
  function sendState() {
    const buf = new ArrayBuffer(9 + REC), view = new DataView(buf);
    view.setUint8(0, 1); view.setFloat64(1, performance.now(), true);
    writeRec(view, 9, recordOf(G.player, G.state === 'plane', G.control.ads > 0.5));
    room.sendFast(buf, hostId);
  }
  function sendSnapshot() {
    const now = performance.now(), list = G.chars.filter(c => c.inGame), z = G.zone;
    const buf = new ArrayBuffer(14 + ZONE_BYTES + 1 + list.length * (2 + REC)), view = new DataView(buf);
    view.setUint8(0, 2); view.setFloat64(1, now, true); view.setFloat32(9, G.matchTime, true); view.setUint8(13, G.alive);
    let o = 14;
    view.setUint8(o, z.phase); view.setUint8(o + 1, ZONE_MODES.indexOf(z.mode)); o += 2;
    for (const v of [z.t, z.cur.x, z.cur.z, z.cur.r, z.next.x, z.next.z, z.next.r]) { view.setFloat32(o, v, true); o += 4; }
    view.setUint8(o++, list.length);
    for (const c of list) {
      let age = 0, r;
      const p = c.human && [...peers.values()].find(q => q.c === c);
      const last = p && c.alive && p.track.last();
      if (last) {
        // pass on the newest thing they said, not our delayed picture of it
        age = Math.max(0, Math.min(255, p.clock.now() - last.t));
        r = { ...recordOf(c, false, false), x: last.x, y: last.y, z: last.z, yaw: last.yaw, pitch: last.pitch, vx: last.vx, vy: last.vy, vz: last.vz };
        r.flags = (last.flags & ~F.alive) | (c.alive && F.alive);
        r.gun = last.gun;
      } else {
        const inPlane = c === G.player ? G.state === 'plane' : c.air && G.matchTime < c.ai.jumpT;
        r = recordOf(c, inPlane, c === G.player && G.control.ads > 0.5);
      }
      view.setUint8(o, c.id); view.setUint8(o + 1, age); writeRec(view, o + 2, r); o += 2 + REC;
    }
    for (const p of peers.values()) if (p.playing) room.sendFast(buf, p.id);
  }
  function onFast(buf, from) {
    if (!inMatch || !(buf instanceof ArrayBuffer) || buf.byteLength < 9 + REC) return;
    const view = new DataView(buf), kind = view.getUint8(0), t = view.getFloat64(1, true);
    if (role === 'host' && kind === 1) {
      const p = peers.get(from);
      if (!p?.playing) return;
      const r = readRec(view, 9);
      p.clear = p.track.clear;
      if (!inWorld(r) || !timely(p, t)) return reject('state');
      p.last = performance.now(); p.clock.heard(t);
      p.track.push(t, r);
    } else if (role === 'client' && kind === 2 && from === hostId && buf.byteLength >= 15 + ZONE_BYTES) {
      host.clear = () => { snapAt = 0; for (const c of G.chars) c.track?.clear(); };
      if (!timely(host, t)) return;
      lastHeard = performance.now(); host.clock.heard(t);
      if (t <= snapAt) return;
      snapAt = t; snapMatch = view.getFloat32(9, true); G.alive = view.getUint8(13);
      const z = G.zone;
      let o = 14;
      const phase = view.getUint8(o), mode = ZONE_MODES[view.getUint8(o + 1)]; o += 2;
      if (phase !== z.phase || (mode === 'shrink' && z.mode !== 'shrink')) playSound('zone');
      z.phase = phase; z.mode = mode;
      const f = () => { const v = view.getFloat32(o, true); o += 4; return v; };
      z.t = f(); Object.assign(z.cur, { x: f(), z: f(), r: f() }); Object.assign(z.next, { x: f(), z: f(), r: f() });
      z.sync();
      const n = view.getUint8(o++);
      for (let i = 0; i < n && o + 2 + REC <= buf.byteLength; i++, o += 2 + REC) {
        const c = bySlot[view.getUint8(o)], age = view.getUint8(o + 1), r = readRec(view, o + 2);
        if (!c || !inWorld(r)) continue;
        // the death message says who did it; this is for when it never comes
        if (!c.alive || r.flags & F.alive) c.deadSince = 0;
        else if (performance.now() - (c.deadSince ||= performance.now()) > 1500) {
          c.hp = 0; c.death = { from: null, crouch: false };
          G.alive++; G.kill(c, null, '사망');
        }
        if (c === G.player) { if (c.alive && r.hp > 0) c.hp = r.hp; continue; }
        if (c.alive) { c.hp = r.hp; c.helmet.lvl = r.helmet; c.vest.lvl = r.vest; }
        c.track.push(t - age, r, age);
      }
    }
  }

  // ---------------------------------------------------------------- characters
  function assign() {
    bySlot.length = 0;
    for (const c of G.chars) { bySlot[c.id] = c; c.track ||= createTrack(); c.track.clear(); c.peer = null; c.hist = []; c.deadSince = 0; c.reloadDur ||= 1; }
  }
  function pickGun(c, id) {
    if (gunOf(c)?.def.id === id) return;
    let i = c.slots.findIndex(g => g?.def.id === id);
    if (i < 0) { i = id === 'pistol' ? 2 : 0; c.slots[i] = makeGun(id); }
    c.cur = i;
  }
  function place(c, r, dt) {
    if (!r || !c.alive) return;
    c.pos.set(r.x, r.y, r.z); c.vel.set(r.vx, r.vy, r.vz); c.yaw = r.yaw; c.pitch = r.pitch;
    c.crouch = !!(r.flags & F.crouch); c.chute = !!(r.flags & F.chute); c.air = !!(r.flags & F.air); c.grounded = !!(r.flags & F.grounded);
    c.ai.jumpT = r.flags & F.plane ? 1e9 : -1e9;
    const id = GUNS[r.gun];
    if (id) { if (role === 'client') pickGun(c, id); else { const i = c.slots.findIndex(g => g?.def.id === id); if (i >= 0) c.cur = i; } }
    if (role === 'client' && !id) c.slots = [null, null, null];
    // the reload animation runs on the fraction left, so it needs the gun's own length from the start
    const def = gunOf(c)?.def;
    if (!(r.flags & F.reload)) c.reloadT = 0;
    else if (!(c.reloadT > 0) || (def?.perShell && c.reloadT <= 0.05)) c.reloadT = c.reloadDur = def?.reload || 1;
    else c.reloadT = Math.max(0.05, c.reloadT - dt);
    c.healT = r.flags & F.heal ? Math.max(0.05, (c.healT || 3) - dt) : 0;
  }

  return net;
}

// Multiplayer plumbing: the room transport (WebRTC through Trystero, or a same-browser loopback for tests), the binary
// state records, the sender's clock and the interpolation buffer. Nothing here knows the game's rules.
export const VERSION = 1;
export const APP_ID = 'saetbyeol-island.v1';
const TRYSTERO = 'https://cdn.jsdelivr.net/npm/@trystero-p2p/nostr@0.27.0/+esm';
// the library's own pick for this app id, less one that answers 404
const RELAYS = ['bucket.coracle.social', 'relay.minibolt.info', 'no.str.cr', 'relay.primal.net', 'relay.snort.social'].map(h => 'wss://' + h);
const FAST_CHANNEL = 900; // an id the library's own channel will never reach

const sizeOf = d => d instanceof ArrayBuffer ? d.byteLength : JSON.stringify(d).length;
const newStats = () => ({ txBytes: 0, rxBytes: 0, txMsgs: 0, rxMsgs: 0, fastTx: 0, fastRx: 0, channel: 'action' });

/**
 * A room. send(obj, to) is reliable and ordered; sendFast(arrayBuffer, to) may drop and reorder. `to` is a peer id,
 * or nothing for everyone. handlers: { join(id), leave(id), message(obj, from), fast(buffer, from), error(code) }.
 */
export async function openRoom(code, handlers, { loopback = false, lag = 0, loss = 0 } = {}) {
  return loopback ? loopRoom(code, handlers, lag, loss) : peerRoom(code, handlers);
}

async function peerRoom(code, on) {
  const timeout = new Promise((_, no) => setTimeout(() => no(new Error('load-timeout')), 12000));
  const lib = await Promise.race([import(TRYSTERO), timeout]);
  const stats = newStats(), fast = new Map(), peers = new Set();
  const room = lib.joinRoom({ appId: APP_ID, identity: 'none', relayConfig: { urls: RELAYS, warnOnRelayFailure: false } }, code);
  const events = room.makeAction('ev');
  const backup = room.makeAction('fast');
  const bytes = u => u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer;
  const gotFast = (buf, from) => { stats.rxBytes += buf.byteLength; stats.rxMsgs++; stats.fastRx++; on.fast(buf, from); };
  // our channel is only trusted while the peer is heard on theirs: theirs may have failed to open at all
  const heard = new Map(), HELLO = new Uint8Array(1);
  const sayHello = ch => { if (ch.readyState === 'open') try { ch.send(HELLO); } catch {} };
  const beat = setInterval(() => { for (const ch of fast.values()) sayHello(ch); }, 1000);
  const live = id => fast.get(id)?.readyState === 'open' && performance.now() - heard.get(id) < 3000;
  events.onMessage((data, ctx) => { stats.rxBytes += sizeOf(data); stats.rxMsgs++; on.message(data, ctx.peerId); });
  backup.onMessage((data, ctx) => gotFast(bytes(data), ctx.peerId));
  room.onError?.(err => on.error(err?.code || 'error'));
  room.onPeerJoin(({ peerId }) => {
    peers.add(peerId);
    // an unordered, never-retransmitted channel beside the library's reliable one, agreed by id on both ends
    try {
      const pc = room.getPeers()[peerId]?.connection;
      const ch = pc.createDataChannel('state', { negotiated: true, id: FAST_CHANNEL, ordered: false, maxRetransmits: 0 });
      ch.binaryType = 'arraybuffer';
      ch.onmessage = e => {
        if (!heard.has(peerId)) sayHello(ch);
        heard.set(peerId, performance.now()); stats.channel = 'unreliable';
        if (e.data.byteLength > 1) gotFast(e.data, peerId);
      };
      ch.onopen = () => sayHello(ch);
      fast.set(peerId, ch);
    } catch (e) { console.warn('fast channel unavailable', e.message); }
    on.join(peerId);
  });
  room.onPeerLeave(({ peerId }) => { peers.delete(peerId); fast.get(peerId)?.close(); fast.delete(peerId); heard.delete(peerId); on.leave(peerId); });
  const self = await room.getSelf();
  let closed = false;
  // no signalling relay at all means nobody can ever arrive
  const check = setTimeout(() => {
    const open = Object.values(lib.getRelaySockets()).filter(s => s.readyState === 1).length;
    if (!closed && !open && !peers.size) on.error('relay-failed');
  }, 9000);
  return {
    id: self.peerId, stats, peers, kind: 'webrtc',
    relays: () => Object.entries(lib.getRelaySockets()).map(([url, s]) => ({ url, open: s.readyState === 1 })),
    send(data, to) {
      if (closed || !peers.size || (to && !peers.has(to))) return;
      stats.txBytes += sizeOf(data) * (to ? 1 : peers.size); stats.txMsgs += to ? 1 : peers.size;
      events.send(data, to ? { target: to } : undefined).catch(() => {});
    },
    sendFast(buf, to) {
      if (closed) return;
      for (const id of to ? [to] : peers) {
        const ch = fast.get(id);
        if (live(id)) { if (ch.bufferedAmount < 65536) ch.send(buf); }
        else if (peers.has(id)) backup.send(new Uint8Array(buf), { target: id }).catch(() => {});
        stats.txBytes += buf.byteLength; stats.txMsgs++; stats.fastTx++;
      }
    },
    ping: id => room.ping(id),
    leave() { if (closed) return; closed = true; clearTimeout(check); clearInterval(beat); for (const ch of fast.values()) ch.close(); room.leave().catch(() => {}); },
  };
}

/** The same interface between tabs of one browser, with optional delay and loss. For tests only. */
function loopRoom(code, on, lag, loss) {
  const bus = new BroadcastChannel('saetbyeol-loop-' + code), id = 'loop-' + Math.random().toString(36).slice(2, 10);
  const stats = newStats(), peers = new Set();
  stats.channel = 'loopback';
  let closed = false;
  const post = m => { if (!closed) bus.postMessage({ from: id, ...m }); };
  const later = fn => lag ? setTimeout(fn, lag * (0.8 + Math.random() * 0.4)) : fn();
  bus.onmessage = ({ data: m }) => {
    if (closed || (m.to && m.to !== id)) return;
    if (m.sys === 'bye') { if (peers.delete(m.from)) on.leave(m.from); return; }
    if (!peers.has(m.from)) { peers.add(m.from); post({ sys: 'here', to: m.from }); on.join(m.from); }
    if (m.sys) return;
    if (m.fast && loss && Math.random() < loss) return;
    stats.rxBytes += sizeOf(m.data); stats.rxMsgs++; if (m.fast) stats.fastRx++;
    later(() => !closed && (m.fast ? on.fast(m.data, m.from) : on.message(m.data, m.from)));
  };
  post({ sys: 'join' });
  addEventListener('pagehide', () => post({ sys: 'bye' }));
  const send = (data, to, fast) => {
    for (const p of to ? [to] : peers) { stats.txBytes += sizeOf(data); stats.txMsgs++; if (fast) stats.fastTx++; post({ to: p, data, fast }); }
  };
  return {
    id, stats, peers, kind: 'loopback', relays: () => [],
    send: (data, to) => send(data, to, false), sendFast: (buf, to) => send(buf, to, true),
    ping: async () => lag * 2,
    leave() { if (closed) return; post({ sys: 'bye' }); closed = true; bus.close(); },
  };
}

// ---------------------------------------------------------------- binary records
export const F = { alive: 1, crouch: 2, air: 4, chute: 8, ads: 16, reload: 32, heal: 64, plane: 128, grounded: 256 };
export const GUNS = [null, 'pistol', 'smg', 'ar', 'shotgun', 'dmr', 'sniper'];
export const REC = 18; // bytes
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
const TAU = Math.PI * 2;

/** position (2 cm), yaw, pitch, velocity (0.4 m/s), flags, gun, hp (0.1), armour levels */
export function writeRec(view, o, r) {
  view.setInt16(o, clampInt(r.x * 50, -32767, 32767), true); view.setInt16(o + 2, clampInt(r.y * 50, -32767, 32767), true); view.setInt16(o + 4, clampInt(r.z * 50, -32767, 32767), true);
  view.setUint16(o + 6, clampInt((((r.yaw % TAU) + TAU) % TAU) / TAU * 65535, 0, 65535), true);
  view.setInt8(o + 8, clampInt(r.pitch * 80, -127, 127));
  view.setInt8(o + 9, clampInt(r.vx * 2.5, -127, 127)); view.setInt8(o + 10, clampInt(r.vy * 2.5, -127, 127)); view.setInt8(o + 11, clampInt(r.vz * 2.5, -127, 127));
  view.setUint16(o + 12, r.flags, true);
  view.setUint8(o + 14, r.gun);
  view.setUint16(o + 15, clampInt(Math.ceil(r.hp * 10), 0, 1000), true);
  view.setUint8(o + 17, (r.helmet & 3) | (r.vest & 3) << 2);
}
export function readRec(view, o) {
  const armour = view.getUint8(o + 17);
  return {
    x: view.getInt16(o, true) / 50, y: view.getInt16(o + 2, true) / 50, z: view.getInt16(o + 4, true) / 50,
    yaw: view.getUint16(o + 6, true) / 65535 * TAU, pitch: view.getInt8(o + 8) / 80,
    vx: view.getInt8(o + 9) / 2.5, vy: view.getInt8(o + 10) / 2.5, vz: view.getInt8(o + 11) / 2.5,
    flags: view.getUint16(o + 12, true), gun: view.getUint8(o + 14), hp: view.getUint16(o + 15, true) / 10,
    helmet: armour & 3, vest: armour >> 2 & 3,
  };
}

// ---------------------------------------------------------------- time and smoothing
/** What the sender's clock reads now, judged from the quickest of its recent messages. */
export function createClock() {
  let offset = null;
  return {
    reset() { offset = null; },
    heard(theirs) {
      const sample = theirs - performance.now();
      if (offset === null || sample > offset || offset - sample > 1000) offset = sample;
      else offset += (sample - offset) * 0.005;
    },
    now: () => performance.now() + (offset ?? 0),
    get known() { return offset !== null; },
  };
}

export const DELAY = 100; // ms behind the sender that others are drawn
/** Samples of one character, stamped with the sender's time, read back a little late. */
export function createTrack() {
  const buf = [];
  const out = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, flags: 0, gun: 0 };
  let lag = 0; // how old samples are when they arrive: relayed ones need a later read
  const track = {
    extrapolated: 0, reads: 0,
    push(t, r, age = 0) {
      lag += (age - lag) * 0.05;
      const last = buf[buf.length - 1];
      if (last && t <= last.t) return;
      buf.push({ t, ...r });
      if (buf.length > 40) buf.shift();
    },
    get lag() { return lag; },
    get size() { return buf.length; },
    /** did any sample from the last `ms` of the sender's time pass the test? */
    some: (ms, test) => buf.some(s => s.t >= buf[buf.length - 1].t - ms && test(s)),
    last: () => buf[buf.length - 1],
    clear() { buf.length = 0; lag = 0; },
    /** the state at sender time `now - DELAY - lag`, or null before anything has arrived */
    read(now) {
      if (!buf.length) return null;
      const t = now - DELAY - lag;
      track.reads++;
      let i = buf.length - 1;
      while (i > 0 && buf[i - 1].t > t) i--;
      const b = buf[i], a = buf[i - 1];
      if (t >= b.t) {
        // nothing newer yet: carry on along the last velocity, briefly
        const dt = Math.min(0.2, (t - b.t) / 1000);
        if (dt > 0.02) track.extrapolated++;
        Object.assign(out, b); out.x += b.vx * dt; out.y += b.vy * dt; out.z += b.vz * dt;
        return out;
      }
      if (!a || t <= a.t) return Object.assign(out, a || b);
      const k = (t - a.t) / (b.t - a.t);
      Object.assign(out, k < 0.5 ? a : b);
      // a jump of metres between two samples is a teleport, not a walk
      if (Math.hypot(b.x - a.x, b.z - a.z) > 12) return Object.assign(out, b);
      for (const f of ['x', 'y', 'z', 'pitch', 'vx', 'vy', 'vz']) out[f] = a[f] + (b[f] - a[f]) * k;
      out.yaw = a.yaw + (((b.yaw - a.yaw) % TAU + TAU * 1.5) % TAU - Math.PI) * k;
      return out;
    },
  };
  return track;
}

// WebAudio with positional playback. Every sound id has a synthesized fallback.
let ctx = null, master = null, noiseBuf = null, lastStep = 0;
export const buffers = {};   // id -> [AudioBuffer] (filled by assets.js when files exist)
const pendingData = [];      // [id, index, ArrayBuffer] waiting for a context
let volume = 0.7, wind = null;
const GAIN = { shot_pistol: 0.55, shot_smg: 0.45, shot_ar: 0.55, shot_shotgun: 0.7, shot_dmr: 0.7, shot_sniper: 0.95, explosion: 0.85, reload: 0.5, reload_pistol: 0.5, pump: 0.45, shell: 0.45,
  step_grass: 0.28, step_hard: 0.3, impact_dirt: 0.4, impact_wood: 0.4, impact_metal: 0.35, hit: 0.45, kill: 0.5, pickup: 0.4, ui_click: 0.5, wind: 0.16 };

export function addSoundData(id, index, data) { pendingData.push([id, index, data]); }
/** Duration and peak of every file, for checking that nothing is silent. */
export async function inspectSounds() {
  const ac = new OfflineAudioContext(1, 1, 44100), out = {};
  for (const [id, i, data] of pendingData) {
    const b = await ac.decodeAudioData(data.slice(0));
    let peak = 0;
    for (const v of b.getChannelData(0)) if (Math.abs(v) > peak) peak = Math.abs(v);
    out[id + '#' + i] = [+b.duration.toFixed(2), +peak.toFixed(2)];
  }
  return out;
}
export function startWind() {
  if (!ctx || wind || !buffers.wind?.[0]) return;
  wind = ctx.createBufferSource(); wind.buffer = buffers.wind[0]; wind.loop = true;
  wind.loopStart = 0.05; wind.loopEnd = wind.buffer.duration - 0.05;
  const g = ctx.createGain(); g.gain.value = GAIN.wind;
  wind.connect(g); g.connect(master); wind.start();
}
/** A short band-passed swish for a bullet passing close by. */
export function whiz() {
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), p = ctx.createStereoPanner();
  s.buffer = noiseBuf; f.type = 'bandpass'; f.Q.value = 6;
  f.frequency.setValueAtTime(4200, t); f.frequency.exponentialRampToValueAtTime(900, t + 0.16);
  g.gain.setValueAtTime(0.001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.03); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
  p.pan.value = Math.random() * 1.6 - 0.8;
  s.connect(f); f.connect(g); g.connect(p); p.connect(master); s.start(t, Math.random() * 0.5); s.stop(t + 0.2);
}

export function unlockAudio() {
  try {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain(); master.gain.value = volume;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp); comp.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      for (const [id, i, data] of pendingData) ctx.decodeAudioData(data.slice(0)).then(b => { (buffers[id] ||= [])[i] = b; }).catch(() => {});
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  } catch { ctx = null; }
}
export function suspendAudio() { try { if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {}); } catch {} }

export function setListener(x, y, z, fx, fy, fz) {
  if (!ctx) return;
  const l = ctx.listener;
  if (l.positionX) {
    l.positionX.value = x; l.positionY.value = y; l.positionZ.value = z;
    l.forwardX.value = fx; l.forwardY.value = fy; l.forwardZ.value = fz;
    l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
  } else { l.setPosition(x, y, z); l.setOrientation(fx, fy, fz, 0, 1, 0); }
}

// id: [noise gain, filter Hz, duration, tone Hz, tone gain, range m]
const SYNTH = {
  shot_pistol: [0.7, 2600, 0.14, 180, 0.3, 220], shot_smg: [0.55, 3200, 0.1, 150, 0.25, 220],
  shot_ar: [0.8, 2200, 0.18, 110, 0.45, 320], shot_shotgun: [1.0, 1500, 0.35, 75, 0.6, 300],
  shot_dmr: [1.0, 1800, 0.45, 90, 0.55, 420], explosion: [1.2, 700, 1.1, 48, 0.9, 450],
  shot_sniper: [1.2, 1500, 0.9, 62, 0.75, 600],
  reload: [0.25, 5000, 0.06, 420, 0.08, 15], empty: [0.2, 6000, 0.03, 900, 0.05, 10],
  step_grass: [0.16, 700, 0.07, 0, 0, 35], step_hard: [0.18, 1600, 0.05, 0, 0, 40],
  impact_dirt: [0.2, 900, 0.08, 0, 0, 45], impact_wood: [0.2, 1800, 0.06, 0, 0, 45], impact_metal: [0.15, 6000, 0.07, 1500, 0.1, 55],
  kill: [0.1, 8000, 0.08, 1600, 0.3, 10], reload_pistol: [0.25, 5000, 0.06, 420, 0.08, 15], pump: [0.3, 3000, 0.1, 200, 0.1, 30],
  shell: [0.2, 4000, 0.05, 300, 0.08, 15], ui_click: [0.1, 6000, 0.03, 700, 0.15, 10], hit: [0.12, 8000, 0.04, 1300, 0.2, 10],
  headshot: [0.2, 8000, 0.05, 2100, 0.3, 10], hurt: [0.3, 900, 0.14, 120, 0.3, 20],
  pickup: [0.08, 6000, 0.05, 700, 0.2, 10], heal: [0.15, 1500, 0.4, 330, 0.12, 12],
  bounce: [0.2, 2500, 0.05, 260, 0.15, 40], zone: [0, 1000, 0.7, 392, 0.25, 10],
  chute: [0.6, 900, 0.5, 0, 0, 80], throw: [0.25, 1200, 0.18, 0, 0, 20],
};

// single events cut from the reload recordings, so each can be played on its own beat: [file id, from s, length s]
export const SLICES = {
  mag_out: ['reload', 0.1, 0.14], mag_in: ['reload', 0.89, 0.15], bolt: ['reload', 1.05, 0.36],
  pistol_out: ['reload_pistol', 0.5, 0.17], pistol_in: ['reload_pistol', 0.93, 0.14], pistol_slide: ['reload_pistol', 1.07, 0.24],
};
export function play(id, pos) {
  if (!ctx || ctx.state !== 'running') return;
  const [file = id, from = 0, length] = SLICES[id] || [];
  id = file;
  const def = SYNTH[id] || SYNTH.pickup;
  // the sniper is the marksman recording pitched down, with two dulled echoes after it
  const boom = id === 'shot_sniper', pitch = boom ? 0.72 : 1;
  const [ng, hz, dur, tone, tg, range] = def;
  let out = master;
  const t = ctx.currentTime;
  if (pos) {
    const L = ctx.listener, lx = L.positionX ? L.positionX.value : 0, lz = L.positionZ ? L.positionZ.value : 0;
    const dist = Math.hypot(pos.x - lx, pos.z - lz);
    if (dist > range) return;
    const isStep = id.startsWith('step');
    if (isStep && t - lastStep < 0.06) return;
    if (isStep) lastStep = t;
    const p = ctx.createPanner();
    p.panningModel = 'equalpower'; p.distanceModel = 'inverse';
    p.refDistance = Math.max(2, range * 0.04); p.rolloffFactor = 1.1; p.maxDistance = range;
    if (p.positionX) { p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z; }
    else p.setPosition(pos.x, pos.y, pos.z);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = Math.max(500, 16000 - dist * 70);
    lp.connect(p); p.connect(master); out = lp;
    setTimeout(() => { lp.disconnect(); p.disconnect(); }, (dur + 3.8) * 1000);
  }
  const list = buffers[boom ? 'shot_dmr' : id];
  if (list?.length) {
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = list[Math.random() * list.length | 0]; s.playbackRate.value = (0.96 + Math.random() * 0.08) * pitch;
    g.gain.value = GAIN[id] ?? 0.5;
    s.connect(g); g.connect(out);
    if (length) s.start(t, from, length); else s.start(t);
    if (boom) for (const [delay, level, hz] of [[0.11, 0.42, 900], [0.34, 0.2, 500]]) {
      const e = ctx.createBufferSource(), f = ctx.createBiquadFilter(), v = ctx.createGain();
      e.buffer = s.buffer; e.playbackRate.value = 0.5; f.type = 'lowpass'; f.frequency.value = hz; v.gain.value = level;
      e.connect(f); f.connect(v); v.connect(out); e.start(t + delay);
    }
    return;
  }
  if (ng) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf; f.type = 'lowpass'; f.frequency.setValueAtTime(hz, t); f.frequency.exponentialRampToValueAtTime(Math.max(120, hz * 0.2), t + dur);
    g.gain.setValueAtTime(ng, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(out); s.start(t, Math.random() * 0.4); s.stop(t + dur);
  }
  if (tg) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = id === 'zone' ? 'sine' : 'triangle'; o.frequency.setValueAtTime(tone, t);
    o.frequency.exponentialRampToValueAtTime(tone * (id === 'pickup' ? 1.6 : 0.5), t + dur);
    g.gain.setValueAtTime(tg, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur);
  }
}

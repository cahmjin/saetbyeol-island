// Boot, match flow and the frame loop.
import * as THREE from 'three';
import { sunDir } from './nature.js';
import { preload, getTerrainMaterials, getSky, playSound, getCharacter, failed, MANIFEST } from './assets.js';
import { unlockAudio, suspendAudio, setListener, startWind, whiz, inspectSounds } from './audio.js';
import { buildTerrain, heightAt, LOCATIONS } from './terrain.js';
import { buildWorld, BUILDINGS } from './world.js';
import { createCombatant, resetCombatant } from './character.js';
import { projectiles, grenades, initGrenades, updateProjectiles, updateGrenades, applyDamage, makeGun, forward, shoot, gunOf, WEAPONS } from './combat.js';
import { createFx } from './fx.js';
import * as loot from './loot.js';
import { createZone } from './zone.js';
import { createBots, updateBots, updateBotVisuals, botHear, botHurt } from './bots.js';
import { createPlayerControl } from './player.js';
import { createHud } from './hud.js';
import { createPost } from './post.js';
import { createBlobs } from './blobs.js';
import { createPlane } from './plane.js';
import { createBlood } from './blood.js';
import { dressSea } from './sea.js';
import { clamp, rand } from './util.js';

const $ = id => document.getElementById(id);
const show = (id, on) => $(id).classList.toggle('off', !on);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('saetbyeol.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('saetbyeol.' + k, JSON.stringify(v)); } catch {} },
};
const tick = () => new Promise(r => setTimeout(r, 30));

let control_env = null;
async function boot() {
  await preload((done, total) => {
    const pct = Math.round(done / total * 100);
    $('loadFill').style.width = pct + '%'; $('loadText').textContent = `섬의 자산을 불러오는 중 ${pct}%`;
  });
  $('loadText').textContent = '섬을 만드는 중';
  await tick();
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.98;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.autoClear = false;
  let pixelRatio = Math.min(2, devicePixelRatio || 1);
  const maxRatio = pixelRatio;
  renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight);
  const canvas = renderer.domElement;
  document.body.prepend(canvas);

  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.08, 1800);
  camera.rotation.order = 'YXZ';
  const sky = getSky();
  sunDir.value.copy(sky.sunDirection);
  scene.add(sky.object3D);
  if (sky.background) {
    scene.background = sky.background; scene.environment = sky.environment;
    scene.backgroundIntensity = sky.backgroundIntensity; scene.environmentIntensity = sky.environmentIntensity;
  }
  // haze leans towards the blue of the sky above the horizon
  scene.fog = new THREE.FogExp2(sky.fogColor.clone().lerp(new THREE.Color(0.36, 0.47, 0.64), 0.4), 0.0026);
  // a stronger sun against a weaker fill, so shapes read and shadows have weight
  const fill = sky.environment ? 0.72 : 1;
  scene.add(new THREE.HemisphereLight(sky.hemiSky, sky.hemiGround, sky.hemiIntensity * fill));
  const sun = new THREE.DirectionalLight(sky.sunColor, sky.sunIntensity * (sky.environment ? 1.28 : 1));
  const SHADOW_HALF = 55, SHADOW_MAP = Math.min(3072, renderer.capabilities.maxTextureSize);
  sun.castShadow = true; sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
  Object.assign(sun.shadow.camera, { left: -SHADOW_HALF, right: SHADOW_HALF, top: SHADOW_HALF, bottom: -SHADOW_HALF, near: 1, far: 400 });
  sun.shadow.bias = -0.00022; sun.shadow.normalBias = 0.035;
  scene.add(sun, sun.target);
  /** auto quality trades shadow resolution together with ambient occlusion */
  const setShadowSize = size => {
    if (sun.shadow.mapSize.x === size) return;
    sun.shadow.mapSize.set(size, size); sun.shadow.map?.dispose(); sun.shadow.map = null;
  };

  if (sky.environment) { control_env = { map: sky.environment, intensity: sky.environmentIntensity }; }
  const mats = getTerrainMaterials();
  const terrain = buildTerrain(mats);
  scene.add(terrain.group);
  dressSea(terrain.water, sky, scene.fog);
  await tick();
  const world = buildWorld(mats);
  scene.add(world.group);
  initGrenades(scene);
  const fx = createFx(scene, camera), zone = createZone(scene), bots = createBots(scene), control = createPlayerControl(scene), hud = createHud(terrain.canvas);
  const player = createCombatant(0, '나', true);
  const post = createPost(renderer, scene, camera), blobs = createBlobs(scene, 24);
  if (control_env) { control.vm.environment = control_env.map; control.vm.environmentIntensity = control_env.intensity * 0.6; }

  const plane = createPlane();
  plane.visible = false; scene.add(plane);

  const blood = createBlood(scene);
  blood.set(store.get('blood', true) !== false);

  const G = {
    blood,
    player, chars: [player, ...bots.list], bots, zone, fx, control, hud, camera, scene, renderer, heightAt,
    state: 'title', paused: false, testing: false, god: false, spectating: false, over: false,
    time: 0, matchTime: 0, frame: 0, alive: 24, botDamageScale: 0.7, flight: null, overT: 0, history: [],
    sens: clamp(store.get('sens', 1), 0.2, 3),
    /** Bot-on-bot damage multiplier that keeps the survivor count on a match-length curve. */
    pace() {
      const curve = [[0, 24], [60, 22], [150, 18], [240, 13], [320, 9], [390, 6], [450, 3], [500, 1]];
      let want = 1;
      for (let i = 1; i < curve.length; i++) if (G.matchTime < curve[i][0]) {
        const [a, x] = curve[i - 1], [b, y] = curve[i];
        want = x + (y - x) * (G.matchTime - a) / (b - a);
        break;
      }
      const lead = G.alive - want;
      return lead > 2 ? 1 : lead > 0 ? 0.7 : lead > -2 ? 0.3 : 0.08;
    },
    noise: (source, range) => source && botHear(G, source, range),
    onBotHurt: (victim, attacker) => botHurt(G, victim, attacker),
    onPlayerHurt: (amount, from) => { hud.hurt(from); if (amount > 0.5) control.hurt(player, amount, from); if (amount > 2) playSound('hurt'); },
    onPlayerHit: (part, killed) => { hud.marker(part === 'head', killed); playSound(killed ? 'kill' : part === 'head' ? 'headshot' : 'hit'); },
    onNearMiss: () => whiz(),
    /** footstep set for the ground under a position */
    surface(p) {
      if (p.y > heightAt(p.x, p.z) + 0.12) return 'step_hard';
      return BUILDINGS.some(b => Math.hypot(b.x - p.x, b.z - p.z) < Math.min(b.w, b.d) / 2) ? 'step_hard' : 'step_grass';
    },
    onLanded: () => { G.toast('착지했습니다. 건물 안에서 장비를 찾으세요'); },
    toast: msg => hud.toast(msg),
    kill(victim, attacker, weapon, part) {
      victim.alive = false; victim.diedAt = G.time; victim.survived = G.matchTime;
      victim.rank = G.alive; G.alive--;
      loot.dropBox(victim);
      victim.air = victim.chute = false;
      blood.death(victim);
      const by = attacker && attacker !== victim ? attacker : null;
      if (by) by.kills++;
      hud.feed(by ? `${by.name}  ▸  ${victim.name}  (${weapon}${part === 'head' ? ' · 헤드샷' : ''})` : `${victim.name}  탈락  (${weapon || '사고'})`, by === player || victim === player);
      G.history.push({ t: +G.matchTime.toFixed(1), alive: G.alive, victim: victim.name, by: by?.name || weapon });
      if (by === player) G.toast(`${victim.name} 처치`);
      if (victim === player) G.overT = 2.2;
      else if (G.alive === 1 && player.alive && !G.spectating) G.overT = 1.5;
      if (G.alive <= 1) G.winner = G.chars.find(c => c.alive && !(G.spectating && c === player))?.name;
    },
  };

  function newMatch({ skipDrop = false } = {}) {
    const a = rand(0, Math.PI * 2), off = rand(-90, 90), R = 300;
    const nx = -Math.sin(a) * off, nz = Math.cos(a) * off;
    G.flight = { x0: nx - Math.cos(a) * R, z0: nz - Math.sin(a) * R, x1: nx + Math.cos(a) * R, z1: nz + Math.sin(a) * R, y: 190, duration: 14 };
    Object.assign(G, { state: 'plane', paused: false, over: false, time: 0, matchTime: 0, alive: 24, overT: 0, winner: null, god: false, spectating: false });
    G.history = []; G.climbs = G.stairStuck = 0;
    for (const p of projectiles) p.active = false;
    for (const g of grenades) { g.active = false; g.mesh.visible = false; }
    resetCombatant(player); player.air = true; player.pos.set(G.flight.x0, G.flight.y, G.flight.z0);
    player.yaw = Math.atan2(-Math.cos(a), -Math.sin(a)); player.pitch = -0.35;
    control.reset(); control.eye = 1.62; hud.reset(); fx.clear(); blood.clear(); zone.reset();
    loot.spawnLoot(scene);
    bots.reset(G.flight);
    plane.visible = true;
    for (const id of ['title', 'over', 'pause']) show(id, false);
    show('hud', true);
    if (skipDrop) {
      for (const c of bots.list) { c.ai.jumpT = -100; c.ai.airT = 1; }
      jump();
      const v = LOCATIONS[1];
      player.pos.set(v.x, heightAt(v.x, v.z), v.z); player.air = false; player.pitch = 0; player.grounded = true;
    }
  }
  function jump() {
    if (G.state !== 'plane') return;
    G.state = 'play'; player.vel.set(0, -5, 0);
    plane.userData.t = 0;
  }

  function sim(dt) {
    if (G.state !== 'plane' && G.state !== 'play') return;
    G.time += dt; G.matchTime += dt; G.frame++;
    const f = G.flight;
    const k = G.matchTime / f.duration;
    plane.position.set(f.x0 + (f.x1 - f.x0) * k, f.y + 3, f.z0 + (f.z1 - f.z0) * k);
    plane.rotation.y = Math.atan2(-(f.x1 - f.x0), -(f.z1 - f.z0));
    plane.visible = k < 1.6;
    if (G.state === 'plane') {
      player.pos.set(plane.position.x, f.y, plane.position.z);
      if (k >= 0.93) jump();
    } else control.update(G, dt);
    updateBots(G, dt);
    updateProjectiles(G, dt);
    updateGrenades(G, dt);
    zone.update(G, dt);
    if (G.overT > 0 && (G.overT -= dt) <= 0) finish();
  }

  function finish() {
    G.state = 'over'; G.over = true;
    const won = player.alive;
    const rank = won ? 1 : player.rank, time = won ? G.matchTime : player.survived;
    const best = store.get('best', null);
    const record = !best || rank < best.rank || (rank === best.rank && player.kills > best.kills);
    const next = { rank: Math.min(rank, best?.rank ?? 99), kills: Math.max(player.kills, best?.kills ?? 0), damage: Math.max(Math.round(player.damage), best?.damage ?? 0), wins: (best?.wins ?? 0) + (won ? 1 : 0) };
    store.set('best', next);
    $('overTitle').textContent = won ? '최후의 1인' : '탈락';
    $('overRank').textContent = `#${rank} / 24`;
    $('stKills').textContent = player.kills;
    $('stDamage').textContent = Math.round(player.damage);
    $('stTime').textContent = `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`;
    $('record').textContent = record ? '개인 최고 기록 경신' : `최고 순위 #${next.rank} · 최다 처치 ${next.kills}`;
    hud.toggleMap(false); hud.toggleInventory(false);
    show('hud', false); show('over', true);
    control.lmb = control.rmb = false;
    try { document.exitPointerLock?.(); } catch {}
  }

  // ---------------------------------------------------------------- rendering
  const camPos = new THREE.Vector3(), fwd = new THREE.Vector3();
  let shownScope = false;
  function render(dt) {
    if (G.state === 'title' || G.state === 'loading') {
      const t = performance.now() * 0.00003, v = LOCATIONS[1];
      camera.position.set(v.x + Math.cos(t) * 120, v.h + 46, v.z + Math.sin(t) * 120);
      camera.lookAt(v.x, v.h + 6, v.z);
    } else if (G.state === 'plane') {
      forward(player.yaw, player.pitch, fwd);
      camera.position.copy(plane.position).addScaledVector(fwd, -34); camera.position.y += 6;
      camera.rotation.set(player.pitch, player.yaw, 0);
      if (camera.fov !== 75) { camera.fov = 75; camera.updateProjectionMatrix(); }
    } else control.camera(G, camera, dt);
    camPos.copy(camera.position);
    bots.playerChute.visible = player.alive && player.chute && G.state === 'play';
    if (bots.playerChute.visible) {
      // the canopy swings with the body under it
      const s = control.feel.swing;
      bots.playerChute.position.set(player.pos.x, player.pos.y + 5.2, player.pos.z);
      bots.playerChute.rotation.set(s.pitch * 5, 0, s.roll * 5);
    }
    if (G.state !== 'title') { updateBotVisuals(G, dt, camPos); fx.update(dt); control.viewmodel(G, dt); }
    blood.update(G, dt, 1);
    if (plane.visible) plane.userData.update(G.matchTime, G.state !== 'plane' || G.matchTime > 1.5);
    world.update(camPos.x, camPos.y, camPos.z, camera.rotation.y, camera.rotation.x);
    loot.updateItemVisibility(camPos.x, camPos.z);
    sky.update(camera);
    terrain.water.position.y = Math.sin(performance.now() * 0.0009) * 0.07;
    // shadow frustum follows the viewer, snapped to texels to avoid shimmer
    setShadowSize(post.ao && pixelRatio >= 1 ? SHADOW_MAP : 2048);
    const texel = SHADOW_HALF * 2 / sun.shadow.mapSize.x;
    forward(camera.rotation.y, 0, fwd);
    const sx = Math.round((camPos.x + fwd.x * 34) / texel) * texel, sz = Math.round((camPos.z + fwd.z * 34) / texel) * texel;
    sun.target.position.set(sx, heightAt(sx, sz), sz);
    // riding with the transport, the shadow map goes up with it, so that it shades itself
    if (plane.visible && camPos.y > 120 && camPos.distanceTo(plane.position) < 90) sun.target.position.copy(plane.position);
    sun.position.copy(sun.target.position).addScaledVector(sky.sunDirection, 180);
    scene.fog.density = camPos.y > 80 ? 0.0017 : 0.0026;
    camera.getWorldDirection(fwd);
    setListener(camPos.x, camPos.y, camPos.z, fwd.x, fwd.y, fwd.z);
    blobs.update(G.state === 'title' ? [] : bots.list, camPos);
    renderer.setRenderTarget(null);
    renderer.clear();
    // high over the ground (the drop) the depth buffer is too coarse for occlusion
    post.aloft = camPos.y - heightAt(camPos.x, camPos.z) > 18;
    post.render();
    if (G.state === 'play') { renderer.clearDepth(); renderer.render(control.vm, control.vmCam); }
    if (G.state === 'play' || G.state === 'plane') hud.update(G, dt);
  }

  // ---------------------------------------------------------------- input, pause, resolution
  const wantsInput = () => (G.state === 'plane' || G.state === 'play') && !G.paused;
  function pause(msg = '') {
    if (G.state !== 'plane' && G.state !== 'play' || G.testing) return;
    G.paused = true; $('lockMsg').textContent = msg;
    control.lmb = control.rmb = false; control.cooking = -1; control.ads = 0; control.scopeK = 0;
    for (const k in control.keys) control.keys[k] = false;
    show('pause', true); suspendAudio();
  }
  function resume() { G.paused = false; show('pause', false); }
  function requestLock() {
    const refused = () => { pause('마우스를 잠글 수 없습니다. 화면을 다시 클릭해 주세요.'); };
    try {
      const r = canvas.requestPointerLock();
      r?.catch?.(refused);
    } catch { refused(); }
  }
  function begin(restart) {
    unlockAudio();
    playSound('ui_click');
    setTimeout(startWind, 400);
    if (restart) newMatch();
    requestLock();
  }
  $('title').addEventListener('click', () => begin(true));
  $('over').addEventListener('click', () => begin(true));
  $('pause').addEventListener('click', e => { if (e.target.closest('.panel')) return; unlockAudio(); requestLock(); });
  canvas.addEventListener('click', () => { if (wantsInput() && !G.testing && document.pointerLockElement !== canvas) requestLock(); });
  document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement === canvas) resume(); else pause(); });
  document.addEventListener('pointerlockerror', () => pause('마우스를 잠글 수 없습니다. 화면을 다시 클릭해 주세요.'));
  document.addEventListener('mousemove', e => {
    if (!wantsInput() || document.pointerLockElement !== canvas) return;
    control.look(player, clamp(e.movementX, -300, 300), clamp(e.movementY, -300, 300), G.sens);
  });
  document.addEventListener('mousedown', e => { if (wantsInput() && (document.pointerLockElement === canvas || G.testing)) control.mouse(player, e.button, true); });
  document.addEventListener('mouseup', e => control.mouse(player, e.button, false));
  document.addEventListener('contextmenu', e => e.preventDefault());
  addEventListener('keydown', e => {
    if (G.state !== 'plane' && G.state !== 'play') return;
    if (['Tab', 'Space'].includes(e.code) || e.ctrlKey) e.preventDefault();
    if (e.code === 'Escape' && G.testing) return;
    if (G.paused || e.repeat) return;
    if (e.code === 'KeyM') { hud.toggleMap(); return; }
    if (e.code === 'Tab') { hud.toggleInventory(); return; }
    if (G.state === 'plane') { if (e.code === 'Space' || e.code === 'KeyF') jump(); return; }
    control.key(G, e.code, true);
  });
  addEventListener('keyup', e => { if (G.state === 'play' && !G.paused) control.key(G, e.code, false); else control.keys[e.code] = false; });
  addEventListener('blur', () => { for (const k in control.keys) control.keys[k] = false; control.lmb = control.rmb = false; });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { pause(); suspendAudio(); } });
  addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
  $('sens').value = G.sens; $('sensVal').textContent = G.sens.toFixed(2);
  $('sens').addEventListener('input', e => { G.sens = +e.target.value; $('sensVal').textContent = G.sens.toFixed(2); store.set('sens', G.sens); });
  const bloodButton = () => { $('blood').textContent = blood.enabled ? '켬' : '끔'; $('blood').classList.toggle('on', blood.enabled); };
  $('blood').addEventListener('click', () => { blood.set(!blood.enabled); store.set('blood', blood.enabled); bloodButton(); if (G.state !== 'title') render(0); });
  bloodButton();
  const best = store.get('best', null);
  if (best) $('bestLine').textContent = `최고 순위 #${best.rank} · 최다 처치 ${best.kills} · 우승 ${best.wins}회`;

  let last = performance.now(), avg = 16, adjustT = 0, aoDrops = 0;
  /** ambient occlusion is dropped first and restored last; resolution covers the rest */
  function adaptQuality(ms) {
    let next = pixelRatio;
    if (ms > 22) { if (post.ao) { post.ao = false; aoDrops++; } else next = Math.max(0.6, pixelRatio - 0.15); }
    else if (ms < 17.5) { if (pixelRatio < maxRatio) next = Math.min(maxRatio, pixelRatio + 0.1); else if (!post.ao && aoDrops < 2) post.ao = true; }
    if (next !== pixelRatio) { pixelRatio = next; renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight); }
  }
  function frame(now) {
    requestAnimationFrame(frame);
    const raw = (now - last) / 1000; last = now;
    const dt = Math.min(raw, 0.05);
    if (!G.paused) { const n = dt > 0.022 ? 2 : 1; for (let i = 0; i < n; i++) sim(dt / n); }
    render(G.paused ? 0 : dt);
    // trade resolution for frame rate
    if (raw < 0.25 && !G.paused) {
      avg += (raw * 1000 - avg) * 0.05; adjustT += raw;
      if (adjustT > 2) {
        adjustT = 0;
        adaptQuality(avg);
      }
    }
  }
  show('loading', false); show('title', true);
  requestAnimationFrame(frame);

  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    const snapshot = c => ({ name: c.name, alive: c.alive, hp: +c.hp.toFixed(1), x: +c.pos.x.toFixed(2), y: +c.pos.y.toFixed(2), z: +c.pos.z.toFixed(2), air: c.air, gun: gunOf(c)?.def.id || null, mag: gunOf(c)?.mag ?? 0, kills: c.kills, state: c.ai?.state, far: c.ai?.far, stuck: c.ai?.stuck });
    window.__royale = {
      inspectSounds, failed, MANIFEST, getCharacter, G, loot, WEAPONS, makeGun, applyDamage, shoot, newMatch, post, adaptQuality,
      start(opts) { G.testing = true; newMatch(opts); },
      step(seconds, dt = 1 / 30) { for (let t = 0; t < seconds - 1e-9 && G.state !== 'over'; t += dt) sim(dt); return { t: +G.matchTime.toFixed(1), alive: G.alive, state: G.state }; },
      state() { return { state: G.state, t: G.matchTime, alive: G.alive, winner: G.winner, player: { ...snapshot(player), yaw: player.yaw, pitch: player.pitch, ammo: player.ammo, grounded: player.grounded, helmet: player.helmet, vest: player.vest, damage: player.damage }, zone: { phase: zone.phase, mode: zone.mode, t: zone.t, cur: zone.cur, next: zone.next }, bots: bots.list.map(snapshot) }; },
      look(yaw, pitch = 0) { player.yaw = yaw; player.pitch = pitch; },
      move(codes, seconds) { for (const k of codes) control.key(G, k, true); this.step(seconds); for (const k of codes) control.key(G, k, false); return snapshot(player); },
      fire(n = 1, ads = false) { control.rmb = ads; this.step(ads ? 0.4 : 0.05); for (let i = 0; i < n; i++) { control.lmb = true; control.pressed = true; this.step(1 / 30); control.lmb = false; this.step((gunOf(player)?.def.interval || 0.1) + 0.02); } },
      teleport(x, z, y) { player.air = player.chute = false; G.state = 'play'; player.pos.set(x, y ?? heightAt(x, z), z); player.vel.set(0, 0, 0); player.grounded = true; },
      setZonePhase(i) { zone.setPhase(i); },
      killBots(n = 1) { for (const c of bots.list.filter(b => b.alive).slice(0, n)) { applyDamage(G, c, null, 999, null, null, '시험'); } },
      god(v = true) { G.god = v; },
      spectate() { G.spectating = true; player.alive = false; player.pos.set(0, -500, 0); G.alive = bots.list.filter(b => b.alive).length; player.air = false; },
      give(id) { const slot = id === 'pistol' ? 2 : 0; player.slots[slot] = makeGun(id); player.cur = slot; player.ammo[WEAPONS[id].ammo] = 120; player.cooldown = 0; player.reloadT = 0; },
      render(dt = 1 / 60) { render(dt); },
      perf(frames = 60) {
        let sm = 0, rm = 0;
        for (let i = 0; i < frames; i++) {
          let t = performance.now(); sim(1 / 60); sm += performance.now() - t;
          t = performance.now(); render(1 / 60); renderer.getContext().finish(); rm += performance.now() - t;
        }
        renderer.info.autoReset = false; renderer.info.reset(); render(1 / 60);
        setTimeout(() => { renderer.info.autoReset = true; });
        return { simMs: +(sm / frames).toFixed(2), renderMs: +(rm / frames).toFixed(2), calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, pixelRatio, size: [innerWidth, innerHeight] };
      },
    };
  }
}

boot().catch(e => { console.error(e); $('loading').classList.add('off'); $('err').style.display = 'block'; });

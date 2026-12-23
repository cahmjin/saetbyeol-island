// DOM and canvas overlays.
import { LOCATIONS, ORIGIN, GS, GN } from './terrain.js';
import { BUILDINGS } from './world.js';
import { gunOf, AMMO_NAME } from './combat.js';
import { PHASES } from './zone.js';
import { clamp, angDiff } from './util.js';

const $ = id => document.getElementById(id);
const VIEW = 330; // the full map shows [-VIEW, VIEW]

export function createHud(terrainCanvas) {
  const mapImg = document.createElement('canvas'); mapImg.width = mapImg.height = 1024;
  const g = mapImg.getContext('2d');
  const span = (GN - 1) * GS, src = terrainCanvas.width / span;
  g.fillStyle = '#4a6068'; g.fillRect(0, 0, 1024, 1024);
  g.drawImage(terrainCanvas, (-VIEW - ORIGIN) * src, (-VIEW - ORIGIN) * src, VIEW * 2 * src, VIEW * 2 * src, 0, 0, 1024, 1024);
  const M = v => (v + VIEW) / (VIEW * 2) * 1024;
  // water and buildings on top of the albedo
  const img = g.getImageData(0, 0, 1024, 1024);
  import('./terrain.js').then(({ heightAt }) => {
    for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
      if (heightAt(x / 1024 * VIEW * 2 - VIEW, y / 1024 * VIEW * 2 - VIEW) > 0.1) continue;
      const k = (y * 1024 + x) * 4; img.data[k] = 74; img.data[k + 1] = 96; img.data[k + 2] = 106;
    }
    g.putImageData(img, 0, 0);
    g.fillStyle = '#e4dccb'; g.strokeStyle = '#4b4438';
    for (const b of BUILDINGS) { g.save(); g.translate(M(b.x), M(b.z)); g.rotate(-b.yaw); const w = b.w / (VIEW * 2) * 1024, d = b.d / (VIEW * 2) * 1024; g.fillRect(-w / 2, -d / 2, w, d); g.strokeRect(-w / 2, -d / 2, w, d); g.restore(); }
  });

  const compass = $('compass').getContext('2d'), mini = $('minimap').getContext('2d'), big = $('bigmap').getContext('2d');
  const cache = new Map();
  const text = (id, v) => { if (cache.get(id) !== v) { cache.set(id, v); $(id).textContent = v; } };
  const style = (id, p, v) => { const k = id + p; if (cache.get(k) !== v) { cache.set(k, v); $(id).style.setProperty(p, v); } };
  const cls = (id, name, on) => { const k = id + '.' + name; if (cache.get(k) !== on) { cache.set(k, on); $(id).classList.toggle(name, on); } };
  const dmg = [];
  let toastT = 0, markT = 0, hurtT = 0, sideT = 0, sideFrom = null, mapOpen = false, invOpen = false;

  let G0 = null; // the canvas, while its colour is drained
  const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function circle(ctx, x, y, r, color, width, dash) {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []);
    ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, 6.3); ctx.stroke(); ctx.setLineDash([]);
  }
  function arrow(ctx, x, y, yaw, s) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(-yaw);
    ctx.fillStyle = '#ffd36a'; ctx.strokeStyle = '#1b1a14'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, -s); ctx.lineTo(s * 0.72, s * 0.8); ctx.lineTo(0, s * 0.35); ctx.lineTo(-s * 0.72, s * 0.8); ctx.closePath(); ctx.stroke(); ctx.fill();
    ctx.restore();
  }
  function drawMini(G) {
    const c = G.player, S = 220, range = 90, k = S / (range * 2), z = G.zone;
    mini.clearRect(0, 0, S, S);
    const src = 1024 / (VIEW * 2);
    mini.fillStyle = '#4a6068'; mini.fillRect(0, 0, S, S);
    mini.drawImage(mapImg, (c.pos.x - range + VIEW) * src, (c.pos.z - range + VIEW) * src, range * 2 * src, range * 2 * src, 0, 0, S, S);
    const P = (x, zz) => [S / 2 + (x - c.pos.x) * k, S / 2 + (zz - c.pos.z) * k];
    circle(mini, ...P(z.cur.x, z.cur.z), z.cur.r * k, '#8fc4f0', 3);
    circle(mini, ...P(z.next.x, z.next.z), z.next.r * k, '#fff', 1.5, [6, 4]);
    if (z.outside(c.pos, z.next)) {
      const [px, py] = P(z.next.x, z.next.z);
      mini.strokeStyle = 'rgba(255,255,255,.75)'; mini.setLineDash([3, 5]); mini.beginPath(); mini.moveTo(S / 2, S / 2); mini.lineTo(px, py); mini.stroke(); mini.setLineDash([]);
    }
    arrow(mini, S / 2, S / 2, c.yaw, 9);
  }
  function drawBig(G) {
    const c = G.player, S = big.canvas.width, k = S / (VIEW * 2), z = G.zone, P = v => (v + VIEW) * k;
    big.drawImage(mapImg, 0, 0, S, S);
    big.save(); big.beginPath(); big.rect(0, 0, S, S); big.moveTo(P(z.cur.x) + z.cur.r * k, P(z.cur.z)); big.arc(P(z.cur.x), P(z.cur.z), z.cur.r * k, 0, 6.3, true); big.fillStyle = 'rgba(40,70,105,.45)'; big.fill('evenodd'); big.restore();
    circle(big, P(z.cur.x), P(z.cur.z), z.cur.r * k, '#8fc4f0', 3);
    circle(big, P(z.next.x), P(z.next.z), z.next.r * k, '#fff', 2, [10, 6]);
    big.textAlign = 'center'; big.font = '600 17px "Apple SD Gothic Neo",sans-serif'; big.lineWidth = 4; big.strokeStyle = 'rgba(20,18,12,.8)'; big.fillStyle = '#f4eeda';
    for (const l of LOCATIONS) { big.strokeText(l.name, P(l.x), P(l.z) - l.r * k * 0.6); big.fillText(l.name, P(l.x), P(l.z) - l.r * k * 0.6); }
    if (G.state === 'plane') { const f = G.flight; big.strokeStyle = '#ffd36a'; big.setLineDash([4, 6]); big.lineWidth = 2; big.beginPath(); big.moveTo(P(f.x0), P(f.z0)); big.lineTo(P(f.x1), P(f.z1)); big.stroke(); big.setLineDash([]); }
    arrow(big, P(c.pos.x), P(c.pos.z), c.yaw, 11);
  }
  function drawCompass(G) {
    const c = G.player, W = 520;
    compass.clearRect(0, 0, W, 40);
    compass.textAlign = 'center'; compass.fillStyle = '#f2ecd8';
    const heading = ((-c.yaw * 180 / Math.PI) % 360 + 360) % 360;
    for (let a = Math.ceil((heading - 75) / 15) * 15; a <= heading + 75; a += 15) {
      const x = W / 2 + (a - heading) * 3.4, m = ((a % 360) + 360) % 360;
      const label = { 0: '북', 45: '북동', 90: '동', 135: '남동', 180: '남', 225: '남서', 270: '서', 315: '북서' }[m];
      compass.globalAlpha = 1 - Math.abs(a - heading) / 90;
      compass.font = label ? '700 15px "Apple SD Gothic Neo",sans-serif' : '12px sans-serif';
      compass.fillText(label ?? m, x, 18);
      compass.fillRect(x - 0.5, 24, 1, label ? 9 : 5);
    }
    compass.globalAlpha = 1;
    const z = G.zone;
    if (z.outside(c.pos, z.next)) {
      const to = Math.atan2(-(z.next.x - c.pos.x), -(z.next.z - c.pos.z)), off = -angDiff(c.yaw, to) * 180 / Math.PI;
      const x = W / 2 + clamp(off, -74, 74) * 3.4;
      compass.fillStyle = '#8fc4f0'; compass.beginPath(); compass.moveTo(x, 30); compass.lineTo(x + 6, 40); compass.lineTo(x - 6, 40); compass.fill();
    }
  }

  return {
    mapImg,
    get mapOpen() { return mapOpen; },
    toggleMap(v = !mapOpen) { mapOpen = v; cls('mapwrap', 'off', !v); },
    toggleInventory(v = !invOpen) { invOpen = v; cls('inventory', 'off', !v); },
    reset() { this.toggleMap(false); this.toggleInventory(false); $('feed').textContent = ''; dmg.length = 0; $('arcs').textContent = ''; $('scope').classList.add('off'); toastT = markT = hurtT = sideT = 0; cache.clear(); for (const id of ['bloodSide', 'lowHp']) $(id).style.opacity = 0; G0?.style.removeProperty('filter'); G0 = null; $('toast').textContent = ''; $('prompt').textContent = ''; $('airInfo').textContent = ''; },
    toast(msg) { text('toast', msg); toastT = 2.2; },
    feed(msg, mine) {
      const d = document.createElement('div'); d.textContent = msg; if (mine) d.className = 'mine';
      $('feed').prepend(d);
      while ($('feed').children.length > 5) $('feed').lastChild.remove();
    },
    marker(head, kill) { markT = kill ? 0.45 : 0.18; cls('marker', 'kill', kill); cls('marker', 'head', head && !kill); },
    hurt(from) {
      hurtT = 0.5; sideT = 0.9; sideFrom = from && { x: from.x, z: from.z };
      if (!from) return;
      if (dmg.length >= 4) { const old = dmg.shift(); old.el.remove(); }
      const el = document.createElement('div'); el.className = 'arc'; $('arcs').appendChild(el);
      dmg.push({ el, x: from.x, z: from.z, t: 1.3 });
    },
    update(G, dt) {
      const c = G.player, P = G.control, z = G.zone, gun = gunOf(c);
      toastT -= dt; markT -= dt; hurtT -= dt;
      style('toast', 'opacity', toastT > 0 ? '1' : '0');
      style('marker', 'opacity', markT > 0 ? '1' : '0');
      for (let i = dmg.length - 1; i >= 0; i--) {
        const d = dmg[i]; d.t -= dt;
        if (d.t <= 0) { d.el.remove(); dmg.splice(i, 1); continue; }
        const a = -angDiff(c.yaw, Math.atan2(-(d.x - c.pos.x), -(d.z - c.pos.z)));
        d.el.style.transform = `rotate(${a}rad)`; d.el.style.opacity = Math.min(1, d.t * 2);
      }
      text('hpVal', String(Math.ceil(c.hp)));
      style('hpFill', 'width', c.hp.toFixed(0) + '%');
      cls('vitals', 'low', c.hp <= 35);
      for (const k of ['helmet', 'vest']) text(k + 'Val', c[k].lvl ? `${c[k].lvl}단계 · ${Math.ceil(c[k].dur)}` : '없음');
      text('healCount', `붕대 ${c.bandages} · 구급상자 ${c.medkits} · 수류탄 ${c.grenades}`);
      text('ammo', gun ? String(gun.mag) : '-');
      text('reserve', gun ? '/ ' + c.ammo[gun.def.ammo] : '');
      text('gunName', gun ? gun.def.name : '맨손');
      text('fireMode', gun ? `${gun.def.auto ? '연사' : gun.def.perShell ? '펌프' : gun.def.bolt ? '볼트액션' : '단발'} · ${AMMO_NAME[gun.def.ammo]}${c.sight2x && (gun.def.id === 'ar' || gun.def.id === 'smg') ? ' · 2배율' : gun.def.scope ? ` · ${gun.def.zoom}배율` : ''}` : '');
      for (let i = 0; i < 3; i++) { text('slot' + i, `${i + 1}  ${c.slots[i] ? c.slots[i].def.name : '비어 있음'}`); cls('slot' + i, 'on', i === c.cur && !!c.slots[i]); }
      text('alive', String(G.alive)); text('kills', String(c.kills));
      const def = PHASES[z.phase];
      const out = !c.air && z.outside(c.pos);
      text('zoneText', z.mode === 'done' ? '마지막 구역' : z.mode === 'wait' ? `${z.phase + 1}단계 · ${fmt(z.t)} 뒤 구역 축소` : `${z.phase + 1}단계 · 구역 축소 중 ${fmt(z.t)}`);
      text('zoneWarn', out ? `구역 밖입니다 · 초당 ${def.dps} 피해` : z.outside(c.pos, z.next) ? `다음 구역까지 ${Math.round(Math.hypot(c.pos.x - z.next.x, c.pos.z - z.next.z) - z.next.r)}m` : '');
      cls('outside', 'off', !out);
      cls('hurtFlash', 'off', hurtT <= 0.3);
      // blood on the eyes, at the edges only: a flash on the side the hit came from, a slow pulse when badly hurt
      sideT -= dt;
      const blood = G.blood?.enabled && c.alive;
      if (blood && sideT > 0) {
        const a = sideFrom ? -angDiff(c.yaw, Math.atan2(-(sideFrom.x - c.pos.x), -(sideFrom.z - c.pos.z))) : null;
        const at = a === null ? '50% 112%' : `${(50 + Math.sin(a) * 58).toFixed(0)}% ${(50 - Math.cos(a) * 58).toFixed(0)}%`;
        style('bloodSide', 'background', `radial-gradient(ellipse 62% 70% at ${at}, rgba(105,0,0,.78), rgba(105,0,0,.28) 48%, transparent 72%)`);
      }
      style('bloodSide', 'opacity', blood && sideT > 0 ? Math.min(1, sideT * 1.8).toFixed(2) : '0');
      const low = blood ? clamp((35 - c.hp) / 25, 0, 1) : 0;
      style('lowHp', 'opacity', low > 0 ? (0.26 + low * 0.38 + Math.sin(G.time * (4 + low * 2)) * 0.1).toFixed(2) : '0');
      const canvas = G.renderer.domElement, drain = (1 - low * 0.4).toFixed(2);
      if (low > 0) { if (cache.get('drain') !== drain) { cache.set('drain', drain); canvas.style.filter = `saturate(${drain})`; G0 = canvas; } }
      else if (G0) { canvas.style.removeProperty('filter'); cache.delete('drain'); G0 = null; }
      const healing = c.healT > 0, reloading = c.reloadT > 0, cooking = P.cooking >= 0;
      cls('progress', 'off', !healing && !reloading && !cooking);
      if (healing || reloading || cooking) {
        const k = healing ? 1 - c.healT / c.healDur : reloading ? 1 - c.reloadT / c.reloadDur : P.cooking / 4;
        style('progressFill', 'width', (clamp(k, 0, 1) * 100).toFixed(0) + '%');
        text('progressText', healing ? (c.healType === 'medkit' ? '구급상자 사용 중' : '붕대 감는 중') : reloading ? '재장전' : '수류탄 신관 타는 중');
      }
      const scopeK = c.alive && !G.paused ? P.scopeK : 0;
      cls('scope', 'off', scopeK <= 0);
      cls('scope', 'sniper', !!gun?.def.bolt);
      style('scope', 'opacity', scopeK.toFixed(2));
      cls('cross', 'off', !c.alive || c.air || P.ads > 0.5 || !!mapOpen);
      if (gun) style('cross', '--gap', (6 + gun.def.hip * 4 + Math.hypot(c.vel.x, c.vel.z) * 1.5 + P.kick * 6).toFixed(0) + 'px');
      text('prompt', c.alive && !c.air ? P.prompt : '');
      text('airInfo', G.state === 'plane' ? 'SPACE를 눌러 원하는 곳에서 뛰어내리세요' : c.air ? `고도 ${Math.round(c.pos.y - G.heightAt(c.pos.x, c.pos.z))}m · ${c.chute ? '낙하산 하강' : 'W A S D 활공 · 아래를 보면 빨라집니다'}` : '');
      if (invOpen) {
        const rows = c.slots.map((s, i) => `${i + 1}. ${s ? `${s.def.name} (${s.mag}발)` : '비어 있음'}`);
        rows.push('', ...Object.keys(c.ammo).map(a => `${AMMO_NAME[a]}  ${c.ammo[a]}`), '', `붕대  ${c.bandages}`, `구급상자  ${c.medkits}`, `수류탄  ${c.grenades}`, `2배율 조준경  ${c.sight2x ? '장착' : '없음'}`,
          `방탄모  ${c.helmet.lvl ? c.helmet.lvl + '단계' : '없음'}`, `방탄조끼  ${c.vest.lvl ? c.vest.lvl + '단계' : '없음'}`);
        text('invBody', rows.join('\n'));
      }
      drawCompass(G);
      if ((G.frame & 1) === 0) drawMini(G);
      if (mapOpen) drawBig(G);
    },
    drawBig,
  };
}

// The multiplayer screens: the buttons on the title, the room lobby, name tags and the final standings.
import * as THREE from 'three';
import { cleanNick, MAX_HUMANS } from './netgame.js';
import { lineOfSight } from './physics.js';

const $ = id => document.getElementById(id);
const show = (id, on) => $(id).classList.toggle('off', !on);

export function createLobby({ G, net, store, show: showScreen, audio }) {
  const nick = () => { const v = cleanNick($('nick').value, ''); store.set('nick', v); return v; };
  $('nick').value = store.get('nick', '');
  $('nick').placeholder = '플레이어1';
  let busy = 0, tries = 0;
  const message = (text, seeking = false) => { $('netMsg').textContent = text; show('cancelBtn', seeking); };
  const loopback = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('loopback');

  async function open(kind, code) {
    if (busy || net.role) return;
    const mine = busy = ++tries;
    message(kind === 'create' ? '방을 만드는 중…' : `방 ${code} 찾는 중…`, kind === 'join');
    try {
      if (kind === 'create') await net.create(nick(), { loopback });
      else await net.join(code, nick(), { loopback });
      if (net.role === 'host') showRoom();
    } catch { /* the reason is already on screen */ }
    if (busy === mine) busy = 0;
  }
  function cancel() { busy = 0; net.leave(); message(''); }
  function join() {
    const code = $('code').value.trim().toUpperCase();
    if (!/^[A-Z]{5}$/.test(code)) return message('방 코드는 영문 5글자입니다.');
    open('join', code);
  }
  // nothing in the multiplayer box may start a solo game, which a click anywhere else on the title does
  $('netBox').addEventListener('click', e => e.stopPropagation());
  $('netBox').addEventListener('keydown', e => e.stopPropagation());
  $('cancelBtn').addEventListener('click', e => { e.stopPropagation(); cancel(); });
  $('hostBtn').addEventListener('click', () => { audio(); open('create'); });
  $('joinBtn').addEventListener('click', () => { audio(); join(); });
  $('code').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });

  $('lobby').addEventListener('click', e => e.stopPropagation());
  $('leaveBtn').addEventListener('click', () => net.leave());
  $('startBtn').addEventListener('click', () => { audio(); if (!net.start()) message2('혼자서는 봇 채우기를 켜야 시작할 수 있습니다.'); });
  $('fillBtn').addEventListener('click', () => net.setFill(!net.lobby.fill));
  $('copyBtn').addEventListener('click', () => {
    navigator.clipboard?.writeText($('link').value).then(() => message2('링크를 복사했습니다.'), () => { $('link').select(); message2('링크를 직접 복사해 주세요.'); });
  });
  const message2 = text => { $('lobbyMsg').textContent = text; };

  function refresh() {
    const L = net.lobby, host = net.host;
    $('roomCode').textContent = L.code;
    const url = new URL(location.href);
    url.searchParams.set('room', L.code);
    $('link').value = url.href;
    $('roster').textContent = '';
    for (const p of L.players) {
      const row = document.createElement('div');
      const name = document.createElement('span'), ping = document.createElement('span');
      name.textContent = p.nick + (p.host ? ' (방장)' : '') + (p.you || (p.host && host) ? ' · 나' : '');
      ping.textContent = p.host ? '' : p.ping == null ? '…' : `${p.ping} ms`;
      row.append(name, ping); $('roster').append(row);
    }
    $('count').textContent = `${L.players.length} / ${MAX_HUMANS}명`;
    show('startBtn', host); show('fillBtn', host);
    $('fillBtn').textContent = `빈자리 봇 채우기: ${L.fill ? '켬' : '끔'}`;
    $('startBtn').disabled = L.live;
    $('waitText').textContent = host ? '' : L.live ? '경기가 진행 중입니다. 다음 경기부터 참가합니다.' : '방장이 시작하기를 기다리는 중입니다.';
  }
  function showRoom() { refresh(); message(''); message2(''); showScreen('lobby'); }

  // ---------------------------------------------------------------- name tags and standings
  const tags = [], v = new THREE.Vector3();
  function nameTags(camera, on) {
    let n = 0;
    if (on) for (const c of G.bots.list) {
      if (!c.human || !c.alive || c.air) continue;
      const d = camera.position.distanceTo(c.pos);
      if (d > 30) continue;
      v.set(c.pos.x, c.pos.y + (c.crouch ? 1.55 : 2.05), c.pos.z);
      if (!lineOfSight(camera.position.x, camera.position.y, camera.position.z, v.x, v.y - 0.45, v.z)) continue;
      v.project(camera);
      if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) continue;
      const el = tags[n] ||= $('tags').appendChild(document.createElement('div'));
      el.textContent = c.name;
      el.style.left = ((v.x + 1) * 50).toFixed(2) + '%'; el.style.top = ((1 - v.y) * 50).toFixed(2) + '%';
      el.style.display = '';
      n++;
    }
    for (let i = n; i < tags.length; i++) tags[i].style.display = 'none';
  }
  function standings(list, me) {
    $('standings').textContent = '';
    for (const p of list || []) {
      const row = document.createElement('div');
      if (p.slot === me) row.className = 'me'; else if (p.h) row.className = 'human';
      for (const s of [`#${p.rank}`, p.n, `${p.k} 처치`, `${p.d} 피해`]) { const cell = document.createElement('span'); cell.textContent = s; row.append(cell); }
      $('standings').append(row);
    }
    show('standings', !!list);
  }

  // a shared link goes straight to the room
  const wanted = new URLSearchParams(location.search).get('room');
  return {
    refresh, showRoom, message, nameTags, standings, cancel,
    autoJoin() { if (wanted) { $('code').value = wanted.toUpperCase().slice(0, 5); join(); } },
  };
}

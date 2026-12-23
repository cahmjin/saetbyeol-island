// The shrinking safe area.
import * as THREE from 'three';
import { heightAt } from './terrain.js';
import { applyDamage } from './combat.js';
import { playSound } from './assets.js';
import { lerp } from './util.js';

export const PHASES = [
  { wait: 100, shrink: 45, r: 255, dps: 0.8 }, { wait: 65, shrink: 40, r: 155, dps: 1.6 }, { wait: 45, shrink: 35, r: 92, dps: 3 },
  { wait: 35, shrink: 30, r: 50, dps: 6 }, { wait: 28, shrink: 25, r: 22, dps: 10 }, { wait: 20, shrink: 30, r: 1, dps: 16 },
];

export function createZone(scene) {
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 96, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x8fb4d9, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, fog: false }));
  wall.renderOrder = 2; scene.add(wall);
  const z = {
    phase: 0, mode: 'wait', t: 0, tick: 0,
    cur: { x: 0, z: 0, r: 520 }, from: { x: 0, z: 0, r: 520 }, next: { x: 0, z: 0, r: 255 }, wall,
    reset() {
      Object.assign(z.cur, { x: 0, z: 0, r: 520 });
      z.setPhase(0);
    },
    setPhase(i) {
      z.phase = Math.min(i, PHASES.length - 1); z.mode = 'wait'; z.t = PHASES[z.phase].wait;
      Object.assign(z.from, z.cur);
      const r = PHASES[z.phase].r, slack = Math.max(0, z.cur.r - r);
      let x = z.cur.x, zz = z.cur.z;
      for (let k = 0; k < 60; k++) {
        const a = Math.random() * 6.283, d = Math.sqrt(Math.random()) * Math.min(slack, z.phase ? slack : 110);
        const px = z.cur.x + Math.cos(a) * d, pz = z.cur.z + Math.sin(a) * d;
        if (heightAt(px, pz) > 2 && Math.hypot(px, pz) < 260) { x = px; zz = pz; break; }
      }
      Object.assign(z.next, { x, z: zz, r });
    },
    outside: (p, c = z.cur) => Math.hypot(p.x - c.x, p.z - c.z) > c.r,
    update(G, dt) {
      const def = PHASES[z.phase];
      if (z.mode !== 'done') z.t -= dt;
      if (z.mode === 'wait' && z.t <= 0) { z.mode = 'shrink'; z.t = def.shrink; Object.assign(z.from, z.cur); playSound('zone'); }
      else if (z.mode === 'shrink') {
        const k = 1 - Math.max(0, z.t) / def.shrink;
        for (const p of ['x', 'z', 'r']) z.cur[p] = lerp(z.from[p], z.next[p], k);
        if (z.t <= 0) { if (z.phase < PHASES.length - 1) { z.setPhase(z.phase + 1); playSound('zone'); } else z.mode = 'done'; }
      }
      z.tick += dt;
      if (z.tick >= 0.5) {
        z.tick -= 0.5;
        const dps = z.mode === 'done' ? 30 : def.dps;
        for (const c of G.chars) if (c.alive && !c.air && z.outside(c.pos)) applyDamage(G, c, null, dps * 0.5, null, null, '구역');
      }
      z.sync();
    },
    sync() { wall.visible = z.cur.r < 420; wall.position.set(z.cur.x, 40, z.cur.z); wall.scale.set(z.cur.r, 160, z.cur.r); },
  };
  return z;
}

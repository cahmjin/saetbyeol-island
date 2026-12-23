// Combatant record shared by the player and the bots.
import * as THREE from 'three';
export function createCombatant(id, name, isPlayer) {
  const c = { id, name, isPlayer, pos: new THREE.Vector3(), vel: new THREE.Vector3(), radius: 0.35, height: 1.8 };
  resetCombatant(c);
  return c;
}
export function resetCombatant(c) {
  Object.assign(c, {
    yaw: 0, pitch: 0, hp: 100, alive: true, crouch: false, grounded: true, air: false, chute: false, height: 1.8,
    helmet: { lvl: 0, dur: 0 }, vest: { lvl: 0, dur: 0 }, slots: [null, null, null], cur: 2,
    ammo: { light: 0, medium: 0, heavy: 0, shell: 0 }, got: null, bandages: 0, medkits: 0, grenades: 0, sight2x: false,
    death: null, kills: 0, damage: 0, rank: 0, diedAt: 0, survived: 0, cooldown: 0, reloadT: 0, reloadDur: 1, healT: 0, healDur: 1, healType: '', lastShot: -9, lastHurt: -9,
  });
  c.vel.set(0, 0, 0);
}
export function startHeal(c) {
  if (c.healT > 0 || c.hp >= 100) return false;
  const type = c.medkits && (c.hp <= 40 || !c.bandages || c.hp >= 75) ? 'medkit' : c.bandages && c.hp < 75 ? 'bandage' : '';
  if (!type) return false;
  c.healType = type; c.healT = c.healDur = type === 'medkit' ? 6 : 3; c.reloadT = 0;
  return true;
}
/** Returns true on the tick the heal completes. */
export function tickHeal(c, dt) {
  if (c.healT <= 0) return false;
  c.healT -= dt;
  if (c.healT > 0) return false;
  c.healT = 0;
  if (c.healType === 'medkit') { c.medkits--; c.hp = 100; } else { c.bandages--; c.hp = Math.max(c.hp, Math.min(75, c.hp + 15)); }
  return true;
}

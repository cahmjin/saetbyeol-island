// Soft contact shadows under the characters.
import * as THREE from 'three';
import { groundAt } from './physics.js';

export function createBlobs(scene, count) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,0.62)'); grd.addColorStop(0.55, 'rgba(0,0,0,0.3)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }), count);
  mesh.frustumCulled = false; mesh.renderOrder = 1; scene.add(mesh);
  const M = new THREE.Matrix4(), P = new THREE.Vector3(), S = new THREE.Vector3(), Q = new THREE.Quaternion();
  return {
    update(chars, camPos) {
      let n = 0;
      for (const ch of chars) {
        if (ch.isPlayer || ch.air || !ch.model.object3D.visible || Math.hypot(ch.pos.x - camPos.x, ch.pos.z - camPos.z) > 90) continue;
        const y = ch.grounded || !ch.alive ? ch.pos.y : groundAt(ch.pos.x, ch.pos.z, ch.radius, ch.pos.y + 0.1);
        const r = ch.alive ? (ch.crouch ? 1.25 : 1) : 1.9;
        // a fallen soldier lies well ahead of where it stood
        const hips = !ch.alive && ch.model.bones?.Hips;
        if (hips) hips.getWorldPosition(P).setY(y + 0.03); else P.set(ch.pos.x, y + 0.03, ch.pos.z);
        M.compose(P, Q, S.set(r, 1, r));
        mesh.setMatrixAt(n++, M);
      }
      mesh.count = n; mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

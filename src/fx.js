// Pooled tracers, muzzle flashes, smoke, dust, sparks, chips, decals and explosions.
import * as THREE from 'three';
import { projectiles } from './combat.js';
import { groundAt } from './physics.js';
import { rand, rng, clamp } from './util.js';

function canvasTex(size, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const blob = (g, x, y, r, inner, outer) => {
  const grd = g.createRadialGradient(x, y, 0, x, y, r);
  grd.addColorStop(0, inner); grd.addColorStop(1, outer);
  g.fillStyle = grd; g.fillRect(x - r, y - r, r * 2, r * 2);
};

export function createFx(scene, camera) {
  const R = rng(5);
  const dotTex = canvasTex(32, g => blob(g, 16, 16, 16, '#fff', 'rgba(255,255,255,0)'));
  const smokeTex = canvasTex(128, g => { for (let i = 0; i < 26; i++) blob(g, 64 + (R() - 0.5) * 62, 64 + (R() - 0.5) * 62, 16 + R() * 20, 'rgba(255,255,255,0.3)', 'rgba(255,255,255,0)'); });
  const flashTex = canvasTex(128, g => {
    g.translate(64, 64);
    for (let i = 0; i < 9; i++) {
      const a = i / 9 * 6.283 + R() * 0.4, len = 28 + R() * 34;
      g.fillStyle = 'rgba(255,170,70,0.8)'; g.beginPath(); g.moveTo(Math.cos(a - 0.22) * 10, Math.sin(a - 0.22) * 10); g.lineTo(Math.cos(a) * len, Math.sin(a) * len); g.lineTo(Math.cos(a + 0.22) * 10, Math.sin(a + 0.22) * 10); g.fill();
    }
    blob(g, 0, 0, 30, 'rgba(255,250,225,1)', 'rgba(255,190,90,0)');
  });
  // 4 x 4 flipbook: a fireball that swells, breaks up and turns to soot
  const fireTex = canvasTex(512, g => {
    for (let f = 0; f < 16; f++) {
      const cx = (f % 4) * 128 + 64, cy = Math.floor(f / 4) * 128 + 64, k = f / 15, rad = 24 + 34 * Math.sqrt(k);
      g.save(); g.beginPath(); g.rect(cx - 64, cy - 64, 128, 128); g.clip();
      for (let i = 0; i < 36; i++) {
        const a = R() * 6.283, d = Math.sqrt(R()) * rad * 0.75, r = (10 + R() * 16) * (1 - k * 0.3), hot = clamp(1.15 - k * 1.3 - d / rad * 0.5 + R() * 0.2, 0, 1);
        const col = `${40 + 215 * Math.min(1, hot * 1.7) | 0},${34 + 210 * hot * hot | 0},${30 + 150 * hot ** 4 | 0}`;
        blob(g, cx + Math.cos(a) * d, cy + Math.sin(a) * d, Math.min(r, 62 - d), `rgba(${col},${1 - k * 0.5})`, `rgba(${col},0)`);
      }
      g.restore();
    }
  });
  const holeTex = canvasTex(64, g => {
    blob(g, 32, 32, 30, 'rgba(40,32,24,0.55)', 'rgba(40,32,24,0)');
    g.fillStyle = 'rgba(8,6,5,0.95)'; g.beginPath();
    for (let i = 0; i < 11; i++) { const a = i / 11 * 6.283, r = 7 + R() * 6; g.lineTo(32 + Math.cos(a) * r, 32 + Math.sin(a) * r); }
    g.fill();
  });
  const scorchTex = canvasTex(256, g => {
    blob(g, 128, 128, 110, 'rgba(10,8,6,0.85)', 'rgba(20,16,12,0)');
    for (let i = 0; i < 60; i++) { const a = R() * 6.283, d = 25 + R() * 85; blob(g, 128 + Math.cos(a) * d, 128 + Math.sin(a) * d, 5 + R() * 14, 'rgba(8,6,5,0.55)', 'rgba(8,6,5,0)'); }
  });

  // ---- particles
  function points(N, size, blending) {
    const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), vel = new Float32Array(N * 3), life = new Float32Array(N), grav = new Float32Array(N);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    const mesh = new THREE.Points(geo, new THREE.PointsMaterial({ size, map: dotTex, vertexColors: true, transparent: true, depthWrite: false, blending }));
    mesh.frustumCulled = false; scene.add(mesh);
    let next = 0;
    const c = new THREE.Color();
    return {
      emit(n, x, y, z, color, speed, ttl, g, nx = 0, ny = 0, nz = 0) {
        c.set(color);
        for (let i = 0; i < n; i++) {
          const k = next; next = (next + 1) % N;
          pos.set([x, y, z], k * 3);
          vel.set([(rand(-1, 1) + nx) * speed, (rand(-0.5, 1) + ny) * speed, (rand(-1, 1) + nz) * speed], k * 3);
          col.set([c.r, c.g, c.b], k * 3);
          life[k] = ttl * rand(0.6, 1.2); grav[k] = g;
        }
      },
      clear() { life.fill(0); pos.fill(-999); geo.attributes.position.needsUpdate = true; },
      update(dt) {
        for (let k = 0; k < N; k++) {
          if (life[k] <= 0) continue;
          if ((life[k] -= dt) <= 0) { pos[k * 3 + 1] = -999; continue; }
          vel[k * 3 + 1] -= grav[k] * dt;
          for (let q = 0; q < 3; q++) pos[k * 3 + q] += vel[k * 3 + q] * dt;
        }
        geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = true;
      },
    };
  }
  const grit = points(700, 0.07, THREE.NormalBlending), sparks = points(300, 0.09, THREE.AdditiveBlending);

  // ---- puffs of smoke and dust
  const puffs = Array.from({ length: 90 }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false }));
    s.visible = false; scene.add(s);
    return { s, t: 0, life: 1, v: new THREE.Vector3(), from: 0, to: 1, alpha: 1, delay: 0 };
  });
  let np = 0;
  function puff(x, y, z, color, from, to, life, alpha, vx = 0, vy = 0, vz = 0, delay = 0) {
    const p = puffs[np]; np = (np + 1) % puffs.length;
    p.s.position.set(x, y, z); p.s.material.color.set(color); p.s.material.rotation = Math.random() * 6.28;
    Object.assign(p, { t: 0, life, from, to, alpha, delay }); p.v.set(vx, vy, vz);
    p.s.visible = false;
  }

  // ---- solid chips: shell cases, splinters, debris
  const CN = 160;
  const chips = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), CN);
  chips.frustumCulled = false; scene.add(chips);
  const chip = Array.from({ length: CN }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), s: new THREE.Vector3(), floor: 0 }));
  let nc = 0;
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), C = new THREE.Color(), GONE = new THREE.Matrix4().makeScale(0, 0, 0);
  function toss(x, y, z, sx, sy, sz, color, vx, vy, vz, life) {
    const i = nc; nc = (nc + 1) % CN;
    const c = chip[i];
    c.life = life; c.p.set(x, y, z); c.v.set(vx, vy, vz); c.s.set(sx, sy, sz);
    c.r.set(rand(0, 6), rand(0, 6), rand(0, 6)); c.w.set(rand(-20, 20), rand(-20, 20), rand(-20, 20));
    c.floor = groundAt(x, z, 0.05, y + 0.2);
    chips.setColorAt(i, C.set(color)); chips.instanceColor.needsUpdate = true;
  }

  // ---- tracers: bright head fading to nothing
  const TN = projectiles.length, tpos = new Float32Array(TN * 6), tcol = new Float32Array(TN * 6);
  for (let i = 0; i < TN; i++) tcol.set([1, 0.82, 0.5, 0.12, 0.08, 0.04], i * 6);
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.BufferAttribute(tpos, 3).setUsage(THREE.DynamicDrawUsage));
  tg.setAttribute('color', new THREE.BufferAttribute(tcol, 3));
  const tracers = new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  tracers.frustumCulled = false; scene.add(tracers);

  // ---- decals
  const decalMat = map => new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const pool = (n, geo, mat) => Array.from({ length: n }, () => { const m = new THREE.Mesh(geo, mat); m.visible = false; scene.add(m); return m; });
  const holes = pool(90, new THREE.PlaneGeometry(0.13, 0.13), decalMat(holeTex));
  const scorches = pool(8, new THREE.PlaneGeometry(5, 5, 6, 6), decalMat(scorchTex));
  for (const d of scorches) d.geometry = d.geometry.clone();
  let nh = 0, ns = 0;
  const Z = new THREE.Vector3(0, 0, 1), nrm = new THREE.Vector3();

  // ---- muzzle flashes: two crossed blades along the barrel and a face-on star
  const flashMat = new THREE.MeshBasicMaterial({ map: flashTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const blade = new THREE.PlaneGeometry(0.55, 0.3).translate(0.2, 0, 0).rotateY(-Math.PI / 2);
  const star = new THREE.PlaneGeometry(0.42, 0.42);
  const makeFlash = () => {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(blade, flashMat), new THREE.Mesh(blade, flashMat), new THREE.Mesh(star, flashMat));
    g.children[1].rotation.z = Math.PI / 2;
    g.visible = false;
    return g;
  };
  const flashes = Array.from({ length: 16 }, () => {
    const g = makeFlash(); scene.add(g);
    return { g, t: 0 };
  });
  let nf = 0;
  const lights = [0, 1].map(() => { const l = new THREE.PointLight(0xffb45a, 0, 14, 1.8); scene.add(l); return l; });
  let nl = 0;
  const light = (x, y, z, power, range) => { const l = lights[nl]; nl ^= 1; l.position.set(x, y, z); l.intensity = power; l.distance = range; };
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTex, color: 0xffd29a, blending: THREE.AdditiveBlending, depthWrite: false }));
  glow.visible = false; scene.add(glow);
  let glowT = 0;
  const balls = Array.from({ length: 4 }, () => {
    const map = fireTex.clone(); map.repeat.set(0.25, 0.25);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false }));
    s.visible = false; scene.add(s);
    return { s, map, t: 9 };
  });
  let nb = 0;
  let shake = 0;
  const F = new THREE.Vector3();

  const WOOD = new Set(['trunk', 'crate', 'fence', 'stair', 'floor', 'furniture', 'deck', 'hay', 'roof']);

  return {
    makeFlash, smokeTex,
    get shake() { return shake; },
    /** aim: barrel direction; side: its right-hand vector */
    muzzle(x, y, z, own, aim, side) {
      // the player's own flash is drawn with the viewmodel, on the barrel
      if (!own) {
        const f = flashes[nf]; nf = (nf + 1) % flashes.length;
        f.g.position.set(x, y, z); f.g.lookAt(F.set(x, y, z).add(aim)); f.g.rotateZ(Math.random() * 6.28);
        f.g.scale.setScalar(1.15 * rand(0.8, 1.2)); f.g.visible = true; f.t = 0.045;
        puff(x + aim.x * 0.15, y + 0.02, z + aim.z * 0.15, 0xb9b4aa, 0.2, 0.9, 0.55, 0.32, aim.x * 0.6, 0.35, aim.z * 0.6);
      }
      light(x, y, z, own ? 6 : 14, 12);
      // spent case out of the right side
      const back = own ? 0.3 : 0.45, out = own ? 0.14 : 0, k = own ? 0.55 : 1;
      toss(x - aim.x * back + side.x * out, y - aim.y * back - out * 0.5, z - aim.z * back + side.z * out, 0.013 * k, 0.013 * k, 0.038 * k, 0xb8913f,
        side.x * rand(1.6, 2.8) - aim.x * 0.3, rand(0.8, 1.6), side.z * rand(1.6, 2.8) - aim.z * 0.3, 2.5);
    },
    /** dust off cloth where a round lands on someone */
    hit(x, y, z) { puff(x, y, z, 0xa79a84, 0.12, 0.55, 0.45, 0.75, 0, 0.25, 0); grit.emit(6, x, y, z, 0x5a5142, 1.4, 0.3, 9); },
    /** a round on armour: sparks off the plate and a puff of webbing dust; without armour (blood switched off), dust alone */
    armour(x, y, z, dx, dy, dz, plate) {
      if (plate) sparks.emit(9, x, y, z, 0xffc37a, 3.2, 0.18, 10, -dx, -dy, -dz);
      puff(x, y, z, 0xa79a84, 0.1, 0.45, 0.4, 0.6, -dx * 0.4, 0.2, -dz * 0.4);
      grit.emit(5, x, y, z, 0x5a5142, 1.4, 0.3, 9);
    },
    impact(x, y, z, nx, ny, nz, kind) {
      const push = (color, from, to, life, alpha, speed) => puff(x + nx * 0.06, y + ny * 0.06, z + nz * 0.06, color, from, to, life, alpha, nx * speed, ny * speed + 0.3, nz * speed);
      if (kind === 'metal') {
        sparks.emit(16, x, y, z, 0xffc066, 4.5, 0.28, 12, nx, ny, nz);
        push(0x9a9a98, 0.06, 0.35, 0.35, 0.35, 0.5);
      } else if (WOOD.has(kind)) {
        for (let i = 0; i < 6; i++) toss(x, y, z, 0.012, 0.01, rand(0.04, 0.1), 0x9c7a4e, nx * 2 + rand(-1.4, 1.4), ny * 2 + rand(0, 2), nz * 2 + rand(-1.4, 1.4), 1.6);
        push(0xa88c66, 0.08, 0.5, 0.4, 0.55, 0.8);
      } else {
        const soil = kind === 'ground' || kind === 'sandbag';
        grit.emit(soil ? 14 : 8, x, y, z, soil ? 0x6e5c40 : 0x8d877c, 2.2, 0.45, 10, nx, ny, nz);
        push(soil ? 0x9c8a66 : 0xb4ada0, 0.14, soil ? 1.0 : 0.7, soil ? 0.8 : 0.55, 0.7, 0.9);
      }
      if (kind !== 'trunk' && kind !== 'rock') {
        const d = holes[nh]; nh = (nh + 1) % holes.length;
        d.position.set(x + nx * 0.012, y + ny * 0.012, z + nz * 0.012);
        d.quaternion.setFromUnitVectors(Z, nrm.set(nx, ny, nz)); d.visible = true;
      }
    },
    explosion(x, y, z) {
      const floor = groundAt(x, z, 0.1, y + 0.2);
      light(x, y + 1, z, 90, 30);
      glow.position.set(x, y + 0.8, z); glow.scale.setScalar(10); glow.visible = true; glowT = 0.1;
      for (let i = 0; i < 2; i++) {
        const b = balls[nb]; nb = (nb + 1) % balls.length;
        b.t = -i * 0.05; b.s.position.set(x + rand(-0.4, 0.4), y + 0.9 + i * 0.7, z + rand(-0.4, 0.4)); b.s.scale.setScalar(6 - i * 1.3); b.s.material.rotation = rand(0, 6);
      }
      // dirt ring, then a column that keeps climbing
      for (let i = 0; i < 10; i++) { const a = i * 0.628; puff(x, floor + 0.3, z, 0x8b7a5b, 0.8, 3, 1.4, 0.65, Math.cos(a) * 3.5, 0.3, Math.sin(a) * 3.5); }
      for (let i = 0; i < 14; i++) puff(x + rand(-0.5, 0.5), floor + 0.5 + i * 0.12, z + rand(-0.5, 0.5), i < 5 ? 0x3d372f : 0x65605a, 1.2, rand(3, 4.6), rand(2.4, 4), 0.95, rand(-0.3, 0.3), rand(0.8, 2.2), rand(-0.3, 0.3), 0.08 + i * 0.05);
      for (let i = 0; i < 26; i++) toss(x, y + 0.2, z, rand(0.03, 0.1), rand(0.03, 0.08), rand(0.03, 0.14), i % 3 ? 0x4a3d2b : 0x2a2724, rand(-6, 6), rand(3, 10), rand(-6, 6), 3);
      sparks.emit(45, x, y + 0.3, z, 0xffa347, 10, 0.45, 12);
      grit.emit(70, x, y + 0.1, z, 0x6b5a3e, 7, 1.1, 13);
      if (y - floor < 1.5) {
        const d = scorches[ns]; ns = (ns + 1) % scorches.length;
        // drape the scorch over the ground
        const q = d.geometry.attributes.position;
        for (let i = 0; i < q.count; i++) { const px = x + q.getX(i), pz = z - q.getY(i); q.setZ(i, groundAt(px, pz, 0.01, floor + 0.3) - floor); }
        q.needsUpdate = true;
        d.rotation.set(-Math.PI / 2, 0, 0); d.position.set(x, floor + 0.04, z); d.visible = true;
      }
      const dist = camera.position.distanceTo(F.set(x, y, z));
      shake = Math.max(shake, clamp(1 - (dist - 3) / 40, 0, 1));
    },
    clear() {
      grit.clear(); sparks.clear(); shake = 0; glowT = 0; glow.visible = false;
      for (const p of puffs) { p.t = p.life = 0; p.s.visible = false; }
      for (let i = 0; i < CN; i++) { chip[i].life = 0; chips.setMatrixAt(i, GONE); }
      chips.instanceMatrix.needsUpdate = true;
      for (const d of holes) d.visible = false;
      for (const d of scorches) d.visible = false;
      for (const f of flashes) f.g.visible = false;
      for (const b of balls) { b.t = 9; b.s.visible = false; }
      for (const l of lights) l.intensity = 0;
      tg.setDrawRange(0, 0);
    },
    update(dt) {
      grit.update(dt); sparks.update(dt);
      shake = Math.max(0, shake - dt * 1.8);
      for (const p of puffs) {
        if (p.life <= 0) continue;
        if (p.delay > 0) { p.delay -= dt; continue; }
        p.t += dt;
        const k = p.t / p.life;
        if (k >= 1) { p.life = 0; p.s.visible = false; continue; }
        p.v.multiplyScalar(Math.max(0, 1 - 1.6 * dt));
        p.s.position.addScaledVector(p.v, dt);
        p.s.scale.setScalar(p.from + (p.to - p.from) * Math.sqrt(k));
        p.s.material.opacity = p.alpha * (1 - k) * Math.min(1, k * 8);
        p.s.visible = dt > 0 || p.s.visible;
      }
      for (let i = 0; i < CN; i++) {
        const c = chip[i];
        if (c.life <= 0) { chips.setMatrixAt(i, GONE); continue; }
        c.life -= dt;
        if (c.p.y > c.floor + 0.012 || c.v.y > 0.3) {
          c.v.y -= 12 * dt; c.p.addScaledVector(c.v, dt);
          c.r.x += c.w.x * dt; c.r.y += c.w.y * dt; c.r.z += c.w.z * dt;
          if (c.p.y < c.floor + 0.012) { c.p.y = c.floor + 0.012; c.v.set(c.v.x * 0.4, -c.v.y * 0.3, c.v.z * 0.4); c.w.multiplyScalar(0.3); }
        }
        chips.setMatrixAt(i, M.compose(c.p, Q.setFromEuler(c.r), c.s));
      }
      chips.instanceMatrix.needsUpdate = true;
      let n = 0;
      for (const p of projectiles) {
        if (!p.active || p.dist < 2.5) continue;
        const v = Math.hypot(p.vx, p.vy, p.vz), len = Math.min(11, p.dist - 2) / v;
        const head = Math.max(0, 1 - p.dist / 30), tail = Math.max(0, 1 - (p.dist - v * len) / 30);
        tpos[n++] = p.x + p.mx * head; tpos[n++] = p.y + p.my * head; tpos[n++] = p.z + p.mz * head;
        tpos[n++] = p.x - p.vx * len + p.mx * tail; tpos[n++] = p.y - p.vy * len + p.my * tail; tpos[n++] = p.z - p.vz * len + p.mz * tail;
      }
      tg.setDrawRange(0, n / 3); tg.attributes.position.needsUpdate = true;
      for (const f of flashes) if (f.g.visible && (f.t -= dt) <= 0) f.g.visible = false;
      for (const l of lights) l.intensity *= Math.exp(-dt * 22);
      if (glow.visible && (glowT -= dt) <= 0) glow.visible = false;
      for (const b of balls) {
        if (b.t >= 0.7) { b.s.visible = false; continue; }
        b.t += dt;
        const f = Math.max(0, Math.min(15, b.t / 0.7 * 16 | 0));
        b.map.offset.set((f % 4) * 0.25, 0.75 - Math.floor(f / 4) * 0.25);
        b.s.visible = b.t >= 0 && b.t < 0.7;
        b.s.position.y += dt * 1.4;
      }
    },
  };
}

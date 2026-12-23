// The sea out to the true horizon: a disc that travels with the eye, hazing into the low sky so there is no edge to see.
import * as THREE from 'three';
import { rng } from './util.js';

/** the sky just above the horizon, one texel per bearing */
function horizonStrip(sky, fog) {
  const N = 128, out = new Float32Array(N * 4), image = sky.background?.image;
  for (let k = 0; k < N; k++) out.set([fog.r, fog.g, fog.b, 1], k * 4);
  if (image?.data) {
    const { data, width, height } = image, half = data instanceof Uint16Array, stride = data.length / (width * height);
    const val = i => half ? THREE.DataUtils.fromHalfFloat(data[i]) : data[i];
    const sum = Array.from({ length: N }, () => [0, 0, 0, 0]);
    // rows of the file run from the zenith down: the lowest degree of sky
    for (let y = Math.floor(height * (0.5 - 1 / 180)); y < height * 0.5; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * stride, r = val(i), g = val(i + 1), b = val(i + 2);
      if (r + g + b > 12) continue;
      const s = sum[x * N / width | 0]; s[0] += r; s[1] += g; s[2] += b; s[3]++;
    }
    for (let k = 0; k < N; k++) {
      // smoothed round the compass
      const a = [0, 0, 0]; let n = 0;
      for (let d = -5; d <= 5; d++) { const s = sum[(k + d + N) % N]; if (!s[3]) continue; const w = 6 - Math.abs(d); for (let c = 0; c < 3; c++) a[c] += s[c] / s[3] * w; n += w; }
      if (n) out.set(a.map(v => v / n * (sky.backgroundIntensity ?? 1)), k * 4);
    }
  }
  const t = new THREE.DataTexture(out, N, 1, THREE.RGBAFormat, THREE.FloatType);
  t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

/** tiling ripple normals: a few whole-numbered waves */
function ripples() {
  const N = 128, data = new Uint8Array(N * N * 4), r = rng(29);
  const waves = Array.from({ length: 14 }, () => { const i = (r() * 9 | 0) - 4, j = (r() * 9 | 0) - 4; return [i || 1, j || 2, r() * 6.283]; });
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let dx = 0, dy = 0;
    for (const [i, j, p] of waves) { const c = Math.cos((i * x + j * y) / N * 6.283 + p) / Math.hypot(i, j); dx += c * i; dy += c * j; }
    const nx = dx * 0.09, ny = dy * 0.09, l = Math.hypot(nx, ny, 1);
    data.set([(nx / l * 0.5 + 0.5) * 255, (ny / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255, 255], (y * N + x) * 4);
  }
  const t = new THREE.DataTexture(data, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

/** rings out to 40 km, finer near the eye */
function disc() {
  const radii = [0, 40, 120, 300, 600, 1000, 1400, 1700, 40000], seg = 96, pos = [], idx = [];
  for (const r of radii) for (let i = 0; i <= seg; i++) { const a = i / seg * Math.PI * 2; pos.push(Math.cos(a) * r, 0, Math.sin(a) * r); }
  for (let j = 0; j < radii.length - 1; j++) for (let i = 0; i < seg; i++) { const a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, d = c + 1; idx.push(a, b, d, a, d, c); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((v, i) => i % 3 === 1 ? 1 : 0), 3));
  g.setIndex(idx);
  return g;
}

export function dressSea(water, sky, fog) {
  water.geometry.dispose(); water.geometry = disc(); water.frustumCulled = false;
  const uniforms = { horizonMap: { value: horizonStrip(sky, fog.color) }, rippleMap: { value: ripples() }, seaTime: { value: 0 } };
  const m = water.material;
  m.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSea;')
      .replace('#include <begin_vertex>', 'vec3 transformed = position + vec3(cameraPosition.x, 0.0, cameraPosition.z);\nvSea = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      // past the far plane the horizon is still drawn
      .replace('#include <fog_vertex>', '#include <fog_vertex>\ngl_Position.z = min(gl_Position.z, gl_Position.w * 0.999999);');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSea;\nuniform sampler2D horizonMap, rippleMap;\nuniform float seaTime;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 a = texture2D(rippleMap, vSea.xz / 19.0 + seaTime * vec2(0.021, 0.013)).xy - 0.5, b = texture2D(rippleMap, vSea.zx / 53.0 - seaTime * vec2(0.008, 0.012)).xy - 0.5;
          vec2 n = (a + b) * 0.55 * (1.0 - smoothstep(90.0, 900.0, distance(vSea, cameraPosition)));
          normal = normalize(normal + (viewMatrix * vec4(n.x, 0.0, n.y, 0.0)).xyz);
        }`)
      .replace('#include <fog_fragment>', `
        {
          vec3 ray = vSea - cameraPosition;
          float far = length(ray.xz);
          vec3 low = texture2D(horizonMap, vec2(atan(ray.z, ray.x) * 0.15915494 + 0.5, 0.5)).rgb;
          #ifdef TONE_MAPPING
            low = toneMapping(low);
          #endif
          low = linearToOutputTexel(vec4(low, 1.0)).rgb;
          // the same thickness of air as on land, but it takes the colour of the sky at that bearing
          float haze = max(1.0 - exp(-pow(far * fogDensity * 0.8, 2.0)), smoothstep(700.0, 2200.0, far));
          gl_FragColor.rgb = mix(gl_FragColor.rgb, low, haze);
          // hide the square of the sea bed: solid by the time it ends
          gl_FragColor.a = mix(gl_FragColor.a, 1.0, max(smoothstep(330.0, 440.0, length(vSea.xz)), haze));
        }`);
  };
  m.needsUpdate = true;
  water.onBeforeRender = () => { uniforms.seaTime.value = performance.now() * 0.001; };
}

// Main scene pass: ambient occlusion from the depth buffer (GTAO at half resolution), then bloom on the
// brightest highlights, tone mapping, a light colour grade and a vignette.
import * as THREE from 'three';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const shader = (fragmentShader, uniforms, extra) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, ...extra });

export function createPost(renderer, scene, camera) {
  const size = new THREE.Vector2();
  let beauty = null, lit = null, gtao = null, fed = null, w = 0, h = 0;
  const half = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const glow = [half.clone(), half.clone()];
  const quad = new FullScreenQuad();

  // keeps only what is brighter than white, from four taps so small glints do not flicker
  const bright = shader(`uniform sampler2D src; uniform vec2 texel; varying vec2 vUv;
    void main(){
      vec3 c = (texture2D(src, vUv + texel * vec2(-1.0, -1.0)).rgb + texture2D(src, vUv + texel * vec2(1.0, -1.0)).rgb
        + texture2D(src, vUv + texel * vec2(-1.0, 1.0)).rgb + texture2D(src, vUv + texel).rgb) * 0.25;
      float l = max(c.r, max(c.g, c.b));
      gl_FragColor = vec4(min(c * max(l - 1.25, 0.0) / max(l, 0.001), vec3(4.0)), 1.0);
    }`, { src: { value: null }, texel: { value: new THREE.Vector2() } });
  const blur = shader(`uniform sampler2D src; uniform vec2 step_; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(src, vUv).rgb * 0.227;
      c += (texture2D(src, vUv + step_ * 1.385).rgb + texture2D(src, vUv - step_ * 1.385).rgb) * 0.316;
      c += (texture2D(src, vUv + step_ * 3.231).rgb + texture2D(src, vUv - step_ * 3.231).rgb) * 0.070;
      gl_FragColor = vec4(c, 1.0);
    }`, { src: { value: null }, step_: { value: new THREE.Vector2() } });
  const final = shader(`uniform sampler2D src, bloom; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(src, vUv).rgb + texture2D(bloom, vUv).rgb * 0.35;
      vec2 q = vUv - 0.5;
      c *= 1.0 - smoothstep(0.18, 0.62, dot(q, q)) * 0.32;
      gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      // grade in display space: gentle contrast, cool shadows, warm highlights
      vec3 g = gl_FragColor.rgb;
      g = mix(g, g * g * (3.0 - 2.0 * g), 0.18);
      float l = dot(g, vec3(0.299, 0.587, 0.114));
      g = mix(vec3(l), g, 1.07);
      g *= mix(vec3(0.95, 0.99, 1.07), vec3(1.035, 1.0, 0.955), smoothstep(0.15, 0.8, l));
      gl_FragColor.rgb = g + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
    }`, { src: { value: null }, bloom: { value: null } });

  function resize() {
    renderer.getDrawingBufferSize(size);
    if (size.x === w && size.y === h) return;
    w = size.x; h = size.y;
    beauty?.dispose(); beauty?.depthTexture.dispose(); lit?.dispose(); lit = null;
    beauty = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(w, h) });
    half.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2));
    for (const t of glow) t.setSize(Math.max(1, w >> 3), Math.max(1, h >> 3));
  }
  function occlude() {
    lit ||= new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
    if (!gtao) {
      gtao = new GTAOPass(scene, camera, w >> 1, h >> 1);
      gtao.updateGtaoMaterial({ radius: 0.75, distanceExponent: 1.4, thickness: 0.9, scale: 1.25, samples: 8, screenSpaceRadius: false });
      gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2, samples: 8 });
      gtao.blendIntensity = 1;
      // far off, the depth buffer is too coarse for occlusion and stripes the sea: leave those pixels alone, like the sky
      const far = gtao.gtaoMaterial;
      far.fragmentShader = far.fragmentShader.replace('if (depth >= 1.0) {', 'if (depth >= 1.0 || -getViewPosition(vUv.xy, depth).z > 220.0) {');
      far.needsUpdate = true;
    }
    if (fed !== beauty) { // new buffers after a resize
      fed = beauty;
      gtao.setGBuffer(beauty.depthTexture);
      gtao.setSize(w >> 1, h >> 1);
    }
    gtao.render(renderer, lit, beauty);
    return lit;
  }
  function draw(material, target) {
    quad.material = material;
    renderer.setRenderTarget(target);
    quad.render(renderer);
  }

  const post = {
    ao: true,
    render() {
      resize();
      renderer.setRenderTarget(beauty); renderer.clear(); renderer.render(scene, camera);
      // from the plane the occlusion buffer has too little depth precision and stripes the whole island
      const src = post.ao && !post.aloft && camera.position.y < 70 ? occlude() : beauty;
      bright.uniforms.src.value = src.texture; bright.uniforms.texel.value.set(1 / w, 1 / h);
      draw(bright, half);
      blur.uniforms.src.value = half.texture; blur.uniforms.step_.value.set(2 / half.width, 0);
      draw(blur, glow[0]);
      blur.uniforms.src.value = glow[0].texture; blur.uniforms.step_.value.set(0, 1 / glow[0].height);
      draw(blur, glow[1]);
      final.uniforms.src.value = src.texture; final.uniforms.bloom.value = glow[1].texture;
      draw(final, null);
    },
  };
  return post;
}

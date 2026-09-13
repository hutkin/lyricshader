// Shared GLSL building blocks used by every scene shader.
// Kept as plain TS strings (not .glsl imports) so the project needs no extra
// Vite plugin — just Three.js.

/** Fullscreen triangle vertex shader shared by every scene + the composite pass. */
export const fullscreenVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`;

/** Uniforms every "organic" scene shader accepts. Keep names consistent across scenes
 *  so Renderer can drive them generically. */
export const commonUniformsGLSL = /* glsl */ `
  uniform float uTime;
  uniform vec2 uResolution;
  uniform float uBass;      // 0..1 smoothed low-band energy
  uniform float uMid;       // 0..1 smoothed mid-band energy
  uniform float uTreble;    // 0..1 smoothed high-band energy
  uniform float uLyricPulse; // 0..1, spikes to 1 the instant a new lyric line lands
                             // (timed or live mode), decays over ~0.4s -- a clean hit
                             // keyed to the words themselves, not just the mix's energy
  uniform float uIntensity; // 0..2, keyboard-controlled overall reactivity
  uniform float uSpeed;     // 0..3, keyboard-controlled time multiplier
  uniform float uHue;       // 0..360, keyboard-controlled base hue
  uniform float uCameraY;   // vertical camera position, driven by J (ascend) / K (descend)
`;

/** Cheap value/simplex-ish noise + fbm, good enough for real-time organic fields. */
export const noiseGLSL = /* glsl */ `
  vec3 hash3(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)),
              dot(p, vec3(269.5, 183.3, 246.1)),
              dot(p, vec3(113.5, 271.9, 124.6)));
    return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
  }

  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(dot(hash3(i + vec3(0,0,0)), f - vec3(0,0,0)),
              dot(hash3(i + vec3(1,0,0)), f - vec3(1,0,0)), u.x),
          mix(dot(hash3(i + vec3(0,1,0)), f - vec3(0,1,0)),
              dot(hash3(i + vec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
      mix(mix(dot(hash3(i + vec3(0,0,1)), f - vec3(0,0,1)),
              dot(hash3(i + vec3(1,0,1)), f - vec3(1,0,1)), u.x),
          mix(dot(hash3(i + vec3(0,1,1)), f - vec3(0,1,1)),
              dot(hash3(i + vec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y),
      u.z);
  }

  float fbm(vec3 p) {
    float f = 0.0;
    float amp = 0.5;
    // 4 octaves, not 5 -- these scenes call fbm/noise3 many times per pixel per
    // raymarch step, so shaving one octave off is a real, cheap win everywhere.
    for (int i = 0; i < 4; i++) {
      f += amp * noise3(p);
      p *= 2.02;
      amp *= 0.5;
    }
    return f;
  }
`;

/** HSV -> RGB, used so uHue can drive every scene's palette uniformly. */
export const hsvGLSL = /* glsl */ `
  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }
`;

/** Standard raymarch camera ray setup for a centered, slightly zoomed view. */
export const cameraRayGLSL = /* glsl */ `
  mat3 lookAt(vec3 eye, vec3 target, float roll) {
    vec3 fwd = normalize(target - eye);
    vec3 up = vec3(sin(roll), cos(roll), 0.0);
    vec3 right = normalize(cross(fwd, up));
    up = cross(right, fwd);
    return mat3(right, up, fwd);
  }
`;

/** Every hand-written scene in scenes/*.ts assembles this same precision/varying/
 *  uniforms/helpers preamble itself before its own code. Runtime-added scenes (the
 *  shader-prompt panel, Shadertoy imports) don't get to do that by hand, so
 *  Renderer.addCustomScene prepends this once instead -- keep it in sync with what
 *  the hand-written scenes concatenate, and with what the shader-prompt system
 *  prompt (server/sync-server.mjs) tells Claude is already declared. */
export const customSceneHeaderGLSL = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${commonUniformsGLSL}
  ${noiseGLSL}
  ${hsvGLSL}
  ${cameraRayGLSL}
`;

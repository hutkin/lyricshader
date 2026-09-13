// Moon Flight — deep night sky, moon as a soft atmospheric disc.
// J held = ascend (stars open up, moon shrinks below), K held = descend (moon swells).
// Shared header (uniforms/noise/fbm/hsv2rgb/lookAt) prepended by Renderer.

export const MOON_FLIGHT_SHADER_NAME = "Moon Flight";

export const MOON_FLIGHT_SHADER_BODY = /* glsl */ `
float mhash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
vec2 mhash2(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

// Stars fixed to ray direction (infinite distance)
float starLayer(vec3 rd, float scale, float threshold) {
  float ph  = atan(rd.z, rd.x);
  float th  = asin(clamp(rd.y, -0.9999, 0.9999));
  vec2 cell = floor(vec2(ph, th) * scale);
  vec2 f    = fract(vec2(ph, th) * scale);
  vec2 pos  = mhash2(cell) * 0.68 + 0.16;
  float br  = mhash(cell + 0.5);
  float twk = 0.82 + 0.18 * sin(uTime * (1.9 + br * 3.1) + br * 6.28);
  return smoothstep(0.030, 0.0, length(f - pos)) * smoothstep(threshold, 1.0, br) * twk;
}

void main() {
  vec2 fragCoord = vUv * uResolution;
  vec2 uv = (fragCoord - 0.5 * uResolution) / uResolution.y;

  // ── Camera — gentle floating drift, J/K tilts the view ─────────────────
  float sway = sin(uTime * 0.08) * 0.014;
  float bob  = cos(uTime * 0.055) * 0.008;
  float roll = sin(uTime * 0.04)  * 0.007;
  // uCameraY > 0 = ascending (J), < 0 = descending toward moon (K)
  // Ascending: look pitches slightly downward so moon stays in lower frame
  // Descending: pitch rises, moon swells upward into view
  float pitch = -0.22 + uCameraY * 0.0005;
  vec3 ro = vec3(sway, uCameraY * 0.002 + bob, 0.0);
  vec3 fwd  = normalize(vec3(0.0, pitch, 1.4));
  vec3 up2  = vec3(sin(roll), cos(roll), 0.0);
  vec3 rgt  = normalize(cross(fwd, up2));
  vec3 up3  = cross(rgt, fwd);
  vec3 rd   = normalize(uv.x * rgt + uv.y * up3 + fwd);

  // ── Deep space sky ─────────────────────────────────────────────────────
  vec3 col = vec3(0.0, 0.002, 0.006);

  // Three layers of twinkling stars
  vec3 starHue = hsv2rgb(vec3(uHue / 360.0 + 0.62, 0.13, 1.0));
  col += starHue * (starLayer(rd, 11.0, 0.71) + starLayer(rd, 26.0, 0.77) * 0.60 + starLayer(rd, 58.0, 0.82) * 0.32);

  // Milky Way haze
  float mw = fbm(rd * 2.8 + vec3(0.5, 1.1, 0.0)) * 0.5 + 0.5;
  col += vec3(0.10, 0.16, 0.30) * mw * 0.022 * smoothstep(-0.06, 0.2, rd.y + 0.1);

  // ── Moon: atmospheric soft disc, not a 3D sphere ───────────────────────
  // Size and position respond to uCameraY — K swells and raises it, J shrinks it
  float alt  = uCameraY; // positive = high up, negative = close
  float mSize = clamp(0.07 - alt * 0.00015, 0.025, 0.18); // K makes it larger
  float mLift = alt * 0.0006; // moon drifts down as you ascend

  vec3 moonDir = normalize(vec3(0.0, -0.30 + mLift, 1.0));
  float cosA = dot(rd, moonDir);

  // Soft disc
  float disc  = smoothstep(cos(mSize * 1.35), cos(mSize), cosA);
  // Wide atmospheric glow halo
  float halo1 = pow(max(cosA, 0.0), 22.0) * (0.5 + uBass * 0.5);
  float halo2 = pow(max(cosA, 0.0),  6.0) * 0.04;

  vec3 moonHue = hsv2rgb(vec3(uHue / 360.0 + 0.61, 0.06, 1.0));

  // Moon surface: silver-white with subtle fbm texture variation
  if (disc > 0.0) {
    // Use fbm on moon tangent to simulate craters/highlands
    vec3 tangent = normalize(rd - cosA * moonDir);
    float surf = fbm(tangent * 4.0 + vec3(1.3, 0.7, 2.0)) * 0.5 + 0.5;
    float surf2 = fbm(tangent * 11.0 + vec3(3.8, 2.4, 0.5)) * 0.5 + 0.5;
    float lunAlbedo = 0.70 + 0.20 * surf + 0.07 * surf2;
    // Limb darkening approximation from angular distance to disc center
    float limb = 1.0 - smoothstep(0.0, mSize, acos(clamp(cosA, -1.0, 1.0)));
    lunAlbedo *= 0.55 + 0.45 * limb;
    col = mix(col, moonHue * lunAlbedo, disc);
  }

  col += moonHue * (halo1 + halo2);

  // Audio pulse brightens the halo
  col *= 1.0 + uBass * 0.06 * uIntensity;

  // Vignette
  col *= 1.0 - 0.34 * dot(uv, uv);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

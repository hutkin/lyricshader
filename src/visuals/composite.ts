// Final compositing pass: morphs between the outgoing/incoming scene render targets
// (a noise-driven dissolve + warp, not a flat cross-fade -- see main()), optionally
// masks the result down to the shape of the current lyric line (the "shader" lyric
// style -- letters made of a shader, rest of the frame dimmed to a faint wash of the
// same colors), then applies the two hard-cut VJ moves -- blackout and strobe -- last,
// so they always override everything above.
export const compositeFragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D texA;
  uniform sampler2D texB;
  uniform float uMix;          // 0 = show A only, 1 = show B only
  uniform sampler2D uTextMask;  // white text on transparent, screen-space, from a 2D canvas
  uniform float uTextMaskOn;    // 0 or 1 -- only true in the "shader" lyric style
  uniform sampler2D texTypo;    // a dedicated, independently-generated shader for the text
  uniform float uUseTypoShader; // 0 = letters show the background scene's own colors (default),
                                // 1 = letters show texTypo's colors instead -- a distinct
                                // generative look for the type, decoupled from the background
  uniform float uBlackout;     // 0 or 1
  uniform float uStrobeOn;     // 0 or 1
  uniform float uStrobeAmp;    // 0..1 — 0=gentle dim, 1=full hard cut; also scales bass reactivity
  uniform float uStrobeBass;   // smoothed bass energy passed in from AudioEngine
  uniform float uTime;
  uniform vec3 uPalette[200];    // an extracted image's actual colors (always fully
                                // populated -- fewer than 50 real ones just repeat to
                                // fill the array, so this never needs a separate count)
  uniform float uUsePalette;   // 0 or 1 -- only on once an image's palette is active

  // uHue (every scene's own uniform) only ever shifts ONE base tone -- it can't
  // reproduce an image's actual mix of colors, only a single flat one at a time. This
  // is the real "only use these colors" constraint: whatever a scene renders gets
  // pulled toward the image's actual extracted colors, after the fact, in the one
  // place (this composite pass) that sees final pixels regardless of which scene --
  // generated, imported, built by hand -- produced them.
  //
  // A hard nearest-color snap (first version of this) looked "crunchy" -- flat,
  // sharply-bounded regions, since a whole continuous range of input colors all
  // collapse onto whichever single palette entry is closest, destroying every gradient
  // the original had. This instead blends *all* the palette colors, weighted by
  // inverse distance, so nearby colors still dominate (it reads as "this palette," not
  // a muddy average) but the transition between them stays smooth/continuous like the
  // original -- an extrapolation within the palette's color space, not a hard clamp.
  vec3 blendPaletteColor(vec3 c) {
    float totalWeight = 0.0;
    vec3 blended = vec3(0.0);
    for (int i = 0; i < 200; i++) {
      float d = distance(c, uPalette[i]);
      float w = 1.0 / pow(d + 0.06, 2.2);
      blended += uPalette[i] * w;
      totalWeight += w;
    }
    return blended / max(totalWeight, 0.0001);
  }

  // Cheap 2D value noise -- purely for the transition's dissolve pattern below, not
  // scene-quality (this file has no access to shaderLib's noise3/fbm, and doesn't need
  // 3D or that much detail for it).
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
  }

  void main() {
    vec3 col;
    if (uMix <= 0.0) {
      col = texture2D(texA, vUv).rgb;
    } else if (uMix >= 1.0) {
      col = texture2D(texB, vUv).rgb;
    } else {
      // A genuine morph, not a linear cross-dissolve. There's no general way to blend
      // two arbitrary scenes' actual shader math -- an AI-generated raymarch and a
      // pasted Shadertoy painting share no common parameters to interpolate between --
      // so this instead morphs their *rendered output*, but with real motion and an
      // organic reveal instead of every pixel fading in lockstep:
      //  - each pixel gets its own noise-derived "reveal time" (n) in 0..1, and only
      //    flips from A to B once uMix sweeps past that pixel's own n -- so the
      //    boundary ripples across the frame in a flowing pattern, not a flat fade
      //  - both samples also get UV-warped by that same noise field, peaking at the
      //    midpoint and settling to zero at both ends, so there's actual displacement
      //    during the transition, not just changing opacity
      float n = noise2(vUv * 5.0 + uTime * 0.6);
      // A second, differently-offset sample for the warp's y-component -- using the
      // same n for both x and y would push every pixel in the same direction (a slide,
      // not a warp); two independent samples give an actual per-pixel 2D direction.
      float n2 = noise2(vUv * 5.0 + vec2(37.1, 91.7) + uTime * 0.6);
      float warpAmt = 0.06 * sin(uMix * 3.14159265);
      vec2 warp = (vec2(n, n2) - 0.5) * warpAmt;
      vec3 a = texture2D(texA, vUv + warp * (1.0 - uMix)).rgb;
      vec3 b = texture2D(texB, vUv - warp * uMix).rgb;
      float reveal = smoothstep(n - 0.15, n + 0.15, uMix);
      col = mix(a, b, reveal);
    }

    if (uUsePalette > 0.5) col = blendPaletteColor(col);

    if (uTextMaskOn > 0.5) {
      float mask = texture2D(uTextMask, vUv).a;
      vec3 dim = col * 0.08; // faint ambient hint of the background outside the letters
      vec3 typoColor = uUseTypoShader > 0.5 ? texture2D(texTypo, vUv).rgb : col;
      vec3 lit = typoColor * 1.3; // the type's own colors, boosted, inside the letters
      col = mix(dim, lit, mask);
    }

    if (uStrobeOn > 0.5) {
      // Bass drives rate up at higher amp; at amp=0 it's a static 9Hz gentle dim,
      // at amp=1 it hits up to 18Hz on heavy bass hits and cuts to full black.
      float rate = 9.0 + uStrobeBass * uStrobeAmp * 9.0;
      float flicker = step(0.5, fract(uTime * rate));
      float darkFloor = mix(0.45, 0.0, uStrobeAmp);
      col = mix(col * darkFloor, col, flicker);
    }

    col = mix(col, vec3(0.0), uBlackout);

    gl_FragColor = vec4(col, 1.0);
  }
`;

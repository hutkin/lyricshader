/**
 * Wraps a Shadertoy "Image" pass (`void mainImage(out vec4 fragColor, in vec2 fragCoord)`)
 * to run through Renderer.addCustomScene. Maps the two uniforms that translate cleanly
 * (iResolution <- uResolution, iTime <- uTime, which already has uSpeed baked in) and
 * stubs the rest (iMouse, iFrame, iDate, iTimeDelta, iFrameRate) since this app doesn't
 * track them. iChannel* isn't stubbed at all -- shaders that reference it are filtered
 * out server-side before this ever runs (see /api/shadertoy/shader/:id).
 *
 * This app's whole pipeline compiles as GLSL ES 1.00 (no `#version 300 es`, so no
 * WebGL2-only builtins), but Shadertoy authors write for whatever GLSL Shadertoy itself
 * runs (effectively ES 3.00) and reach for functions that don't exist in ES 1.00 --
 * round() and transpose() are common enough to be worth polyfilling here rather than
 * failing every shader that happens to use them.
 *
 * That polyfill CANNOT just declare `round`/`transpose` under their own names, even
 * though the ES 1.00 spec says they don't exist until ES 3.00: real drivers are
 * inconsistent about this (confirmed live -- one browser's ANGLE build already treats
 * both as built-ins even under the ES 1.00 profile), and GLSL flatly forbids
 * redeclaring a built-in function under its own name. That's not a "some shaders fail"
 * problem, it's a hard compile error on *every* import on such a driver, even ones that
 * never call round()/transpose() at all, since the polyfill used to be unconditional --
 * this is exactly what silently broke every single Shadertoy import for a while. Fixed
 * by renaming the polyfills and rewriting the pasted code's own call sites to match,
 * instead of ever shadowing the real names -- correct regardless of whether a given
 * driver already provides them.
 *
 * Imported shaders play back on their own timeline (still speed-controlled via uTime)
 * but won't respond to uBass/uMid/uTreble/uHue/uIntensity the way hand-written or
 * AI-generated scenes do -- they don't know those uniforms exist.
 */
export function wrapShadertoyCode(code: string): string {
  // Word-boundary + lookahead for "(" so this only touches actual call sites (and any
  // same-named function the pasted code defines itself, consistently renamed right
  // along with its own call sites) -- never partial matches inside a longer identifier
  // like "surround(".
  const rewritten = code.replace(/\bround\s*(?=\()/g, "shadertoyRound").replace(/\btranspose\s*(?=\()/g, "shadertoyTranspose");

  // #define, not global-variable initializers: GLSL ES 1.00 requires global (file-scope)
  // variable initializers to be constant expressions, so `vec2 iResolution = uResolution;`
  // at global scope is non-portable (some drivers accept it, spec doesn't). Macros are
  // pure textual substitution before parsing, so this side-steps that entirely.
  return /* glsl */ `
    #define iResolution uResolution
    #define iTime uTime
    #define iTimeDelta (1.0 / 60.0)
    #define iFrameRate 60.0
    #define iFrame 0
    #define iMouse vec4(0.0)
    #define iDate vec4(2026.0, 1.0, 1.0, 0.0)

    // ES 3.00 builtins ES 1.00 doesn't have, polyfilled under renamed identifiers (see
    // the rewrite above) so this never collides with a driver that already has them.
    // floor(x+0.5) isn't bit-identical to real round() on exact .5 ties, but that never
    // matters for the visual math these get used in.
    float shadertoyRound(float x) { return floor(x + 0.5); }
    vec2 shadertoyRound(vec2 x) { return floor(x + 0.5); }
    vec3 shadertoyRound(vec3 x) { return floor(x + 0.5); }
    vec4 shadertoyRound(vec4 x) { return floor(x + 0.5); }
    mat2 shadertoyTranspose(mat2 m) { return mat2(m[0][0], m[1][0], m[0][1], m[1][1]); }
    mat3 shadertoyTranspose(mat3 m) {
      return mat3(m[0][0], m[1][0], m[2][0], m[0][1], m[1][1], m[2][1], m[0][2], m[1][2], m[2][2]);
    }

    ${rewritten}

    void main() {
      vec4 fragColor = vec4(0.0);
      mainImage(fragColor, gl_FragCoord.xy);
      gl_FragColor = fragColor;
    }
  `;
}

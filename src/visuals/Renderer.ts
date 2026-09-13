import * as THREE from "three";
import { fullscreenVertexShader, customSceneHeaderGLSL } from "./shaderLib";
import { compositeFragmentShader } from "./composite";
import { scenes } from "./scenes";
import { DEFAULT_HUE_SWATCHES } from "./huePalette";

export interface AudioBands {
  bass: number;
  mid: number;
  treble: number;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

// Used only when `scenes` (src/visuals/scenes/index.ts) is empty -- a flat, inert dark
// fill so there's always a valid scene 0 for the pipeline to render, without it reading
// as a real look someone chose. Never animates, never reacts to anything.
const BLANK_PLACEHOLDER_GLSL = /* glsl */ `
  void main() {
    gl_FragColor = vec4(0.03, 0.03, 0.03, 1.0);
  }
`;

/**
 * Drives the fullscreen shader scenes. Renders the current scene (and, mid-transition,
 * the incoming scene) to offscreen render targets, then composites them with a crossfade
 * plus the two hard-cut VJ moves: blackout and strobe. `freeze` stops uTime from advancing
 * so the visual holds on a frame while audio keeps playing.
 */
export class VisualEngine {
  private renderer: THREE.WebGLRenderer;
  private quadScene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mesh: THREE.Mesh;
  private sceneMaterials: THREE.ShaderMaterial[];
  private names: string[];
  private sourceBodies: string[];
  // IndexedDB id for each scene (see projects/db.ts's customShaders store), null for the
  // one always-present blank placeholder -- lets deleteCustomScene hand the id back to
  // the caller (ShaderPrompt/VJPanel) to also purge it from disk, without Renderer.ts
  // itself needing to import the db module. Index-aligned with sceneMaterials/names.
  private dbIds: (string | null)[] = [];
  // Deleted scenes are tombstoned, never spliced out -- every other index-based
  // reference in the app (ProjectSlots' saved `scene` number, AutomationTrack's "scene"
  // keyframes, the currently-showing index mid-transition) stays valid; a deleted slot
  // just becomes permanently unpickable and renders as blank if something old still
  // points at it, rather than silently pointing at a *different* scene after a shift.
  private deletedScenes = new Set<number>();

  private rtA: THREE.WebGLRenderTarget;
  private rtB: THREE.WebGLRenderTarget;
  private compositeScene = new THREE.Scene();
  private compositeMaterial: THREE.ShaderMaterial;
  private blankTextMask!: THREE.Texture;

  private currentIndex = 0;
  private nextIndex: number | null = null;
  private transitionT = 0;
  private readonly transitionDuration = 0.45;

  // A second, independent shader layer dedicated to the "shader" lyric style's text --
  // decoupled from the background scene above, so type can have its own generated look
  // instead of always just reflecting whatever the background happens to be doing.
  // -1 means "no dedicated typography shader yet -- fall back to the background's own
  // colors", which is the zero-setup default; see setTypographyShader / useBackgroundForText.
  private typoMaterials: THREE.ShaderMaterial[] = [];
  private typoNames: string[] = [];
  private typoSourceBodies: string[] = [];
  private typoDbIds: (string | null)[] = [];
  private deletedTypoScenes = new Set<number>();
  private currentTypoIndex = -1;
  private typoRT!: THREE.WebGLRenderTarget;

  blackout = false;
  strobe = false;
  frozen = false;
  strobeAmp = 0.5;
  audioReactive = true;

  // Fire on every real control change (not on a silent restore/replay -- see the
  // `silent` param on each setter below) -- main.ts wires these to AutomationTrack.record
  // so the always-on performance timeline stays complete regardless of which UI path
  // (keyboard, a panel, a generated scene) actually changed the value.
  onSceneChange: ((index: number) => void) | null = null;
  onHueChange: ((v: number) => void) | null = null;
  onIntensityChange: ((v: number) => void) | null = null;
  onSpeedChange: ((v: number) => void) | null = null;
  onTypographyChange: ((index: number) => void) | null = null;
  onStrobeChange: ((v: boolean) => void) | null = null;

  // A shader that's too expensive for the GPU at the current render resolution (a real
  // risk with a Shadertoy import running full-screen instead of Shadertoy's own small
  // preview canvas) can make the driver kill the WebGL context entirely -- silently: no
  // JS error, no compile failure, the canvas just stops updating. Without this, that's
  // completely undiagnosable from the UI (nothing to report, nothing in a status line).
  contextLost = false;
  onContextLost: (() => void) | null = null;
  onContextRestored: (() => void) | null = null;

  private elapsed = 0;
  private lastFrameTime = performance.now();
  private lyricPulse = 0;
  private readonly lyricPulseDecay = 0.4; // seconds to fall back to ~0
  private cameraY = 0;
  private cameraVelocity = 0;
  private cameraVelocitySmoothed = 0;

  // The hue set `[`/`]` steps through (see stepHue) -- the default 12-swatch wheel until
  // an image's colors get extracted (ShaderPrompt.setPalette), at which point that becomes
  // "the chosen palette" and keyboard hue-shifting stays confined to it.
  private palette: number[] = DEFAULT_HUE_SWATCHES;

  constructor(canvas: HTMLCanvasElement) {
    // preserveDrawingBuffer: canvas.captureStream() and drawImage() reads from the GL
    // canvas need the buffer to survive past the render call -- the default false lets the
    // driver clear it immediately after compositing, which produces black frames in the
    // composite recorder.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: true });
    // Raymarched shaders cost scales directly with pixel count, so retina's 2x-3x
    // pixel density is the single biggest performance tax here. Default to native
    // 1x (sharp on non-retina, softened but far cheaper on retina) and let '-'/'='
    // adjust it live if a given machine can afford more or needs less.
    // M4 Max (40 GPU cores, Metal 3): start at 1.5x — noticeably sharper on retina
    // at a cost it handles easily. Press '=' to push to 2.0x (full retina) for
    // simpler shaders, '-' to drop back if a heavy raymarched scene needs headroom.
    this.renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio));

    // Every scene -- built-in or runtime-added -- is stored as a bare body here and
    // gets customSceneHeaderGLSL prepended at material-creation time; see addCustomScene.
    // `scenes` ships empty on purpose (the old built-ins were removed on request, so
    // nothing auto-plays on startup) -- the render pipeline still needs *something*
    // valid at index 0 to point its mesh material at, so fall back to a plain, inert
    // placeholder rather than crashing or silently reintroducing a "default" look.
    const seedScenes = scenes.length > 0 ? scenes : [{ name: "blank — generate or import a scene", fragmentShader: BLANK_PLACEHOLDER_GLSL }];
    this.sourceBodies = seedScenes.map((s) => s.fragmentShader);
    this.sceneMaterials = this.sourceBodies.map((body) => this.createSceneMaterial(customSceneHeaderGLSL + body));
    this.names = seedScenes.map((s) => s.name);
    this.dbIds = seedScenes.map(() => null);

    // Seed the typography-scene picker with the same set as selectable letter-fills --
    // any real scene added later this way stays independent of whatever's actually
    // playing behind it (the blank placeholder above, if that's all there is, is a no-op
    // as a text fill and just doesn't show up as anything worth picking).
    scenes.forEach((s) => this.registerTypoScene(s.name, s.fragmentShader));

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(quadGeo, this.sceneMaterials[0]);
    this.quadScene.add(this.mesh);

    const size = { width: window.innerWidth, height: window.innerHeight };
    const dpr = this.renderer.getPixelRatio();
    this.rtA = new THREE.WebGLRenderTarget(size.width * dpr, size.height * dpr);
    this.rtB = new THREE.WebGLRenderTarget(size.width * dpr, size.height * dpr);

    const blankMask = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
    blankMask.needsUpdate = true;
    this.blankTextMask = blankMask;
    this.typoRT = new THREE.WebGLRenderTarget(size.width * dpr, size.height * dpr);

    this.compositeMaterial = new THREE.ShaderMaterial({
      vertexShader: fullscreenVertexShader,
      fragmentShader: compositeFragmentShader,
      uniforms: {
        texA: { value: this.rtA.texture },
        texB: { value: this.rtB.texture },
        uMix: { value: 0 },
        uTextMask: { value: blankMask },
        uTextMaskOn: { value: 0 },
        texTypo: { value: blankMask },
        uUseTypoShader: { value: 0 },
        uBlackout: { value: 0 },
        uStrobeOn: { value: 0 },
        uStrobeAmp: { value: 0.5 },
        uStrobeBass: { value: 0 },
        uTime: { value: 0 },
        uPalette: { value: Array.from({ length: 200 }, () => new THREE.Vector3(0, 0, 0)) },
        uUsePalette: { value: 0 },
      },
    });
    const compositeMesh = new THREE.Mesh(quadGeo, this.compositeMaterial);
    this.compositeScene.add(compositeMesh);

    this.resize();
    window.addEventListener("resize", () => this.resize());

    // preventDefault on "lost" is required by the spec for "restored" to ever fire at
    // all -- without it the context is gone for good until a full page reload.
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.contextLost = true;
      this.onContextLost?.();
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.contextLost = false;
      this.onContextRestored?.();
    });
  }

  private createSceneMaterial(fragmentShader: string): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: fullscreenVertexShader,
      fragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
        uBass: { value: 0 },
        uMid: { value: 0 },
        uTreble: { value: 0 },
        uLyricPulse: { value: 0 },
        uIntensity: { value: this.sceneMaterials?.[0]?.uniforms.uIntensity.value ?? 1 },
        uSpeed: { value: this.sceneMaterials?.[0]?.uniforms.uSpeed.value ?? 1 },
        uHue: { value: this.sceneMaterials?.[0]?.uniforms.uHue.value ?? 280 },
        uCameraY: { value: this.cameraY ?? 0 },
      },
    });
  }

  /** Compiles `source` as a standalone fragment shader against this renderer's real
   *  WebGL context and returns the driver's error log, or null if it compiled clean.
   *  Doesn't touch the scene graph -- just a throwaway shader object, deleted after. */
  private checkFragmentShaderCompiles(source: string): string | null {
    const gl = this.renderer.getContext();
    const shader = gl.createShader(gl.FRAGMENT_SHADER);
    if (!shader) return "couldn't allocate a WebGL shader object to validate against";
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    const ok = gl.getShaderParameter(shader, gl.COMPILE_STATUS) as boolean;
    const log = ok ? null : gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    return ok ? null : log || "unknown GLSL compile error";
  }

  /** Adds a scene at runtime (e.g. from the shader-prompt panel or a Shadertoy import)
   *  and switches to it. `fragmentShaderBody` is just the scene's own code -- the
   *  precision/varying/uniforms/helper preamble every scene shares (built-in or not)
   *  is prepended here instead (see customSceneHeaderGLSL), same as every built-in
   *  scene gets in the constructor. Throws with the driver's actual GLSL error (e.g.
   *  an undeclared iChannel0 on a Shadertoy import that needs texture input) if the
   *  code doesn't compile, instead of silently adding a black/broken scene. Returns
   *  the new scene's index on success. */
  addCustomScene(name: string, fragmentShaderBody: string, dbId: string | null = null): number {
    const index = this.registerScene(name, fragmentShaderBody, dbId);
    this.switchScene(index);
    return index;
  }

  /** Same validation/registration as addCustomScene, but doesn't switch to it --
   *  for restoring saved shaders on startup without disturbing whatever's already
   *  showing. Throws the same way addCustomScene does. */
  restoreCustomScene(name: string, fragmentShaderBody: string, dbId: string | null = null): number {
    return this.registerScene(name, fragmentShaderBody, dbId);
  }

  private registerScene(name: string, fragmentShaderBody: string, dbId: string | null = null): number {
    const fullSource = customSceneHeaderGLSL + fragmentShaderBody;
    const error = this.checkFragmentShaderCompiles(fullSource);
    if (error) throw new Error(`shader didn't compile:\n${error.trim()}`);

    const material = this.createSceneMaterial(fullSource);
    this.sceneMaterials.push(material);
    this.names.push(name);
    this.sourceBodies.push(fragmentShaderBody);
    this.dbIds.push(dbId);
    return this.sceneMaterials.length - 1;
  }

  /** Tombstones a scene rather than removing it (see `deletedScenes`) -- switches away
   *  first if it's the one currently showing (or mid-transition to). Returns its
   *  IndexedDB id (for the caller to also purge from disk via deleteShader) or null if
   *  it never had one; returns undefined and does nothing for index 0 (the permanent
   *  blank-placeholder fallback, never a real user scene) or an already-deleted index. */
  deleteCustomScene(index: number): string | null | undefined {
    if (index <= 0 || index >= this.sceneMaterials.length || this.deletedScenes.has(index)) return undefined;
    if (this.nextIndex === index) {
      // Mid-transition *toward* the deleted scene -- just cancel the transition and
      // stay on whatever was already showing, don't also abandon that for blank.
      this.nextIndex = null;
      this.transitionT = 0;
    }
    if (this.currentIndex === index) {
      this.nextIndex = null;
      this.transitionT = 0;
      this.currentIndex = 0;
      // Deleting what's actively showing is a real scene change from every listener's
      // perspective (jukebox status chip, VJPanel, automation) even though it wasn't
      // driven by switchScene -- fire the same hook so nothing goes stale/out of sync.
      this.onSceneChange?.(0);
    }
    this.sceneMaterials[index].dispose();
    this.sceneMaterials[index] = this.createSceneMaterial(customSceneHeaderGLSL + BLANK_PLACEHOLDER_GLSL);
    this.deletedScenes.add(index);
    const dbId = this.dbIds[index];
    this.dbIds[index] = null;
    return dbId;
  }

  isSceneDeleted(index: number): boolean {
    return this.deletedScenes.has(index);
  }

  get sceneNames(): string[] {
    return this.names;
  }

  /** Adds a shader dedicated to the "shader" lyric style's text (independent of the
   *  background scene) and switches to using it. Same validation/header treatment as
   *  addCustomScene. Returns its index. */
  addTypographyScene(name: string, fragmentShaderBody: string, dbId: string | null = null): number {
    this.currentTypoIndex = this.registerTypoScene(name, fragmentShaderBody, dbId);
    return this.currentTypoIndex;
  }

  /** Same as addTypographyScene, but doesn't switch to it -- for restoring saved
   *  shaders on startup (stays in "use background" mode until picked). */
  restoreTypographyScene(name: string, fragmentShaderBody: string, dbId: string | null = null): number {
    return this.registerTypoScene(name, fragmentShaderBody, dbId);
  }

  private registerTypoScene(name: string, fragmentShaderBody: string, dbId: string | null = null): number {
    const fullSource = customSceneHeaderGLSL + fragmentShaderBody;
    const error = this.checkFragmentShaderCompiles(fullSource);
    if (error) throw new Error(`shader didn't compile:\n${error.trim()}`);

    const material = this.createSceneMaterial(fullSource);
    this.typoMaterials.push(material);
    this.typoNames.push(name);
    this.typoSourceBodies.push(fragmentShaderBody);
    this.typoDbIds.push(dbId);
    return this.typoMaterials.length - 1;
  }

  /** Same tombstoning approach as deleteCustomScene -- falls back to "background
   *  (default)" (-1) if the deleted one was active. No reserved index-0 placeholder
   *  here (empty is a perfectly valid state, unlike the background list), so any valid
   *  index can go. Returns its IndexedDB id (or null/undefined, see deleteCustomScene). */
  deleteTypographyScene(index: number): string | null | undefined {
    if (index < 0 || index >= this.typoMaterials.length || this.deletedTypoScenes.has(index)) return undefined;
    if (this.currentTypoIndex === index) {
      this.currentTypoIndex = -1;
      this.onTypographyChange?.(-1);
    }
    this.typoMaterials[index].dispose();
    this.typoMaterials[index] = this.createSceneMaterial(customSceneHeaderGLSL + BLANK_PLACEHOLDER_GLSL);
    this.deletedTypoScenes.add(index);
    const dbId = this.typoDbIds[index];
    this.typoDbIds[index] = null;
    return dbId;
  }

  isTypoSceneDeleted(index: number): boolean {
    return this.deletedTypoScenes.has(index);
  }

  /** Switch which typography shader is active (from ones already added). */
  selectTypographyScene(index: number, silent = false) {
    if (index < 0 || index >= this.typoMaterials.length) return;
    this.currentTypoIndex = index;
    if (!silent) this.onTypographyChange?.(index);
  }

  /** Revert to the default: text shows the background scene's own colors. */
  useBackgroundForText(silent = false) {
    this.currentTypoIndex = -1;
    if (!silent) this.onTypographyChange?.(-1);
  }

  get typographySceneNames(): string[] {
    return this.typoNames;
  }

  /** -1 means "using the background scene's own colors" (the default, no typography
   *  shader added yet or explicitly reverted). */
  get currentTypographyIndex(): number {
    return this.currentTypoIndex;
  }

  get currentTypographySource(): string | null {
    return this.currentTypoIndex >= 0 ? this.typoSourceBodies[this.currentTypoIndex] : null;
  }

  /** The current scene's body (no shared header) -- what the shader-prompt panel's
   *  "modify this scene" sends back to Claude for editing. */
  get currentSceneSource(): string {
    return this.sourceBodies[this.currentIndex];
  }

  get currentSceneName(): string {
    return this.names[this.currentIndex];
  }

  get renderScale(): number {
    return this.renderer.getPixelRatio();
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  setRenderScale(v: number) {
    this.renderer.setPixelRatio(clamp(v, 0.35, 3));
    this.resize();
  }

  adjustRenderScale(delta: number) {
    this.setRenderScale(this.renderer.getPixelRatio() + delta);
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    const dpr = this.renderer.getPixelRatio();
    this.rtA.setSize(w * dpr, h * dpr);
    this.rtB.setSize(w * dpr, h * dpr);
    this.typoRT.setSize(w * dpr, h * dpr);
    this.sceneMaterials.forEach((m) => m.uniforms.uResolution.value.set(w, h));
    this.typoMaterials.forEach((m) => m.uniforms.uResolution.value.set(w, h));
  }

  /** Force the GL canvas to an exact pixel size for export, ignoring the window.
   *  Call resize() to restore to the window dimensions afterwards. */
  setExportSize(w: number, h: number) {
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h);
    this.rtA.setSize(w, h);
    this.rtB.setSize(w, h);
    this.typoRT.setSize(w, h);
    this.sceneMaterials.forEach((m) => m.uniforms.uResolution.value.set(w, h));
    this.typoMaterials.forEach((m) => m.uniforms.uResolution.value.set(w, h));
  }

  /** `silent`: skip firing onSceneChange -- used when restoring saved state or replaying
   *  an automation timeline during export, where the change isn't a new live action and
   *  shouldn't generate another keyframe (or an autosave-restore feedback loop). */
  switchScene(index: number, silent = false) {
    if (index < 0 || index >= this.sceneMaterials.length || index === this.currentIndex) return;
    this.nextIndex = index;
    this.transitionT = 0;
    if (!silent) this.onSceneChange?.(index);
  }

  nextScene() {
    this.switchScene((this.currentIndex + 1) % this.sceneMaterials.length);
  }

  /** Index of the currently showing scene (for Project Slots snapshots). */
  get currentSceneIndex(): number {
    return this.currentIndex;
  }

  /** J held = +v (ascend), K held = -v (descend toward moon), release = 0. */
  setCameraVelocity(v: number) {
    this.cameraVelocity = v;
  }

  setIntensity(v: number, silent = false) {
    const val = clamp(v, 0, 2.5);
    this.sceneMaterials.forEach((m) => (m.uniforms.uIntensity.value = val));
    if (!silent) this.onIntensityChange?.(val);
  }

  adjustIntensity(delta: number) {
    this.setIntensity(this.sceneMaterials[0].uniforms.uIntensity.value + delta);
  }

  setSpeed(v: number, silent = false) {
    const val = clamp(v, 0, 4);
    this.sceneMaterials.forEach((m) => (m.uniforms.uSpeed.value = val));
    if (!silent) this.onSpeedChange?.(val);
  }

  adjustSpeed(delta: number) {
    this.setSpeed(this.sceneMaterials[0].uniforms.uSpeed.value + delta);
  }

  setHue(v: number, silent = false) {
    const val = ((v % 360) + 360) % 360;
    this.sceneMaterials.forEach((m) => (m.uniforms.uHue.value = val));
    if (!silent) this.onHueChange?.(val);
  }

  /** Replaces the palette `[`/`]` steps through -- called once an image's colors are
   *  extracted, so "the chosen palette" is what keyboard hue-shifting actually confines
   *  itself to, not an arbitrary continuous wheel. Empty falls back to the default. */
  setPalette(hues: number[]) {
    this.palette = hues.length ? hues : DEFAULT_HUE_SWATCHES;
  }

  /** `[`/`]`: step to the next/previous hue in the current palette (wrapping) instead of
   *  shifting by an arbitrary degree amount, so every keyboard hue change lands on one of
   *  the swatches actually shown/chosen, never a color that's not in the palette. */
  stepHue(direction: 1 | -1) {
    const sorted = [...this.palette].sort((a, b) => a - b);
    if (sorted.length === 0) return;
    const current = this.hue;
    let idx = sorted.findIndex((h) => Math.abs(h - current) < 0.01);
    if (idx === -1) {
      // Not sitting exactly on a palette entry (e.g. a restored/custom value) -- find the
      // nearest one first, so the first press moves to an adjacent real swatch rather than
      // jumping past several at once.
      idx = sorted.reduce((best, h, i) => (Math.abs(h - current) < Math.abs(sorted[best] - current) ? i : best), 0);
    }
    this.setHue(sorted[(idx + direction + sorted.length) % sorted.length]);
  }

  get intensity() {
    return this.sceneMaterials[0].uniforms.uIntensity.value as number;
  }
  get speed() {
    return this.sceneMaterials[0].uniforms.uSpeed.value as number;
  }
  get hue() {
    return this.sceneMaterials[0].uniforms.uHue.value as number;
  }

  /** The palette `[`/`]`/stepHue currently steps through -- also what the VJ panel's
   *  hue swatches render, so both stay showing/stepping the same set. */
  get huePalette(): number[] {
    return this.palette;
  }

  /** Pulls every rendered pixel (whichever scene produced it) toward these actual
   *  colors -- see compositeFragmentShader's blendPaletteColor (an inverse-distance
   *  blend across all of them, not a hard nearest-color snap, so gradients stay
   *  smooth instead of posterizing). This is a real "only use these colors" limit,
   *  unlike setPalette/stepHue above, which just picks which single hue a scene's own
   *  uHue-driven look uses -- that can never reproduce an image's actual mix of
   *  colors, only shift one flat tone at a time. `colors` can be fewer than 10 (up to
   *  10 is what the extract-image count control allows); the array always gets fully
   *  populated by cycling through them, so the shader never needs a separate count
   *  uniform. */
  setImagePalette(colors: { r: number; g: number; b: number }[]) {
    if (colors.length === 0) return;
    const filled = Array.from({ length: 200 }, (_, i) => colors[i % colors.length]);
    this.compositeMaterial.uniforms.uPalette.value = filled.map((c) => new THREE.Vector3(c.r, c.g, c.b));
    this.compositeMaterial.uniforms.uUsePalette.value = 1;
  }

  /** Back to normal, unconstrained rendering. */
  clearImagePalette() {
    this.compositeMaterial.uniforms.uUsePalette.value = 0;
  }

  get usingImagePalette(): boolean {
    return this.compositeMaterial.uniforms.uUsePalette.value === 1;
  }

  /** Pass a text-mask texture (TextMaskRenderer's, typically) to mask the scene's own
   *  colors down to its shape in the composite pass -- the "shader" lyric style. Pass
   *  null to turn it off and show the scene normally. */
  setTextMask(texture: THREE.Texture | null) {
    this.compositeMaterial.uniforms.uTextMask.value = texture ?? this.blankTextMask;
    this.compositeMaterial.uniforms.uTextMaskOn.value = texture ? 1 : 0;
  }

  toggleAudioReactive() {
    this.audioReactive = !this.audioReactive;
  }

  /** One-shot strobe flash: fires a single pulse then turns itself off.
   *  No-ops if the continuous strobe is already on (it's already flashing). */
  strobeFlash() {
    if (this.strobe) return;
    this.strobe = true;
    setTimeout(() => { this.strobe = false; }, 120); // one period at 9Hz ≈ 111ms
  }

  setStrobeAmp(v: number) {
    this.strobeAmp = Math.min(1, Math.max(0, v));
    this.compositeMaterial.uniforms.uStrobeAmp.value = this.strobeAmp;
  }

  adjustStrobeAmp(delta: number) {
    this.setStrobeAmp(this.strobeAmp + delta);
  }

  toggleBlackout() {
    this.blackout = !this.blackout;
  }
  setStrobe(v: boolean, silent = false) {
    this.strobe = v;
    if (!silent) this.onStrobeChange?.(v);
  }
  toggleStrobe() {
    this.setStrobe(!this.strobe);
  }
  toggleFreeze() {
    this.frozen = !this.frozen;
  }

  /** Explicit set, not just toggle -- space (pause/resume) forces this to a known state
   *  rather than flipping it, since "paused" should mean the whole scene actually
   *  stopped (uTime included, which otherwise keeps advancing off the wall clock
   *  regardless of audio playback state), not just that the audio went quiet. */
  setFrozen(v: boolean) {
    this.frozen = v;
  }

  /** Call whenever a new lyric line lands (timed or live mode) -- spikes uLyricPulse
   *  to 1, which then decays on its own each frame in update(). */
  triggerLyricPulse() {
    this.lyricPulse = 1;
  }

  update(bands: AudioBands) {
    const now = performance.now();
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.1);
    this.lastFrameTime = now;
    // Wrapped, not left to grow forever: uTime feeds straight into every scene's own
    // sin()/cos() calls (heavily so in some imported/generated ones), and GPU trig
    // built-ins lose precision at large arguments -- exactly the kind of thing that can
    // make a shader that looked right at the start of a long session render as broken
    // (often solid black, everything folding to a degenerate value) hours in, with
    // nothing about it looking like an error. An hour is long enough that a live set
    // essentially never hits the wrap, short enough to stay well inside safe territory
    // on any GPU. The wrap itself is a real, if rare, one-frame animation jump -- a far
    // better trade than "the scene silently breaks after enough uptime."
    if (!this.frozen) this.elapsed = (this.elapsed + dt) % 3600;
    this.lyricPulse = Math.max(0, this.lyricPulse - dt / this.lyricPulseDecay);
    // Ease velocity toward target — gradual ramp-up on press, gradual drift-off on release
    this.cameraVelocitySmoothed += (this.cameraVelocity - this.cameraVelocitySmoothed) * Math.min(1, dt * 2.5);
    this.cameraY += this.cameraVelocitySmoothed * dt * 25;

    const activeBands = this.audioReactive ? bands : { bass: 0, mid: 0, treble: 0 };
    const applyBands = (m: THREE.ShaderMaterial) => {
      m.uniforms.uBass.value = activeBands.bass;
      m.uniforms.uMid.value = activeBands.mid;
      m.uniforms.uTreble.value = activeBands.treble;
      m.uniforms.uLyricPulse.value = this.lyricPulse;
      m.uniforms.uTime.value = this.elapsed;
      m.uniforms.uCameraY.value = this.cameraY;
    };
    applyBands(this.sceneMaterials[this.currentIndex]);
    if (this.nextIndex !== null) applyBands(this.sceneMaterials[this.nextIndex]);

    this.mesh.material = this.sceneMaterials[this.currentIndex];
    this.renderer.setRenderTarget(this.rtA);
    this.renderer.render(this.quadScene, this.camera);

    let mixVal = 0;
    if (this.nextIndex !== null) {
      this.mesh.material = this.sceneMaterials[this.nextIndex];
      this.renderer.setRenderTarget(this.rtB);
      this.renderer.render(this.quadScene, this.camera);

      this.transitionT += dt / this.transitionDuration;
      mixVal = Math.min(this.transitionT, 1);
      if (mixVal >= 1) {
        this.currentIndex = this.nextIndex;
        this.nextIndex = null;
        this.transitionT = 0;
        mixVal = 0;
      }
    }

    // Only render the dedicated typography shader when the text mask is actually on
    // and a typography shader has actually been added -- otherwise it's dead work,
    // most performances never touch this at all.
    const useTypo = this.compositeMaterial.uniforms.uTextMaskOn.value === 1 && this.currentTypoIndex >= 0;
    if (useTypo) {
      const typoMat = this.typoMaterials[this.currentTypoIndex];
      applyBands(typoMat);
      this.mesh.material = typoMat;
      this.renderer.setRenderTarget(this.typoRT);
      this.renderer.render(this.quadScene, this.camera);
      this.compositeMaterial.uniforms.texTypo.value = this.typoRT.texture;
    }
    this.compositeMaterial.uniforms.uUseTypoShader.value = useTypo ? 1 : 0;

    this.compositeMaterial.uniforms.texA.value = this.rtA.texture;
    this.compositeMaterial.uniforms.texB.value = this.rtB.texture;
    this.compositeMaterial.uniforms.uMix.value = mixVal;
    this.compositeMaterial.uniforms.uBlackout.value = this.blackout ? 1 : 0;
    this.compositeMaterial.uniforms.uStrobeOn.value = this.strobe ? 1 : 0;
    this.compositeMaterial.uniforms.uStrobeBass.value = activeBands.bass;
    this.compositeMaterial.uniforms.uTime.value = this.elapsed;

    this.renderer.setRenderTarget(null);
    this.renderer.render(this.compositeScene, this.camera);
  }
}

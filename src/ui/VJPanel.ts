import type { VisualEngine } from "../visuals/Renderer";
import type { LyricOverlay } from "../lyrics/LyricOverlay";
import { LYRIC_STYLES } from "../lyrics/LyricOverlay";
import { deleteShader } from "../projects/db";

/**
 * `P` (or the always-visible bottom tab): a compact, toggleable bar of just the live
 * performance controls -- background scene, lyric style, hue, intensity, speed, and the
 * three hard-cut moves (blackout/strobe/freeze) -- as one glance-down panel instead of
 * digging through the top jukebox chips' generate/prompt/Shadertoy panels for a quick
 * change mid-song. It doesn't duplicate authoring (no generate/modify/import here,
 * that's still Background/Typography) -- purely the knobs you'd reach for live.
 */
export class VJPanel {
  private toggleBtn = document.getElementById("vj-panel-toggle") as HTMLButtonElement;
  private panel = document.getElementById("vj-panel") as HTMLElement;
  private scenePicker = document.getElementById("vj-panel-scene-picker") as HTMLElement;
  private stylePicker = document.getElementById("vj-panel-style-picker") as HTMLElement;
  private huePicker = document.getElementById("vj-panel-hue-picker") as HTMLElement;
  private intensityVal = document.getElementById("vj-panel-intensity-val") as HTMLElement;
  private speedVal = document.getElementById("vj-panel-speed-val") as HTMLElement;
  private intensityMinus = document.getElementById("vj-panel-intensity-minus") as HTMLButtonElement;
  private intensityPlus = document.getElementById("vj-panel-intensity-plus") as HTMLButtonElement;
  private speedMinus = document.getElementById("vj-panel-speed-minus") as HTMLButtonElement;
  private speedPlus = document.getElementById("vj-panel-speed-plus") as HTMLButtonElement;
  private blackoutBtn = document.getElementById("vj-panel-blackout-btn") as HTMLButtonElement;
  private strobeBtn = document.getElementById("vj-panel-strobe-btn") as HTMLButtonElement;
  private freezeBtn = document.getElementById("vj-panel-freeze-btn") as HTMLButtonElement;
  private audioReactiveBtn = document.getElementById("vj-panel-audio-reactive-btn") as HTMLButtonElement;
  private strobeAmpVal = document.getElementById("vj-panel-strobe-amp-val") as HTMLElement;
  private strobeAmpMinus = document.getElementById("vj-panel-strobe-amp-minus") as HTMLButtonElement;
  private strobeAmpPlus = document.getElementById("vj-panel-strobe-amp-plus") as HTMLButtonElement;

  private visual: VisualEngine;
  private lyricOverlay: LyricOverlay;

  constructor(visual: VisualEngine, lyricOverlay: LyricOverlay) {
    this.visual = visual;
    this.lyricOverlay = lyricOverlay;

    this.toggleBtn.addEventListener("click", () => this.toggle());
    this.intensityMinus.addEventListener("click", () => this.visual.adjustIntensity(-0.1));
    this.intensityPlus.addEventListener("click", () => this.visual.adjustIntensity(0.1));
    this.speedMinus.addEventListener("click", () => this.visual.adjustSpeed(-0.15));
    this.speedPlus.addEventListener("click", () => this.visual.adjustSpeed(0.15));
    this.blackoutBtn.addEventListener("click", () => {
      this.visual.toggleBlackout();
      this.updateToggleButtons();
    });
    this.strobeBtn.addEventListener("click", () => {
      this.visual.toggleStrobe();
      this.updateToggleButtons();
    });
    this.freezeBtn.addEventListener("click", () => {
      this.visual.toggleFreeze();
      this.updateToggleButtons();
    });
    this.strobeAmpMinus.addEventListener("click", () => { this.visual.adjustStrobeAmp(-0.1); this.render(); });
    this.strobeAmpPlus.addEventListener("click", () => { this.visual.adjustStrobeAmp(0.1); this.render(); });
    this.audioReactiveBtn.addEventListener("click", () => {
      this.visual.toggleAudioReactive();
      this.updateToggleButtons();
    });
  }

  get isOpen(): boolean {
    return !this.panel.hidden;
  }

  toggle() {
    this.panel.hidden = !this.panel.hidden;
    this.toggleBtn.classList.toggle("active", this.isOpen);
    if (this.isOpen) this.render();
  }

  /** Call whenever scene/style/hue changed some other way (keyboard, another panel) --
   *  main.ts wires this alongside its other on*Change work. Cheap to call unconditionally
   *  even while closed: render() itself is the only real work, and it early-returns. */
  refresh() {
    if (this.isOpen) this.render();
  }

  /** Call every frame while open -- just three class toggles, not a rebuild, so this is
   *  cheap enough for the main render loop (same pattern as HUD.update()). Needed because
   *  blackout/strobe/freeze aren't on the automation/on*Change hook system (deliberately
   *  out of scope there, see AutomationTrack), so this is the only way the buttons stay
   *  honest when toggled via keyboard while the panel is sitting open. */
  updateToggleButtons() {
    if (!this.isOpen) return;
    this.blackoutBtn.classList.toggle("active", this.visual.blackout);
    this.strobeBtn.classList.toggle("active", this.visual.strobe);
    this.freezeBtn.classList.toggle("active", this.visual.frozen);
    this.audioReactiveBtn.classList.toggle("active", this.visual.audioReactive);
  }

  private render() {
    this.renderScenePicker();
    this.renderStylePicker();
    this.renderHuePicker();
    this.intensityVal.textContent = this.visual.intensity.toFixed(2);
    this.speedVal.textContent = this.visual.speed.toFixed(2);
    this.strobeAmpVal.textContent = this.visual.strobeAmp.toFixed(2);
    this.updateToggleButtons();
  }

  private renderScenePicker() {
    this.scenePicker.innerHTML = "";
    const current = this.visual.currentSceneIndex;
    this.visual.sceneNames.forEach((name, i) => {
      if (this.visual.isSceneDeleted(i)) return;

      const item = document.createElement("div");
      item.className = "picker-item";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-btn" + (i === current ? " active" : "");
      btn.textContent = name;
      btn.addEventListener("click", () => {
        this.visual.switchScene(i);
        this.renderScenePicker();
      });
      item.appendChild(btn);

      if (i > 0) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "picker-delete-btn";
        del.textContent = "×";
        del.title = `delete "${name}"`;
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          const dbId = this.visual.deleteCustomScene(i);
          if (dbId) void deleteShader(dbId);
          this.renderScenePicker();
        });
        item.appendChild(del);
      }

      this.scenePicker.appendChild(item);
    });
  }

  private renderStylePicker() {
    this.stylePicker.innerHTML = "";
    const current = this.lyricOverlay.styleName;
    LYRIC_STYLES.forEach((name, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-btn" + (name === current ? " active" : "");
      btn.textContent = name;
      btn.addEventListener("click", () => {
        this.lyricOverlay.setStyle(i);
        this.renderStylePicker();
      });
      this.stylePicker.appendChild(btn);
    });
  }

  private renderHuePicker() {
    this.huePicker.innerHTML = "";
    const current = this.visual.hue;
    this.visual.huePalette.forEach((hue) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = Math.abs(hue - current) < 0.5;
      btn.className = "hue-swatch" + (isActive ? " active" : "");
      btn.style.background = `hsl(${hue}, 70%, 55%)`;
      btn.title = `hue ${Math.round(hue)}°`;
      btn.addEventListener("click", () => {
        this.visual.setHue(hue);
        this.renderHuePicker();
      });
      this.huePicker.appendChild(btn);
    });
  }
}

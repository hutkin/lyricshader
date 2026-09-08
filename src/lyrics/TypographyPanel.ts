import { LYRIC_STYLES } from "./LyricOverlay";
import type { LyricOverlay } from "./LyricOverlay";
import type { VisualEngine } from "../visuals/Renderer";
import { TEXT_MASK_FONTS } from "../visuals/TextMaskRenderer";
import type { TextMaskRenderer } from "../visuals/TextMaskRenderer";
import { putShader, deleteShader } from "../projects/db";

/**
 * Click the jukebox "typography" chip: a visible, clickable grid of the 6 lyric
 * styles (replacing the blind Shift+1..6 keyboard shortcut, which had zero on-screen
 * indication of what style was even active), plus -- for style 6, "shader" -- its own
 * generative layer: by default the letters just show the background scene's own
 * colors, but you can prompt Claude for a shader dedicated to the *text*, independent
 * of whatever the background is doing (same /api/shader Claude writes background
 * scenes with -- the shader doesn't know which purpose it's for).
 */
export class TypographyPanel {
  private chip = document.getElementById("jukebox-typography") as HTMLButtonElement;
  private statusChip = document.getElementById("jukebox-typography-status") as HTMLElement;
  private panel = document.getElementById("typography-panel") as HTMLElement;
  private picker = document.getElementById("typography-picker") as HTMLElement;
  private fontPicker = document.getElementById("typography-font-picker") as HTMLElement;
  private closeBtn = document.getElementById("typography-close") as HTMLButtonElement;
  private typoPicker = document.getElementById("typography-shader-picker") as HTMLElement;
  private typoInput = document.getElementById("typography-shader-input") as HTMLTextAreaElement;
  private typoGenerateBtn = document.getElementById("typography-shader-generate-btn") as HTMLButtonElement;
  private typoStatusEl = document.getElementById("typography-shader-status") as HTMLElement;
  private colorInput = document.getElementById("typography-color-input") as HTMLTextAreaElement;
  private colorGenerateBtn = document.getElementById("typography-color-generate-btn") as HTMLButtonElement;
  private colorResetBtn = document.getElementById("typography-color-reset-btn") as HTMLButtonElement;
  private colorStatusEl = document.getElementById("typography-color-status") as HTMLElement;

  private lyricOverlay: LyricOverlay;
  private visual: VisualEngine;
  private textMask: TextMaskRenderer;
  private busy = false;

  constructor(lyricOverlay: LyricOverlay, visual: VisualEngine, textMask: TextMaskRenderer) {
    this.lyricOverlay = lyricOverlay;
    this.visual = visual;
    this.textMask = textMask;
    this.chip.addEventListener("click", () => this.togglePanel());
    this.closeBtn.addEventListener("click", () => this.closePanel());
    this.typoGenerateBtn.addEventListener("click", () => void this.generateTypographyShader());
    this.colorGenerateBtn.addEventListener("click", () => void this.generateTextColors());
    this.colorResetBtn.addEventListener("click", () => {
      this.lyricOverlay.resetColors();
      this.colorStatusEl.textContent = "reset -- text color follows the hue wheel again";
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.panel.hidden) this.closePanel();
    });

    this.statusChip.textContent = this.lyricOverlay.styleName;
  }

  /** Call whenever the style changes some other way (Shift+1..6 still works) --
   *  main.ts wires this alongside its other onStyleChange work, so the chip and
   *  an open panel both stay honest regardless of how the style actually changed. */
  refresh() {
    this.statusChip.textContent = this.lyricOverlay.styleName;
    if (!this.panel.hidden) this.renderPicker();
  }

  private togglePanel() {
    if (this.panel.hidden) this.openPanel();
    else this.closePanel();
  }

  private openPanel() {
    this.panel.hidden = false;
    this.typoStatusEl.textContent = "";
    this.renderPicker();
    this.renderFontPicker();
    this.renderTypoPicker();
  }

  private closePanel() {
    this.panel.hidden = true;
  }

  private renderFontPicker() {
    this.fontPicker.innerHTML = "";
    TEXT_MASK_FONTS.forEach((font) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-btn" + (font.name === this.textMask.currentFont.name ? " active" : "");
      btn.style.fontFamily = font.family;
      btn.style.fontWeight = String(font.weight);
      btn.textContent = font.name;
      btn.addEventListener("click", () => {
        this.textMask.setFont(font);
        this.lyricOverlay.setFontFamily(font);
        this.renderFontPicker();
      });
      this.fontPicker.appendChild(btn);
    });
  }

  private renderPicker() {
    this.picker.innerHTML = "";
    LYRIC_STYLES.forEach((name, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-btn" + (name === this.lyricOverlay.styleName ? " active" : "");
      btn.textContent = `${i + 1}: ${name}`;
      btn.addEventListener("click", () => {
        this.lyricOverlay.setStyle(i);
        this.renderPicker();
      });
      this.picker.appendChild(btn);
    });
  }

  private renderTypoPicker() {
    this.typoPicker.innerHTML = "";

    const bgBtn = document.createElement("button");
    bgBtn.type = "button";
    bgBtn.className = "picker-btn" + (this.visual.currentTypographyIndex < 0 ? " active" : "");
    bgBtn.textContent = "background (default)";
    bgBtn.addEventListener("click", () => {
      this.visual.useBackgroundForText();
      this.renderTypoPicker();
    });
    this.typoPicker.appendChild(bgBtn);

    this.visual.typographySceneNames.forEach((name, i) => {
      if (this.visual.isTypoSceneDeleted(i)) return;

      const item = document.createElement("div");
      item.className = "picker-item";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-btn" + (i === this.visual.currentTypographyIndex ? " active" : "");
      btn.textContent = name;
      btn.addEventListener("click", () => {
        this.visual.selectTypographyScene(i);
        this.renderTypoPicker();
      });
      item.appendChild(btn);

      const del = document.createElement("button");
      del.type = "button";
      del.className = "picker-delete-btn";
      del.textContent = "×";
      del.title = `delete "${name}"`;
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        const dbId = this.visual.deleteTypographyScene(i);
        if (dbId) void deleteShader(dbId);
        this.renderTypoPicker();
      });
      item.appendChild(del);

      this.typoPicker.appendChild(item);
    });
  }

  /** clean/kinetic/chaos's glow and cinema's text color all default to the shared
   *  --hue custom property (same knob the background scenes use) -- that's why they
   *  read as "the same color" regardless of style. This asks Claude for an independent
   *  scheme (see /api/text-style) and applies it via LyricOverlay.setCustomColors. */
  private async generateTextColors() {
    if (this.busy) return;
    const prompt = this.colorInput.value.trim();
    if (!prompt) {
      this.colorStatusEl.textContent = "describe a text color/glow first";
      return;
    }

    this.busy = true;
    this.colorGenerateBtn.disabled = true;
    this.colorStatusEl.textContent = "asking Claude for a color scheme…";

    try {
      const res = await fetch("/api/text-style", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);

      this.lyricOverlay.setCustomColors(data.textColor, data.glow1, data.glow2);
      this.colorStatusEl.textContent = `applied -- ${data.textColor} text, ${data.glow1}/${data.glow2} glow`;
    } catch (err) {
      this.colorStatusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
      this.colorGenerateBtn.disabled = false;
    }
  }

  private async generateTypographyShader() {
    if (this.busy) return;
    const prompt = this.typoInput.value.trim();
    if (!prompt) {
      this.typoStatusEl.textContent = "describe a look for the text first";
      return;
    }

    this.busy = true;
    this.typoGenerateBtn.disabled = true;
    this.typoStatusEl.textContent = "asking Claude for a text shader…";

    try {
      const res = await fetch("/api/shader", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);

      const label = prompt.length > 24 ? `${prompt.slice(0, 24)}…` : prompt;
      const id = crypto.randomUUID();
      this.visual.addTypographyScene(label, data.fragmentShader, id);
      void putShader({ id, kind: "typography", name: label, source: data.fragmentShader, savedAt: Date.now() });
      // The style has to actually be "shader" for a typography shader to show at all.
      const shaderStyleIndex = LYRIC_STYLES.indexOf("shader");
      if (this.lyricOverlay.styleName !== "shader") this.lyricOverlay.setStyle(shaderStyleIndex);
      this.typoStatusEl.textContent = `"${label}" active — switch away and back if it looks broken`;
      this.renderTypoPicker();
    } catch (err) {
      this.typoStatusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
      this.typoGenerateBtn.disabled = false;
    }
  }
}

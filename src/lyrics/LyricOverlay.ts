import type { LyricLine } from "./LyricsEngine";
import type { FontPreset } from "../visuals/TextMaskRenderer";

export const LYRIC_STYLES = ["clean", "glitch", "kinetic", "cinema", "chaos", "shader", "warp", "shred"] as const;
export type LyricStyle = (typeof LYRIC_STYLES)[number];

/** Renders the current lyric line into the DOM overlay div, re-triggering CSS
 *  animations only when the line actually changes. Style is a CSS class swap for
 *  the first five -- see styles.css for what "clean"/"glitch"/"kinetic"/"cinema"/
 *  "chaos" look like. "shader" is different: it renders nothing here at all --
 *  main.ts feeds the line to a TextMaskRenderer instead, which masks the *scene's*
 *  own colors into the shape of the letters via Renderer.setTextMask, so the DOM
 *  overlay must stay empty to avoid double text. */
export class LyricOverlay {
  private styleIndex = 0;
  private el: HTMLElement;

  /** Fires whenever the style actually changes -- main.ts uses this to react
   *  immediately (e.g. switching into/out of "shader") without waiting for the
   *  next lyric line change. */
  onStyleChange: (() => void) | null = null;

  constructor(el: HTMLElement) {
    this.el = el;
    this.applyStyleClass();
  }

  get styleName(): LyricStyle {
    return LYRIC_STYLES[this.styleIndex];
  }

  /** `silent`: skip onStyleChange -- used when restoring saved state or replaying an
   *  automation timeline during export, so that doesn't itself generate a keyframe. */
  setStyle(index: number, silent = false) {
    if (index < 0 || index >= LYRIC_STYLES.length || index === this.styleIndex) return;
    this.styleIndex = index;
    this.applyStyleClass();
    if (!silent) this.onStyleChange?.();
  }

  nextStyle() {
    this.setStyle((this.styleIndex + 1) % LYRIC_STYLES.length);
  }

  /** Applies the typography panel's font pick as `--lyric-font` on the overlay, so
   *  every DOM style (clean/kinetic/cinema/chaos) actually renders in it -- previously
   *  the font picker only affected "shader" (the canvas text-mask TextMaskRenderer
   *  draws). Deliberately font-family only, not weight/size: each style's own weight is
   *  part of its look (cinema's lighter subtitle vs. kinetic's heavy pop), so swapping
   *  the *font* shouldn't also flatten that difference. "glitch" keeps its own hardcoded
   *  monospace regardless -- that's core to the RGB-split look, not just a default. */
  setFontFamily(font: FontPreset) {
    this.el.style.setProperty("--lyric-font", font.family);
  }

  /** Overrides clean/kinetic/chaos's glow and cinema's text color, which otherwise all
   *  read off the single global `--hue` (the same knob the background scenes use) --
   *  that's why every style looks like "the same pink" until you turn the hue wheel.
   *  TypographyPanel's text-style prompt calls this with a Claude-picked scheme. */
  setCustomColors(textColor: string, glow1: string, glow2: string) {
    this.el.style.setProperty("--lyric-color", textColor);
    this.el.style.setProperty("--lyric-glow-1", glow1);
    this.el.style.setProperty("--lyric-glow-2", glow2);
  }

  /** Back to every style's default: colors/glow driven by the global hue again. */
  resetColors() {
    this.el.style.removeProperty("--lyric-color");
    this.el.style.removeProperty("--lyric-glow-1");
    this.el.style.removeProperty("--lyric-glow-2");
  }

  private applyStyleClass() {
    for (const s of LYRIC_STYLES) this.el.classList.remove(`style-${s}`);
    this.el.classList.add(`style-${this.styleName}`);
  }

  showLine(line: LyricLine | null) {
    this.el.innerHTML = "";
    if (this.styleName === "shader") return; // rendered into the shader itself instead
    if (!line || !line.text) return;

    const div = document.createElement("div");
    div.className = "line";
    div.textContent = line.text;
    div.setAttribute("data-text", line.text);

    if (this.styleName === "chaos") {
      const rx = (Math.random() * 2 - 1) * 12; // vw
      const ry = (Math.random() * 2 - 1) * 10; // vh
      const rot = (Math.random() * 2 - 1) * 8; // deg
      div.style.setProperty("--cx", `${rx}vw`);
      div.style.setProperty("--cy", `${ry}vh`);
      div.style.setProperty("--cr", `${rot}deg`);
    }

    this.el.appendChild(div);
  }
}

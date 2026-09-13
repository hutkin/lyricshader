import * as THREE from "three";

export interface FontPreset {
  name: string;
  family: string; // CSS font-family stack -- all system/web-safe, nothing to load
  weight: number;
}

// Real named display faces instead of generic stacks -- loaded via Google Fonts
// (index.html's <link>, so they're already fetched by the time a lyric line first
// draws) with a system-font fallback for anything not on Google Fonts. ITC Playbill
// itself is a paid, licensed face with no free web version -- "Playbill" here is
// Sancreek, the closest free lookalike (same wood-type circus-poster feel).
export const TEXT_MASK_FONTS: FontPreset[] = [
  // Techno / sci-fi
  { name: "Audiowide", family: '"Audiowide", sans-serif', weight: 400 },
  { name: "Rajdhani", family: '"Rajdhani", sans-serif', weight: 700 },
  { name: "Syncopate", family: '"Syncopate", sans-serif', weight: 700 },
  { name: "Chakra Petch", family: '"Chakra Petch", sans-serif', weight: 700 },
  { name: "Russo One", family: '"Russo One", sans-serif', weight: 400 },
  { name: "Black Ops", family: '"Black Ops One", sans-serif', weight: 400 },
  { name: "Share Tech", family: '"Share Tech Mono", monospace', weight: 400 },
  // Impact / display
  { name: "Bebas Neue", family: '"Bebas Neue", Impact, sans-serif', weight: 400 },
  { name: "Anton", family: "Anton, Impact, sans-serif", weight: 400 },
  { name: "Oswald", family: 'Oswald, "Arial Narrow", sans-serif', weight: 700 },
  { name: "Bungee", family: "Bungee, sans-serif", weight: 400 },
  { name: "Helvetica", family: '"Helvetica Neue", Helvetica, Arial, sans-serif', weight: 800 },
  // Editorial / serif
  { name: "Bodoni", family: '"Bodoni Moda", Didot, "Times New Roman", serif', weight: 700 },
  { name: "Playfair", family: '"Playfair Display", Georgia, serif', weight: 900 },
  { name: "Cormorant", family: '"Cormorant Garamond", Garamond, serif', weight: 700 },
  { name: "Playbill", family: 'Sancreek, "Playbill", serif', weight: 400 },
  { name: "mono", family: 'ui-monospace, "SF Mono", Menlo, monospace', weight: 700 },
];

/**
 * Draws the current lyric line to an offscreen 2D canvas (white text on transparent)
 * and exposes it as a THREE.CanvasTexture. Renderer.setTextMask feeds this into the
 * composite pass, which uses its alpha channel to mask the scene's own colors down
 * to the shape of the letters -- "letters made of the shader" instead of plain text
 * drawn on top of it. Screen-space, so it always matches the current window size.
 *
 * The shader (background or typography) only ever paints *inside* this shape -- it
 * has no influence on the shape itself. Changing the shape (the actual letterforms)
 * is what setFont is for, a separate, independent control.
 */
export class TextMaskRenderer {
  private canvas = document.createElement("canvas");
  private ctx: CanvasRenderingContext2D;
  readonly texture: THREE.CanvasTexture;
  private currentText = "";
  private font: FontPreset = TEXT_MASK_FONTS[0];

  /** Fires on a real font change (not a silent restore/replay) -- main.ts wires this to
   *  AutomationTrack.record so a font swap mid-song shows up in the export timeline too. */
  onFontChange: ((font: FontPreset) => void) | null = null;

  constructor() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;

    window.addEventListener("resize", () => this.resize());
  }

  private resize() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    this.redraw();
  }

  setText(text: string) {
    this.currentText = text;
    this.redraw();
  }

  setFont(font: FontPreset, silent = false) {
    this.font = font;
    this.redraw();
    if (!silent) this.onFontChange?.(font);
  }

  get currentFont(): FontPreset {
    return this.font;
  }

  private redraw() {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (this.currentText) {
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const maxWidth = canvas.width * 0.86;
      let fontSize = Math.min(canvas.height * 0.22, 220);
      const cssFont = (size: number) => `${this.font.weight} ${size}px ${this.font.family}`;
      ctx.font = cssFont(fontSize);
      while (fontSize > 20 && ctx.measureText(this.currentText).width > maxWidth) {
        fontSize -= 4;
        ctx.font = cssFont(fontSize);
      }

      ctx.fillText(this.currentText, canvas.width / 2, canvas.height / 2);
    }

    this.texture.needsUpdate = true;
  }
}

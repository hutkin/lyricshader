export type FrameMode = "off" | "16:9" | "9:16";

export interface CropFraction {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Press V: cycles a centered aspect-ratio guide (off -> 16:9 -> 9:16 -> off) so you
 *  can compose within the frame you'll actually export for YouTube, even though the
 *  live window/display is whatever shape it happens to be. Recorder reads
 *  getCropFraction() to actually crop the recording to match what this shows --
 *  the guide isn't just cosmetic. */
export class FrameGuide {
  private el = document.getElementById("frame-guide") as HTMLElement;
  private mode: FrameMode = "off";

  constructor() {
    window.addEventListener("resize", () => this.render());
  }

  get modeName(): FrameMode {
    return this.mode;
  }

  cycle() {
    this.mode = this.mode === "off" ? "16:9" : this.mode === "16:9" ? "9:16" : "off";
    this.render();
  }

  private box() {
    const ratio = this.mode === "16:9" ? 16 / 9 : 9 / 16;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let w: number;
    let h: number;
    if (vw / vh > ratio) {
      h = vh;
      w = h * ratio;
    } else {
      w = vw;
      h = w / ratio;
    }
    return { vw, vh, w, h, left: (vw - w) / 2, top: (vh - h) / 2 };
  }

  private render() {
    if (this.mode === "off") {
      this.el.hidden = true;
      return;
    }
    this.el.hidden = false;
    const { w, h, left, top } = this.box();
    this.el.style.width = `${w}px`;
    this.el.style.height = `${h}px`;
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  /** Normalized (0..1) crop rect matching what's currently shown, or null when the
   *  guide is off (record the tab uncropped, whatever shape it naturally is). Same
   *  fractions regardless of devicePixelRatio, since both the on-screen guide and
   *  the captured video scale together with the viewport. */
  getCropFraction(): CropFraction | null {
    if (this.mode === "off") return null;
    const { vw, vh, w, h, left, top } = this.box();
    return { x: left / vw, y: top / vh, w: w / vw, h: h / vh };
  }
}

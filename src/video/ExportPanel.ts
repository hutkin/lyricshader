import type { Exporter } from "./Exporter";

/**
 * Click the jukebox "export" chip. Primary action: **download decisions** -- the
 * automation timeline (see AutomationTrack) as JSON, no screen capture involved at all.
 * getDisplayMedia + MediaRecorder + ffmpeg (the "record the screen" option below it) is
 * still here but explicitly secondary now -- it needs a real-time screen-share, re-
 * encodes whatever the browser happened to composite, and hasn't reliably produced a
 * clean file. The decisions JSON is the actual record of what the performance did,
 * timestamped against the song, for a proper offline renderer (a later pipeline stage)
 * to play back exactly -- not this app's own live approximation of it.
 */
export class ExportPanel {
  private chip = document.getElementById("jukebox-export") as HTMLButtonElement;
  private statusChip = document.getElementById("jukebox-export-status") as HTMLElement;
  private panel = document.getElementById("export-panel") as HTMLElement;
  private decisionsBtn = document.getElementById("export-decisions-btn") as HTMLButtonElement;
  private startBtn = document.getElementById("export-start-btn") as HTMLButtonElement;
  private stopBtn = document.getElementById("export-stop-btn") as HTMLButtonElement;
  private closeBtn = document.getElementById("export-close") as HTMLButtonElement;
  private statusEl = document.getElementById("export-status") as HTMLElement;

  private exporter: Exporter;
  private getSongName: () => string;

  constructor(exporter: Exporter, getSongName: () => string) {
    this.exporter = exporter;
    this.getSongName = getSongName;
    this.chip.addEventListener("click", () => this.togglePanel());
    this.closeBtn.addEventListener("click", () => this.closePanel());
    this.decisionsBtn.addEventListener("click", () => this.downloadDecisions());
    this.startBtn.addEventListener("click", () => void this.start());
    this.stopBtn.addEventListener("click", () => this.exporter.stop());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.panel.hidden) this.closePanel();
    });

    this.exporter.onStatusChange = (status) => {
      this.statusEl.textContent = status;
      this.statusChip.textContent = this.exporter.exporting ? "exporting…" : "click to export";
      this.render();
    };
  }

  private togglePanel() {
    if (this.panel.hidden) this.openPanel();
    else this.closePanel();
  }

  private openPanel() {
    this.panel.hidden = false;
    this.render();
  }

  private closePanel() {
    this.panel.hidden = true;
  }

  private render() {
    this.startBtn.disabled = this.exporter.exporting;
    this.stopBtn.hidden = !this.exporter.exporting;
  }

  private downloadDecisions() {
    this.exporter.downloadDecisions(this.getSongName());
  }

  private async start() {
    this.statusEl.textContent = 'requesting screen share -- pick "this tab" in the picker…';
    this.render();
    try {
      await this.exporter.start();
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }
}

import type { Exporter } from "./Exporter";
import type { Recorder } from "./Recorder";

/**
 * Click the jukebox "export" chip. Primary action: **download decisions** -- the
 * automation timeline (see AutomationTrack) as JSON, no screen capture involved at all.
 * Canvas-composite recording (the "record" option below it) captures glCanvas + text
 * layer directly -- no screen-share picker, no UI can appear, records shader + lyrics
 * only even if the VJ panel is open. The decisions JSON is the actual record of what the performance did,
 * timestamped against the song, for a proper offline renderer (a later pipeline stage)
 * to play back exactly -- not this app's own live approximation of it.
 */
export class ExportPanel {
  private chip = document.getElementById("jukebox-export") as HTMLButtonElement;
  private statusChip = document.getElementById("jukebox-export-status") as HTMLElement;
  private panel = document.getElementById("export-panel") as HTMLElement;
  private decisionsBtn = document.getElementById("export-decisions-btn") as HTMLButtonElement;
  private snapshotBtn = document.getElementById("export-snapshot-btn") as HTMLButtonElement;
  private importBtn = document.getElementById("export-import-btn") as HTMLButtonElement;
  private importFile = document.getElementById("export-import-file") as HTMLInputElement;
  private directBtn = document.getElementById("export-direct-btn") as HTMLButtonElement;
  private startBtn = document.getElementById("export-start-btn") as HTMLButtonElement;
  private stopBtn = document.getElementById("export-stop-btn") as HTMLButtonElement;
  private closeBtn = document.getElementById("export-close") as HTMLButtonElement;
  private statusEl = document.getElementById("export-status") as HTMLElement;
  private layersCheckbox = document.getElementById("export-layers-checkbox") as HTMLInputElement;

  private exporter: Exporter;
  private recorder: Recorder;
  private getSongName: () => string;

  constructor(exporter: Exporter, recorder: Recorder, getSongName: () => string) {
    this.exporter = exporter;
    this.recorder = recorder;
    this.getSongName = getSongName;
    this.layersCheckbox.addEventListener("change", () => {
      this.recorder.layersMode = this.layersCheckbox.checked;
    });
    this.chip.addEventListener("click", () => this.togglePanel());
    this.closeBtn.addEventListener("click", () => this.closePanel());
    this.decisionsBtn.addEventListener("click", () => this.downloadDecisions());
    this.snapshotBtn.addEventListener("click", () => this.snapshotCurrent());
    this.importBtn.addEventListener("click", () => this.importFile.click());
    this.importFile.addEventListener("change", () => void this.handleImport());
    this.directBtn.addEventListener("click", () => void this.startDirect());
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
    const busy = this.exporter.exporting;
    this.directBtn.disabled = busy;
    this.startBtn.disabled = busy;
    this.stopBtn.hidden = !busy;
  }

  private snapshotCurrent() {
    const count = this.exporter.snapshotCurrentAsDecisions();
    this.statusEl.textContent = `✓ locked ${count} settings at t=0 — export will hold this look the whole song`;
  }

  private downloadDecisions() {
    this.exporter.downloadDecisions(this.getSongName());
  }

  private async handleImport() {
    const file = this.importFile.files?.[0];
    if (!file) return;
    this.importFile.value = "";
    try {
      const text = await file.text();
      const json = JSON.parse(text) as { keyframes?: unknown[] };
      if (!Array.isArray(json.keyframes)) throw new Error("no keyframes array in file");
      const count = this.exporter.importDecisions(json as { keyframes: { time: number; param: string; value: number | string }[] });
      this.statusEl.textContent = `✓ loaded ${count} decisions into timeline — press R to record or use screen recording below`;
    } catch (err) {
      this.statusEl.textContent = `import failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async startDirect() {
    this.statusEl.textContent = "going fullscreen, then rendering…";
    this.render();
    try {
      await this.exporter.startDirect();
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }

  private async start() {
    this.statusEl.textContent = "starting screen recording…";
    this.render();
    try {
      await this.exporter.start();
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }
}

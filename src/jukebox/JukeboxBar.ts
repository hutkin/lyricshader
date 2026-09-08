import type { LyricsEngine } from "../lyrics/LyricsEngine";
import { linesToLRC } from "../lyrics/LyricsEngine";
import { downloadTextFile } from "../util/download";

/**
 * The persistent top bar: exactly one active song, one active lyrics. No slots,
 * no library, nothing saved between reloads -- load what you need for this event,
 * work the visuals, done. The song chip just reflects what's loaded (load it via
 * the O picker or drag-and-drop, same as always); the lyrics chip opens a small
 * non-modal panel to paste lyrics and either go live immediately or auto-sync
 * them to the loaded song via the local sync-server.
 */
export class JukeboxBar {
  private songNameEl = document.getElementById("jukebox-song-name") as HTMLElement;
  private lyricsBtn = document.getElementById("jukebox-lyrics") as HTMLButtonElement;
  private lyricsStatusEl = document.getElementById("jukebox-lyrics-status") as HTMLElement;
  private panel = document.getElementById("jukebox-lyrics-panel") as HTMLElement;
  private lyricsInput = document.getElementById("jukebox-lyrics-input") as HTMLTextAreaElement;
  private liveBtn = document.getElementById("jukebox-live-btn") as HTMLButtonElement;
  private syncBtn = document.getElementById("jukebox-sync-btn") as HTMLButtonElement;
  private uploadBtn = document.getElementById("jukebox-upload-btn") as HTMLButtonElement;
  private downloadBtn = document.getElementById("jukebox-download-btn") as HTMLButtonElement;
  private closeBtn = document.getElementById("jukebox-lyrics-close") as HTMLButtonElement;
  private statusEl = document.getElementById("jukebox-status") as HTMLElement;

  private lyrics: LyricsEngine;
  private currentMp3: Blob | null = null;
  private busy = false;

  onRequestSongPicker: (() => void) | null = null;
  /** Wired to the same hidden file input the L keyboard shortcut uses, so uploading
   *  a .lrc/.txt from inside the panel goes through the exact same load path (and
   *  autosave/status update) as dragging one onto the window. */
  onRequestLyricsPicker: (() => void) | null = null;
  /** Fires after song or lyrics state actually changes (not on every keypress) --
   *  main.ts hooks this to autosave the checkpoint slot. */
  onStateChanged: (() => void) | null = null;

  constructor(lyrics: LyricsEngine) {
    this.lyrics = lyrics;

    (document.getElementById("jukebox-song") as HTMLButtonElement).addEventListener("click", () =>
      this.onRequestSongPicker?.(),
    );
    this.lyricsBtn.addEventListener("click", () => this.togglePanel());
    this.closeBtn.addEventListener("click", () => this.closePanel());
    this.liveBtn.addEventListener("click", () => this.useLive());
    this.uploadBtn.addEventListener("click", () => this.onRequestLyricsPicker?.());
    this.syncBtn.addEventListener("click", () => void this.autoSync());
    this.downloadBtn.addEventListener("click", () => this.downloadLrc());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.panel.hidden) this.closePanel();
    });
  }

  /** Call whenever a song is loaded, from wherever it was loaded (picker, drop, or a
   *  restored project/autosave). `silent`: skip onStateChanged -- used only when
   *  restoring, where firing it triggers an immediate reactive autosave (see main.ts)
   *  that reads visual.currentSceneIndex/hue/etc *before* the restore's own
   *  switchScene/setHue/etc have actually taken effect (switchScene in particular
   *  doesn't update currentSceneIndex synchronously -- it only lands ~0.45s later,
   *  once the crossfade animation completes in the render loop). Without `silent`,
   *  every single restore was overwriting the very snapshot it just loaded with
   *  pre-restore defaults, an instant, 100%-reproducible self-corruption. */
  setSong(name: string, blob: Blob, silent = false) {
    this.currentMp3 = blob;
    this.songNameEl.textContent = name;
    if (!silent) this.onStateChanged?.();
  }

  /** Call whenever lyrics are loaded from elsewhere (a dropped .lrc/.txt, the
   *  tap-to-sync tool) so the chip stays an honest reflection of current state. */
  setLyricsStatus(text: string) {
    this.lyricsStatusEl.textContent = text;
  }

  private togglePanel() {
    if (this.panel.hidden) this.openPanel();
    else this.closePanel();
  }

  private openPanel() {
    this.panel.hidden = false;
    this.statusEl.textContent = "";
    this.updateDownloadButton();
    setTimeout(() => this.lyricsInput.focus(), 0);
  }

  private closePanel() {
    this.panel.hidden = true;
  }

  private updateDownloadButton() {
    this.downloadBtn.disabled = !(this.lyrics.mode === "timed" && this.lyrics.lines.length > 0);
  }

  /** So a sync that just took several minutes of CPU time doesn't have to be
   *  redone next time -- keep the file, drag it back in (or load it from a
   *  Project Slot, which already keeps its own copy). */
  private downloadLrc() {
    if (this.lyrics.mode !== "timed" || this.lyrics.lines.length === 0) return;
    downloadTextFile(`${this.songNameEl.textContent || "lyrics"}.lrc`, linesToLRC(this.lyrics.lines));
  }

  private useLive() {
    const rawLines = this.lyricsInput.value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (rawLines.length === 0) {
      this.statusEl.textContent = "paste some lyrics first";
      return;
    }
    this.lyrics.loadManual(rawLines);
    this.setLyricsStatus(`${rawLines.length} lines — live mode`);
    this.updateDownloadButton();
    this.closePanel();
    this.onStateChanged?.();
  }

  private async autoSync() {
    if (this.busy) return;
    const lyricsText = this.lyricsInput.value.trim();
    if (!lyricsText) {
      this.statusEl.textContent = "paste lyrics first";
      return;
    }
    if (!this.currentMp3) {
      this.statusEl.textContent = "load a song first";
      return;
    }

    this.busy = true;
    this.syncBtn.disabled = true;
    this.statusEl.textContent = "syncing… this can take a few minutes on CPU, don't close the tab";

    try {
      const form = new FormData();
      form.append("mp3", this.currentMp3, "song.mp3");
      form.append("lyrics", lyricsText);
      const res = await fetch("/api/sync", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `sync failed (${res.status})`);

      this.lyrics.loadFromLRC(data.lrc);
      this.setLyricsStatus("synced to song");
      this.updateDownloadButton();
      this.closePanel();
      this.onStateChanged?.();
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
      this.syncBtn.disabled = false;
    }
  }
}

import { getAllProjects, getProject, putProject, deleteProject, type ProjectSnapshot } from "./db";
import type { Keyframe } from "../video/AutomationTrack";

export const SLOT_COUNT = 10;
// Outside the visible 1-9/0 grid, so it never collides with a real slot or shows up
// in the list -- written automatically whenever song/lyrics state changes, and
// checked once on startup so a refresh never throws away synced work.
const AUTOSAVE_SLOT = -1;

export interface CurrentState {
  songName: string;
  mp3: Blob;
  lyricsMode: "timed" | "manual" | "none";
  lyricsData: string;
  scene: number;
  lyricStyle: number;
  hue: number;
  intensity: number;
  speed: number;
  automation: Keyframe[];
}

function mkBtn(label: string, onClick: () => void, cls?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

function escapeHtml(s: string): string {
  const div = document.createElement("div");
  div.textContent = s;
  return div.innerHTML;
}

function relTime(ts: number): string {
  const min = Math.floor((Date.now() - ts) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/**
 * Press S: up to 10 checkpoint slots for a song's whole working state (the mp3,
 * lyrics, and current visual settings) -- built for a song that takes several
 * days to get right across multiple sessions. Unlike the old Song Library this
 * replaced, there's no separate "add" form: saving just snapshots whatever's
 * already loaded and dialed in, and loading restores it exactly.
 */
export class ProjectSlots {
  private panel = document.getElementById("projects-panel") as HTMLElement;
  private listEl = document.getElementById("projects-list") as HTMLElement;
  private statusEl = document.getElementById("projects-status") as HTMLElement;

  private projects = new Map<number, ProjectSnapshot>();

  getCurrentState: (() => CurrentState | null) | null = null;
  onLoad: ((snapshot: ProjectSnapshot) => void) | null = null;

  constructor() {
    void this.refresh();
  }

  get isOpen() {
    return !this.panel.hidden;
  }

  /** Silently snapshots current state to the reserved autosave slot. No-op if
   *  nothing's loaded yet. Cheap enough to call on every song/lyrics change --
   *  just don't call it from a hot path like per-frame or per-keypress. */
  async autosave() {
    const state = this.getCurrentState?.();
    if (!state) return;
    await putProject({
      slot: AUTOSAVE_SLOT,
      name: state.songName,
      mp3: state.mp3,
      lyricsMode: state.lyricsMode,
      lyricsData: state.lyricsData,
      scene: state.scene,
      lyricStyle: state.lyricStyle,
      hue: state.hue,
      intensity: state.intensity,
      speed: state.speed,
      automation: state.automation,
      savedAt: Date.now(),
    });
  }

  /** Call once on startup. Restores the autosave slot if one exists (silently --
   *  there's nothing to confirm, it's just "the app looks like you left it").
   *  Returns whether it found and restored one. */
  async restoreAutosaveIfAny(): Promise<boolean> {
    const snapshot = await getProject(AUTOSAVE_SLOT);
    if (!snapshot) return false;
    this.onLoad?.(snapshot);
    return true;
  }

  async open() {
    this.panel.hidden = false;
    this.statusEl.textContent = "";
    await this.refresh();
  }

  close() {
    this.panel.hidden = true;
  }

  private async refresh() {
    const all = await getAllProjects();
    this.projects = new Map(all.map((p) => [p.slot, p]));
    this.render();
  }

  private render() {
    this.listEl.innerHTML = "";
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const p = this.projects.get(slot);
      const key = slot === 9 ? "0" : String(slot + 1);

      const row = document.createElement("div");
      row.className = "project-row" + (p ? " has-project" : "");

      const info = document.createElement("div");
      info.className = "project-row-info";
      info.innerHTML =
        `<span class="project-row-key">${key}</span>` +
        `<span class="project-row-name">${p ? escapeHtml(p.name) : "empty"}</span>` +
        (p ? `<span class="project-row-time">${relTime(p.savedAt)}</span>` : "");
      row.appendChild(info);

      const actions = document.createElement("div");
      actions.className = "project-row-actions";
      if (p) {
        actions.append(
          mkBtn("load", () => this.loadSlot(slot)),
          mkBtn("save", () => void this.saveSlot(slot), "secondary"),
          mkBtn("×", () => void this.deleteSlot(slot), "secondary"),
        );
      } else {
        actions.append(mkBtn("save current here", () => void this.saveSlot(slot)));
      }
      row.appendChild(actions);
      this.listEl.appendChild(row);
    }
  }

  private loadSlot(slot: number) {
    const p = this.projects.get(slot);
    if (!p) return;
    this.onLoad?.(p);
    this.close();
  }

  private async saveSlot(slot: number) {
    const state = this.getCurrentState?.();
    if (!state) {
      this.statusEl.textContent = "load a song first";
      return;
    }
    const snapshot: ProjectSnapshot = {
      slot,
      name: state.songName,
      mp3: state.mp3,
      lyricsMode: state.lyricsMode,
      lyricsData: state.lyricsData,
      scene: state.scene,
      lyricStyle: state.lyricStyle,
      hue: state.hue,
      intensity: state.intensity,
      speed: state.speed,
      automation: state.automation,
      savedAt: Date.now(),
    };
    await putProject(snapshot);
    this.projects.set(slot, snapshot);
    this.statusEl.textContent = `saved to slot ${slot === 9 ? "0" : slot + 1}`;
    this.render();
  }

  private async deleteSlot(slot: number) {
    await deleteProject(slot);
    this.projects.delete(slot);
    this.render();
  }

  /** KeyboardController calls this first; return true if the key was consumed. */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.isOpen) return false;

    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
      return true;
    }

    if (/^Digit[0-9]$/.test(e.code)) {
      const digit = parseInt(e.code.slice(5), 10);
      const slot = digit === 0 ? 9 : digit - 1;
      e.preventDefault();
      if (this.projects.has(slot)) this.loadSlot(slot);
      else void this.saveSlot(slot);
      return true;
    }

    return true; // no text fields in this panel -- swallow everything else
  }
}

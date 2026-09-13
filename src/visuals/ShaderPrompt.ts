import type { VisualEngine } from "./Renderer";
import { wrapShadertoyCode } from "./shadertoyShim";
import { extractPalette, type ExtractedColor } from "./paletteExtract";
import { putShader, deleteShader } from "../projects/db";
import { DEFAULT_HUE_SWATCHES as HUE_SWATCHES } from "./huePalette";

interface ShadertoyResult {
  id: string;
  name: string;
  author: string;
  usable: boolean;
}

/**
 * Click the jukebox "background" chip: pick from the scenes already available (a
 * visible grid, not blind number keys), describe a new one in plain language (sent to
 * /api/shader, the local sync-server calling the Claude API server-side -- the key
 * never touches the browser), or search/import from Shadertoy (/api/shadertoy/*, needs
 * SHADERTOY_API_KEY in .env). Any of these switches to the result immediately. A bad
 * generation/import just looks broken (or black) -- switch scenes and try again,
 * nothing else is affected.
 */
export class ShaderPrompt {
  private chip = document.getElementById("jukebox-shader") as HTMLButtonElement;
  private statusChip = document.getElementById("jukebox-shader-status") as HTMLElement;
  private panel = document.getElementById("shader-prompt-panel") as HTMLElement;
  private scenePicker = document.getElementById("background-scene-picker") as HTMLElement;
  private huePalette = document.getElementById("hue-palette") as HTMLElement;
  private hueImageBtn = document.getElementById("hue-image-btn") as HTMLButtonElement;
  private imagePaletteResetBtn = document.getElementById("hue-image-reset-btn") as HTMLButtonElement;
  private imageCountInput = document.getElementById("hue-image-count") as HTMLInputElement;
  private imageColors: ExtractedColor[] = [];
  private lastImageFile: File | null = null;
  private input = document.getElementById("shader-prompt-input") as HTMLTextAreaElement;
  private generateBtn = document.getElementById("shader-generate-btn") as HTMLButtonElement;
  private modifyCheck = document.getElementById("shader-modify-check") as HTMLInputElement;
  private closeBtn = document.getElementById("shader-prompt-close") as HTMLButtonElement;
  private statusEl = document.getElementById("shader-prompt-status") as HTMLElement;
  private searchInput = document.getElementById("shader-search-input") as HTMLInputElement;
  private searchBtn = document.getElementById("shader-search-btn") as HTMLButtonElement;
  private resultsEl = document.getElementById("shader-search-results") as HTMLElement;
  private pasteInput = document.getElementById("shader-paste-input") as HTMLTextAreaElement;
  private pasteBtn = document.getElementById("shader-paste-btn") as HTMLButtonElement;

  private visual: VisualEngine;
  private busy = false;

  constructor(visual: VisualEngine) {
    this.visual = visual;
    this.chip.addEventListener("click", () => this.togglePanel());
    this.closeBtn.addEventListener("click", () => this.closePanel());
    this.generateBtn.addEventListener("click", () => void this.generate());
    this.searchBtn.addEventListener("click", () => void this.search());
    this.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void this.search();
      }
    });
    this.pasteBtn.addEventListener("click", () => this.importPasted());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.panel.hidden) this.closePanel();
    });

    const imageInput = document.createElement("input");
    imageInput.type = "file";
    imageInput.accept = "image/*";
    imageInput.style.display = "none";
    document.body.appendChild(imageInput);
    this.hueImageBtn.addEventListener("click", () => imageInput.click());
    imageInput.addEventListener("change", () => {
      const file = imageInput.files?.[0];
      if (file) void this.extractHuesFromImage(file);
      imageInput.value = "";
    });
    this.imagePaletteResetBtn.addEventListener("click", () => {
      this.visual.clearImagePalette();
      this.statusEl.textContent = "back to normal rendering -- scenes use their own colors again";
      this.renderHuePalette();
    });
    // Re-extract at the new count without needing to re-pick the file, as long as one's
    // already been provided this session.
    this.imageCountInput.addEventListener("change", () => {
      if (this.lastImageFile) void this.extractHuesFromImage(this.lastImageFile);
    });

    this.statusChip.textContent = this.visual.currentSceneName;
  }

  private async extractHuesFromImage(file: File) {
    this.lastImageFile = file;
    this.statusEl.textContent = "extracting colors…";
    try {
      const count = Math.min(200, Math.max(2, parseInt(this.imageCountInput.value, 10) || 6));
      this.imageColors = await extractPalette(file, count);
      this.statusEl.textContent = this.imageColors.length
        ? `${this.imageColors.length} colors extracted -- every scene is now constrained to just these`
        : "couldn't find any distinct colors in that image";
      if (this.imageColors.length) {
        // `[`/`]` and the swatches below still just shift a scene's own single uHue --
        // that alone can never reproduce an image's actual color mix, only one flat
        // tone at a time. setImagePalette is the real constraint: every rendered pixel,
        // from whichever scene, snaps to the nearest of these actual extracted colors.
        this.visual.setPalette(this.imageColors.map((c) => c.hue));
        this.visual.setImagePalette(this.imageColors);
      }
      this.renderHuePalette();
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    }
  }

  /** Call whenever the scene changed some other way (VJPanel's own picker, deleting the
   *  active scene from there, restoring a project slot) -- main.ts wires this alongside
   *  its other on*Change work so the jukebox chip and an open panel both stay honest. */
  refresh() {
    this.statusChip.textContent = this.visual.currentSceneName;
    if (!this.panel.hidden) this.renderScenePicker();
  }

  private togglePanel() {
    if (this.panel.hidden) this.openPanel();
    else this.closePanel();
  }

  private openPanel() {
    this.panel.hidden = false;
    this.statusEl.textContent = "";
    this.renderScenePicker();
    this.renderHuePalette();
    setTimeout(() => this.input.focus(), 0);
  }

  private renderHuePalette() {
    this.huePalette.innerHTML = "";
    const current = this.visual.hue;

    const addSwatch = (hue: number, rgbCss?: string) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = Math.abs(hue - current) < 15;
      btn.className = "hue-swatch" + (isActive ? " active" : "");
      btn.style.background = rgbCss ?? `hsl(${hue}, 70%, 55%)`;
      btn.title = `hue ${hue}°`;
      btn.addEventListener("click", () => {
        this.visual.setHue(hue);
        this.renderHuePalette();
      });
      this.huePalette.appendChild(btn);
    };

    HUE_SWATCHES.forEach((hue) => addSwatch(hue));

    if (this.imageColors.length > 0) {
      const divider = document.createElement("span");
      divider.className = "hint";
      divider.style.width = "100%";
      divider.textContent = "from your image (every scene is constrained to these):";
      this.huePalette.appendChild(divider);
      this.imageColors.forEach((c) =>
        addSwatch(c.hue, `rgb(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)})`),
      );
      this.imagePaletteResetBtn.hidden = !this.visual.usingImagePalette;
    }
  }

  /** A visible, clickable grid of every scene that exists right now (whatever's been
   *  generated/modified/imported this session -- there are no built-ins anymore),
   *  highlighting the current one, each with a small delete "x" except index 0 (the
   *  permanent blank placeholder -- not a real scene, can't be removed). */
  private renderScenePicker() {
    this.scenePicker.innerHTML = "";
    const names = this.visual.sceneNames;
    const current = this.visual.currentSceneIndex;
    names.forEach((name, i) => {
      if (this.visual.isSceneDeleted(i)) return;

      const item = document.createElement("div");
      item.className = "picker-item";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-btn" + (i === current ? " active" : "");
      btn.textContent = `${i + 1}: ${name}`;
      btn.addEventListener("click", () => {
        this.visual.switchScene(i);
        this.statusChip.textContent = name;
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
          // If this was the active scene, VisualEngine.deleteCustomScene fires
          // onSceneChange itself (main.ts -> this.refresh()), which re-renders the
          // picker and updates the status chip -- no need to duplicate that here.
          const dbId = this.visual.deleteCustomScene(i);
          if (dbId) void deleteShader(dbId);
          this.renderScenePicker();
        });
        item.appendChild(del);
      }

      this.scenePicker.appendChild(item);
    });
  }

  private closePanel() {
    this.panel.hidden = true;
  }

  private async generate() {
    if (this.busy) return;
    const prompt = this.input.value.trim();
    if (!prompt) {
      this.statusEl.textContent = "describe a visual first";
      return;
    }
    const modifying = this.modifyCheck.checked;

    this.busy = true;
    this.generateBtn.disabled = true;
    this.statusEl.textContent = modifying ? "asking Claude to modify the current scene…" : "asking Claude for a shader…";

    try {
      const res = await fetch("/api/shader", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt, existingCode: modifying ? this.visual.currentSceneSource : undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);

      const trimmed = prompt.length > 28 ? `${prompt.slice(0, 28)}…` : prompt;
      const label = modifying ? `mod: ${trimmed}` : trimmed;
      const id = crypto.randomUUID();
      this.visual.addCustomScene(label, data.fragmentShader, id);
      void putShader({ id, kind: "background", name: label, source: data.fragmentShader, savedAt: Date.now() });
      this.statusChip.textContent = `${label} — switched to it`;
      this.statusEl.textContent = "added as a new scene (switch away and back if it looks broken)";
      this.modifyCheck.checked = false;
      this.renderScenePicker();
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
      this.generateBtn.disabled = false;
    }
  }

  private async search() {
    if (this.busy) return;
    const q = this.searchInput.value.trim();
    if (!q) {
      this.statusEl.textContent = "type something to search Shadertoy for";
      return;
    }

    this.busy = true;
    this.searchBtn.disabled = true;
    this.resultsEl.innerHTML = "";
    this.statusEl.textContent = "searching Shadertoy…";

    try {
      const res = await fetch(`/api/shadertoy/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `search failed (${res.status})`);

      const results = (data.results ?? []) as ShadertoyResult[];
      this.statusEl.textContent = results.length ? "" : "no results";
      this.renderResults(results);
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
      this.searchBtn.disabled = false;
    }
  }

  /** No API key, no fetch, no Cloudflare -- Shadertoy blocks server-side requests
   *  entirely (their own internal page-load endpoint included), so the reliable path
   *  for one specific shader is: open its page yourself, copy the code out of the
   *  editor pane, paste it here. Wrapped and added exactly like a search import. */
  private importPasted() {
    const code = this.pasteInput.value.trim();
    if (!code) {
      this.statusEl.textContent = "paste some code first";
      return;
    }
    if (!/mainImage\s*\(/.test(code)) {
      this.statusEl.textContent = 'no mainImage(...) found -- make sure you copied the "Image" tab\'s code, not a Buffer/Common tab';
      return;
    }

    const firstLine = code.split("\n")[0]?.replace(/^\/\/\s*/, "").trim();
    const label = firstLine && firstLine.length < 40 ? firstLine : "shadertoy import";

    try {
      const wrapped = wrapShadertoyCode(code);
      const id = crypto.randomUUID();
      this.visual.addCustomScene(label, wrapped, id);
      void putShader({ id, kind: "background", name: label, source: wrapped, savedAt: Date.now() });
      this.statusChip.textContent = `${label} (Shadertoy) — switched to it`;
      this.statusEl.textContent =
        "added as a new scene -- note it won't react to bass/mid/treble/hue/intensity, only speed";
      this.pasteInput.value = "";
      this.renderScenePicker();
    } catch (err) {
      // Most common cause: the shader samples iChannel0-3 (textures/buffers/audio
      // input), which this app has no way to feed -- that's an undeclared-identifier
      // compile error, not a bug in the paste itself.
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    }
  }

  private renderResults(results: ShadertoyResult[]) {
    this.resultsEl.innerHTML = "";
    for (const r of results) {
      const row = document.createElement("div");
      row.className = "shadertoy-result" + (r.usable ? "" : " unusable");

      const info = document.createElement("div");
      info.className = "shadertoy-result-info";
      info.innerHTML = `${escapeHtml(r.name)} <span class="author">by ${escapeHtml(r.author)}</span>`;
      row.appendChild(info);

      const btn = document.createElement("button");
      btn.type = "button";
      if (r.usable) {
        btn.textContent = "use";
        btn.addEventListener("click", () => void this.importShader(r));
      } else {
        btn.textContent = "uses iChannel";
        btn.disabled = true;
        btn.title = "uses texture/buffer inputs not supported here";
      }
      row.appendChild(btn);

      this.resultsEl.appendChild(row);
    }
  }

  private async importShader(r: ShadertoyResult) {
    if (this.busy) return;
    this.busy = true;
    this.statusEl.textContent = `importing "${r.name}"…`;

    try {
      const res = await fetch(`/api/shadertoy/shader/${encodeURIComponent(r.id)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `import failed (${res.status})`);

      const wrapped = wrapShadertoyCode(data.code);
      const id = crypto.randomUUID();
      this.visual.addCustomScene(data.name, wrapped, id);
      void putShader({ id, kind: "background", name: data.name, source: wrapped, savedAt: Date.now() });
      this.statusChip.textContent = `${data.name} (Shadertoy) — switched to it`;
      this.statusEl.textContent =
        "added as a new scene -- note it won't react to bass/mid/treble/hue/intensity, only speed, since it doesn't know about those controls";
      this.renderScenePicker();
    } catch (err) {
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }
}

function escapeHtml(s: string): string {
  const div = document.createElement("div");
  div.textContent = s;
  return div.innerHTML;
}

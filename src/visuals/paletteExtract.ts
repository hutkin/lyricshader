function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function hslToRgb(h: number, s: number, l: number): [r: number, g: number, b: number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60)       { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else              { r = c; b = x; }
  return [r + m, g + m, b + m];
}

function rgbToHsl(r: number, g: number, b: number): [h: number, s: number, l: number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

export interface ExtractedColor {
  hue: number; // 0..360, for the hue-swatch UI and [ / ] stepping (VisualEngine.setPalette)
  r: number; // 0..1, for actually constraining rendered colors to this image's real
  g: number; // palette (VisualEngine.setImagePalette) -- hue alone would only ever
  b: number; // reproduce one flat tone, not the image's actual saturation/lightness mix
}

/** Samples an image down to a small grid, buckets pixels by hue (skipping ones too
 *  gray/dark/light to have a meaningful hue), and returns up to `count` of the most
 *  common ones -- weighted by both how common and how saturated, so a few vivid pixels
 *  aren't drowned out by a much larger but dull background. Each bucket's actual
 *  average RGB is kept (not just its hue), so a caller that wants to constrain
 *  rendering to the image's real colors -- not just shift a single hue -- has enough
 *  to do that; see VisualEngine.setImagePalette. */
export async function extractPalette(file: File, count = 6): Promise<ExtractedColor[]> {
  const img = await loadImage(file);
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);

  const buckets = new Map<number, { count: number; hueTotal: number; sTotal: number; lTotal: number; rTotal: number; gTotal: number; bTotal: number }>();
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 128) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.15 || l < 0.08 || l > 0.92) continue; // skip near-gray/near-black/near-white
    const key = Math.round(h / 2) * 2; // 2deg buckets — finer resolution for up to 200 colors
    const b = buckets.get(key) ?? { count: 0, hueTotal: 0, sTotal: 0, lTotal: 0, rTotal: 0, gTotal: 0, bTotal: 0 };
    b.count += 1;
    b.hueTotal += h;
    b.sTotal += s;
    b.lTotal += l;
    b.rTotal += data[i];
    b.gTotal += data[i + 1];
    b.bTotal += data[i + 2];
    buckets.set(key, b);
  }

  return [...buckets.values()]
    .sort((a, b) => {
      // Sort by vibrancy: saturation² × brightness bonus, with pixel count as a mild tiebreaker
      // so large dull areas (grey rocks, muddy sky) don't bury small vivid accent colors.
      const vibrancy = (bkt: typeof a) => {
        const avgS = bkt.sTotal / bkt.count;
        const avgL = bkt.lTotal / bkt.count;
        // Peak around L=0.55 — rich and bright, not dark or washed-out
        const brightBonus = Math.max(0, 1 - Math.abs(avgL - 0.55) * 2);
        return avgS * avgS * (0.6 + 0.4 * brightBonus) * Math.log1p(bkt.count);
      };
      return vibrancy(b) - vibrancy(a);
    })
    .slice(0, count)
    .map((b) => {
      const hue = Math.round(b.hueTotal / b.count);
      // Vivify: keep the image's hue but push saturation and lightness to shader-level
      // vibrancy so the palette constraint doesn't mute the scenes. The image's own
      // S/L values are typically dull (real-world photo vs. a raymarched neon field) --
      // using them directly makes every scene look like a faded photograph.
      const avgL = b.lTotal / b.count;
      const targetS = 0.88;
      const targetL = Math.min(0.62, Math.max(0.42, avgL * 0.5 + 0.3)); // bias toward vivid mid-range
      const [r, g, bv] = hslToRgb(hue, targetS, targetL);
      return { hue, r, g, b: bv };
    });
}

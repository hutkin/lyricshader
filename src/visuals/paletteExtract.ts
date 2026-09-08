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
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);

  const buckets = new Map<number, { count: number; hueTotal: number; weight: number; rTotal: number; gTotal: number; bTotal: number }>();
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 128) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.15 || l < 0.08 || l > 0.92) continue; // skip near-gray/near-black/near-white
    const key = Math.round(h / 10) * 10; // 10deg buckets
    const b = buckets.get(key) ?? { count: 0, hueTotal: 0, weight: 0, rTotal: 0, gTotal: 0, bTotal: 0 };
    b.count += 1;
    b.hueTotal += h;
    b.weight += s;
    b.rTotal += data[i];
    b.gTotal += data[i + 1];
    b.bTotal += data[i + 2];
    buckets.set(key, b);
  }

  return [...buckets.values()]
    .sort((a, b) => b.count * b.weight - a.count * a.weight)
    .slice(0, count)
    .map((b) => ({
      hue: Math.round(b.hueTotal / b.count),
      r: b.rTotal / b.count / 255,
      g: b.gTotal / b.count / 255,
      b: b.bTotal / b.count / 255,
    }));
}

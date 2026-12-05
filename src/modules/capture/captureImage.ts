// ─── The Fridge Door: shrink a photo on the phone ────────────────────
// A phone photo is several megabytes. Cleo reads (and HerNest keeps) a copy
// no longer than 1600px on its long side, a few hundred KB, which is still
// easy to read; the list shows a tiny thumbnail.
import type { AIImage } from "../../core/ai";

export const FULL_SIDE = 1600;
export const THUMB_SIDE = 220;

export interface ShrunkPhoto {
  image: AIImage;     // what Cleo reads and what is stored (JPEG, base64)
  url: string;        // data URL of the same image, for showing it now
  thumb: string;      // small data URL saved with the capture
}

// The size that fits inside maxSide without ever enlarging. Exported for tests.
export function fitWithin(w: number, h: number, maxSide: number): { w: number; h: number } {
  const scale = Math.min(1, maxSide / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

function draw(img: HTMLImageElement, maxSide: number, quality: number): string {
  const { w, h } = fitWithin(img.naturalWidth || img.width, img.naturalHeight || img.height, maxSide);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("no_canvas");
  ctx.fillStyle = "#fff";            // screenshots with see-through corners
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return c.toDataURL("image/jpeg", quality);
}

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((ok, err) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => err(new Error("image_load_failed"));
    i.src = src;
  });
}

export async function shrinkDataUrl(src: string): Promise<ShrunkPhoto> {
  const img = await load(src);
  const url = draw(img, FULL_SIDE, 0.82);
  return { url, image: { mediaType: "image/jpeg", data: url.split(",")[1] }, thumb: draw(img, THUMB_SIDE, 0.7) };
}

export async function shrinkFile(file: File): Promise<ShrunkPhoto> {
  const objectUrl = URL.createObjectURL(file);
  try { return await shrinkDataUrl(objectUrl); }
  finally { URL.revokeObjectURL(objectUrl); }
}

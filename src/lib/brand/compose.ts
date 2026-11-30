import "server-only";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import sharp, { type Sharp } from "sharp";
import { designReport, type DesignReport, type PhotoStats } from "./check";
import type { QualityInput } from "./quality";
import { paletteForColor, PALETTE_COLORS } from "./design";
import { designerSvg, FONT_FILES, layoutFor, overlaySvg, type PinTemplate } from "./template";

const fontFiles = () => FONT_FILES.map((f) => path.join(process.cwd(), "public", "fonts", f));

export interface ComposeInput {
  base: Uint8Array;
  title: string;
  template: PinTemplate;
  logo?: { bytes: Uint8Array; contentType: string } | null;
  size: { width: number; height: number };
  quality?: number;
  /** The pin's creative angle (picks the Designer-mix layout). */
  angle?: string;
  /** A real photo from the user's page (often a model): keep text off the top so faces stay visible. */
  pagePhoto?: boolean;
}

/** Layouts that put the headline over the top or middle of the photo, and their bottom-text stand-ins. */
const PHOTO_SAFE: Partial<Record<string, "caption" | "framed">> = { paper: "caption", centered: "framed" };

/** Measures the photo: sharpness, brightness, saturation, clipping, dominant colour and brightness per third. */
export async function measurePhoto(img: Buffer): Promise<{ stats: PhotoStats; color: [number, number, number]; tone: { top: number; middle: number; bottom: number } }> {
  const small = await sharp(img).resize(60, 90, { fit: "fill" }).removeAlpha().raw().toBuffer();
  let sat = 0;
  let lum = 0;
  let clip = 0;
  const thirds = [0, 0, 0];
  const px = small.length / 3;
  for (let i = 0; i < px; i++) {
    const r = small[i * 3] / 255;
    const g = small[i * 3 + 1] / 255;
    const b = small[i * 3 + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sat += max === min ? 0 : (max - min) / (l > 0.5 ? 2 - max - min : max + min);
    lum += y;
    if (y > 0.97 || y < 0.03) clip++;
    thirds[Math.min(2, Math.floor(Math.floor(i / 60) / 30))] += y;
  }
  const edges = sharp(img).resize(400).greyscale().convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 });
  const [lap, focus, st] = await Promise.all([edges.clone().stats(), focalClarity(edges.clone()), sharp(img).stats()]);
  return {
    stats: { sharpness: lap.channels[0].stdev, brightness: lum / px, saturation: sat / px, clipped: clip / px, focus },
    color: [st.dominant.r / 255, st.dominant.g / 255, st.dominant.b / 255],
    tone: { top: thirds[0] / (px / 3), middle: thirds[1] / (px / 3), bottom: thirds[2] / (px / 3) },
  };
}

/**
 * How clearly one area stands out: detail in the sharpest cell of a 4×6 grid divided by the
 * median cell. A sharp subject on a soft background scores high (about 2+); a flat or evenly
 * busy picture with no focal point scores near 1.
 */
async function focalClarity(edges: Sharp): Promise<number> {
  const { data, info } = await edges.raw().toBuffer({ resolveWithObject: true });
  const cols = 4;
  const rows = 6;
  const cw = Math.floor(info.width / cols);
  const ch = Math.floor(info.height / rows);
  const cells: number[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      let sq = 0;
      let n = 0;
      for (let y = r * ch; y < (r + 1) * ch; y += 2)
        for (let x = c * cw; x < (c + 1) * cw; x += 2) {
          const v = data[(y * info.width + x) * info.channels];
          sum += v;
          sq += v * v;
          n++;
        }
      const mean = sum / n;
      cells.push(Math.sqrt(Math.max(0, sq / n - mean * mean)));
    }
  const sorted = [...cells].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 0.0001;
  return Math.round((sorted[sorted.length - 1] / Math.max(median, 0.5)) * 100) / 100;
}

/**
 * 64-bit difference hash of a picture (hex). Near-identical images have hashes only a few bits
 * apart, so duplicates in a batch can be found without storing the images twice.
 */
export async function photoHash(img: Buffer | Uint8Array): Promise<string> {
  const px = await sharp(Buffer.from(img)).greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? "1" : "0";
  let hex = "";
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

/** Crops the base image to the pin size, draws the design on top and self-checks it. Returns a JPEG. */
export async function composePin({ base, title, template, logo, size, quality = 92, angle, pagePhoto }: ComposeInput): Promise<{
  bytes: Uint8Array;
  contentType: "image/jpeg";
  extension: "jpg";
  design: DesignReport;
  /** Difference hash of the photo itself (before text), for duplicate checks. */
  hash: string | null;
  /** What was measured, for the Visual Quality Score. */
  measured: Omit<QualityInput, "nearestDuplicate" | "minimalText">;
}> {
  const { width: W, height: H } = size;
  const src = sharp(Buffer.from(base), { density: 144 });
  const meta = await src.metadata().catch(() => null);
  // High-quality Lanczos resize, then a gentle unsharp mask so the photo stays crisp on phones.
  const resized = await src
    .resize(W, H, { fit: "cover", position: pagePhoto ? "north" : "attention", kernel: "lanczos3" })
    .sharpen({ sigma: 0.6, m1: 0.5, m2: 1.5 })
    .toBuffer();
  // Source pixels that end up in the pin (after the 2:3 crop), to flag images that had to be enlarged.
  const sourceWidth = meta?.width && meta?.height ? Math.min(meta.width, (meta.height * W) / H) : null;
  const logoHref = logo ? `data:${logo.contentType};base64,${Buffer.from(logo.bytes).toString("base64")}` : null;
  const measured = await measurePhoto(resized).catch(() => null);
  const picked = title.trim() ? layoutFor(template, angle, title) : null;
  const layout = picked && pagePhoto && template.style === "auto" ? (PHOTO_SAFE[picked] ?? picked) : picked;
  const input = { width: W, height: H, title, template, logoHref, angle, photoColor: measured?.color ?? null, tone: measured?.tone ?? null };
  const drawn = layout ? designerSvg(input, layout) : null;
  const svg = drawn ? drawn.svg : overlaySvg(input);
  const overlay = new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: { fontFiles: fontFiles(), loadSystemFonts: false, defaultFontFamily: "Poppins" },
  })
    .render()
    .asPng();
  // sRGB JPEG at high quality (4:4:4 chroma keeps text edges crisp); no heavy compression.
  const out = await sharp(resized).composite([{ input: overlay }]).toColourspace("srgb").withIccProfile("srgb").jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer();
  const paletteName =
    template.palette === "auto" && measured ? paletteForColor(measured.color) : template.palette === "auto" ? "auto" : template.palette;
  const design = designReport(measured?.stats ?? null, drawn?.meta ?? null, {
    paletteName: paletteName in PALETTE_COLORS || paletteName === "brand" ? paletteName : undefined,
    resolution: sourceWidth ? sourceWidth / W : undefined,
  });
  const hash = await photoHash(resized).catch(() => null);
  const measuredInput = { photo: measured?.stats ?? null, meta: drawn?.meta ?? null, resolution: sourceWidth ? sourceWidth / W : undefined, width: W, height: H };
  return { bytes: new Uint8Array(out), contentType: "image/jpeg", extension: "jpg", design, hash, measured: measuredInput };
}

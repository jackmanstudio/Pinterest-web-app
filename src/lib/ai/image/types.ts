export interface GeneratedImage {
  bytes: Uint8Array;
  contentType: string;
  extension: string;
  /** "manual" = a photo from the user's own page or upload (not AI). */
  source: "demo" | "ai" | "manual";
  provider: string;
  model: string | null;
  est_cost_usd: number;
}

/** Server-side image provider adapter. Real providers plug in behind this. */
export interface ImageProvider {
  readonly name: string;
  readonly source: "demo" | "ai";
  /** `prompt` is the full, final prompt (see buildImagePrompt). */
  generate(prompt: string, size: { width: number; height: number }): Promise<GeneratedImage>;
}

/** Pinterest's recommended 2:3 pin size. */
export const PIN_IMAGE_SIZE = { width: 1000, height: 1500 } as const;

/**
 * The size to ask an image model for so the picture already has the pin's shape: at least the
 * pixel count of 1024×1536 (native HD), both sides multiples of 16, each side within
 * [256, max]. The compositor then scales it to the exact pin size.
 */
export function nativeSize(pin: { width: number; height: number }, max = 1920): { width: number; height: number } {
  const ratio = pin.height / pin.width;
  // At least native HD; a bigger custom pin asks for its own pixel count (still within the model's max side).
  const area = Math.max(1024 * 1536, pin.width * pin.height);
  let w = Math.sqrt(area / ratio);
  let h = w * ratio;
  const fit = Math.min(1, max / w, max / h);
  w *= fit;
  h *= fit;
  const r16 = (v: number) => Math.max(256, Math.min(max, Math.round(v / 16) * 16));
  return { width: r16(w), height: r16(h) };
}

/** Private Supabase Storage bucket; objects live under <workspace_id>/. */
export const IMAGE_BUCKET = "pin-images";

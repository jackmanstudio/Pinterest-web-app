import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { IMAGE_BUCKET, type GeneratedImage } from "@/lib/ai/image/types";
import { composePin } from "./compose";
import { drawnStyle, pinSize, readTemplate, type PinTemplate } from "./template";
import type { DesignReport } from "./check";
import { nearestHash, visualQuality } from "./quality";
import { isMissingColumn } from "@/lib/supabase/compat";
import type { CreativeBrief } from "@/lib/ai/image/brief";
import { getVisionProvider, type VisionReview } from "@/lib/ai/image/vision";
import { buildImageRequest } from "@/lib/ai/image/prompt";
import { withRetry } from "@/lib/ai/retry";
import type { ImageProvider } from "@/lib/ai/image/types";
import type { WorkspaceNiche } from "@/lib/types";

export interface BrandArt {
  template: PinTemplate;
  logo: { bytes: Uint8Array; contentType: string } | null;
  /** Brand name from the brand settings (used in the art direction checks, never painted into the photo). */
  brandName?: string;
}

const MAX_LOGO_BYTES = 300_000;

/** Decodes a PNG/JPEG data: URL logo (demo mode). Anything else is ignored. */
export function logoFromDataUrl(url: string | null | undefined): BrandArt["logo"] {
  const m = url ? /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(url) : null;
  if (!m) return null;
  const bytes = new Uint8Array(Buffer.from(m[2], "base64"));
  return bytes.length <= MAX_LOGO_BYTES ? { bytes, contentType: m[1] } : null;
}

/** Loads a workspace's pin template and logo (logo must live in that workspace's storage folder). */
export async function brandArtFor(db: SupabaseClient, workspaceId: string): Promise<BrandArt> {
  const { data } = await db.from("brand_settings").select("pin_template, brand_name").eq("workspace_id", workspaceId).maybeSingle();
  const template = readTemplate(data?.pin_template);
  let logo: BrandArt["logo"] = null;
  if (template.logo?.startsWith(`${workspaceId}/`)) {
    const dl = await db.storage.from(IMAGE_BUCKET).download(template.logo);
    if (dl.data && dl.data.size <= MAX_LOGO_BYTES) logo = { bytes: new Uint8Array(await dl.data.arrayBuffer()), contentType: dl.data.type || "image/png" };
  }
  return { template, logo, brandName: (data?.brand_name as string | undefined)?.trim() || undefined };
}

export type PinImage = GeneratedImage & { design: DesignReport; hash: string | null; vision?: VisionReview | null };

/** Turns a raw generated image into the final branded pin (JPEG at pin size). */
export async function brandPinImage(
  img: GeneratedImage,
  title: string,
  art: BrandArt,
  opts: { demo?: boolean; angle?: string; others?: (string | null)[]; minimalText?: boolean; review?: Promise<VisionReview | null> } = {},
): Promise<PinImage> {
  const full = pinSize(art.template);
  const size = opts.demo ? { width: 600, height: Math.round((600 * full.height) / full.width) } : full;
  const noText = art.template.text_mode === "no_text";
  // Image-led pins (art, invitations, products) get a small caption instead of a big headline,
  // unless the brand picked a fixed style.
  const template = opts.minimalText && art.template.style === "auto" ? { ...art.template, style: "subtle" as const } : art.template;
  // The vision check (if any) runs while the pin is drawn.
  const [out, vision] = await Promise.all([
    composePin({ base: img.bytes, title, template, logo: art.logo, size, quality: opts.demo ? 72 : 93, angle: opts.angle, pagePhoto: img.source === "manual" }),
    (opts.review ?? Promise.resolve(null)).catch(() => null),
  ]);
  const quality = visualQuality({ ...out.measured, nearestDuplicate: nearestHash(out.hash, opts.others ?? []), minimalText: opts.minimalText || noText, vision });
  const { measured: _m, ...rest } = out;
  void _m;
  return { ...img, ...rest, vision, design: { ...out.design, quality } };
}

/** How many images one pin may use at most (first try + remakes). IMAGE_MAX_ATTEMPTS, 1-3, default 2. */
export function maxImageAttempts(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.IMAGE_MAX_ATTEMPTS);
  return Number.isFinite(n) && n >= 1 ? Math.min(3, Math.floor(n)) : 2;
}

export interface BestPinOptions {
  angle?: string;
  /** Photo hashes of other pins in this batch/account, for duplicate detection. */
  others?: (string | null)[];
  /** Total images allowed for this pin (default from IMAGE_MAX_ATTEMPTS). */
  maxAttempts?: number;
  /** Don't start another image after this time (ms since epoch), so a function never times out. */
  deadline?: number;
  /** Called before each remake (e.g. the budget check); throw to stop. */
  beforeRetry?: () => Promise<void>;
  minimalText?: boolean;
  /** Vision check of each raw photo (relevance, artifacts, alt text). */
  review?: (img: GeneratedImage) => Promise<VisionReview | null>;
}

/**
 * Makes a branded pin, scores it (Visual Quality Score) and, when the picture is clearly
 * defective (blurry, badly lit, low-res, unreadable or a duplicate of another pin), makes a
 * new one with a different creative direction and the fixes from the check. Stops at the
 * attempt limit or the deadline (never loops), and keeps the best-scoring version.
 * `generate(attempt, fixes)` gets the attempt number (0 = first) so it can vary the brief.
 */
export async function bestPinImage(
  generate: (attempt: number, fixes: string[]) => Promise<GeneratedImage>,
  title: string,
  art: BrandArt,
  opts: BestPinOptions = {},
): Promise<{ image: PinImage; attempts: number; bestAttempt: number }> {
  const max = opts.maxAttempts ?? maxImageAttempts();
  const deadline = opts.deadline ?? Date.now() + 90_000;
  const history: { score: number; problems: string[] }[] = [];
  const t0 = Date.now();
  const raw = await generate(0, []);
  const review = (r: GeneratedImage) => (opts.review && r.source !== "demo" ? opts.review(r) : Promise.resolve(null));
  let best = await brandPinImage(raw, title, art, { demo: raw.source === "demo", angle: opts.angle, others: opts.others, minimalText: opts.minimalText, review: review(raw) });
  let attempts = 1;
  let bestAttempt = 0;
  history.push({ score: best.design.quality!.score, problems: best.design.quality!.problems });
  let last = best;
  while (raw.source === "ai" && last.design.quality!.retry && attempts < max) {
    // Only start another image if the last one would still finish before the deadline.
    const per = (Date.now() - t0) / attempts;
    if (Date.now() + per * 1.3 > deadline) break;
    if (opts.beforeRetry) await opts.beforeRetry();
    const fixes = last.design.quality!.recommendations;
    const next = await generate(attempts, fixes)
      .then((r) => brandPinImage(r, title, art, { angle: opts.angle, others: opts.others, minimalText: opts.minimalText, review: review(r) }))
      .catch(() => null);
    attempts++;
    if (!next) break;
    history.push({ score: next.design.quality!.score, problems: next.design.quality!.problems });
    last = next;
    if (next.design.quality!.score > best.design.quality!.score) {
      best = next;
      bestAttempt = attempts - 1;
    }
  }
  if (history.length > 1) best = { ...best, design: { ...best.design, attempts: history } };
  return { image: best, attempts, bestAttempt };
}

/** What other pins in this account look like: photo hashes and brief signatures, for duplicate checks and variety. */
export async function recentImageLooks(db: SupabaseClient, workspaceId: string, opts: { batchId?: string | null; exclude?: string; limit?: number } = {}): Promise<{ hashes: string[]; signatures: string[] }> {
  let q = db.from("pin_drafts").select("id, image_quality").eq("workspace_id", workspaceId).not("image_quality", "is", null).order("updated_at", { ascending: false }).limit(opts.limit ?? 120);
  if (opts.batchId) q = q.eq("batch_id", opts.batchId);
  const { data, error } = await q;
  // Older database without migration 0019: nothing to compare against yet.
  if (error) return { hashes: [], signatures: [] };
  const rows = (data ?? []).filter((r) => r.id !== opts.exclude) as { image_quality: { hash?: string; signature?: string } | null }[];
  return {
    hashes: rows.map((r) => r.image_quality?.hash).filter((h): h is string => Boolean(h)),
    signatures: rows.map((r) => r.image_quality?.signature).filter((h): h is string => Boolean(h)),
  };
}

/** The record saved on the draft (pin_drafts.image_quality). */
export function imageQualityRecord(image: { design: DesignReport; hash: string | null; vision?: VisionReview | null }, brief: CreativeBrief | null, extra: Record<string, unknown> = {}) {
  const q = image.design.quality;
  return {
    score: q?.score ?? null,
    category: q?.category ?? null,
    status: q?.status ?? "needs_review",
    measured: q?.measured ?? null,
    categories: q?.categories ?? [],
    problems: q?.problems ?? [],
    recommendations: q?.recommendations ?? [],
    nearest_duplicate: q?.nearestDuplicate ?? null,
    width: q?.width ?? null,
    height: q?.height ?? null,
    hash: image.hash,
    signature: brief?.signature ?? null,
    brief: brief ? { style: brief.styleLabel, direction: brief.direction ?? null, concept: brief.concept, composition: brief.composition, lighting: brief.lighting, palette: brief.palette, text_overlay: brief.textOverlay, variant: brief.variant } : null,
    attempts: image.design.attempts ?? null,
    vision: image.vision ? { relevance: image.vision.relevance, composition: image.vision.composition, editorial: image.vision.editorial ?? null, artifacts: image.vision.artifacts, text_in_image: image.vision.text_in_image, seen: image.vision.seen, model: image.vision.model } : null,
    /** Alt text written from the final picture (applied to the pin when the user hasn't edited it). */
    alt_text: image.vision?.alt_text || null,
    reviewed_at: null as string | null,
    layout: image.design.layout,
    checked_at: new Date().toISOString(),
    ...extra,
  };
}

export type ImageQualityRecord = ReturnType<typeof imageQualityRecord>;

/**
 * Saves the quality record; silently skipped on a database without migration 0019.
 * When the vision check wrote alt text from the final picture, it replaces the pin's alt
 * text unless the user changed it since the last image (their edit wins).
 */
export async function saveImageQuality(db: SupabaseClient, draftId: string, record: ImageQualityRecord, current?: AltState): Promise<{ altText: string | null }> {
  const patch: Record<string, unknown> = { image_quality: record };
  let altText: string | null = null;
  if (record.alt_text && current && altIsOurs(current)) {
    patch.alt_text = record.alt_text;
    altText = record.alt_text;
  }
  const res = await db.from("pin_drafts").update(patch).eq("id", draftId);
  if (res.error && !isMissingColumn(res.error)) throw new Error(res.error.message);
  return { altText: res.error ? null : altText };
}

/** The alt text is still the AI's (first image, or unchanged since the last image), so it may be rewritten from the picture. */
export interface AltState {
  alt_text?: string | null;
  image_quality?: { alt_text?: string | null } | null;
  /** The pin already had an image before this one. */
  hadImage?: boolean;
}
export function altIsOurs(current: AltState): boolean {
  if (!current.image_quality) return !current.hadImage;
  const prev = current.image_quality.alt_text;
  return !prev || (current.alt_text ?? "").trim() === prev.trim();
}

/**
 * One AI pin image the full way: creative brief → prompt → image → Visual Quality Score →
 * remake with a new concept when it is defective or a duplicate (bounded by the attempt
 * limit and the deadline). Used by bulk batches and Autopilot; the Studio route does the same.
 */
export async function makeAiPinImage(input: {
  provider: ImageProvider;
  title: string;
  scene: string;
  kind: WorkspaceNiche;
  angle?: string;
  art: BrandArt;
  imageStyle?: string;
  keyword?: string;
  description?: string;
  looks?: { hashes: string[]; signatures: string[] };
  deadline?: number;
  beforeRetry?: () => Promise<void>;
  /** First attempt number (an "Improve" starts after the variants already used). */
  startVariant?: number;
  /** Fixes from an earlier check, applied from the first attempt. */
  fixes?: string[];
  maxAttempts?: number;
}): Promise<{ image: PinImage; attempts: number; brief: CreativeBrief | null }> {
  const briefs: CreativeBrief[] = [];
  const size = pinSize(input.art.template);
  // Direction of the image being made now (attempts run one after another), for the vision check.
  let currentDirection: string | undefined;
  const request = (attempt: number, fixes: string[]) => {
    const r = buildImageRequest({
      title: input.title, scene: input.scene, kind: input.kind, overlay: drawnStyle(input.art.template), angle: input.angle, palette: input.art.template.palette,
      imageStyle: input.imageStyle, keyword: input.keyword, description: input.description, variant: attempt, avoid: input.looks?.signatures, fixes,
      textMode: input.art.template.text_mode, size,
    });
    briefs[attempt] = r.brief;
    currentDirection = r.brief.direction;
    return r.prompt;
  };
  const start = input.startVariant ?? 0;
  const first = request(start, input.fixes ?? []);
  const vision = getVisionProvider();
  const { image, attempts, bestAttempt } = await bestPinImage(
    (attempt, fixes) => withRetry(() => input.provider.generate(attempt ? request(start + attempt, [...(input.fixes ?? []), ...fixes]) : first, size)),
    input.title,
    input.art,
    {
      angle: input.angle, others: input.looks?.hashes, minimalText: briefs[start]?.textOverlay === "minimal", deadline: input.deadline, beforeRetry: input.beforeRetry, maxAttempts: input.maxAttempts,
      review: vision
        ? (img) => vision.review({ bytes: img.bytes, title: input.title, keyword: input.keyword, description: input.description, brandName: input.art.brandName, direction: currentDirection })
        : undefined,
    },
  );
  const brief = briefs[start + bestAttempt] ?? null;
  return { image, attempts, brief };
}

/** The brief as shown on the pin card. */
export function briefSummary(b: CreativeBrief): NonNullable<DesignReport["brief"]> {
  return { style: b.styleLabel, direction: b.direction, concept: b.concept, composition: b.composition, lighting: b.lighting, palette: b.palette, textOverlay: b.textOverlay, variant: b.variant };
}

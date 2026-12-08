import "server-only";
import sharp from "sharp";
import { z } from "zod";
import { LIMITS } from "@/lib/drafts/validation";
import { categoryDirection, DIRECTOR_CHECKLIST, isFashionTopic } from "./direction";

/**
 * Looks at a generated photo with a vision model and answers what code can't measure:
 * does it show what the title promises, are there AI artifacts or painted-in text, and
 * what is actually visible (for alt text written from the real image).
 *
 * Providers: Cloudflare Workers AI (Llama 4 Scout, counts against the free daily
 * allowance) or Claude when TEXT_AI_API_KEY is set. IMAGE_VISION=off turns it off; then
 * relevance stays "check by eye" and nothing else changes.
 */

export const VisionSchema = z.object({
  /** 0-10: how clearly the picture shows the pin's subject as a searcher would expect. */
  relevance: z.number().min(0).max(10),
  /** 0-10: one clear focal point, balanced, uncluttered. */
  composition: z.number().min(0).max(10),
  subject_clear: z.boolean(),
  /** Visible defects: distorted hands/faces, melted objects, extra limbs, watermarks… */
  artifacts: z.array(z.string().max(120)).max(6),
  /** True when the photo itself contains letters, words or fake text (the headline is added later). */
  text_in_image: z.boolean(),
  /** One short sentence: what is in the picture. */
  seen: z.string().max(300),
  /** Alt text describing the actual picture. */
  alt_text: z.string().max(LIMITS.alt_text),
  /** 0-10: the creative director's verdict (premium editorial finish, realism, save-worthy). Optional: older replies lack it. */
  editorial: z.number().min(0).max(10).optional(),
  /** Short note from the creative director check on what would make it more premium. */
  director_note: z.string().max(200).optional(),
});
export type VisionReview = z.infer<typeof VisionSchema> & { model: string };

export interface VisionInput {
  bytes: Uint8Array;
  title: string;
  keyword?: string;
  description?: string;
  /** Brand name from the brand settings. */
  brandName?: string;
  /** The creative direction this pin was made with, e.g. "Premium magazine cover". */
  direction?: string;
}

const SYSTEM = `You are a strict Pinterest art director checking one AI-generated photo before it becomes a pin.
Judge only what you can see. Be honest: a pretty picture that doesn't show the topic gets low relevance.
relevance (0-10): 9-10 = clearly shows exactly what the title promises; 6-8 = related but generic or partly off; 0-5 = wrong or unclear subject.
composition (0-10): one clear focal point, balanced, uncluttered, works as a small phone thumbnail.
artifacts: list real visible defects only (distorted or extra fingers, warped faces, melted or merged objects, broken perspective, watermark, logo, garbled shapes). Empty list if none.
text_in_image: true if the photo contains any letters, words, numbers or fake writing.
seen: one short sentence of what the picture shows.
alt_text: 1-2 plain sentences (80-250 characters) describing what is visible (main subject, objects, colours, setting, layout) for someone who can't see it. Use the main keyword once only if it truly describes the picture. Don't start with "image of" or "photo of", don't copy the title, no marketing words.
editorial (0-10): judge it as an experienced luxury editorial creative director with this checklist: ${DIRECTOR_CHECKLIST.join(" ")} 9-10 = premium magazine-campaign quality on every point; 6-8 = good but ordinary or slightly stock-like; 0-5 = generic, artificial-looking, unrealistic garments, objects or anatomy, or off-category.
director_note: one short sentence on the single change that would make it more premium (empty if none).
Reply with JSON only: {"relevance":n,"composition":n,"subject_clear":bool,"artifacts":[],"text_in_image":bool,"seen":"","alt_text":"","editorial":n,"director_note":""}`;

function userText(i: VisionInput): string {
  const topic = `${i.keyword ?? ""} ${i.title}`;
  const cat = isFashionTopic(topic) ? categoryDirection(topic) : null;
  return [
    `Pin title: ${i.title}`,
    i.keyword && `Main keyword: ${i.keyword}`,
    i.description && `Pin description: ${i.description.slice(0, 400)}`,
    i.brandName && `Brand: ${i.brandName.slice(0, 80)} (known for elegant, sophisticated, professionally designed pins)`,
    i.direction && `Intended creative direction: ${i.direction}`,
    cat && `Category: ${cat.category}. It should show: ${cat.look}.`,
    "Check the attached photo.",
  ].filter(Boolean).join("\n");
}

/** A small JPEG copy is enough to judge the picture and keeps the call cheap. */
async function preview(bytes: Uint8Array): Promise<string> {
  const jpg = await sharp(Buffer.from(bytes)).resize(512, 768, { fit: "inside" }).jpeg({ quality: 82 }).toBuffer();
  return jpg.toString("base64");
}

function parse(raw: unknown): z.infer<typeof VisionSchema> | null {
  let v = raw;
  if (typeof v === "string") {
    const m = /\{[\s\S]*\}/.exec(v);
    if (!m) return null;
    try {
      v = JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    // Models sometimes send numbers as strings or too-long text; tidy before validating.
    for (const k of ["relevance", "composition", "editorial"]) if (typeof o[k] === "string") o[k] = Number(o[k]);
    if (typeof o.editorial !== "number" || !Number.isFinite(o.editorial)) delete o.editorial;
    if (typeof o.director_note === "string") o.director_note = o.director_note.slice(0, 200);
    else delete o.director_note;
    for (const k of ["relevance", "composition", "editorial"]) if (typeof o[k] === "number") o[k] = Math.max(0, Math.min(10, o[k] as number));
    if (typeof o.alt_text === "string") o.alt_text = o.alt_text.trim().slice(0, LIMITS.alt_text);
    if (typeof o.seen === "string") o.seen = o.seen.slice(0, 300);
    if (Array.isArray(o.artifacts)) o.artifacts = o.artifacts.filter((a) => typeof a === "string" && a.trim()).map((a) => String(a).slice(0, 120)).slice(0, 6);
    else o.artifacts = [];
  }
  const p = VisionSchema.safeParse(v);
  return p.success ? p.data : null;
}

export interface VisionProvider {
  readonly name: string;
  review(input: VisionInput): Promise<VisionReview | null>;
}

export const CLOUDFLARE_VISION_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

export class CloudflareVision implements VisionProvider {
  readonly name: string;
  constructor(private readonly opts: { accountId: string; apiToken: string; model?: string; fetchImpl?: typeof fetch }) {
    this.name = `Cloudflare ${(opts.model || CLOUDFLARE_VISION_MODEL).split("/").pop()}`;
  }
  async review(input: VisionInput): Promise<VisionReview | null> {
    const model = this.opts.model || CLOUDFLARE_VISION_MODEL;
    const b64 = await preview(input.bytes);
    const res = await (this.opts.fetchImpl ?? fetch)(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.opts.accountId)}/ai/run/${model}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.opts.apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: [{ type: "text", text: userText(input) }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } }] },
        ],
        max_tokens: 500,
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => null)) as { success?: boolean; result?: { response?: unknown } } | null;
    if (!res.ok || body?.success === false) throw new Error(`Vision check failed (HTTP ${res.status})`);
    const out = parse(body?.result?.response);
    return out ? { ...out, model } : null;
  }
}

export class ClaudeVision implements VisionProvider {
  readonly name: string;
  constructor(private readonly opts: { apiKey: string; model?: string; fetchImpl?: typeof fetch }) {
    this.name = `Claude ${opts.model || "claude-haiku-5-5"}`;
  }
  async review(input: VisionInput): Promise<VisionReview | null> {
    const model = this.opts.model || "claude-haiku-5-5";
    const b64 = await preview(input.bytes);
    const res = await (this.opts.fetchImpl ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": this.opts.apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 600,
        system: SYSTEM,
        messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } }, { type: "text", text: userText(input) }] }],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => null)) as { content?: { type: string; text?: string }[] } | null;
    if (!res.ok) throw new Error(`Vision check failed (HTTP ${res.status})`);
    const out = parse(body?.content?.find((c) => c.type === "text")?.text ?? "");
    return out ? { ...out, model } : null;
  }
}

/** The vision checker from server env, or null when it's off or has no credentials. */
export function getVisionProvider(env: Record<string, string | undefined> = process.env): VisionProvider | null {
  const mode = (env.IMAGE_VISION || "auto").toLowerCase();
  if (mode === "off" || mode === "false" || mode === "0") return null;
  const cf = env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN;
  if ((mode === "claude" || mode === "anthropic" || (mode === "auto" && env.TEXT_AI_API_KEY)) && env.TEXT_AI_API_KEY) return new ClaudeVision({ apiKey: env.TEXT_AI_API_KEY, model: env.VISION_AI_MODEL || undefined });
  if (cf) return new CloudflareVision({ accountId: env.CLOUDFLARE_ACCOUNT_ID!, apiToken: env.CLOUDFLARE_API_TOKEN!, model: env.VISION_AI_MODEL || undefined });
  return null;
}

/** Test hook. */
export const _parseVision = parse;

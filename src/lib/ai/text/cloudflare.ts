import { z } from "zod";
import { PIN_ANGLES, anglesFor } from "@/lib/drafts/angles";
import { DraftContentSchema, LIMITS } from "@/lib/drafts/validation";
import type { GenerateRequest, GenerateResponse } from "@/lib/types";
import { BRAND_SYSTEM, BrandAnalysisSchema, brandUserPrompt, BOARDS_SYSTEM, DRAFT_ONE_SYSTEM, INSIGHTS_SYSTEM, InsightsSchema, boardsUserPrompt, draftsUserPrompt, insightsUserPrompt, type BoardsPromptInput, FIX_COPY_SYSTEM, FixCopySchema, fixCopyUserPrompt, type FixCopyInput, PHOTO_SYSTEM, PhotoPinSetSchema, photoUserPrompt, type PhotoPinsInput, type PhotoPinText } from "./prompt";
import { AiAssignmentSetSchema } from "@/lib/boards/automation";
import { ProviderError, type BoardsOutput, type BrandOutput, type InsightsInput, type InsightsOutput, type PhotoPinsOutput, type TextProvider } from "./types";

/** Cloudflare's free daily allowance is spent (not any other "limit", e.g. a token limit). */
const DAILY_LIMIT = /neuron|quota|allocation|daily (?:free )?limit|limit (?:of|for) (?:the )?day/i;

export const CLOUDFLARE_TEXT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
/** Workers AI model that can look at photos (also used for the image vision check). */
export const CLOUDFLARE_PHOTO_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

/** Trims one photo pin from a vision reply to Pinterest's limits (tags may come as a comma string). */
export function normalizePhotoPin(raw: unknown): PhotoPinText | null {
  const o = (raw ?? {}) as { pins?: unknown[]; pin?: unknown };
  const x = ((Array.isArray(o.pins) ? o.pins[0] : o.pin && typeof o.pin === "object" ? o.pin : raw) ?? {}) as Record<string, unknown>;
  const tags = (Array.isArray(x.tags) ? x.tags : String(x.tags ?? "").split(","))
    .map((t) => String(t).trim().replace(/^#+/, "").trim().toLowerCase())
    .filter(Boolean)
    .slice(0, LIMITS.tags);
  const pin = { title: clip(x.title, LIMITS.title), description: clip(x.description, LIMITS.description), tags, alt_text: clip(x.alt_text, LIMITS.alt_text) };
  const parsed = PhotoPinSetSchema.safeParse({ pins: [pin] });
  return parsed.success ? parsed.data.pins[0] : null;
}

/** What one parallel call returns: a drafts array with a single pin. */
const OneDraftSchema = z.object({ drafts: z.array(DraftContentSchema).length(1) });

/** The first draft in a reply, whatever wrapper the model used ({drafts:[…]}, {draft:{…}} or the bare object). */
function firstDraft(out: unknown): unknown {
  const o = (out ?? {}) as { drafts?: unknown[]; draft?: unknown };
  if (Array.isArray(o.drafts)) return o.drafts[0];
  if (o.draft && typeof o.draft === "object") return o.draft;
  return out;
}

interface Options {
  accountId: string;
  apiToken: string;
  model?: string;
  fetchImpl?: typeof fetch;
}

const clip = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);

/** Models sometimes run a little over Pinterest's limits; trim instead of failing the whole set. */
export function normalizeDrafts(raw: unknown, angles: readonly { label: string }[] = PIN_ANGLES): unknown {
  const drafts = (raw as { drafts?: unknown[] } | null)?.drafts;
  if (!Array.isArray(drafts)) return raw;
  return {
    drafts: drafts.slice(0, 5).map((d, i) => {
      const x = (d ?? {}) as Record<string, unknown>;
      const tags = (Array.isArray(x.tags) ? x.tags : String(x.tags ?? "").split(","))
        .map((t) => String(t).replace(/^#/, "").trim())
        .filter(Boolean)
        .slice(0, LIMITS.tags);
      return {
        angle: angles[i]?.label ?? clip(x.angle, 60),
        concept: clip(x.concept, 400),
        title: clip(x.title, LIMITS.title),
        description: clip(x.description, LIMITS.description),
        tags,
        alt_text: clip(x.alt_text, LIMITS.alt_text),
        image_prompt: clip(x.image_prompt, 1200),
      };
    }),
  };
}

/**
 * Cloudflare Workers AI text adapter (free daily allocation, shared with
 * Workers AI images). Uses JSON mode so the five drafts come back as data.
 * POST /accounts/{id}/ai/run/{model} with messages + response_format.
 */
export class CloudflareTextProvider implements TextProvider {
  readonly source = "ai" as const;
  readonly name: string;
  private readonly model: string;

  constructor(private readonly opts: Options) {
    this.model = opts.model || CLOUDFLARE_TEXT_MODEL;
    this.name = `Cloudflare ${this.model.replace(/^@[^/]+\/[^/]+\//, "")}`;
  }

  private async run(system: string, user: string, schema: z.ZodType, maxTokens: number, timeoutMs = 90_000) {
    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.opts.accountId)}/ai/run/${this.model}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.opts.apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [
            { role: "system", content: `${system}\nReply with JSON only, matching the given schema.` },
            { role: "user", content: user },
          ],
          response_format: { type: "json_schema", json_schema: z.toJSONSchema(schema) },
          max_tokens: maxTokens,
          temperature: 0.8,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if ((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError")
        throw new ProviderError(`The text AI took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Please retry; non-English pins take longer.`, 504, true);
      throw new ProviderError(`Text AI unreachable: ${(e as Error).message}`, 502, true);
    }
    const body = (await res.json().catch(() => null)) as {
      success?: boolean;
      result?: { response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      errors?: { message?: string }[];
    } | null;
    if (!res.ok || body?.success === false) {
      const msg = body?.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) throw new ProviderError("Cloudflare rejected the credentials for text AI. Check CLOUDFLARE_API_TOKEN (needs Workers AI permission).", 502, false);
      if (res.status === 429 || DAILY_LIMIT.test(msg)) throw new ProviderError(`Daily AI limit reached: today's free AI allowance is used up. It resets at midnight UTC. Your saved pins are safe and can still be edited. (Cloudflare: ${msg.slice(0, 160)})`, 429, false);
      throw new ProviderError(`Text generation failed: ${msg}`, res.status >= 500 ? 503 : 502, res.status >= 500);
    }
    let out = body?.result?.response;
    if (typeof out === "string") {
      try {
        out = JSON.parse(out.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      } catch {
        throw new ProviderError("The AI reply wasn't valid JSON. Please retry.", 502, true);
      }
    }
    return { out, usage: { input_tokens: body?.result?.usage?.prompt_tokens ?? 0, output_tokens: body?.result?.usage?.completion_tokens ?? 0 } };
  }

  /**
   * One call per pin, all at once: each writes a single draft for its own angle. The model writes
   * ~1/N of the text per call, so a set takes about as long as one pin instead of all of them in a row.
   * Only `req.count` pins are written (the old single call always wrote five).
   */
  async generateDrafts(req: GenerateRequest): Promise<GenerateResponse> {
    // Urdu, Arabic, Hindi etc. use several tokens per word: give them room so the JSON isn't cut off.
    const nonEnglish = Boolean(req.language && !/^english$/i.test(req.language) && !/^roman/i.test(req.language));
    const angles = anglesFor(req.style, req.idea);
    const n = Math.min(Math.max(req.count ?? angles.length, 1), angles.length);
    const one = async (i: number) => {
      const { out, usage } = await this.run(DRAFT_ONE_SYSTEM, draftsUserPrompt(req, i), OneDraftSchema, nonEnglish ? 1800 : 1100, 60_000);
      const parsed = OneDraftSchema.safeParse(normalizeDrafts({ drafts: [firstDraft(out)] }, [angles[i]]));
      if (!parsed.success) throw new ProviderError("The AI returned incomplete drafts. Please retry.", 502, true);
      return { draft: parsed.data.drafts[0], usage };
    };
    // One quick retry per pin, so a single bad reply doesn't fail the whole set.
    const withOneRetry = (i: number) =>
      one(i).catch((e) => {
        if (e instanceof ProviderError && e.retryable) return one(i);
        throw e;
      });
    const results = await Promise.all(Array.from({ length: n }, (_, i) => withOneRetry(i)));
    const usage = results.reduce((u, r) => ({ input_tokens: u.input_tokens + r.usage.input_tokens, output_tokens: u.output_tokens + r.usage.output_tokens }), { input_tokens: 0, output_tokens: 0 });
    return { source: "ai", provider: this.name, model: this.model, drafts: results.map((r) => r.draft), usage };
  }

  async generateInsights(input: InsightsInput): Promise<InsightsOutput> {
    const { out, usage } = await this.run(INSIGHTS_SYSTEM, insightsUserPrompt(input), InsightsSchema, 3000);
    const parsed = InsightsSchema.safeParse(out);
    if (!parsed.success) throw new ProviderError("The AI response was incomplete. Please retry.", 502, true);
    return { insights: parsed.data.insights, model: this.model, usage };
  }

  async assignBoards(input: BoardsPromptInput): Promise<BoardsOutput> {
    const { out, usage } = await this.run(BOARDS_SYSTEM, boardsUserPrompt(input), AiAssignmentSetSchema, 4000);
    const parsed = AiAssignmentSetSchema.safeParse(out);
    if (!parsed.success) throw new ProviderError("The AI board picks were incomplete. Please retry.", 502, true);
    return { assignments: parsed.data.assignments, model: this.model, usage };
  }

  async analyzeBrand(pageText: string): Promise<BrandOutput> {
    const { out, usage } = await this.run(BRAND_SYSTEM, brandUserPrompt(pageText), BrandAnalysisSchema, 1200, 45_000);
    const parsed = BrandAnalysisSchema.safeParse(out);
    if (!parsed.success) throw new ProviderError("The AI brand analysis was incomplete. Please retry.", 502, true);
    return { brand: parsed.data, model: this.model, usage };
  }

  /**
   * Pin copy that describes what is really in each photo, using Workers AI's vision model
   * (one call per photo, side by side). Without this the user had to type a topic for every photo.
   */
  async describePhotos(input: PhotoPinsInput, images: { base64: string; mediaType: "image/jpeg" }[]): Promise<PhotoPinsOutput> {
    const f = this.opts.fetchImpl ?? fetch;
    const model = CLOUDFLARE_PHOTO_MODEL;
    const one = async (i: number) => {
      const prompt = photoUserPrompt({ ...input, photos: [input.photos[i] ?? { topic: "" }] });
      let res: Response;
      try {
        res = await f(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.opts.accountId)}/ai/run/${model}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.opts.apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [
              { role: "system", content: `${PHOTO_SYSTEM}\nReply with JSON only: {"pins":[{"title":"…","description":"…","tags":["…"],"alt_text":"…"}]}` },
              { role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:${images[i].mediaType};base64,${images[i].base64}` } }] },
            ],
            max_tokens: 900,
            temperature: 0.6,
          }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        if ((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError") throw new ProviderError("The photo AI took longer than 60 seconds and was stopped. Please retry.", 504, true);
        throw new ProviderError(`Photo AI unreachable: ${(e as Error).message}`, 502, true);
      }
      const body = (await res.json().catch(() => null)) as { success?: boolean; result?: { response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } }; errors?: { message?: string }[] } | null;
      if (!res.ok || body?.success === false) {
        const msg = body?.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${res.status}`;
        if (res.status === 429 || DAILY_LIMIT.test(msg)) throw new ProviderError(`Daily AI limit reached: today's free AI allowance is used up. It resets at midnight UTC. (Cloudflare: ${msg.slice(0, 160)})`, 429, false);
        throw new ProviderError(`Reading the photo failed: ${msg}`, res.status >= 500 ? 503 : 502, true);
      }
      let out = body?.result?.response;
      if (typeof out === "string") {
        const m = out.match(/\{[\s\S]*\}/);
        try {
          out = JSON.parse(m ? m[0] : out);
        } catch {
          throw new ProviderError("The AI reply wasn't valid JSON. Please retry.", 502, true);
        }
      }
      const pin = normalizePhotoPin(out);
      if (!pin) throw new ProviderError("The AI pin text was incomplete. Please retry.", 502, true);
      return { pin, usage: { input_tokens: body?.result?.usage?.prompt_tokens ?? 0, output_tokens: body?.result?.usage?.completion_tokens ?? 0 } };
    };
    const withOneRetry = (i: number) => one(i).catch((e) => (e instanceof ProviderError && e.retryable ? one(i) : Promise.reject(e)));
    const results = await Promise.all(images.map((_, i) => withOneRetry(i)));
    const usage = results.reduce((u, r) => ({ input_tokens: u.input_tokens + r.usage.input_tokens, output_tokens: u.output_tokens + r.usage.output_tokens }), { input_tokens: 0, output_tokens: 0 });
    return { pins: results.map((r) => r.pin), model, usage };
  }

  async fixCopy(input: FixCopyInput) {
    const nonEnglish = Boolean(input.language && !/^english$/i.test(input.language) && !/^roman/i.test(input.language));
    const { out, usage } = await this.run(FIX_COPY_SYSTEM, fixCopyUserPrompt(input), FixCopySchema, nonEnglish ? 1600 : 900, 45_000);
    const o = (out ?? {}) as Record<string, unknown>;
    // Models sometimes send tags as one comma string.
    if (typeof o.tags === "string") o.tags = o.tags.split(",").map((t) => t.trim()).filter(Boolean);
    if (Array.isArray(o.tags)) o.tags = o.tags.map((t) => String(t).replace(/^#/, "").trim().toLowerCase()).filter(Boolean).slice(0, 10);
    const parsed = FixCopySchema.safeParse(o);
    if (!parsed.success) throw new ProviderError("The AI fix was incomplete. Please retry.", 502, true);
    return { pin: parsed.data, model: this.model, usage };
  }
}

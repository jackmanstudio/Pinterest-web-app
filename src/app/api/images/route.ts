import { rateLimited } from "@/lib/server/rateLimit";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getImageProvider } from "@/lib/ai/image";
import { IMAGE_BUCKET } from "@/lib/ai/image/types";
import { ProviderError } from "@/lib/ai/text/types";
import { getRequestContext, HttpError, workspaceFor } from "@/lib/server/context";
import type { WorkspaceNiche } from "@/lib/types";
import { assertWithinBudget, BudgetExceededError } from "@/lib/usage/budget";
import { WorkspaceSlug } from "@/lib/workspaces/schema";
import { brandArtFor, brandPinImage, briefSummary, imageQualityRecord, logoFromDataUrl, makeAiPinImage, recentImageLooks, saveImageQuality, type AltState, type BrandArt, type PinImage } from "@/lib/brand/server";
import { readTemplate } from "@/lib/brand/template";
import type { CreativeBrief } from "@/lib/ai/image/brief";
import { PhotoError, pagePhoto as fetchPagePhoto } from "@/lib/tools/pagePhoto";
import { errorResponse } from "@/lib/server/errors";
import { beforeDeadline, IMAGE_REQUEST_BUDGET_MS, imageStuck } from "@/lib/drafts/imageState";

const TOO_SLOW = () =>
  new ProviderError("The image took too long (the free image service is busy). The pin text is saved; press Retry image in a minute.", 504, true);

/**
 * The free image API makes one image at a time, so a pin can wait in its queue. The route
 * keeps its own budget (IMAGE_REQUEST_BUDGET_MS) well inside this limit, so it always
 * answers and never leaves a pin stuck on "pending".
 */
export const maxDuration = 300;

const Body = z.object({
  workspace: WorkspaceSlug,
  draftId: z.string().min(1).max(64),
  // Only used in Demo storage mode, where the server can't read the draft or brand.
  prompt: z.string().max(2000).optional(),
  title: z.string().max(200).optional(),
  angle: z.string().max(80).optional(),
  template: z.unknown().optional(),
  imageStyle: z.string().max(120).optional(),
  /** Use this photo (e.g. from the source page) instead of generating one. Fetched with the SSRF guard. */
  sourceImage: z.string().url().max(2048).optional(),
  /** The page the photo came from (sent as referer; some CDNs require it). */
  sourcePage: z.string().url().max(2048).optional(),
});

export async function POST(request: Request) {
  const tStart = Date.now();
  const limitedRes = rateLimited(request, "images");
  if (limitedRes) return limitedRes;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { workspace, draftId } = parsed.data;

  let ctx: Awaited<ReturnType<typeof getRequestContext>>;
  try {
    ctx = await getRequestContext();
  } catch (err) {
    const e = err as HttpError;
    return NextResponse.json({ error: e.message }, { status: e.status ?? 500 });
  }

  const provider = getImageProvider();
  let workspaceId: string | null = null;
  let niche: WorkspaceNiche = "macro";
  let markFailed = async () => {};
  try {
    ({ id: workspaceId, niche } = await workspaceFor(ctx, workspace));
    let prompt = parsed.data.prompt ?? "";
    let title = parsed.data.title ?? "";
    let angle = parsed.data.angle;
    let imageStyle = parsed.data.imageStyle ?? "";
    let description = "";
    let keyword = "";
    let looks: { hashes: string[]; signatures: string[] } = { hashes: [], signatures: [] };
    let altState: AltState = {};
    let art: BrandArt;

    if (ctx.mode === "supabase") {
      // Read the draft through RLS: proves it belongs to this user and workspace.
      const { data: draft, error } = await ctx.db
        .from("pin_drafts")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("id", draftId)
        .single();
      if (error || !draft) throw new HttpError(404, "Draft not found in this workspace");
      // A pending image older than a few minutes was cut off (closed tab, timeout): let it be made again.
      if (draft.image_status === "pending" && !imageStuck(draft)) throw new HttpError(409, "An image is already being generated for this draft");
      prompt = draft.image_prompt;
      title = draft.title;
      angle = draft.angle;
      description = draft.description ?? "";
      keyword = draft.idea ?? "";
      altState = { alt_text: draft.alt_text, image_quality: draft.image_quality ?? null, hadImage: Boolean(draft.image_path) };
      // Independent reads and the "pending" mark run together (one round trip instead of three).
      const [brandArt, { data: b }, , recent] = await Promise.all([
        brandArtFor(ctx.db, workspaceId!),
        ctx.db.from("brand_settings").select("image_style").eq("workspace_id", workspaceId).maybeSingle(),
        ctx.db.from("pin_drafts").update({ image_status: "pending" }).eq("id", draftId).eq("workspace_id", workspaceId),
        recentImageLooks(ctx.db, workspaceId!, { exclude: draftId }),
      ]);
      looks = recent;
      art = brandArt;
      imageStyle = (b?.image_style as string | undefined) ?? "";
      markFailed = async () => {
        await ctx.db.from("pin_drafts").update({ image_status: "failed" }).eq("id", draftId).eq("workspace_id", workspaceId);
      };
    }
    else {
      const template = readTemplate(parsed.data.template);
      art = { template, logo: logoFromDataUrl(template.logo) };
    }
    let source = parsed.data.sourceImage;
    if (!source && !prompt.trim()) throw new HttpError(400, "Add an image prompt first");

    // A page photo first (retried inside); if the site still refuses it, make an AI image instead of leaving the pin empty.
    let notice: string | null = null;
    let pagePhotoRaw: Awaited<ReturnType<typeof fetchPagePhoto>> | null = null;
    if (source) {
      try {
        pagePhotoRaw = await fetchPagePhoto(source, { referer: parsed.data.sourcePage });
      } catch (e) {
        const why = e instanceof PhotoError ? e.message : "Couldn't download that photo.";
        if (!prompt.trim()) throw new HttpError(422, why);
        notice = `${why} An AI image was made instead.`;
        source = undefined;
      }
    }
    if (!source) await assertWithinBudget(ctx.ledger, provider.source === "ai");
    const tPrep = Date.now();
    // Headline, palette, brand and logo are drawn on the server, then saved as one JPEG and self-checked.
    // Real images are always full size (1000×1500); only labelled placeholders are kept small.
    // AI pins are quality-checked; a weak photo (blurry, dark, low-res, headline hard to read) is remade once.
    let attempts = 0;
    let image: PinImage;
    let usedBrief: CreativeBrief | null = null;
    // Hard stop: answer (and mark the pin failed) before the platform cuts the request off.
    const hardStop = tStart + IMAGE_REQUEST_BUDGET_MS;
    if (pagePhotoRaw) image = await beforeDeadline(brandPinImage(pagePhotoRaw, title, art, { angle, others: looks.hashes }), hardStop, TOO_SLOW);
    else
      // Brief → native-HD image → vision + measured checks → remake when defective (bounded).
      ({ image, attempts, brief: usedBrief } = await beforeDeadline(
        makeAiPinImage({
          provider, title, scene: prompt, kind: niche, angle, art, imageStyle, keyword, description, looks,
          // A remake only starts if it can finish well inside the budget.
          deadline: tStart + 150_000, beforeRetry: () => assertWithinBudget(ctx.ledger, true),
        }),
        hardStop,
        TOO_SLOW,
      ));
    if (usedBrief) image = { ...image, design: { ...image.design, brief: briefSummary(usedBrief) } };
    const tImage = Date.now();
    let imagePath: string;
    let imageUrl: string;
    let altText: string | null = null;
    if (ctx.mode === "supabase") {
      imagePath = `${workspaceId}/${draftId}-${Date.now()}.${image.extension}`;
      const up = await ctx.db.storage.from(IMAGE_BUCKET).upload(imagePath, image.bytes, { contentType: image.contentType, upsert: false });
      if (up.error) throw new Error(`Storage upload failed: ${up.error.message}`);
      const [upd, signed] = await Promise.all([
        ctx.db.from("pin_drafts").update({ image_status: "ready", image_path: imagePath, image_source: image.source }).eq("id", draftId).eq("workspace_id", workspaceId),
        ctx.db.storage.from(IMAGE_BUCKET).createSignedUrl(imagePath, 60 * 60),
      ]);
      if (upd.error) throw new Error(upd.error.message);
      if (signed.error) throw new Error(signed.error.message);
      ({ altText } = await saveImageQuality(ctx.db, draftId, imageQualityRecord(image, usedBrief), altState).catch(() => ({ altText: null })));
      imageUrl = signed.data.signedUrl;
    } else {
      // Demo storage: the browser keeps the image (in IndexedDB), so send it back inline.
      imageUrl = `data:${image.contentType};base64,${Buffer.from(image.bytes).toString("base64")}`;
      imagePath = imageUrl;
    }

    await ctx.ledger.record({
      workspace_id: workspaceId, workspace_kind: workspace, kind: "image", provider: image.provider, model: image.model, source: image.source,
      input_tokens: 0, output_tokens: 0, images: attempts, est_cost_usd: image.est_cost_usd * attempts, status: "ok", error: null,
    });
    // Where the time went, so slow pins can be traced in the Vercel logs.
    const timings = { prep_ms: tPrep - tStart, image_ms: tImage - tPrep, save_ms: Date.now() - tImage, total_ms: Date.now() - tStart, images: attempts };
    console.info(JSON.stringify({ event: "image_timing", provider: image.provider, ...timings }));
    return NextResponse.json(
      { source: image.source, provider: image.provider, image_status: "ready", image_path: imagePath, image_url: imageUrl, design: image.design, alt_text: altText, notice, timings },
      { headers: { "Server-Timing": `prep;dur=${timings.prep_ms}, image;dur=${timings.image_ms}, save;dur=${timings.save_ms}` } },
    );
  } catch (err) {
    if (!(err instanceof HttpError && (err.status === 404 || err.status === 409))) await markFailed().catch(() => {});
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BudgetExceededError) return NextResponse.json({ error: err.message }, { status: 402 });
    await ctx.ledger
      .record({
        workspace_id: workspaceId, workspace_kind: workspace, kind: "image", provider: provider.name, model: null, source: provider.source,
        input_tokens: 0, output_tokens: 0, images: 0, est_cost_usd: 0, status: "error", error: (err as Error).message,
      })
      .catch(() => {});
    if (err instanceof ProviderError) return NextResponse.json({ error: err.message, retryable: err.retryable }, { status: err.status });
    return errorResponse(err, request, "Image generation failed. Please retry.", { workspace, provider: provider.name });
  }
}

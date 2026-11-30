import { NextResponse } from "next/server";
import sharp from "sharp";
import { z } from "zod";
import { getImageProvider } from "@/lib/ai/image";
import { IMAGE_BUCKET } from "@/lib/ai/image/types";
import { getVisionProvider } from "@/lib/ai/image/vision";
import { ProviderError } from "@/lib/ai/text/types";
import { measurePhoto, photoHash } from "@/lib/brand/compose";
import { visualQuality, nearestHash } from "@/lib/brand/quality";
import { altIsOurs, brandArtFor, briefSummary, imageQualityRecord, makeAiPinImage, recentImageLooks, type ImageQualityRecord } from "@/lib/brand/server";
import { rateLimited } from "@/lib/server/rateLimit";
import { errorResponse } from "@/lib/server/errors";
import { getRequestContext, HttpError, workspaceFor } from "@/lib/server/context";
import type { ImageQualityInfo, PinDraft } from "@/lib/types";
import { assertWithinBudget, BudgetExceededError } from "@/lib/usage/budget";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

export const maxDuration = 120;

const Body = z.object({
  workspace: WorkspaceSlug,
  draftId: z.string().uuid(),
  /** improve = make a better version (kept aside); accept/discard it; review = a person checked the current image. */
  action: z.enum(["improve", "accept", "discard", "review"]),
});

type Db = Extract<Awaited<ReturnType<typeof getRequestContext>>, { mode: "supabase" }>["db"];

async function signed(db: Db, path: string): Promise<string | null> {
  const r = await db.storage.from(IMAGE_BUCKET).createSignedUrl(path, 60 * 60);
  return r.data?.signedUrl ?? null;
}

/**
 * Scores a finished pin that has no quality record yet (made before the check existed), so
 * "before" has a fair number to compare with. The headline is already on the picture, so only
 * the photo itself, its size, duplicates and (if on) the vision check are measured.
 */
async function scoreExisting(db: Db, d: PinDraft, others: string[]): Promise<ImageQualityRecord | null> {
  const dl = await db.storage.from(IMAGE_BUCKET).download(d.image_path!);
  if (!dl.data) return null;
  const bytes = Buffer.from(await dl.data.arrayBuffer());
  const meta = await sharp(bytes).metadata();
  const [m, hash, vision] = await Promise.all([
    measurePhoto(bytes),
    photoHash(bytes),
    getVisionProvider()?.review({ bytes: new Uint8Array(bytes), title: d.title, keyword: d.idea, description: d.description }).catch(() => null) ?? Promise.resolve(null),
  ]);
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  const quality = visualQuality({ photo: m.stats, meta: null, resolution: w ? Math.min(1, w / 1000) : undefined, width: w, height: h, nearestDuplicate: nearestHash(hash, others), minimalText: true, vision });
  return imageQualityRecord({ design: { score: quality.score, layout: "existing", palette: "", checks: [], retryPhoto: quality.retry, quality }, hash, vision }, null);
}

export async function POST(request: Request) {
  const limited = rateLimited(request, "images");
  if (limited) return limited;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { workspace, draftId, action } = parsed.data;
  const tStart = Date.now();
  let ctx: Awaited<ReturnType<typeof getRequestContext>>;
  try {
    ctx = await getRequestContext();
  } catch (err) {
    const e = err as HttpError;
    return NextResponse.json({ error: e.message }, { status: e.status ?? 500 });
  }
  const provider = getImageProvider();
  try {
    if (ctx.mode !== "supabase") throw new HttpError(503, "Improve image quality needs a signed-in account (Supabase).");
    const db = ctx.db;
    const { id: workspaceId, niche } = await workspaceFor(ctx, workspace);
    // Read through RLS: proves the pin belongs to this user and account.
    const { data, error } = await db.from("pin_drafts").select("*").eq("workspace_id", workspaceId).eq("id", draftId).single();
    if (error || !data) throw new HttpError(404, "Pin not found in this account");
    const d = data as PinDraft;
    if (!("image_quality" in d)) throw new HttpError(503, "This needs the latest database update. Run supabase/migrations/0019_image_quality.sql in the Supabase SQL editor.");
    const iq = (d.image_quality ?? null) as (ImageQualityInfo & Record<string, unknown>) | null;
    const save = async (patch: Record<string, unknown>) => {
      const r = await db.from("pin_drafts").update(patch).eq("id", draftId).eq("workspace_id", workspaceId);
      if (r.error) throw new Error(r.error.message);
    };
    const removeFile = async (path: string | null | undefined) => {
      if (path && path.startsWith(`${workspaceId}/`)) await db.storage.from(IMAGE_BUCKET).remove([path]).catch(() => null);
    };

    if (action === "review") {
      if (!iq) throw new HttpError(409, "This image has no quality check to review.");
      await save({ image_quality: { ...iq, reviewed_at: new Date().toISOString() } });
      return NextResponse.json({ ok: true, image_quality: { ...iq, reviewed_at: new Date().toISOString() } });
    }

    if (action === "discard") {
      await removeFile(iq?.candidate?.path);
      if (iq) await save({ image_quality: { ...iq, candidate: null } });
      return NextResponse.json({ ok: true });
    }

    if (action === "accept") {
      const cand = iq?.candidate;
      if (!cand?.path) throw new HttpError(409, "There is no improved image to accept. Press Improve image quality first.");
      const next = { ...(cand.quality as Record<string, unknown>), candidate: null };
      const patch: Record<string, unknown> = { image_path: cand.path, image_status: "ready", image_source: "ai", image_quality: next };
      // Alt text follows the new picture unless the user wrote their own.
      const newAlt = (cand.quality as { alt_text?: string | null }).alt_text;
      if (newAlt && altIsOurs({ alt_text: d.alt_text, image_quality: iq, hadImage: true })) patch.alt_text = newAlt;
      await save(patch);
      // The original is kept until now; once replaced, its file is removed to save storage.
      if (d.image_path !== cand.path) await removeFile(d.image_path);
      return NextResponse.json({ ok: true, image_path: cand.path, image_url: await signed(db, cand.path), alt_text: patch.alt_text ?? null, image_quality: next });
    }

    // improve ---------------------------------------------------------------
    if (d.image_status !== "ready" || !d.image_path) throw new HttpError(409, "Make an image first.");
    if (d.status === "published" || d.status === "scheduled") throw new HttpError(409, "This pin is already scheduled or published; its image can't change now.");
    await assertWithinBudget(ctx.ledger, provider.source === "ai");
    const looks = await recentImageLooks(db, workspaceId, { exclude: draftId });
    const before = iq?.score != null ? iq : await scoreExisting(db, d, looks.hashes).catch(() => null);
    const [art, { data: b }] = await Promise.all([brandArtFor(db, workspaceId), db.from("brand_settings").select("image_style").eq("workspace_id", workspaceId).maybeSingle()]);
    // A new creative direction (next brief variant) with the fixes from the last check; the old picture's hash
    // counts as "another pin" so the new one can't be the same image again.
    const prevVariant = (iq?.brief as { variant?: number } | null)?.variant ?? 0;
    const fixes = [...((before?.recommendations as string[] | undefined) ?? []), ...(before?.problems?.length ? [] : ["Make it more striking: stronger focal point, richer light, cleaner background."])];
    const ownHash = (before as { hash?: string | null } | null)?.hash;
    const { image, attempts, brief } = await makeAiPinImage({
      provider, title: d.title, scene: d.image_prompt, kind: niche, angle: d.angle, art, imageStyle: (b?.image_style as string | undefined) ?? "",
      keyword: d.idea, description: d.description, looks: { hashes: [...looks.hashes, ...(ownHash ? [ownHash] : [])], signatures: looks.signatures },
      startVariant: prevVariant + 1, fixes, deadline: tStart + 95_000, beforeRetry: () => assertWithinBudget(ctx.ledger, true),
    });
    const path = `${workspaceId}/${draftId}-improved-${Date.now()}.${image.extension}`;
    const up = await db.storage.from(IMAGE_BUCKET).upload(path, image.bytes, { contentType: image.contentType, upsert: false });
    if (up.error) throw new Error(`Storage upload failed: ${up.error.message}`);
    await removeFile(iq?.candidate?.path);
    const after = imageQualityRecord(image, brief);
    // The original stays the pin's image until the user accepts the new one.
    const kept = before ?? iq ?? null;
    await save({ image_quality: { ...(kept ?? {}), candidate: { path, quality: after } } });
    await ctx.ledger.record({
      workspace_id: workspaceId, workspace_kind: workspace, kind: "image", provider: image.provider, model: image.model, source: image.source,
      input_tokens: 0, output_tokens: 0, images: attempts, est_cost_usd: image.est_cost_usd * attempts, status: "ok", error: null,
    });
    const [beforeUrl, afterUrl] = await Promise.all([signed(db, d.image_path), signed(db, path)]);
    return NextResponse.json({
      before: { url: beforeUrl, quality: kept },
      after: { url: afterUrl, quality: after, brief: brief ? briefSummary(brief) : null },
      better: (after.score ?? 0) > ((kept?.score as number | null | undefined) ?? -1),
    });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BudgetExceededError) return NextResponse.json({ error: err.message }, { status: 402 });
    if (err instanceof ProviderError) return NextResponse.json({ error: err.message, retryable: err.retryable }, { status: err.status });
    return errorResponse(err, request, "Could not improve the image. Please retry.", { workspace, provider: provider.name });
  }
}

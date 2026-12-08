import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getImageProvider } from "@/lib/ai/image";
import { IMAGE_BUCKET } from "@/lib/ai/image/types";
import { withRetry } from "@/lib/ai/retry";
import { getTextProvider } from "@/lib/ai/text";
import { fixDraftSpelling } from "@/lib/ai/text/glossary";
import { cleanDrafts } from "@/lib/ai/text/script";
import { OwnerLedger } from "@/lib/autopilot/server";
import { brandArtFor, imageQualityRecord, makeAiPinImage, recentImageLooks, saveImageQuality } from "@/lib/brand/server";
import { tidyDrafts } from "@/lib/drafts/tidyTitle";
import { notify } from "@/lib/notifications/server";
import { styleHint } from "@/lib/preferences";
import { loadPreferences } from "@/lib/preferences/server";
import { polishSeo } from "@/lib/seo/polish";
import { log } from "@/lib/server/log";
import { BRAND_BASE_COLUMNS, BRAND_V8_KEYS, isMissingColumn } from "@/lib/supabase/compat";
import { EMPTY_BRAND, isWorkspaceNiche, type BrandSettings } from "@/lib/types";
import { assertWithinBudget, BudgetExceededError } from "@/lib/usage/budget";
import { estimateTextCost } from "@/lib/usage/pricing";
import { isDailyLimitError, isPermanentGenerationError, nextDailyReset, retryDelayMs, type BatchItemStatus } from "./keywords";

export interface BatchItemRow {
  id: string;
  batch_id: string;
  workspace_id: string;
  position: number;
  keyword: string;
  status: BatchItemStatus;
  attempts: number;
  max_attempts: number;
  draft_ids: string[];
  pins_made: number;
}

interface BatchRow {
  id: string;
  workspace_id: string;
  owner_id: string;
  name: string;
  status: string;
  pins_per_keyword: number;
  link: string | null;
}

export type ItemOutcome = { status: "done"; pins: number } | { status: "retrying" | "failed"; error: string } | { status: "waiting"; error: string; until: string } | { status: "skipped" };

export async function loadBrand(admin: SupabaseClient, workspaceId: string): Promise<BrandSettings> {
  const sel = (cols: string) => admin.from("brand_settings").select(cols).eq("workspace_id", workspaceId).maybeSingle();
  let res = await sel(`${BRAND_BASE_COLUMNS}, ${BRAND_V8_KEYS.join(", ")}`);
  if (isMissingColumn(res.error)) res = await sel(BRAND_BASE_COLUMNS);
  return { ...EMPTY_BRAND, ...((res.data as Partial<BrandSettings> | null) ?? {}) };
}

/**
 * Writes the pins for one keyword (text, then one image per pin) and saves
 * them as plain drafts: nothing is approved or published here. Drafts already
 * made by an earlier, interrupted attempt are reused, so a retry never
 * doubles the pins.
 */
async function generateForItem(admin: SupabaseClient, batch: BatchRow, item: BatchItemRow, remakeUntil?: number): Promise<number> {
  const ws = await admin.from("workspaces").select("id, owner_id, kind, slug").eq("id", item.workspace_id).single();
  if (ws.error || !ws.data) throw new Error("Account not found");
  const slug = (ws.data.slug as string | undefined) ?? (ws.data.kind as string);
  const niche = isWorkspaceNiche(ws.data.kind as string) ? (ws.data.kind as "fashion" | "macro") : "macro";
  const ledger = new OwnerLedger(admin, batch.owner_id);
  const brand = await loadBrand(admin, item.workspace_id);
  const prefs = await loadPreferences(admin, item.workspace_id).catch(() => null);
  if (prefs) brand.voice = [brand.voice, styleHint(prefs)].filter(Boolean).join(" ");

  let drafts: { id: string; title: string; angle: string; image_prompt: string; image_status: string; description?: string }[] = [];
  if (item.draft_ids.length) {
    const prev = await admin.from("pin_drafts").select("id, title, angle, image_prompt, image_status, description").in("id", item.draft_ids).eq("workspace_id", item.workspace_id);
    if (prev.error) throw new Error(prev.error.message);
    drafts = prev.data ?? [];
  }

  if (!drafts.length) {
    await assertWithinBudget(ledger, true);
    const text = getTextProvider();
    const count = batch.pins_per_keyword;
    const result = await withRetry(() => text.generateDrafts({ workspace: slug, idea: item.keyword, brand, count }));
    result.drafts = polishSeo(cleanDrafts(fixDraftSpelling(tidyDrafts(result.drafts.slice(0, count), item.keyword, brand.language), brand.language), brand.language), {
      idea: item.keyword,
      focusKeywords: brand.focus_keywords,
      language: brand.language,
    });
    const cost = estimateTextCost(result.model, result.usage?.input_tokens ?? 0, result.usage?.output_tokens ?? 0);
    await ledger.record({ workspace_id: item.workspace_id, kind: "text", provider: result.provider, model: result.model, source: result.source, input_tokens: result.usage?.input_tokens ?? 0, output_tokens: result.usage?.output_tokens ?? 0, images: 0, est_cost_usd: cost, status: "ok", error: null });
    if (!result.drafts.length) throw new Error("The AI returned no pins for this keyword.");

    const link = batch.link || brand.website_url || null;
    const ins = await admin
      .from("pin_drafts")
      .insert(
        result.drafts.map((d) => ({
          workspace_id: item.workspace_id, batch_id: batch.id, idea: item.keyword.slice(0, 500), angle: d.angle, concept: d.concept, title: d.title,
          description: d.description, tags: d.tags, alt_text: d.alt_text, image_prompt: d.image_prompt, source: result.source, link, status: "draft",
        })),
      )
      .select("id, title, angle, image_prompt, image_status, description");
    if (ins.error) throw new Error(ins.error.message);
    drafts = ins.data ?? [];
    // Remember the drafts right away: a crash after this point resumes with images only.
    await admin.from("keyword_batch_items").update({ draft_ids: drafts.map((d) => d.id) }).eq("id", item.id);
  }

  const images = getImageProvider();
  const art = await brandArtFor(admin, item.workspace_id);
  // Hashes and looks of this batch's (and the account's recent) pins, so no two pins repeat.
  const looks = await recentImageLooks(admin, item.workspace_id);
  // Quality remakes only while the worker still has time; first images are always made.
  const deadline = remakeUntil ?? Date.now() + 120_000;
  let failedImages = 0;
  for (const d of drafts) {
    if (d.image_status === "ready") continue;
    try {
      await assertWithinBudget(ledger, images.source === "ai");
      // Brief → HD image → Visual Quality Score; a defective or duplicate image is remade with a new concept.
      const { image, attempts, brief } = await makeAiPinImage({
        provider: images, title: d.title, scene: d.image_prompt, kind: niche, angle: d.angle, art, imageStyle: brand.image_style,
        keyword: item.keyword, description: d.description, looks, deadline, beforeRetry: () => assertWithinBudget(ledger, true),
      });
      const path = `${item.workspace_id}/${d.id}-${Date.now()}.${image.extension}`;
      const up = await admin.storage.from(IMAGE_BUCKET).upload(path, image.bytes, { contentType: image.contentType, upsert: false });
      if (up.error) throw new Error(`Storage upload failed: ${up.error.message}`);
      await admin.from("pin_drafts").update({ image_status: "ready", image_path: path, image_source: image.source }).eq("id", d.id);
      const record = imageQualityRecord(image, brief);
      await saveImageQuality(admin, d.id, record, {}).catch(() => null);
      if (record.hash) looks.hashes.push(record.hash);
      if (record.signature) looks.signatures.push(record.signature);
      await ledger.record({ workspace_id: item.workspace_id, kind: "image", provider: image.provider, model: image.model, source: image.source, input_tokens: 0, output_tokens: 0, images: attempts, est_cost_usd: image.est_cost_usd * attempts, status: "ok", error: null });
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      failedImages++;
      await admin.from("pin_drafts").update({ image_status: "failed" }).eq("id", d.id);
      log("warn", "batch_image_failed", { item_id: item.id, draft_id: d.id, error: err });
    }
  }
  // Pins are saved either way; ones without an image can be remade from the library.
  if (failedImages === drafts.length) throw new Error(`Pins were written but all ${drafts.length} images failed. Retry to make the images again.`);
  return drafts.length;
}

/** Processes one claimed keyword and updates the item, the batch and (when it ends) the notifications. */
export async function processBatchItem(admin: SupabaseClient, item: BatchItemRow, remakeUntil?: number): Promise<ItemOutcome> {
  const b = await admin.from("keyword_batches").select("id, workspace_id, owner_id, name, status, pins_per_keyword, link").eq("id", item.batch_id).single();
  if (b.error || !b.data) return { status: "skipped" };
  const batch = b.data as BatchRow;
  let outcome: ItemOutcome;
  try {
    const pins = await generateForItem(admin, batch, item, remakeUntil);
    await admin.from("keyword_batch_items").update({ status: "done", pins_made: pins, last_error: null, locked_at: null }).eq("id", item.id).eq("status", "running");
    outcome = { status: "done", pins };
  } catch (err) {
    const message = (err instanceof Error ? err.message : "Unknown error").slice(0, 500);
    if (isDailyLimitError(message)) {
      // Not this keyword's fault: wait for tomorrow's free allowance instead of failing it (and every
      // keyword after it). The try doesn't count, and the batch's other waiting keywords wait too.
      const until = nextDailyReset().toISOString();
      const note = `Waiting for tomorrow's free AI allowance (resets at midnight UTC). ${message}`.slice(0, 500);
      await admin
        .from("keyword_batch_items")
        .update({ status: "pending", attempts: Math.max(0, item.attempts - 1), last_error: note, locked_at: null, next_attempt_at: until })
        .eq("id", item.id)
        .eq("status", "running");
      await admin.from("keyword_batch_items").update({ next_attempt_at: until }).eq("batch_id", item.batch_id).eq("status", "pending").lt("next_attempt_at", until);
      log("warn", "batch_daily_limit", { item_id: item.id, batch_id: item.batch_id, until });
      await finishIfDone(admin, batch);
      return { status: "waiting", error: note, until };
    }
    const permanent = err instanceof BudgetExceededError || isPermanentGenerationError(message);
    const retry = !permanent && item.attempts < item.max_attempts;
    await admin
      .from("keyword_batch_items")
      .update(retry ? { status: "pending", last_error: message, locked_at: null, next_attempt_at: new Date(Date.now() + retryDelayMs(item.attempts)).toISOString() } : { status: "failed", last_error: message, locked_at: null })
      .eq("id", item.id)
      .eq("status", "running");
    log("warn", "batch_item_failed", { item_id: item.id, batch_id: item.batch_id, attempt: item.attempts, retry, error: message });
    outcome = { status: retry ? "retrying" : "failed", error: message };
  }
  await finishIfDone(admin, batch);
  return outcome;
}

/** Recounts the batch; sends one notification when it has just finished. */
export async function finishIfDone(admin: SupabaseClient, batch: Pick<BatchRow, "id" | "workspace_id" | "owner_id" | "name" | "status">) {
  const { data: next, error } = await admin.rpc("refresh_keyword_batch", { p_batch: batch.id });
  if (error) throw new Error(error.message);
  if (!["completed", "partial", "failed"].includes(next as string)) return next as string;
  const fresh = await admin.from("keyword_batches").select("done_items, failed_items, pins_made, finished_at").eq("id", batch.id).single();
  const f = fresh.data as { done_items: number; failed_items: number; pins_made: number } | null;
  const ws = await admin.from("workspaces").select("slug, kind").eq("id", batch.workspace_id).maybeSingle();
  const slug = (ws.data?.slug as string | undefined) ?? (ws.data?.kind as string | undefined) ?? "";
  const label = batch.name || "Bulk batch";
  await notify(admin, {
    ownerId: batch.owner_id,
    workspaceId: batch.workspace_id,
    kind: next === "failed" ? "batch_failed" : "batch_completed",
    title: next === "failed" ? `${label} failed` : `${label} is ready`,
    body: f ? `${f.pins_made} pins made from ${f.done_items} keywords${f.failed_items ? `, ${f.failed_items} keywords failed` : ""}. Review them before publishing.` : "",
    link: slug ? `/w/${slug}/bulk?batch=${batch.id}` : null,
    dedupeKey: `batch:${batch.id}`,
  });
  return next as string;
}

/** Runs claimed keywords until the time budget is used. Used by the cron worker and the "run now" kick. */
export async function runBatchWorker(admin: SupabaseClient, opts: { budgetMs: number; batchId?: string; maxItems?: number }): Promise<{ processed: number; done: number; failed: number }> {
  const started = Date.now();
  const res = { processed: 0, done: 0, failed: 0 };
  // Leave room for one more keyword (text + up to 5 images) before the function's time limit.
  while (Date.now() - started < opts.budgetMs && res.processed < (opts.maxItems ?? Infinity)) {
    const { data, error } = await admin.rpc("claim_batch_item", { p_batch: opts.batchId ?? null });
    if (error) throw new Error(error.message);
    const item = ((data as BatchItemRow[] | null) ?? [])[0];
    if (!item) break;
    // Remakes for quality stop a minute after the budget, well inside the 300 s function limit.
    const out = await processBatchItem(admin, item, started + opts.budgetMs + 60_000);
    res.processed++;
    if (out.status === "done") res.done++;
    if (out.status === "failed") res.failed++;
    // Today's free AI allowance is spent: every other keyword would fail the same way.
    if (out.status === "waiting") break;
  }
  return res;
}

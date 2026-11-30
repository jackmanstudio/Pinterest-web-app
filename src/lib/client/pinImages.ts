import type { Store } from "@/lib/store";
import type { PinDraft, WorkspaceKind } from "@/lib/types";
import type { DesignReport } from "@/lib/brand/check";
import { IMAGE_STUCK_MS } from "@/lib/drafts/imageState";

export interface ImageResult {
  draft: PinDraft;
  error: string | null;
  /** The design self-check for the new image (not stored; shown right after generation). */
  design?: DesignReport;
  /** E.g. the page photo couldn't be downloaded, so an AI image was made instead. */
  notice?: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits while another request is still making this draft's image (409), up to `maxMs`. */
async function waitForImage(store: Store, draft: PinDraft, maxMs = IMAGE_STUCK_MS): Promise<PinDraft | null> {
  const until = Date.now() + maxMs;
  while (Date.now() < until) {
    await sleep(5000);
    const d = await store.getDraft(draft.workspace_id, draft.id).catch(() => null);
    if (d && d.image_status !== "pending") return d;
  }
  return null;
}

/** Asks the server to make one draft's image and records the result in the store. */
export async function generateDraftImage(kind: WorkspaceKind, store: Store, draft: PinDraft, opts: { sourceImage?: string; sourcePage?: string } = {}): Promise<ImageResult> {
  let res: Response | null = null;
  let body: { error?: string; image_path?: string; source?: PinDraft["image_source"]; design?: DesignReport; notice?: string | null } = {};
  // Demo storage lives in the browser, so the server needs the prompt, title and pin design sent along.
  const brand = store.mode === "demo" ? await store.getBrand(draft.workspace_id) : null;
  const demo = brand ? { prompt: draft.image_prompt, title: draft.title, angle: draft.angle, template: brand.pin_template, imageStyle: brand.image_style || undefined } : {};
  // One automatic retry for network errors and quick server hiccups. A 504 (too slow) is not
  // retried: the image service is busy, and a second wait would double the time for nothing.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await fetch("/api/images", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspace: kind, draftId: draft.id, ...demo, ...(opts.sourceImage ? { sourceImage: opts.sourceImage, sourcePage: opts.sourcePage } : {}) }),
      });
      body = await res.json().catch(() => ({}));
      if (res.ok || ![500, 502, 503].includes(res.status)) break;
    } catch {
      res = null;
    }
    if (attempt === 0) await sleep(1500);
  }
  if (!res) return { draft: await markFailedIfPending(store, draft), error: "Could not reach the server. Check your connection and retry." };
  if (res.status === 409 && store.mode === "supabase") {
    // Another request is still making this image: wait for it instead of reporting "done" early.
    const done = await waitForImage(store, draft);
    if (done?.image_status === "ready") return { draft: done, error: null };
    return { draft: await markFailedIfPending(store, done ?? draft), error: "The image didn't finish. Press Retry image." };
  }
  if (!res.ok) {
    const failed = await markFailedIfPending(store, draft);
    const cutOff = res.status === 504 && !body.error;
    return { draft: failed, error: cutOff ? "The image took too long (the free image service is busy). Press Retry image in a minute." : (body.error ?? "Image generation failed") };
  }
  const updated = await store.setImage(draft.workspace_id, draft.id, { image_status: "ready", image_path: body.image_path ?? null, image_source: body.source ?? null });
  return { draft: updated, error: null, design: body.design, notice: body.notice ?? null };
}

/**
 * After a failed request the draft must never stay "pending" (that looked like a finished
 * pin with no image). The server marks it failed itself, unless it was cut off; then we do.
 */
async function markFailedIfPending(store: Store, draft: PinDraft): Promise<PinDraft> {
  const current = store.mode === "supabase" ? await store.getDraft(draft.workspace_id, draft.id).catch(() => draft) : draft;
  if (current.image_status !== "pending" && store.mode === "supabase") return current;
  return store
    .setImage(draft.workspace_id, draft.id, { image_status: "failed", image_path: current.image_path, image_source: current.image_source })
    .catch(() => ({ ...current, image_status: "failed" as const }));
}

/** How many AI images to ask for at once. The free image API works through them one by one, so
 * more parallel requests only wait in its queue (and can time out); two keeps it busy. */
export const AI_IMAGE_PARALLEL = 2;

/** Runs tasks with at most `limit` in flight, reporting each result as it lands. */
export async function runPool<T, R>(items: T[], limit: number, task: (item: T, i: number) => Promise<R>, onResult?: (r: R, i: number) => void): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await task(items[i], i);
      onResult?.(out[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

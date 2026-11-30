import { isMissingColumn } from "@/lib/supabase/compat";
import { NextResponse } from "next/server";
import { z } from "zod";
import { IMAGE_BUCKET } from "@/lib/ai/image/types";
import { analyzeKeywords } from "@/lib/batches/keywords";
import { BatchPatch } from "@/lib/batches/schema";
import { HttpError } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { NEEDS_0018, ownedWorkspace } from "@/lib/server/owned";
import { rateLimited } from "@/lib/server/rateLimit";
import { isBatchPositionLimit, isMissingTable, NEEDS_0020 } from "@/lib/supabase/compat";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

const Id = z.string().uuid();

/** GET /api/batches/:id?workspace=slug — one batch with its keywords and their pins. */
export async function GET(request: Request, { params }: RouteContext<"/api/batches/[id]">) {
  const { id } = await params;
  const ws = WorkspaceSlug.safeParse(new URL(request.url).searchParams.get("workspace"));
  if (!ws.success || !Id.safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const { db, workspaceId } = await ownedWorkspace(ws.data, "Bulk batches");
    const b = await db.from("keyword_batches").select("*").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
    if (isMissingTable(b.error)) throw new HttpError(503, NEEDS_0018);
    if (b.error) throw new Error(b.error.message);
    if (!b.data) throw new HttpError(404, "Batch not found");
    const items = await db
      .from("keyword_batch_items")
      .select("id, position, keyword, status, attempts, max_attempts, last_error, next_attempt_at, draft_ids, pins_made, updated_at")
      .eq("batch_id", id)
      .eq("workspace_id", workspaceId)
      .order("position");
    if (items.error) throw new Error(items.error.message);
    const ids = (items.data ?? []).flatMap((i) => i.draft_ids as string[]);
    let drafts: unknown[] = [];
    if (ids.length) {
      const cols = "id, idea, title, description, alt_text, link, tags, status, image_status, image_path, board_id, board_name, scheduled_for, published_at, external_pin_id, review_note";
      const q = (c: string) => db.from("pin_drafts").select(c).eq("workspace_id", workspaceId).in("id", ids);
      let d = await q(`${cols}, image_quality`);
      // Database without migration 0019: no quality records yet.
      if (isMissingColumn(d.error)) d = await q(cols);
      if (d.error) throw new Error(d.error.message);
      const rows = (d.data ?? []) as unknown as { image_path: string | null }[];
      const paths = rows.map((r) => r.image_path).filter((x): x is string => Boolean(x));
      const urls = new Map<string, string>();
      if (paths.length) {
        const signed = await db.storage.from(IMAGE_BUCKET).createSignedUrls(paths, 60 * 60);
        for (const s of signed.data ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl);
      }
      drafts = rows.map((r) => ({ ...r, image_url: r.image_path ? urls.get(r.image_path) ?? null : null }));
    }
    return NextResponse.json({ batch: b.data, items: items.data ?? [], drafts });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not load the batch.");
  }
}

/** PATCH /api/batches/:id — edit a batch that hasn't started (keywords, pins per keyword, link, name). */
export async function PATCH(request: Request, { params }: RouteContext<"/api/batches/[id]">) {
  const limited = rateLimited(request, "generate");
  if (limited) return limited;
  const { id } = await params;
  const parsed = BatchPatch.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !Id.safeParse(id).success) return NextResponse.json({ error: parsed.error?.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const b = parsed.data;
  try {
    const { admin, workspaceId } = await ownedWorkspace(b.workspace, "Bulk batches");
    const cur = await admin.from("keyword_batches").select("id, status").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
    if (cur.error) throw new Error(cur.error.message);
    if (!cur.data) throw new HttpError(404, "Batch not found");
    if (cur.data.status !== "draft") throw new HttpError(409, "This batch has started; it can't be edited. Make a new batch instead.");
    const patch: Record<string, unknown> = {};
    if (b.name !== undefined) patch.name = b.name;
    if (b.pinsPerKeyword !== undefined) patch.pins_per_keyword = b.pinsPerKeyword;
    if (b.link !== undefined) patch.link = b.link || null;
    let analysis = null;
    if (b.keywords) {
      analysis = analyzeKeywords(b.keywords);
      const rejected = analysis.rows.filter((r) => r.state !== "valid" && r.state !== "duplicate");
      if (!analysis.valid || rejected.length) return NextResponse.json({ error: rejected.length ? `${rejected.length} keyword(s) need fixing first.` : "Add at least one valid keyword.", analysis }, { status: 422 });
      // Keep the old keywords so a failed save never leaves the batch empty.
      const old = await admin.from("keyword_batch_items").select("position, keyword").eq("batch_id", id).eq("workspace_id", workspaceId);
      if (old.error) throw new Error(old.error.message);
      const del = await admin.from("keyword_batch_items").delete().eq("batch_id", id).eq("workspace_id", workspaceId);
      if (del.error) throw new Error(del.error.message);
      const ins = await admin.from("keyword_batch_items").insert(analysis.keywords.map((keyword, position) => ({ batch_id: id, workspace_id: workspaceId, position, keyword })));
      if (ins.error) {
        if (old.data?.length) await admin.from("keyword_batch_items").insert(old.data.map((r) => ({ ...r, batch_id: id, workspace_id: workspaceId })));
        if (isBatchPositionLimit(ins.error)) throw new HttpError(503, NEEDS_0020);
        throw new Error(ins.error.message);
      }
      patch.total_items = analysis.valid;
    }
    if (Object.keys(patch).length) {
      const up = await admin.from("keyword_batches").update(patch).eq("id", id).eq("status", "draft");
      if (up.error) throw new Error(up.error.message);
    }
    return NextResponse.json({ ok: true, analysis });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not save the batch.");
  }
}

/** DELETE /api/batches/:id?workspace=slug — removes a batch that isn't running. Its pins stay in the library. */
export async function DELETE(request: Request, { params }: RouteContext<"/api/batches/[id]">) {
  const { id } = await params;
  const ws = WorkspaceSlug.safeParse(new URL(request.url).searchParams.get("workspace"));
  if (!ws.success || !Id.safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const { admin, workspaceId } = await ownedWorkspace(ws.data, "Bulk batches");
    const del = await admin.from("keyword_batches").delete().eq("id", id).eq("workspace_id", workspaceId).not("status", "in", "(queued,running)").select("id");
    if (del.error) throw new Error(del.error.message);
    if (!del.data?.length) throw new HttpError(409, "Cancel the batch before deleting it.");
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not delete the batch.");
  }
}

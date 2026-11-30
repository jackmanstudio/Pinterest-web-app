import { NextResponse } from "next/server";
import { z } from "zod";
import { batchActions, type BatchStatus } from "@/lib/batches/keywords";
import { BatchAction } from "@/lib/batches/schema";
import { finishIfDone, runBatchWorker } from "@/lib/batches/server";
import { HttpError } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { ownedWorkspace } from "@/lib/server/owned";
import { rateLimited } from "@/lib/server/rateLimit";

// "run" generates one keyword while the page is open (text + up to 5 images).
export const maxDuration = 300;

/**
 * POST /api/batches/:id/action
 *  start         queue a saved batch for background generation
 *  cancel        stop: keywords not started yet are cancelled (pins already made stay)
 *  resume        queue the cancelled keywords again
 *  retry_failed  queue failed keywords again
 *  run           generate the next keyword now (the page calls this while open; the
 *                scheduler does the same every 2 minutes when the browser is closed)
 */
export async function POST(request: Request, { params }: RouteContext<"/api/batches/[id]/action">) {
  const { id } = await params;
  const parsed = BatchAction.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { action, workspace } = parsed.data;
  const limited = rateLimited(request, action === "run" ? "images" : "publish");
  if (limited) return limited;
  try {
    const { admin, user, workspaceId } = await ownedWorkspace(workspace, "Bulk batches");
    const cur = await admin.from("keyword_batches").select("id, workspace_id, owner_id, name, status, failed_items").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
    if (cur.error) throw new Error(cur.error.message);
    if (!cur.data || cur.data.owner_id !== user.id) throw new HttpError(404, "Batch not found");
    const batch = cur.data as { id: string; workspace_id: string; owner_id: string; name: string; status: BatchStatus; failed_items: number };
    const can = batchActions(batch.status, batch.failed_items);
    const guarded = (patch: Record<string, unknown>) => admin.from("keyword_batches").update(patch).eq("id", id).eq("status", batch.status).select("id");

    if (action === "start") {
      if (!can.start) throw new HttpError(409, "This batch has already started.");
      const r = await guarded({ status: "queued" });
      if (r.error) throw new Error(r.error.message);
      if (!r.data?.length) throw new HttpError(409, "The batch changed in the meantime. Refresh and try again.");
      return NextResponse.json({ ok: true, status: "queued" });
    }
    if (action === "cancel") {
      if (!can.cancel) throw new HttpError(409, "Only a running batch can be cancelled.");
      const it = await admin.from("keyword_batch_items").update({ status: "cancelled", locked_at: null }).eq("batch_id", id).eq("status", "pending");
      if (it.error) throw new Error(it.error.message);
      const r = await guarded({ status: "cancelled", finished_at: new Date().toISOString() });
      if (r.error) throw new Error(r.error.message);
      await admin.rpc("refresh_keyword_batch", { p_batch: id });
      return NextResponse.json({ ok: true, status: "cancelled" });
    }
    if (action === "resume" || action === "retry_failed") {
      const from = action === "resume" ? ["cancelled"] : ["failed"];
      if (action === "resume" && !can.resume) throw new HttpError(409, "Only a cancelled batch can be resumed.");
      if (action === "retry_failed" && !can.retryFailed) throw new HttpError(409, "There are no failed keywords to retry.");
      const it = await admin
        .from("keyword_batch_items")
        .update({ status: "pending", attempts: 0, next_attempt_at: new Date().toISOString(), locked_at: null })
        .eq("batch_id", id)
        .in("status", from)
        .select("id");
      if (it.error) throw new Error(it.error.message);
      const r = await guarded({ status: "queued", finished_at: null });
      if (r.error) throw new Error(r.error.message);
      await admin.rpc("refresh_keyword_batch", { p_batch: id });
      return NextResponse.json({ ok: true, status: "queued", requeued: it.data?.length ?? 0 });
    }
    // run
    if (batch.status !== "queued" && batch.status !== "running") return NextResponse.json({ ok: true, status: batch.status, processed: 0 });
    const res = await runBatchWorker(admin, { budgetMs: 60_000, batchId: id, maxItems: 1 });
    const status = await finishIfDone(admin, batch);
    return NextResponse.json({ ok: true, status, ...res });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not update the batch.");
  }
}

import { NextResponse } from "next/server";
import { analyzeKeywords } from "@/lib/batches/keywords";
import { BatchBody } from "@/lib/batches/schema";
import { HttpError } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { NEEDS_0018, ownedWorkspace } from "@/lib/server/owned";
import { rateLimited } from "@/lib/server/rateLimit";
import { isBatchPositionLimit, isMissingTable, NEEDS_0020 } from "@/lib/supabase/compat";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

/** GET /api/batches?workspace=slug — this account's bulk batches, newest first. */
export async function GET(request: Request) {
  const ws = WorkspaceSlug.safeParse(new URL(request.url).searchParams.get("workspace"));
  if (!ws.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const { db, workspaceId } = await ownedWorkspace(ws.data, "Bulk batches");
    const { data, error } = await db
      .from("keyword_batches")
      .select("id, name, status, pins_per_keyword, link, total_items, done_items, failed_items, pins_made, started_at, finished_at, created_at, updated_at")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (isMissingTable(error)) throw new HttpError(503, NEEDS_0018);
    if (error) throw new Error(error.message);
    return NextResponse.json({ batches: data ?? [] });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not load your batches.");
  }
}

/** POST /api/batches — saves a batch (and optionally queues it for background generation). */
export async function POST(request: Request) {
  const limited = rateLimited(request, "generate");
  if (limited) return limited;
  const parsed = BatchBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const b = parsed.data;
  const analysis = analyzeKeywords(b.keywords);
  if (!analysis.valid) return NextResponse.json({ error: "Add at least one valid keyword.", analysis }, { status: 400 });
  // Never drop a keyword without telling the user: refuse the batch and say which ones are wrong.
  const rejected = analysis.rows.filter((r) => r.state !== "valid" && r.state !== "duplicate");
  if (rejected.length) return NextResponse.json({ error: `${rejected.length} keyword(s) need fixing first.`, analysis }, { status: 422 });
  try {
    const { admin, user, workspaceId } = await ownedWorkspace(b.workspace, "Bulk batches");
    const ins = await admin
      .from("keyword_batches")
      .insert({
        workspace_id: workspaceId,
        owner_id: user.id,
        name: b.name || `${analysis.valid} keywords`,
        status: b.start ? "queued" : "draft",
        pins_per_keyword: b.pinsPerKeyword,
        link: b.link || null,
        total_items: analysis.valid,
      })
      .select("id, status")
      .single();
    if (isMissingTable(ins.error)) throw new HttpError(503, NEEDS_0018);
    if (ins.error) throw new Error(ins.error.message);
    const items = analysis.keywords.map((keyword, position) => ({ batch_id: ins.data.id, workspace_id: workspaceId, position, keyword }));
    const it = await admin.from("keyword_batch_items").insert(items);
    if (it.error) {
      await admin.from("keyword_batches").delete().eq("id", ins.data.id);
      if (isBatchPositionLimit(it.error)) throw new HttpError(503, NEEDS_0020);
      throw new Error(it.error.message);
    }
    return NextResponse.json({ id: ins.data.id, status: ins.data.status, analysis }, { status: 201 });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not save the batch.");
  }
}

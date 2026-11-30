import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, getRequestContext, workspaceIdFor } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

const Query = z.object({
  workspace: WorkspaceSlug,
  status: z.enum(["draft", "in_review", "approved", "scheduled", "published"]).optional(),
  batch: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/** GET /api/pins?workspace=&status=&batch= — this account's pins (RLS: own rows only). */
export async function GET(request: Request) {
  const sp = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = Query.safeParse(sp);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  try {
    const ctx = await getRequestContext();
    if (ctx.mode !== "supabase") throw new HttpError(503, "This API needs Supabase.");
    const workspaceId = await workspaceIdFor(ctx, parsed.data.workspace);
    let q = ctx.db.from("pin_drafts").select("*").eq("workspace_id", workspaceId).is("archived_at", null).order("created_at", { ascending: false }).limit(parsed.data.limit ?? 200);
    if (parsed.data.status) q = q.eq("status", parsed.data.status);
    if (parsed.data.batch) q = q.eq("batch_id", parsed.data.batch);
    let { data, error } = await q;
    if (error && /archived_at/.test(error.message)) {
      let q2 = ctx.db.from("pin_drafts").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(parsed.data.limit ?? 200);
      if (parsed.data.status) q2 = q2.eq("status", parsed.data.status);
      ({ data, error } = await q2);
    }
    if (error) throw new Error(error.message);
    return NextResponse.json({ pins: data ?? [] });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not load pins.");
  }
}

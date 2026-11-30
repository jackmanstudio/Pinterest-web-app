import { NextResponse } from "next/server";
import { z } from "zod";
import { POST as transition } from "@/app/api/drafts/transition/route";
import { POST as jobAction } from "@/app/api/publishing/jobs/[id]/route";
import { getRequestContext, HttpError, workspaceIdFor } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { withJson } from "@/lib/server/forward";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

export const maxDuration = 60;

const ACTIONS = ["approve", "reject", "publish", "schedule", "reschedule", "cancel", "retry"] as const;
type Action = (typeof ACTIONS)[number];
const Body = z.object({
  workspace: WorkspaceSlug,
  boardId: z.string().max(64).optional(),
  runAt: z.string().max(40).optional(),
  timezone: z.string().max(64).optional(),
  note: z.string().max(500).optional(),
  confirm: z.boolean().optional(),
});

/**
 * POST /api/pins/:id/{approve|reject|publish|schedule|reschedule|cancel|retry}
 * Thin, documented wrappers over the approval workflow and the publishing
 * queue: the same checks run (ownership, approval, board on the account,
 * scopes, schedule time, one live job per pin). Publish/schedule/retry/cancel
 * need {"confirm": true}.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/pins/[id]/[action]">) {
  const { id, action } = await params;
  if (!(ACTIONS as readonly string[]).includes(action) || !z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Unknown action" }, { status: 404 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const b = parsed.data;
  const t = (a: string, extra: Record<string, unknown> = {}) => transition(withJson(request, { workspace: b.workspace, draftId: id, action: a, boardId: b.boardId, runAt: b.runAt, timezone: b.timezone, note: b.note, confirm: b.confirm, ...extra }));
  try {
    switch (action as Action) {
      case "approve": {
        // A plain draft is submitted and approved in one step (the user is approving it now).
        const ctx = await getRequestContext();
        if (ctx.mode !== "supabase") throw new HttpError(503, "This API needs Supabase.");
        const ws = await workspaceIdFor(ctx, b.workspace);
        const { data } = await ctx.db.from("pin_drafts").select("status").eq("id", id).eq("workspace_id", ws).maybeSingle();
        if (!data) throw new HttpError(404, "Pin not found");
        if (data.status === "draft") {
          const r = await t("submit");
          if (!r.ok) return r;
        }
        return t("approve");
      }
      case "reject":
        return t("request_changes");
      case "publish":
        return t("publish_now");
      case "schedule":
        return t("schedule");
      case "cancel":
        return t("cancel_schedule");
      case "reschedule":
      case "retry": {
        const ctx = await getRequestContext();
        if (ctx.mode !== "supabase") throw new HttpError(503, "This API needs Supabase.");
        const ws = await workspaceIdFor(ctx, b.workspace);
        const { data } = await ctx.db.from("publish_jobs").select("id, status").eq("draft_id", id).eq("workspace_id", ws).order("created_at", { ascending: false }).limit(1).maybeSingle();
        if (!data) throw new HttpError(404, "This pin has no publish job yet. Schedule it first.");
        const jobParams = { params: Promise.resolve({ id: data.id as string }) } as RouteContext<"/api/publishing/jobs/[id]">;
        return jobAction(withJson(request, { workspace: b.workspace, action, runAt: b.runAt, timezone: b.timezone, confirm: b.confirm }), jobParams);
      }
    }
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not update the pin.");
  }
}

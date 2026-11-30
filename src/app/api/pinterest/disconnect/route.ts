import { NextResponse } from "next/server";
import { z } from "zod";
import { pinterestContext } from "@/lib/pinterest/server";
import { HttpError } from "@/lib/server/context";
import { WorkspaceSlug } from "@/lib/workspaces/schema";
import { errorResponse } from "@/lib/server/errors";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { notify } from "@/lib/notifications/server";

const Body = z.object({ workspace: WorkspaceSlug });

/** Deletes the stored (encrypted) tokens and synced copies for this account and cancels queued publishes. Nothing on Pinterest is touched. */
export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const { repo, workspaceId, ctx } = await pinterestContext(parsed.data.workspace);
    const info = await repo.info(workspaceId);
    const stopped = await repo.disconnect(workspaceId);
    const admin = getAdminSupabase();
    await admin.from("audit_events").insert({
      workspace_id: workspaceId, actor_id: ctx.user.id, action: "pinterest_disconnected", target_type: "workspace", target_id: workspaceId,
      details: { username: info?.username ?? null, cancelled_jobs: stopped },
    });
    await notify(admin, {
      ownerId: ctx.user.id, workspaceId, kind: "pinterest_disconnected",
      title: `Pinterest disconnected${info?.username ? ` (@${info.username})` : ""}`,
      body: stopped ? `${stopped} scheduled pins went back to Approved and won't publish until you reconnect.` : "Saved tokens were deleted from this app.",
      link: `/w/${parsed.data.workspace}/pinterest`,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not disconnect Pinterest.");
  }
}

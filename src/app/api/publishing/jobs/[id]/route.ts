import { NextResponse } from "next/server";
import { z } from "zod";
import { getPinterestConfig, checkPinterestConfig } from "@/lib/pinterest/config";
import { ConnectionRepo } from "@/lib/pinterest/connections";
import { HttpError } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { ownedWorkspace } from "@/lib/server/owned";
import { rateLimited } from "@/lib/server/rateLimit";
import { cancelJob, deleteFailedPin, rescheduleJob, retryJob } from "@/lib/workflow/queue";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

const Body = z.object({
  workspace: WorkspaceSlug,
  action: z.enum(["retry", "reschedule", "cancel", "delete"]),
  runAt: z.string().max(40).optional(),
  timezone: z.string().max(64).optional(),
  /** Destructive and live actions need an explicit yes from the UI. */
  confirm: z.boolean().optional(),
});

/** POST /api/publishing/jobs/:id — retry, reschedule, cancel a job, or delete a failed pin. */
export async function POST(request: Request, { params }: RouteContext<"/api/publishing/jobs/[id]">) {
  const limited = rateLimited(request, "publish");
  if (limited) return limited;
  const { id } = await params;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const b = parsed.data;
  try {
    const { admin, user, workspaceId } = await ownedWorkspace(b.workspace, "The publishing queue");
    const ctx = { workspaceId, actorId: user.id };
    if (b.action !== "reschedule" && b.confirm !== true) throw new HttpError(400, "Please confirm this action.");
    if (b.action === "cancel") {
      await cancelJob(admin, ctx, id);
      return NextResponse.json({ ok: true });
    }
    if (b.action === "delete") {
      await deleteFailedPin(admin, ctx, id);
      return NextResponse.json({ ok: true });
    }
    if (b.action === "reschedule") {
      if (!b.runAt) throw new HttpError(400, "Pick a new date and time.");
      return NextResponse.json({ ok: true, ...(await rescheduleJob(admin, ctx, id, b.runAt, b.timezone)) });
    }
    // retry
    const cfg = checkPinterestConfig();
    if (!cfg.ready) throw new HttpError(503, `Pinterest isn't configured. Missing: ${cfg.missing.join(", ")}`);
    const info = await new ConnectionRepo(admin, getPinterestConfig().encryptionKey).info(workspaceId);
    const out = await retryJob(admin, { ...ctx, connection: { connected: Boolean(info), active: info?.status === "active", scopes: info?.scopes ?? [] } }, id, b.runAt, b.timezone);
    return NextResponse.json({ ok: true, ...out });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not update this job.");
  }
}

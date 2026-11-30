import { NextResponse } from "next/server";
import { z } from "zod";
import { PinterestApiError } from "@/lib/pinterest/api";
import { pinterestContext } from "@/lib/pinterest/server";
import { describePinterestError, ReconnectRequired } from "@/lib/pinterest/sync";
import { HttpError } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { rateLimited } from "@/lib/server/rateLimit";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

const BoardId = z.string().regex(/^\d{1,30}$/, "Invalid board id");
const Edit = z.object({
  workspace: WorkspaceSlug,
  name: z.string().trim().min(1).max(50).optional(),
  description: z.string().trim().max(500).optional(),
  privacy: z.enum(["PUBLIC", "SECRET"]).optional(),
  confirm: z.literal(true),
});
const Remove = z.object({ workspace: WorkspaceSlug, confirmName: z.string().max(100) });
const SetDefault = z.object({ workspace: WorkspaceSlug, action: z.literal("set_default") });

/** The board must be one of THIS account's synced boards: no one can touch another user's board. */
async function ownBoard(kind: string, boardId: string, needWrite: boolean) {
  const pc = await pinterestContext(kind);
  if (pc.ctx.mode !== "supabase") throw new HttpError(503, "Supabase required");
  const own = await pc.ctx.db.from("pinterest_boards").select("board_id, name").eq("workspace_id", pc.workspaceId).eq("board_id", boardId).maybeSingle();
  if (own.error) throw new Error(own.error.message);
  if (!own.data) throw new HttpError(404, "That board isn't on this account's connected Pinterest. Sync boards and try again.");
  const conn = await pc.repo.get(pc.workspaceId);
  if (!conn) throw new HttpError(409, "Connect Pinterest to this account first.");
  if (needWrite && !conn.scopes.includes("boards:write")) throw new HttpError(403, "Pinterest didn't grant board permission (boards:write). Reconnect Pinterest with publishing turned on.");
  return { ...pc, conn, board: own.data as { board_id: string; name: string }, userId: pc.ctx.user.id };
}

function pinterestFailure(err: unknown, repo: { markNeedsReconnect(ws: string, m: string): Promise<void> } | null, workspaceId: string | null) {
  const msg = describePinterestError(err);
  if (repo && workspaceId && (err instanceof ReconnectRequired || (err instanceof PinterestApiError && err.isAuth))) void repo.markNeedsReconnect(workspaceId, msg);
  const status = err instanceof PinterestApiError ? (err.isRateLimited ? 429 : err.status === 404 ? 404 : err.status === 403 ? 403 : 502) : 401;
  return NextResponse.json({ error: msg }, { status });
}

/** PATCH /api/pinterest/boards/:id — rename, describe or change privacy (on Pinterest, then locally). */
export async function PATCH(request: Request, { params }: RouteContext<"/api/pinterest/boards/[id]">) {
  const limited = rateLimited(request, "pinterest");
  if (limited) return limited;
  const { id } = await params;
  const parsed = Edit.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !BoardId.safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { workspace, confirm: _c, ...patch } = parsed.data;
  void _c;
  if (!Object.keys(patch).length) return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
  let ctx: Awaited<ReturnType<typeof ownBoard>> | null = null;
  try {
    ctx = await ownBoard(workspace, id, true);
    const token = await ctx.repo.accessToken(ctx.api, ctx.conn);
    const b = await ctx.api.updateBoard(token, id, patch);
    const admin = getAdminSupabase();
    await admin.from("pinterest_boards").update({ name: b.name ?? patch.name, description: b.description ?? patch.description ?? null, privacy: b.privacy ?? patch.privacy, synced_at: new Date().toISOString() }).eq("workspace_id", ctx.workspaceId).eq("board_id", id);
    await admin.from("audit_events").insert({ workspace_id: ctx.workspaceId, actor_id: ctx.userId, action: "board_updated", target_type: "pinterest_board", target_id: id, details: patch });
    return NextResponse.json({ ok: true, board: { board_id: id, name: b.name, description: b.description ?? null, privacy: b.privacy ?? null } });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof PinterestApiError || err instanceof ReconnectRequired) return pinterestFailure(err, ctx?.repo ?? null, ctx?.workspaceId ?? null);
    return errorResponse(err, request, "Could not update the board.");
  }
}

/** DELETE /api/pinterest/boards/:id — deletes the board on Pinterest. The user must type the board's name. */
export async function DELETE(request: Request, { params }: RouteContext<"/api/pinterest/boards/[id]">) {
  const limited = rateLimited(request, "pinterest");
  if (limited) return limited;
  const { id } = await params;
  const parsed = Remove.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !BoardId.safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  let ctx: Awaited<ReturnType<typeof ownBoard>> | null = null;
  try {
    ctx = await ownBoard(parsed.data.workspace, id, true);
    if (parsed.data.confirmName.trim().toLowerCase() !== ctx.board.name.trim().toLowerCase()) throw new HttpError(400, "Type the board's exact name to confirm.");
    const admin = getAdminSupabase();
    const waiting = await admin.from("publish_jobs").select("id").eq("workspace_id", ctx.workspaceId).eq("board_id", id).in("status", ["queued", "running"]).limit(1);
    if (waiting.data?.length) throw new HttpError(409, "Pins are scheduled to this board. Cancel or move them first.");
    const token = await ctx.repo.accessToken(ctx.api, ctx.conn);
    await ctx.api.deleteBoard(token, id);
    await admin.from("pinterest_pins").delete().eq("workspace_id", ctx.workspaceId).eq("board_id", id);
    await admin.from("pinterest_boards").delete().eq("workspace_id", ctx.workspaceId).eq("board_id", id);
    await admin.from("audit_events").insert({ workspace_id: ctx.workspaceId, actor_id: ctx.userId, action: "board_deleted", target_type: "pinterest_board", target_id: id, details: { name: ctx.board.name } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof PinterestApiError || err instanceof ReconnectRequired) return pinterestFailure(err, ctx?.repo ?? null, ctx?.workspaceId ?? null);
    return errorResponse(err, request, "Could not delete the board.");
  }
}

/** POST /api/pinterest/boards/:id {action:"set_default"} — new pins go to this board (Boards → Manual mode). */
export async function POST(request: Request, { params }: RouteContext<"/api/pinterest/boards/[id]">) {
  const { id } = await params;
  const parsed = SetDefault.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !BoardId.safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const ctx = await ownBoard(parsed.data.workspace, id, false);
    if (ctx.ctx.mode !== "supabase") throw new HttpError(503, "Supabase required");
    // Through the user's own session (RLS): board settings are the user's to change.
    const up = await ctx.ctx.db.from("board_settings").upsert({ workspace_id: ctx.workspaceId, mode: "manual", manual_board_id: id, manual_board_name: ctx.board.name }, { onConflict: "workspace_id" });
    if (up.error) throw new Error(up.error.message);
    return NextResponse.json({ ok: true, default_board: ctx.board });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not set the default board.");
  }
}

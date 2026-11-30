import { isMissingColumn } from "@/lib/supabase/compat";
import { rateLimited } from "@/lib/server/rateLimit";
import { NextResponse } from "next/server";
import { z } from "zod";
import { findBoardByName, type Board } from "@/lib/boards/automation";
import { pinterestContext } from "@/lib/pinterest/server";
import { describePinterestError, ReconnectRequired } from "@/lib/pinterest/sync";
import { PinterestApiError, type PinterestBoard } from "@/lib/pinterest/api";
import { HttpError } from "@/lib/server/context";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { WorkspaceSlug } from "@/lib/workspaces/schema";
import { reportError } from "@/lib/server/errors";

const Body = z.object({
  workspace: WorkspaceSlug,
  name: z.string().trim().min(1).max(50),
  description: z.string().trim().max(500).default(""),
  privacy: z.enum(["PUBLIC", "SECRET"]).default("PUBLIC"),
  /** The user's explicit approval, typed or clicked in the UI. Boards are never created automatically. */
  confirm: z.literal(true),
});

/**
 * Creates ONE board on the connected Pinterest account, after the user approved
 * the suggestion. Refuses if a board with the same name already exists, checked
 * against a fresh list from Pinterest (not only the last sync).
 */
export async function POST(request: Request) {
  const limited = rateLimited(request, "pinterest");
  if (limited) return limited;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Board creation needs a name and your confirmation." }, { status: 400 });
  const { workspace, name, description, privacy } = parsed.data;

  let pc: Awaited<ReturnType<typeof pinterestContext>>;
  try {
    pc = await pinterestContext(workspace);
  } catch (err) {
    const e = err as HttpError;
    return NextResponse.json({ error: e.message }, { status: e.status ?? 500 });
  }
  const { api, repo, workspaceId, ctx } = pc;
  const conn = await repo.get(workspaceId);
  if (!conn) return NextResponse.json({ error: "Connect Pinterest to this workspace first." }, { status: 409 });
  if (!conn.scopes.includes("boards:write")) {
    return NextResponse.json({ error: "Pinterest didn't grant board permission (boards:write). Turn on publishing on the server and reconnect Pinterest." }, { status: 403 });
  }

  try {
    const token = await repo.accessToken(api, conn);
    const live = await api.paginate<PinterestBoard>(token, "/boards", 10, 250);
    const existing: Board[] = live.items.map((b) => ({ board_id: b.id, name: b.name }));
    const dup = findBoardByName(existing, name);
    if (dup) return NextResponse.json({ error: `A board named “${dup.name}” already exists, so no duplicate was made.`, existing: dup }, { status: 409 });

    const board = await api.createBoard(token, { name, description: description || undefined, privacy });
    const admin = getAdminSupabase();
    const row = { workspace_id: workspaceId, board_id: board.id, name: board.name, description: board.description ?? null, privacy: board.privacy ?? privacy, pin_count: 0, synced_at: new Date().toISOString(), created_in_app: true };
    let up = await admin.from("pinterest_boards").upsert(row, { onConflict: "workspace_id,board_id" });
    if (up.error && /created_in_app/.test(up.error.message)) {
      const { created_in_app: _skip, ...legacy } = row;
      void _skip;
      up = await admin.from("pinterest_boards").upsert(legacy, { onConflict: "workspace_id,board_id" });
    }
    if (up.error) await reportError(new Error(`Board saved on Pinterest but not locally: ${up.error.message}`), { route: "/api/pinterest/boards", method: "POST", status: 200, context: { code: up.error.code } });
    const audit = await admin.from("audit_events").insert({
      workspace_id: workspaceId,
      actor_id: ctx.mode === "supabase" ? ctx.user.id : null,
      action: "board_created",
      target_type: "pinterest_board",
      target_id: board.id,
      details: { name: board.name, privacy: row.privacy },
    });
    if (audit.error) await reportError(new Error(`Audit insert failed: ${audit.error.message}`), { route: "/api/pinterest/boards", method: "POST", status: 200 });
    return NextResponse.json({ board: { board_id: board.id, name: board.name, description: row.description, privacy: row.privacy } });
  } catch (err) {
    const msg = describePinterestError(err);
    if (err instanceof ReconnectRequired || (err instanceof PinterestApiError && err.isAuth)) await repo.markNeedsReconnect(workspaceId, msg);
    const status = err instanceof PinterestApiError ? (err.isRateLimited ? 429 : err.status === 409 ? 409 : 502) : err instanceof ReconnectRequired ? 401 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}

/**
 * GET /api/pinterest/boards?workspace=[&refresh=1] — the connected account's boards.
 * refresh=1 reads them fresh from Pinterest first (and saves them); otherwise
 * the last synced copy is returned.
 */
const BOARD_COLUMNS = "board_id, name, description, privacy, pin_count, synced_at";
/** Only https covers are kept (they are shown as images in the app). */
function coverUrl(b: PinterestBoard): string | null {
  const u = b.media?.image_cover_url;
  return typeof u === "string" && /^https:\/\//.test(u) && u.length <= 1000 ? u : null;
}

export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams;
  const ws = WorkspaceSlug.safeParse(sp.get("workspace"));
  if (!ws.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  if (sp.get("refresh") === "1") {
    const limited = rateLimited(request, "pinterest");
    if (limited) return limited;
  }
  let pc: Awaited<ReturnType<typeof pinterestContext>>;
  try {
    pc = await pinterestContext(ws.data);
  } catch (err) {
    const e = err as HttpError;
    return NextResponse.json({ error: e.message }, { status: e.status ?? 500 });
  }
  const { api, repo, workspaceId, ctx } = pc;
  try {
    if (sp.get("refresh") === "1") {
      const conn = await repo.get(workspaceId);
      if (!conn) return NextResponse.json({ error: "Connect Pinterest to this account first." }, { status: 409 });
      const token = await repo.accessToken(api, conn);
      const live = await api.paginate<PinterestBoard>(token, "/boards", 10, 250);
      const now = new Date().toISOString();
      const rows = live.items.map((b) => ({ workspace_id: workspaceId, board_id: b.id, name: b.name, description: b.description ?? null, privacy: b.privacy ?? null, pin_count: b.pin_count ?? null, image_cover_url: coverUrl(b), synced_at: now }));
      const admin = getAdminSupabase();
      if (rows.length) {
        const up = await admin.from("pinterest_boards").upsert(rows, { onConflict: "workspace_id,board_id" });
        // Before migration 0018 there is no cover column: save the rest.
        if (isMissingColumn(up.error)) await admin.from("pinterest_boards").upsert(rows.map((r) => ({ ...r, image_cover_url: undefined })), { onConflict: "workspace_id,board_id" });
      }
      if (!live.truncated) await admin.from("pinterest_boards").delete().eq("workspace_id", workspaceId).lt("synced_at", now);
    }
    if (ctx.mode !== "supabase") throw new HttpError(503, "Supabase required");
    const sel = (cols: string) => ctx.db.from("pinterest_boards").select(cols).eq("workspace_id", workspaceId).order("name");
    let { data, error } = await sel(`${BOARD_COLUMNS}, image_cover_url`);
    if (isMissingColumn(error)) ({ data, error } = await sel(BOARD_COLUMNS));
    if (error) throw new Error(error.message);
    return NextResponse.json({ boards: data ?? [] });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    const msg = describePinterestError(err);
    if (err instanceof ReconnectRequired || (err instanceof PinterestApiError && err.isAuth)) await repo.markNeedsReconnect(workspaceId, msg);
    return NextResponse.json({ error: msg }, { status: err instanceof PinterestApiError && err.isRateLimited ? 429 : 502 });
  }
}

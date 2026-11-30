import { NextResponse } from "next/server";
import { z } from "zod";
import { getRequestContext, HttpError } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { isMissingTable } from "@/lib/supabase/compat";

/** GET /api/notifications — the signed-in user's latest notifications (RLS: own rows only). */
export async function GET(request: Request) {
  try {
    const ctx = await getRequestContext();
    if (ctx.mode !== "supabase") return NextResponse.json({ notifications: [], unread: 0 });
    const [list, unread] = await Promise.all([
      ctx.db.from("notifications").select("id, workspace_id, kind, title, body, link, read_at, created_at").order("created_at", { ascending: false }).limit(30),
      ctx.db.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null),
    ]);
    if (isMissingTable(list.error)) return NextResponse.json({ notifications: [], unread: 0, needsMigration: true });
    if (list.error) throw new Error(list.error.message);
    return NextResponse.json({ notifications: list.data ?? [], unread: unread.count ?? 0 });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not load notifications.");
  }
}

const Body = z.union([z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }), z.object({ all: z.literal(true) })]);

/** POST /api/notifications — mark some (ids) or all notifications as read. */
export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const ctx = await getRequestContext();
    if (ctx.mode !== "supabase") return NextResponse.json({ ok: true });
    let q = ctx.db.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
    if ("ids" in parsed.data) q = q.in("id", parsed.data.ids);
    else q = q.eq("owner_id", ctx.user.id);
    const { error } = await q;
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not update notifications.");
  }
}

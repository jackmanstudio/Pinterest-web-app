import { NextResponse } from "next/server";
import { PreferencesSchema } from "@/lib/preferences";
import { loadPreferences } from "@/lib/preferences/server";
import { getRequestContext, HttpError, workspaceIdFor } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { NEEDS_0018 } from "@/lib/server/owned";
import { isMissingTable } from "@/lib/supabase/compat";
import { cleanTimeZone } from "@/lib/workflow/timezone";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

async function ctxFor(kind: string) {
  const ctx = await getRequestContext();
  if (ctx.mode !== "supabase") throw new HttpError(503, "Settings need Supabase.");
  const workspaceId = await workspaceIdFor(ctx, kind);
  if (!workspaceId) throw new HttpError(404, "Account not found");
  return { ctx, workspaceId };
}

/** GET /api/preferences?workspace= — this account's publishing and writing defaults. */
export async function GET(request: Request) {
  const ws = WorkspaceSlug.safeParse(new URL(request.url).searchParams.get("workspace"));
  if (!ws.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const { ctx, workspaceId } = await ctxFor(ws.data);
    return NextResponse.json({ preferences: await loadPreferences(ctx.db, workspaceId) });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not load settings.");
  }
}

const Body = PreferencesSchema.extend({ workspace: WorkspaceSlug });

/** PUT /api/preferences — saves them (RLS: only the account's owner). */
export async function PUT(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const { workspace, ...prefs } = parsed.data;
  if (prefs.timezone && !cleanTimeZone(prefs.timezone)) return NextResponse.json({ error: "Unknown time zone" }, { status: 400 });
  try {
    const { ctx, workspaceId } = await ctxFor(workspace);
    const { error } = await ctx.db.from("account_preferences").upsert({ workspace_id: workspaceId, ...prefs, publish_times: [...new Set(prefs.publish_times)].sort() }, { onConflict: "workspace_id" });
    if (isMissingTable(error)) throw new HttpError(503, NEEDS_0018);
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not save settings.");
  }
}

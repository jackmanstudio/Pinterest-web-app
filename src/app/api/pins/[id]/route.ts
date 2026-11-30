import { NextResponse } from "next/server";
import { z } from "zod";
import { LIMITS } from "@/lib/drafts/validation";
import { HttpError, getRequestContext, workspaceIdFor } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { rateLimited } from "@/lib/server/rateLimit";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

const Id = z.string().uuid();
const Patch = z.object({
  workspace: WorkspaceSlug,
  title: z.string().trim().min(1).max(LIMITS.title).optional(),
  description: z.string().trim().min(1).max(LIMITS.description).optional(),
  alt_text: z.string().trim().min(1).max(LIMITS.alt_text).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(LIMITS.tags).optional(),
  link: z.union([z.literal(""), z.string().trim().max(2048).regex(/^https?:\/\/[^\s]+\.[^\s]+/i, "Destination link must start with http:// or https://")]).optional(),
  image_prompt: z.string().max(2000).optional(),
});

async function ctxFor(kind: string) {
  const ctx = await getRequestContext();
  if (ctx.mode !== "supabase") throw new HttpError(503, "This API needs Supabase.");
  return { ctx, workspaceId: (await workspaceIdFor(ctx, kind))! };
}

/** GET /api/pins/:id?workspace= — one pin with its publish jobs. */
export async function GET(request: Request, { params }: RouteContext<"/api/pins/[id]">) {
  const { id } = await params;
  const ws = WorkspaceSlug.safeParse(new URL(request.url).searchParams.get("workspace"));
  if (!ws.success || !Id.safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const { ctx, workspaceId } = await ctxFor(ws.data);
    const [pin, jobs] = await Promise.all([
      ctx.db.from("pin_drafts").select("*").eq("id", id).eq("workspace_id", workspaceId).maybeSingle(),
      ctx.db.from("publish_jobs").select("id, status, run_at, attempts, max_attempts, last_error, external_pin_id, board_id, board_name, created_at, finished_at").eq("draft_id", id).eq("workspace_id", workspaceId).order("created_at", { ascending: false }),
    ]);
    if (pin.error) throw new Error(pin.error.message);
    if (!pin.data) throw new HttpError(404, "Pin not found");
    return NextResponse.json({ pin: pin.data, jobs: jobs.data ?? [] });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not load the pin.");
  }
}

/**
 * PATCH /api/pins/:id — edit the pin's text, alt text, link or tags. Goes
 * through the user's session: the database refuses edits to scheduled or
 * published pins, and editing an approved pin withdraws its approval.
 */
export async function PATCH(request: Request, { params }: RouteContext<"/api/pins/[id]">) {
  const limited = rateLimited(request, "publish");
  if (limited) return limited;
  const { id } = await params;
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !Id.safeParse(id).success) return NextResponse.json({ error: parsed.error?.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const { workspace, link, ...rest } = parsed.data;
  const patch: Record<string, unknown> = { ...rest };
  if (link !== undefined) patch.link = link || null;
  if (!Object.keys(patch).length) return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
  try {
    const { ctx, workspaceId } = await ctxFor(workspace);
    const { data, error } = await ctx.db.from("pin_drafts").update(patch).eq("id", id).eq("workspace_id", workspaceId).select("*");
    if (error) throw new HttpError(409, /locked|server/.test(error.message) ? error.message : "Could not save the pin.");
    if (!data?.length) throw new HttpError(404, "Pin not found");
    return NextResponse.json({ pin: data[0] });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not save the pin.");
  }
}

/** DELETE /api/pins/:id?workspace= — deletes an unpublished pin from the app (scheduled pins: cancel first). */
export async function DELETE(request: Request, { params }: RouteContext<"/api/pins/[id]">) {
  const { id } = await params;
  const ws = WorkspaceSlug.safeParse(new URL(request.url).searchParams.get("workspace"));
  if (!ws.success || !Id.safeParse(id).success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const { ctx, workspaceId } = await ctxFor(ws.data);
    const { data, error } = await ctx.db.from("pin_drafts").delete().eq("id", id).eq("workspace_id", workspaceId).in("status", ["draft", "in_review", "approved"]).select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new HttpError(409, "Only unpublished, unscheduled pins can be deleted. Cancel the schedule first.");
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not delete the pin.");
  }
}

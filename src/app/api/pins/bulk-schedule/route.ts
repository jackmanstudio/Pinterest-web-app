import { NextResponse } from "next/server";
import { z } from "zod";
import { POST as transition } from "@/app/api/drafts/transition/route";
import { nextSlots } from "@/lib/preferences";
import { loadPreferences } from "@/lib/preferences/server";
import { getRequestContext, HttpError, workspaceIdFor } from "@/lib/server/context";
import { withJson } from "@/lib/server/forward";
import { cleanTimeZone } from "@/lib/workflow/timezone";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

export const maxDuration = 120;

const Body = z.object({
  workspace: WorkspaceSlug,
  pinIds: z.array(z.string().uuid()).min(1).max(150),
  boardId: z.string().max(64),
  /**
   * First pin's time; the rest follow every `spacingMinutes` (default 60).
   * Left out: pins go into the account's default posting times (Settings), one per slot.
   */
  startAt: z.string().max(40).optional(),
  spacingMinutes: z.number().int().min(5).max(7 * 24 * 60).optional(),
  timezone: z.string().max(64).optional(),
  confirm: z.literal(true),
});

/**
 * POST /api/pins/bulk-schedule — schedules approved pins, spaced out. Each pin
 * goes through the normal schedule checks; results are reported per pin and
 * one failure doesn't stop the rest.
 */
export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const b = parsed.data;
  const ids = [...new Set(b.pinIds)];
  let times: string[];
  let timezone = b.timezone;
  if (b.startAt) {
    const start = Date.parse(b.startAt);
    if (!Number.isFinite(start)) return NextResponse.json({ error: "Pick a valid start time." }, { status: 400 });
    const step = (b.spacingMinutes ?? 60) * 60_000;
    times = ids.map((_, i) => new Date(start + i * step).toISOString());
  } else {
    try {
      const ctx = await getRequestContext();
      if (ctx.mode !== "supabase") throw new HttpError(503, "Scheduling needs Supabase.");
      const ws = await workspaceIdFor(ctx, b.workspace);
      if (!ws) throw new HttpError(404, "Account not found");
      const prefs = await loadPreferences(ctx.db, ws);
      timezone = cleanTimeZone(b.timezone ?? "") || cleanTimeZone(prefs.timezone ?? "") || "UTC";
      times = nextSlots(ids.length, prefs.publish_times, timezone).map((d) => d.toISOString());
      if (times.length < ids.length) throw new HttpError(400, "Add posting times in Settings, or pick a start time.");
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return NextResponse.json({ error: err instanceof Error ? err.message : "Could not plan the times." }, { status });
    }
  }
  const results: { pinId: string; ok: boolean; runAt?: string; error?: string }[] = [];
  for (const [i, pinId] of ids.entries()) {
    const runAt = times[i];
    const res = await transition(withJson(request, { workspace: b.workspace, draftId: pinId, action: "schedule", boardId: b.boardId, runAt, timezone, confirm: true }));
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    results.push(res.ok ? { pinId, ok: true, runAt } : { pinId, ok: false, error: body.error ?? `Failed (${res.status})` });
    if (res.status === 429) break; // rate limit: stop and report
  }
  const scheduled = results.filter((r) => r.ok).length;
  return NextResponse.json({ scheduled, failed: results.length - scheduled, results }, { status: scheduled ? 200 : 422 });
}

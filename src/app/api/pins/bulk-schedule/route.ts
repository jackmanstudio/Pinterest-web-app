import { NextResponse } from "next/server";
import { z } from "zod";
import { POST as transition } from "@/app/api/drafts/transition/route";
import { withJson } from "@/lib/server/forward";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

export const maxDuration = 120;

const Body = z.object({
  workspace: WorkspaceSlug,
  pinIds: z.array(z.string().uuid()).min(1).max(150),
  boardId: z.string().max(64),
  /** First pin's time; the rest follow every `spacingMinutes` (default 60). */
  startAt: z.string().max(40),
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
  const start = Date.parse(b.startAt);
  if (!Number.isFinite(start)) return NextResponse.json({ error: "Pick a valid start time." }, { status: 400 });
  const step = (b.spacingMinutes ?? 60) * 60_000;
  const results: { pinId: string; ok: boolean; runAt?: string; error?: string }[] = [];
  for (const [i, pinId] of [...new Set(b.pinIds)].entries()) {
    const runAt = new Date(start + i * step).toISOString();
    const res = await transition(withJson(request, { workspace: b.workspace, draftId: pinId, action: "schedule", boardId: b.boardId, runAt, timezone: b.timezone, confirm: true }));
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    results.push(res.ok ? { pinId, ok: true, runAt } : { pinId, ok: false, error: body.error ?? `Failed (${res.status})` });
    if (res.status === 429) break; // rate limit: stop and report
  }
  const scheduled = results.filter((r) => r.ok).length;
  return NextResponse.json({ scheduled, failed: results.length - scheduled, results }, { status: scheduled ? 200 : 422 });
}

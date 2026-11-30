import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError } from "@/lib/server/context";
import { errorResponse } from "@/lib/server/errors";
import { ownedWorkspace } from "@/lib/server/owned";
import { toCsv } from "@/lib/tools/csv";
import { HISTORY_CSV_HEADER, historyCsvRows, listJobs, pinUrl } from "@/lib/workflow/queue";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

const Query = z.object({
  workspace: WorkspaceSlug,
  view: z.enum(["queue", "history", "failures"]),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  board: z.string().max(64).optional(),
  q: z.string().max(100).optional(),
  format: z.enum(["json", "csv"]).optional(),
});

/**
 * GET /api/publishing?workspace=&view=queue|history|failures[&from&to&board&q&format=csv]
 * The publishing queue, published history and failed pins, straight from the
 * jobs table (what the scheduler actually did). Own account only (RLS).
 */
export async function GET(request: Request) {
  const sp = Object.fromEntries(new URL(request.url).searchParams);
  for (const k of Object.keys(sp)) if (sp[k] === "") delete sp[k];
  const parsed = Query.safeParse(sp);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const { workspace, view, format, ...filters } = parsed.data;
  try {
    const { db, admin, workspaceId } = await ownedWorkspace(workspace, "The publishing queue");
    const rows = await listJobs(db, workspaceId, view, filters);
    if (format === "csv") {
      if (view !== "history") throw new HttpError(400, "Only the published history can be exported.");
      return new NextResponse(toCsv(HISTORY_CSV_HEADER, historyCsvRows(rows)), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="published-pins-${workspace}.csv"`, "Cache-Control": "no-store" },
      });
    }
    const ws = await admin.from("workspaces").select("publishing_paused").eq("id", workspaceId).maybeSingle();
    return NextResponse.json({
      paused: Boolean(ws.data?.publishing_paused),
      jobs: rows.map((r) => ({ ...r, pin_url: pinUrl(r.external_pin_id as string) })),
    });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return errorResponse(err, request, "Could not load the publishing queue.");
  }
}

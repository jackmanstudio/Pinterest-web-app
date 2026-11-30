import { NextResponse } from "next/server";
import { runBatchWorker } from "@/lib/batches/server";
import { cronAuthorized } from "@/lib/server/cron";
import { log } from "@/lib/server/log";
import { recordWorkerRun } from "@/lib/server/workerRuns";
import { getAdminSupabase, hasAdminSupabase } from "@/lib/supabase/admin";
import { isMissingTable } from "@/lib/supabase/compat";

export const maxDuration = 300;

/**
 * Background generator for bulk keyword batches. Supabase pg_cron calls it
 * every 2 minutes (migration 0018), so batches finish with the browser closed.
 * Keywords are claimed one at a time with a row lock; it stops starting new
 * ones after ~3 minutes so a keyword (text + up to 5 images) can finish
 * inside the 300 s limit.
 */
async function handle(request: Request) {
  if (!(await cronAuthorized(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!hasAdminSupabase()) return NextResponse.json({ error: "Needs SUPABASE_SERVICE_ROLE_KEY" }, { status: 503 });
  const admin = getAdminSupabase();
  try {
    const res = await runBatchWorker(admin, { budgetMs: 180_000 });
    await recordWorkerRun(admin, "generate", true, res);
    return NextResponse.json(res);
  } catch (err) {
    const message = (err as Error).message;
    if (isMissingTable({ message })) return NextResponse.json({ processed: 0, note: "migration 0018 not run" });
    log("error", "batch_worker_failed", { error: err });
    await recordWorkerRun(admin, "generate", false, { error: message });
    return NextResponse.json({ error: "Batch worker failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;

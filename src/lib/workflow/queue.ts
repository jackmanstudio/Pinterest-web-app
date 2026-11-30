import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError } from "@/lib/server/context";
import { cleanTimeZone } from "./timezone";
import { publishBlockers, validateRunAt } from "./checks";
import { audit } from "./server";
import type { PinDraft } from "@/lib/types";

export type QueueView = "queue" | "history" | "failures";

export interface QueueFilters {
  from?: string;
  to?: string;
  board?: string;
  q?: string;
}

const JOB_COLS = "id, draft_id, board_id, board_name, run_at, timezone, status, attempts, max_attempts, uncertain, last_error, external_pin_id, started_at, finished_at, created_at";

/** Jobs for one page of the publishing queue, with each pin's title, keyword and text. RLS client: own rows only. */
export async function listJobs(db: SupabaseClient, workspaceId: string, view: QueueView, f: QueueFilters = {}) {
  const sel = (cols: string) => {
    let q = db.from("publish_jobs").select(cols).eq("workspace_id", workspaceId);
    if (view === "queue") q = q.in("status", ["queued", "running"]).order("run_at", { ascending: true });
    else if (view === "history") q = q.eq("status", "succeeded").order("finished_at", { ascending: false });
    else q = q.eq("status", "failed").order("finished_at", { ascending: false });
    const dateCol = view === "queue" ? "run_at" : "finished_at";
    if (f.from) q = q.gte(dateCol, f.from);
    if (f.to) q = q.lte(dateCol, f.to);
    if (f.board) q = q.eq("board_id", f.board);
    return q.limit(500);
  };
  let res = await sel(JOB_COLS);
  // Database without migration 0016 (no timezone column).
  if (res.error && /timezone/.test(res.error.message)) res = await sel(JOB_COLS.replace("timezone, ", ""));
  if (res.error) throw new Error(res.error.message);
  const jobs = (res.data ?? []) as unknown as Record<string, unknown>[];
  const ids = [...new Set(jobs.map((j) => j.draft_id as string))];
  const drafts = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < ids.length; i += 200) {
    const d = await db.from("pin_drafts").select("id, idea, title, description, alt_text, link, tags, status, image_path").in("id", ids.slice(i, i + 200));
    if (d.error) throw new Error(d.error.message);
    for (const r of d.data ?? []) drafts.set(r.id as string, r);
  }
  // Failed jobs whose pin was retried since then are no longer "failed": the newest job decides.
  let rows: (Record<string, unknown> & { draft: Record<string, unknown> | null })[] = jobs.map((j) => ({ ...j, draft: drafts.get(j.draft_id as string) ?? null }));
  if (view === "failures") {
    const live = await db.from("publish_jobs").select("draft_id").eq("workspace_id", workspaceId).in("status", ["queued", "running", "succeeded"]).in("draft_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
    const moved = new Set((live.data ?? []).map((r) => r.draft_id as string));
    const seen = new Set<string>();
    rows = rows.filter((r) => {
      const id = r.draft_id as string;
      if (moved.has(id) || seen.has(id) || !r.draft || (r.draft as { status: string }).status === "published") return false;
      seen.add(id);
      return true;
    });
  }
  if (f.q) {
    const n = f.q.toLowerCase();
    rows = rows.filter((r) => {
      const d = r.draft as { title?: string; idea?: string; description?: string } | null;
      return [d?.title, d?.idea, d?.description, r.board_name as string, r.external_pin_id as string].some((s) => s?.toLowerCase().includes(n));
    });
  }
  return rows;
}

/** Pinterest's public URL for a pin id (pins are reachable at this address once live). */
export const pinUrl = (pinId: string | null | undefined) => (pinId && /^\d+$/.test(pinId) ? `https://www.pinterest.com/pin/${pinId}/` : null);

interface JobRow {
  id: string;
  workspace_id: string;
  draft_id: string;
  board_id: string;
  board_name: string | null;
  status: string;
  timezone?: string | null;
}

async function ownJob(admin: SupabaseClient, workspaceId: string, jobId: string): Promise<JobRow> {
  const { data, error } = await admin.from("publish_jobs").select("id, workspace_id, draft_id, board_id, board_name, status").eq("id", jobId).eq("workspace_id", workspaceId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "Job not found in this account");
  return data as JobRow;
}

/**
 * Retry a failed (or cancelled) job: a NEW job for the same pin, so the old
 * one stays as history. Only approved, unpublished pins on one of this
 * account's own boards; the database's one-live-job-per-pin index stops doubles.
 */
export async function retryJob(admin: SupabaseClient, ctx: { workspaceId: string; actorId: string; connection: { connected: boolean; active: boolean; scopes: string[] } }, jobId: string, runAt?: string, timezone?: string) {
  const job = await ownJob(admin, ctx.workspaceId, jobId);
  if (job.status !== "failed" && job.status !== "cancelled") throw new HttpError(409, "Only failed or cancelled jobs can be retried.");
  const { data: d, error } = await admin.from("pin_drafts").select("*").eq("id", job.draft_id).eq("workspace_id", ctx.workspaceId).single();
  if (error || !d) throw new HttpError(404, "The pin for this job was deleted.");
  const draft = d as PinDraft;
  const blockers = publishBlockers(draft, { connected: ctx.connection.connected, connectionActive: ctx.connection.active, grantedScopes: ctx.connection.scopes, boardId: job.board_id });
  if (blockers.length) throw new HttpError(422, blockers.join(" "));
  const board = await admin.from("pinterest_boards").select("board_id, name").eq("workspace_id", ctx.workspaceId).eq("board_id", job.board_id).maybeSingle();
  if (!board.data) throw new HttpError(422, "That board is no longer on the connected Pinterest account. Edit the pin and pick another board.");
  let when = new Date().toISOString();
  if (runAt) {
    const problem = validateRunAt(runAt);
    if (problem) throw new HttpError(422, problem);
    when = new Date(runAt).toISOString();
  }
  const tz = cleanTimeZone(timezone);
  const row: Record<string, unknown> = { workspace_id: ctx.workspaceId, draft_id: draft.id, board_id: job.board_id, board_name: board.data.name, run_at: when, created_by: ctx.actorId };
  if (tz) row.timezone = tz;
  const ins = await admin.from("publish_jobs").insert(row).select("id").single();
  if (ins.error) throw new HttpError(409, ins.error.code === "23505" ? "This pin already has a publish job; it won't be published twice." : ins.error.message);
  const moved = await admin.from("pin_drafts").update({ status: "scheduled", scheduled_for: when, board_id: job.board_id, board_name: board.data.name, review_note: null }).eq("id", draft.id).eq("status", "approved").select("id");
  if (moved.error || !moved.data?.length) {
    await admin.from("publish_jobs").update({ status: "cancelled", finished_at: new Date().toISOString() }).eq("id", ins.data.id);
    throw new HttpError(409, "The pin changed in the meantime. Refresh and try again.");
  }
  await audit(admin, { workspaceId: ctx.workspaceId, actorId: ctx.actorId, action: "publish_retry_requested", draftId: draft.id, details: { old_job_id: job.id, job_id: ins.data.id, run_at: when } });
  return { jobId: ins.data.id as string, runAt: when };
}

/** Moves a waiting job to a new time. A job that is publishing right now can't be moved. */
export async function rescheduleJob(admin: SupabaseClient, ctx: { workspaceId: string; actorId: string }, jobId: string, runAt: string, timezone?: string) {
  const job = await ownJob(admin, ctx.workspaceId, jobId);
  if (job.status !== "queued") throw new HttpError(409, "Only waiting jobs can be rescheduled.");
  const problem = validateRunAt(runAt);
  if (problem) throw new HttpError(422, problem);
  const when = new Date(runAt).toISOString();
  const tz = cleanTimeZone(timezone);
  const patch: Record<string, unknown> = { run_at: when };
  if (tz) patch.timezone = tz;
  const r = await admin.from("publish_jobs").update(patch).eq("id", job.id).eq("status", "queued").select("id");
  if (r.error) throw new Error(r.error.message);
  if (!r.data?.length) throw new HttpError(409, "This pin started publishing and can't be moved.");
  await admin.from("pin_drafts").update({ scheduled_for: when }).eq("id", job.draft_id).eq("status", "scheduled");
  await audit(admin, { workspaceId: ctx.workspaceId, actorId: ctx.actorId, action: "rescheduled", draftId: job.draft_id, details: { job_id: job.id, run_at: when, timezone: tz } });
  return { runAt: when };
}

/** Cancels a waiting job; its pin goes back to Approved. */
export async function cancelJob(admin: SupabaseClient, ctx: { workspaceId: string; actorId: string }, jobId: string) {
  const job = await ownJob(admin, ctx.workspaceId, jobId);
  const r = await admin.from("publish_jobs").update({ status: "cancelled", finished_at: new Date().toISOString() }).eq("id", job.id).eq("status", "queued").select("id");
  if (r.error) throw new Error(r.error.message);
  if (!r.data?.length) throw new HttpError(409, "This pin is being published right now (or already finished) and can't be cancelled.");
  await admin.from("pin_drafts").update({ status: "approved", scheduled_for: null }).eq("id", job.draft_id).eq("status", "scheduled");
  await audit(admin, { workspaceId: ctx.workspaceId, actorId: ctx.actorId, action: "cancel_schedule", draftId: job.draft_id, details: { job_id: job.id } });
}

/** Deletes the pin of a failed job from the app (never anything on Pinterest). */
export async function deleteFailedPin(admin: SupabaseClient, ctx: { workspaceId: string; actorId: string }, jobId: string) {
  const job = await ownJob(admin, ctx.workspaceId, jobId);
  if (job.status !== "failed" && job.status !== "cancelled") throw new HttpError(409, "Only pins whose publishing failed can be deleted here.");
  const live = await admin.from("publish_jobs").select("id").eq("draft_id", job.draft_id).in("status", ["queued", "running", "succeeded"]).limit(1);
  if (live.data?.length) throw new HttpError(409, "This pin was retried or published since; it can't be deleted here.");
  const del = await admin.from("pin_drafts").delete().eq("id", job.draft_id).eq("workspace_id", ctx.workspaceId).neq("status", "published").select("id");
  if (del.error) throw new Error(del.error.message);
  if (!del.data?.length) throw new HttpError(409, "This pin is published and can't be deleted here.");
}

/** CSV of published pins for download. */
export function historyCsvRows(rows: Awaited<ReturnType<typeof listJobs>>): (string | null)[][] {
  return rows.map((r) => {
    const d = r.draft as { title?: string; description?: string; alt_text?: string; link?: string; idea?: string; tags?: string[] } | null;
    return [
      (r.finished_at as string) ?? null,
      (r.external_pin_id as string) ?? null,
      pinUrl(r.external_pin_id as string),
      (r.board_name as string) ?? (r.board_id as string),
      d?.idea ?? null,
      d?.title ?? null,
      d?.description ?? null,
      d?.alt_text ?? null,
      d?.link ?? null,
      d?.tags?.join(", ") ?? null,
    ];
  });
}
export const HISTORY_CSV_HEADER = ["published_at", "pinterest_pin_id", "pinterest_pin_url", "board", "keyword", "title", "description", "alt_text", "destination_url", "tags"];

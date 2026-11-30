"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PageTitle } from "./PageTitle";
import type { WorkspaceKind } from "@/lib/types";

type View = "queue" | "history" | "failures";
interface Job {
  id: string;
  draft_id: string;
  board_id: string;
  board_name: string | null;
  run_at: string;
  timezone?: string | null;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  attempts: number;
  max_attempts: number;
  uncertain: boolean;
  last_error: string | null;
  external_pin_id: string | null;
  pin_url: string | null;
  started_at: string | null;
  finished_at: string | null;
  draft: { idea: string; title: string; description: string; link: string | null; status: string } | null;
}

const card = "rounded-xl border border-zinc-200 bg-white p-4 text-zinc-900 shadow-sm sm:p-5";
const btn = "inline-flex min-h-9 items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50";
const TABS: { v: View; label: string }[] = [
  { v: "queue", label: "Queue" },
  { v: "history", label: "Published" },
  { v: "failures", label: "Failed" },
];
const fmt = (iso: string | null | undefined, tz?: string | null) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", ...(tz ? { timeZone: tz } : {}) }) + (tz ? ` (${tz})` : "");
  } catch {
    return new Date(iso).toLocaleString();
  }
};
/** datetime-local value in the browser's time, 30 minutes from now. */
const soon = () => {
  const d = new Date(Date.now() + 30 * 60_000);
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/**
 * Publishing queue, published history and failed pins. Everything comes from
 * the jobs the background scheduler runs, so it shows what really happened.
 */
export function PublishingQueue({ kind }: { kind: WorkspaceKind }) {
  const [view, setView] = useState<View>(() => {
    const t = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab");
    return t === "history" || t === "failed" || t === "failures" ? (t === "history" ? "history" : "failures") : "queue";
  });
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [paused, setPaused] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [board, setBoard] = useState("");
  const [moving, setMoving] = useState<{ id: string; when: string } | null>(null);
  const tz = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined;

  function query(format?: "csv") {
    const p = new URLSearchParams({ workspace: kind, view });
    if (q.trim()) p.set("q", q.trim());
    if (from) p.set("from", new Date(`${from}T00:00:00`).toISOString());
    if (to) p.set("to", new Date(`${to}T23:59:59`).toISOString());
    if (board) p.set("board", board);
    if (format) p.set("format", format);
    return `/api/publishing?${p}`;
  }
  async function load() {
    setErr(null);
    try {
      const r = await fetch(query());
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error ?? `Could not load (${r.status})`);
      setJobs(b.jobs);
      setPaused(b.paused);
    } catch (e) {
      setErr((e as Error).message);
      setJobs((j) => j ?? []);
    }
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload when the tab or filters change
    setJobs(null);
    void load();
    if (view !== "queue") return;
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filters apply on Search
  }, [view, kind]);

  async function post(url: string, body: Record<string, unknown>, key: string, ok: string) {
    setBusy(key);
    setErr(null);
    setNote(null);
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error ?? `Failed (${r.status})`);
      setNote(ok);
      await load();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }
  const jobAction = (j: Job, action: "retry" | "cancel" | "delete" | "reschedule", extra: Record<string, unknown> = {}, ok = "Done.") =>
    post(`/api/publishing/jobs/${j.id}`, { workspace: kind, action, confirm: true, timezone: tz, ...extra }, `${action}:${j.id}`, ok);

  async function togglePause() {
    if (!paused && !window.confirm("Pause publishing for this account? Scheduled pins wait in the queue until you resume.")) return;
    const ok = await post("/api/pinterest/queue", { workspace: kind, paused: !paused }, "pause", paused ? "Publishing resumed. Pins that were due publish within 5 minutes." : "Publishing paused.");
    if (ok) setPaused(!paused);
  }

  const boards = Array.from(new Map((jobs ?? []).map((j) => [j.board_id, j.board_name ?? j.board_id])).entries());

  return (
    <div className="flex flex-col gap-5">
      <PageTitle kind={kind} title="Publishing" accent="queue" sub="Every scheduled, published and failed pin, as the background publisher sees it. It keeps running when your browser is closed." />

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex gap-1 rounded-[0.75rem] bg-white/[0.05] p-1 ring-1 ring-white/12" role="tablist" aria-label="Publishing views">
          {TABS.map((t) => (
            <button key={t.v} role="tab" aria-selected={view === t.v} onClick={() => setView(t.v)} className={`rounded-[0.55rem] px-3.5 py-1.5 text-[13px] font-semibold transition ${view === t.v ? "bg-white/[0.16] text-white shadow" : "text-white/60 hover:text-white"}`}>
              {t.label}
            </button>
          ))}
        </div>
        <button onClick={togglePause} disabled={busy === "pause"} className={`${btn} ml-auto ${paused ? "bg-emerald-600 text-white" : "border border-white/20 text-white"}`}>
          {paused ? "Resume publishing" : "Pause publishing"}
        </button>
      </div>
      {paused && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">Publishing is paused for this account. Scheduled pins stay in the queue and publish after you resume.</p>}

      <section className={card} aria-live="polite">
        {view !== "queue" && (
          <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setJobs(null); void load(); }}>
            <label className="flex min-w-[10rem] flex-1 flex-col text-xs text-zinc-600">Search<input value={q} onChange={(e) => setQ(e.target.value)} className="mt-1 rounded-md border border-zinc-300 px-2 py-1.5 text-sm" placeholder="Title, keyword, pin ID" /></label>
            <label className="flex flex-col text-xs text-zinc-600">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 rounded-md border border-zinc-300 px-2 py-1.5 text-sm" /></label>
            <label className="flex flex-col text-xs text-zinc-600">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 rounded-md border border-zinc-300 px-2 py-1.5 text-sm" /></label>
            <label className="flex flex-col text-xs text-zinc-600">Board
              <select value={board} onChange={(e) => setBoard(e.target.value)} className="mt-1 max-w-[12rem] rounded-md border border-zinc-300 px-2 py-1.5 text-sm">
                <option value="">All boards</option>
                {boards.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <button className={`${btn} bg-zinc-900 text-white`}>Search</button>
            {view === "history" && <a href={query("csv")} className={`${btn} border border-zinc-300`} download>Export CSV</a>}
          </form>
        )}

        {err && <p className="mb-2 text-sm text-red-700" role="alert">{err}</p>}
        {note && <p className="mb-2 text-sm text-emerald-700" role="status">{note}</p>}

        {jobs === null ? (
          <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-lg bg-zinc-100" />)}</div>
        ) : jobs.length === 0 ? (
          err ? null : <p className="py-6 text-center text-sm text-zinc-500">
            {view === "queue" ? <>Nothing waiting to publish. Approve pins and schedule them in <Link className="underline" href={`/w/${kind}/publish`}>Review & publish</Link>.</> : view === "history" ? "No published pins yet." : "No failed pins. 🎉"}
          </p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {jobs.map((j) => (
              <li key={j.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-3 text-sm">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="truncate font-medium">{j.draft?.title || "(pin deleted)"}</p>
                  <p className="truncate text-xs text-zinc-500">{j.draft?.idea}{j.board_name ? ` · ${j.board_name}` : ""}</p>
                  {view === "queue" && (
                    <p className="text-xs text-zinc-600">
                      {j.status === "running" ? <span className="font-medium text-sky-700">Publishing now…</span> : <>
                        {j.attempts > 0 ? <span className="font-medium text-amber-700">Retry {j.attempts + 1}/{j.max_attempts} at </span> : "Scheduled for "}
                        {fmt(j.run_at, j.timezone)}</>}
                      {j.attempts > 0 && ` · tries used ${j.attempts}/${j.max_attempts}`}
                    </p>
                  )}
                  {view === "history" && (
                    <p className="text-xs text-zinc-600">
                      Published {fmt(j.finished_at)} · Pin ID {j.external_pin_id}
                      {j.pin_url && <> · <a href={j.pin_url} target="_blank" rel="noopener noreferrer" className="underline">View on Pinterest ↗</a></>}
                    </p>
                  )}
                  {view === "failures" && <p className="text-xs text-zinc-600">Failed {fmt(j.finished_at)} · tries {j.attempts}/{j.max_attempts}</p>}
                  {j.last_error && j.status !== "succeeded" && <p className="mt-0.5 text-xs text-red-700">{j.last_error}</p>}
                  {j.uncertain && view === "failures" && <p className="text-xs text-amber-800">Pinterest may have received this pin. Check your board before retrying.</p>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {view === "queue" && j.status === "queued" && (
                    moving?.id === j.id ? (
                      <>
                        <label className="sr-only" htmlFor={`m-${j.id}`}>New time</label>
                        <input id={`m-${j.id}`} type="datetime-local" value={moving.when} onChange={(e) => setMoving({ id: j.id, when: e.target.value })} className="rounded-md border border-zinc-300 px-2 py-1 text-sm" />
                        <button className={`${btn} bg-zinc-900 text-white`} disabled={Boolean(busy)} onClick={() => jobAction(j, "reschedule", { runAt: new Date(moving.when).toISOString() }, "Rescheduled.").then((ok) => ok && setMoving(null))}>Save</button>
                        <button className={`${btn} border border-zinc-300`} onClick={() => setMoving(null)}>Back</button>
                      </>
                    ) : (
                      <>
                        <button className={`${btn} border border-zinc-300`} onClick={() => setMoving({ id: j.id, when: soon() })}>Reschedule</button>
                        <button className={`${btn} border border-zinc-300`} disabled={Boolean(busy)} onClick={() => window.confirm("Cancel this scheduled pin? It goes back to Approved.") && jobAction(j, "cancel", {}, "Schedule cancelled.")}>Cancel</button>
                      </>
                    )
                  )}
                  {view === "failures" && (
                    <>
                      <button className={`${btn} bg-zinc-900 text-white`} disabled={Boolean(busy)} onClick={() => window.confirm(j.uncertain ? "Pinterest may already have this pin. Retry anyway?" : "Publish this pin again now?") && jobAction(j, "retry", {}, "Queued again. It publishes within 5 minutes.")}>Retry now</button>
                      {moving?.id === j.id ? (
                        <>
                          <input aria-label="New time" type="datetime-local" value={moving.when} onChange={(e) => setMoving({ id: j.id, when: e.target.value })} className="rounded-md border border-zinc-300 px-2 py-1 text-sm" />
                          <button className={`${btn} border border-zinc-300`} disabled={Boolean(busy)} onClick={() => jobAction(j, "retry", { runAt: new Date(moving.when).toISOString() }, "Scheduled again.").then((ok) => ok && setMoving(null))}>Save</button>
                        </>
                      ) : (
                        <button className={`${btn} border border-zinc-300`} onClick={() => setMoving({ id: j.id, when: soon() })}>Reschedule</button>
                      )}
                      <Link className={`${btn} border border-zinc-300`} href={`/w/${kind}/drafts`}>Edit</Link>
                      <button className={`${btn} text-zinc-500 hover:text-red-700`} disabled={Boolean(busy)} onClick={() => window.confirm("Delete this pin from the app? Nothing on Pinterest is touched.") && jobAction(j, "delete", {}, "Pin deleted.")}>Delete</button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

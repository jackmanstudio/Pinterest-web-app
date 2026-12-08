"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageTitle } from "./PageTitle";
import { PinExport } from "./PinExport";
import { BulkPinFormat } from "./BulkPinFormat";
import type { ImageQualityInfo, WorkspaceKind } from "@/lib/types";
import { QualityBadge } from "./ImageQuality";
import { STATUS_LABELS, type DraftStatus } from "@/lib/types";
import {
  analyzeKeywords,
  BATCH_LIMITS,
  BATCH_STATUS_LABEL,
  batchActions,
  keywordsFromCsv,
  PIN_QUANTITY_PRESETS,
  splitKeywords,
  workload,
  type BatchItemStatus,
  type BatchStatus,
  type KeywordState,
} from "@/lib/batches/keywords";

interface BatchRow {
  id: string;
  name: string;
  status: BatchStatus;
  pins_per_keyword: number;
  link: string | null;
  total_items: number;
  done_items: number;
  failed_items: number;
  pins_made: number;
  created_at: string;
  finished_at: string | null;
}
interface ItemRow {
  id: string;
  position: number;
  keyword: string;
  status: BatchItemStatus;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  next_attempt_at: string;
  draft_ids: string[];
  pins_made: number;
}
interface DraftRow {
  id: string;
  idea: string;
  title: string;
  description: string;
  alt_text: string;
  link: string | null;
  status: DraftStatus;
  image_status: string;
  image_url: string | null;
  board_name: string | null;
  scheduled_for: string | null;
  image_quality?: ImageQualityInfo | null;
}

const card = "rounded-xl border border-zinc-200 bg-white p-4 text-zinc-900 shadow-sm sm:p-5";
const btn = "inline-flex min-h-10 items-center justify-center rounded-md px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50";
const STATE_STYLE: Record<KeywordState, string> = {
  valid: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  duplicate: "bg-amber-50 text-amber-900 ring-amber-200",
  too_short: "bg-red-50 text-red-800 ring-red-200",
  too_long: "bg-red-50 text-red-800 ring-red-200",
  empty: "bg-zinc-50 text-zinc-600 ring-zinc-200",
  over_limit: "bg-red-50 text-red-800 ring-red-200",
};
const ITEM_STYLE: Record<BatchItemStatus, string> = {
  pending: "text-zinc-600",
  running: "text-sky-700",
  done: "text-emerald-700",
  failed: "text-red-700",
  cancelled: "text-zinc-500",
};
const ITEM_LABEL: Record<BatchItemStatus, string> = { pending: "Waiting", running: "Generating…", done: "Done", failed: "Failed", cancelled: "Cancelled" };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? `Request failed (${res.status})`), { body });
  return body as T;
}

/** Problems that stop a pin from being approved, shown on its card. */
function pinProblems(d: DraftRow): string[] {
  const out: string[] = [];
  if (d.image_status !== "ready") out.push(d.image_status === "failed" ? "Image failed" : "No image yet");
  if (!d.title.trim()) out.push("No title");
  if (!d.description.trim()) out.push("No description");
  if (!d.alt_text.trim()) out.push("No alt text");
  if (d.link && !/^https?:\/\//i.test(d.link)) out.push("Link is not a web address");
  if (d.image_quality?.status === "needs_review" && !d.image_quality.reviewed_at) out.push("Image needs review (open it in the Pin library)");
  return out;
}

export function BulkKeywords({ kind }: { kind: WorkspaceKind }) {
  // ---- new batch form -------------------------------------------------------
  const [name, setName] = useState("");
  const [list, setList] = useState<string[]>([]);
  const [paste, setPaste] = useState("");
  const [qty, setQty] = useState(3);
  const [custom, setCustom] = useState(false);
  const [link, setLink] = useState("");
  const [editing, setEditing] = useState<string | null>(null); // batch id being edited (draft batches only)
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const analysis = useMemo(() => analyzeKeywords(list), [list]);
  const load = workload(analysis.valid, qty);
  const blocking = analysis.rows.filter((r) => r.state !== "valid" && r.state !== "duplicate").length;
  const linkBad = link.trim() !== "" && !/^https?:\/\/[^\s]+\.[^\s]+/i.test(link.trim());

  function addPasted() {
    const add = splitKeywords(paste).filter(Boolean);
    if (!add.length) return;
    setList((l) => [...l, ...add]);
    setPaste("");
  }
  async function importCsv(file: File) {
    if (file.size > 1_000_000) return setMsg({ ok: false, text: "That CSV is over 1 MB. Use a smaller file." });
    const words = keywordsFromCsv(await file.text()).filter(Boolean);
    if (!words.length) return setMsg({ ok: false, text: "No keywords found in that file. Put one keyword per row, or use a 'keyword' column." });
    setList((l) => [...l, ...words]);
    setMsg({ ok: true, text: `${words.length} keywords imported from ${file.name}. Check the list below.` });
  }
  const removeAt = (i: number) => setList((l) => l.filter((_, j) => j !== i));
  const editAt = (i: number, v: string) => setList((l) => l.map((k, j) => (j === i ? v : k)));
  // Indices into `list` of visible rows (blank entries are hidden by the analysis).
  const visibleIdx = useMemo(() => list.map((k, i) => ({ k, i })).filter(({ k }) => k.replace(/\s+/g, " ").trim() !== "").map(({ i }) => i), [list]);
  function removeDuplicates() {
    const seen = new Set<string>();
    setList((l) =>
      l.filter((k) => {
        const n = k.replace(/\s+/g, " ").trim().toLowerCase();
        if (!n) return false;
        if (seen.has(n)) return false;
        seen.add(n);
        return true;
      }),
    );
  }
  function resetForm() {
    setName("");
    setList([]);
    setPaste("");
    setLink("");
    setEditing(null);
  }

  async function save(start: boolean) {
    setBusy(start ? "start" : "save");
    setMsg(null);
    try {
      const payload = { workspace: kind, name: name.trim() || undefined, keywords: analysis.keywords, pinsPerKeyword: qty, link: link.trim() };
      let id = editing;
      if (editing) {
        await api(`/api/batches/${editing}`, { method: "PATCH", body: JSON.stringify(payload) });
        if (start) await api(`/api/batches/${editing}/action`, { method: "POST", body: JSON.stringify({ workspace: kind, action: "start" }) });
      } else {
        const r = await api<{ id: string }>("/api/batches", { method: "POST", body: JSON.stringify({ ...payload, start }) });
        id = r.id;
      }
      setMsg({ ok: true, text: start ? `Started: ${load.pins} pins from ${analysis.valid} keywords. You can close this page; it keeps going in the background.` : "Batch saved. Start it whenever you're ready." });
      resetForm();
      await refreshList();
      if (id) setOpenId(id);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  // ---- saved batches ----------------------------------------------------------
  const [batches, setBatches] = useState<BatchRow[] | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(() => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("batch")));
  const [detail, setDetail] = useState<{ batch: BatchRow; items: ItemRow[]; drafts: DraftRow[] } | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);
  const kicking = useRef(false);

  async function refreshList() {
    try {
      const r = await api<{ batches: BatchRow[] }>(`/api/batches?workspace=${encodeURIComponent(kind)}`);
      setBatches(r.batches);
      setListErr(null);
    } catch (e) {
      setListErr((e as Error).message);
      setBatches((b) => b ?? []);
    }
  }

  async function refreshDetail(id: string) {
    try {
      const r = await api<{ batch: BatchRow; items: ItemRow[]; drafts: DraftRow[] }>(`/api/batches/${id}?workspace=${encodeURIComponent(kind)}`);
      setDetail(r);
      setDetailErr(null);
      return r;
    } catch (e) {
      setDetailErr((e as Error).message);
      return null;
    }
  }

  useEffect(() => {
    void refreshList();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per account
  }, [kind]);

  // While a batch is open and running: refresh every 5 s, and ask the server to work on the
  // next keyword (one request at a time). With the page closed, the scheduler does the work.
  useEffect(() => {
    if (!openId) return;
    let stop = false;
    const tick = async () => {
      const r = await refreshDetail(openId);
      if (stop || !r) return;
      if ((r.batch.status === "queued" || r.batch.status === "running") && !kicking.current) {
        kicking.current = true;
        api(`/api/batches/${openId}/action`, { method: "POST", body: JSON.stringify({ workspace: kind, action: "run" }) })
          .catch(() => {})
          .finally(() => {
            kicking.current = false;
            if (!stop) void refreshDetail(openId).then(() => refreshList());
          });
      }
    };
    void tick();
    const t = setInterval(() => {
      const s = detail?.batch.status;
      if (!s || s === "queued" || s === "running") void tick();
    }, 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when another batch is opened
  }, [openId, kind]);

  async function act(id: string, action: "start" | "cancel" | "retry_failed" | "resume") {
    if (action === "cancel" && !window.confirm("Stop this batch? Keywords not started yet are cancelled. Pins already made stay in your library.")) return;
    setBusy(`${action}:${id}`);
    try {
      await api(`/api/batches/${id}/action`, { method: "POST", body: JSON.stringify({ workspace: kind, action }) });
      await Promise.all([refreshList(), refreshDetail(id)]);
    } catch (e) {
      setDetailErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function removeBatch(b: BatchRow) {
    if (!window.confirm(`Delete the batch "${b.name}"? Its ${b.pins_made} pins stay in your Pin library.`)) return;
    setBusy(`delete:${b.id}`);
    try {
      await api(`/api/batches/${b.id}?workspace=${encodeURIComponent(kind)}`, { method: "DELETE" });
      if (openId === b.id) {
        setOpenId(null);
        setDetail(null);
      }
      await refreshList();
    } catch (e) {
      setListErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function editBatch(b: BatchRow) {
    const r = await refreshDetail(b.id);
    if (!r) return;
    setEditing(b.id);
    setName(b.name);
    setList(r.items.map((i) => i.keyword));
    setQty(b.pins_per_keyword);
    setCustom(!(PIN_QUANTITY_PRESETS as readonly number[]).includes(b.pins_per_keyword));
    setLink(b.link ?? "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ---- bulk actions on the made pins ---------------------------------------------
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const drafts = detail?.drafts ?? [];
  const readyDrafts = drafts.filter((d) => d.status === "draft" && pinProblems(d).length === 0);
  async function submitForReview(ids: string[]) {
    setBusy("submit");
    let done = 0;
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await api("/api/drafts/transition", { method: "POST", body: JSON.stringify({ workspace: kind, draftId: id, action: "submit" }) });
        done++;
      } catch (e) {
        failed.push((e as Error).message);
      }
    }
    setBusy(null);
    setMsg(failed.length ? { ok: false, text: `${done} sent for review, ${failed.length} failed: ${failed[0]}` } : { ok: true, text: `${done} pins sent for review. Approve and schedule them in Review & publish.` });
    if (openId) await refreshDetail(openId);
  }

  /** Runs one request per pin and reports the count; one failure doesn't stop the rest. */
  async function eachPin(tag: string, ids: string[], run: (id: string) => Promise<unknown>, okText: (n: number) => string) {
    if (!ids.length) return;
    setBusy(tag);
    setMsg(null);
    let done = 0;
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await run(id);
        done++;
      } catch (e) {
        failed.push((e as Error).message);
      }
    }
    setBusy(null);
    setMsg(failed.length ? { ok: false, text: `${done} done, ${failed.length} failed: ${failed[0]}` } : { ok: true, text: okText(done) });
    setPicked(new Set());
    if (openId) await refreshDetail(openId);
  }
  const pickedIds = Array.from(picked).filter((id) => drafts.some((d) => d.id === id));
  const approvable = (ids: string[]) => ids.filter((id) => { const d = drafts.find((x) => x.id === id); return d && (d.status === "draft" || d.status === "in_review") && pinProblems(d).length === 0; });
  const approvedIds = drafts.filter((d) => d.status === "approved").map((d) => d.id);
  const approve = (ids: string[]) =>
    eachPin("approve", approvable(ids), (id) => api(`/api/pins/${id}/approve`, { method: "POST", body: JSON.stringify({ workspace: kind }) }), (n) => `${n} pins approved. Nothing is published until you schedule or publish them.`);
  const remakeImages = (ids: string[]) =>
    eachPin("images", ids, (id) => api("/api/images", { method: "POST", body: JSON.stringify({ workspace: kind, draftId: id }) }), (n) => `${n} images remade.`);
  function deletePins(ids: string[]) {
    const deletable = ids.filter((id) => ["draft", "in_review", "approved"].includes(drafts.find((d) => d.id === id)?.status ?? ""));
    if (!deletable.length) return setMsg({ ok: false, text: "Only unscheduled, unpublished pins can be deleted." });
    if (!window.confirm(`Delete ${deletable.length} pins? This can't be undone.`)) return;
    void eachPin("delete", deletable, (id) => api(`/api/pins/${id}?workspace=${encodeURIComponent(kind)}`, { method: "DELETE" }), (n) => `${n} pins deleted.`);
  }

  // Scheduling approved pins into the account's default posting times (Settings).
  const [boards, setBoards] = useState<{ board_id: string; name: string }[] | null>(null);
  const [boardId, setBoardId] = useState("");
  const [scheduling, setScheduling] = useState(false);
  async function openScheduler() {
    setScheduling(true);
    if (boards) return;
    try {
      const r = await api<{ boards: { board_id: string; name: string }[] }>(`/api/pinterest/boards?workspace=${encodeURIComponent(kind)}`);
      setBoards(r.boards);
      if (r.boards[0]) setBoardId(r.boards[0].board_id);
    } catch (e) {
      setBoards([]);
      setMsg({ ok: false, text: (e as Error).message });
    }
  }
  async function scheduleApproved(ids: string[]) {
    if (!boardId || !ids.length) return;
    if (!window.confirm(`Schedule ${ids.length} approved pins to publish at your default posting times?`)) return;
    setBusy("schedule");
    setMsg(null);
    try {
      const r = await api<{ scheduled: number; failed: number; results: { ok: boolean; error?: string }[] }>("/api/pins/bulk-schedule", {
        method: "POST",
        body: JSON.stringify({ workspace: kind, pinIds: ids, boardId, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, confirm: true }),
      });
      const firstErr = r.results.find((x) => !x.ok)?.error;
      setMsg(r.failed ? { ok: false, text: `${r.scheduled} scheduled, ${r.failed} failed${firstErr ? `: ${firstErr}` : ""}` } : { ok: true, text: `${r.scheduled} pins scheduled. See them in the calendar.` });
      setScheduling(false);
    } catch (e) {
      const body = (e as { body?: { results?: { error?: string }[] } }).body;
      setMsg({ ok: false, text: body?.results?.[0]?.error ?? (e as Error).message });
    } finally {
      setBusy(null);
      if (openId) await refreshDetail(openId);
    }
  }

  const qtyOk = qty >= BATCH_LIMITS.minPins && qty <= BATCH_LIMITS.maxPins;
  const canSave = analysis.valid > 0 && blocking === 0 && qtyOk && !linkBad && !busy;

  return (
    <div className="flex flex-col gap-5">
      <PageTitle kind={kind} title="Bulk" accent="keywords" sub={`Up to ${BATCH_LIMITS.keywords} keywords at once, 1 to 5 pins each. Pins are made in the background and saved as drafts; nothing is published until you approve it.`} />

      {/* 1. Keywords ---------------------------------------------------------- */}
      <section className={card} aria-labelledby="kw-h">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="kw-h" className="font-semibold">{editing ? "Edit batch" : "1. Add keywords"}</h2>
          {editing && <button className={`${btn} ml-auto border border-zinc-300`} onClick={resetForm}>Cancel editing</button>}
        </div>
        <label htmlFor="batch-name" className="mt-3 block text-sm font-medium">Batch name <span className="font-normal text-zinc-500">(optional)</span></label>
        <input id="batch-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 text-sm" placeholder="e.g. Winter recipes" />

        <label htmlFor="kw-paste" className="mt-3 block text-sm font-medium">Paste keywords <span className="font-normal text-zinc-500">(one per line, or separated by commas)</span></label>
        <textarea id="kw-paste" rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 p-2 text-sm" placeholder={"easy chicken curry\nmeal prep ideas\nhealthy breakfast bowls"} />
        <div className="mt-2 flex flex-wrap gap-2">
          <button className={`${btn} bg-zinc-900 text-white`} onClick={addPasted} disabled={!paste.trim()}>Add to list</button>
          <button className={`${btn} border border-zinc-300`} onClick={() => fileRef.current?.click()}>Import CSV</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" className="hidden" aria-label="CSV file with keywords" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCsv(f); e.target.value = ""; }} />
          {analysis.duplicates > 0 && <button className={`${btn} border border-amber-300 bg-amber-50 text-amber-900`} onClick={removeDuplicates}>Remove {analysis.duplicates} duplicate{analysis.duplicates === 1 ? "" : "s"}</button>}
          {list.length > 0 && <button className={`${btn} border border-zinc-300`} onClick={() => window.confirm("Clear all keywords from the list?") && setList([])}>Clear list</button>}
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" aria-live="polite">
          {[
            ["Total", analysis.total, "text-zinc-900"],
            ["Valid", analysis.valid, "text-emerald-700"],
            ["Invalid", analysis.invalid, analysis.invalid ? "text-red-700" : "text-zinc-900"],
            ["Duplicates", analysis.duplicates, analysis.duplicates ? "text-amber-800" : "text-zinc-900"],
          ].map(([label, v, tone]) => (
            <div key={label as string} className="rounded-lg bg-zinc-50 px-3 py-2 ring-1 ring-zinc-200">
              <dt className="text-xs text-zinc-500">{label}</dt>
              <dd className={`text-lg font-semibold ${tone}`}>{v as number}</dd>
            </div>
          ))}
        </dl>

        {analysis.rows.length > 0 && (
          <ul className="mt-3 max-h-80 divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200" aria-label="Keyword preview">
            {analysis.rows.map((r, n) => {
              const i = visibleIdx[n];
              return (
                <li key={`${i}-${n}`} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-sm">
                  <span className="w-6 shrink-0 text-right text-xs text-zinc-400">{n + 1}</span>
                  <label className="sr-only" htmlFor={`kw-${i}`}>Keyword {n + 1}</label>
                  <input id={`kw-${i}`} value={list[i] ?? r.keyword} onChange={(e) => editAt(i, e.target.value)} className="min-w-0 flex-1 rounded border border-transparent px-1.5 py-1 hover:border-zinc-200 focus:border-zinc-400" />
                  <span className={`rounded-full px-2 py-0.5 text-xs ring-1 ${STATE_STYLE[r.state]}`} title={r.reason ?? undefined}>{r.state === "valid" ? "OK" : r.reason}</span>
                  <button className="rounded px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-red-700" onClick={() => removeAt(i)} aria-label={`Remove ${r.keyword}`}>Remove</button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 2. Quantity + link ------------------------------------------------------- */}
      <section className={card} aria-labelledby="qty-h">
        <h2 id="qty-h" className="font-semibold">2. Pins per keyword</h2>
        <div className="mt-3 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Pins per keyword">
          {PIN_QUANTITY_PRESETS.map((n) => (
            <button key={n} role="radio" aria-checked={!custom && qty === n} onClick={() => { setCustom(false); setQty(n); }} className={`${btn} border ${!custom && qty === n ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300"}`}>
              {n} pin{n === 1 ? "" : "s"}
            </button>
          ))}
          <button role="radio" aria-checked={custom} onClick={() => setCustom(true)} className={`${btn} border ${custom ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300"}`}>Custom</button>
          {custom && (
            <label className="flex items-center gap-2 text-sm">
              <span className="sr-only">Custom pins per keyword</span>
              <input type="number" min={1} max={5} step={1} value={qty} onChange={(e) => setQty(Math.trunc(Number(e.target.value)))} className={`w-20 rounded-md border px-2 py-2 ${qtyOk ? "border-zinc-300" : "border-red-500"}`} aria-invalid={!qtyOk} />
              {!qtyOk && <span className="text-xs text-red-700">Choose 1 to 5</span>}
            </label>
          )}
        </div>
        <p className="mt-3 rounded-lg bg-zinc-50 px-3 py-2 text-sm ring-1 ring-zinc-200" aria-live="polite">
          <strong>{analysis.valid}</strong> keywords × <strong>{qtyOk ? qty : "?"}</strong> pins = <strong>{load.pins}</strong> pins · {load.textCalls} AI text calls · {load.images} images{load.pins ? ` · about ${load.estMinutes} min in the background` : ""}
        </p>

        <BulkPinFormat kind={kind} />

        <label htmlFor="batch-link" className="mt-3 block text-sm font-medium">Destination link <span className="font-normal text-zinc-500">(optional; your website is used if empty)</span></label>
        <input id="batch-link" type="url" value={link} onChange={(e) => setLink(e.target.value)} className={`mt-1 w-full rounded-md border px-3 py-2 text-sm ${linkBad ? "border-red-500" : "border-zinc-300"}`} placeholder="https://yourblog.com/post" aria-invalid={linkBad} />
        {linkBad && <p className="mt-1 text-xs text-red-700">Use a full web address starting with https://</p>}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button className={`${btn} bg-gradient-to-r from-[#e60023] to-[#ff7a45] text-white`} disabled={!canSave} onClick={() => save(true)}>{busy === "start" ? "Starting…" : `Generate ${load.pins || ""} pins`}</button>
          <button className={`${btn} border border-zinc-300`} disabled={!canSave} onClick={() => save(false)}>{busy === "save" ? "Saving…" : "Save batch for later"}</button>
          {blocking > 0 && <span className="text-xs text-red-700">Fix or remove {blocking} keyword{blocking === 1 ? "" : "s"} marked in red first.</span>}
        </div>
        {msg && <p className={`mt-3 text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      </section>

      {/* 3. Batches ------------------------------------------------------------------ */}
      <section className={card} aria-labelledby="batches-h">
        <div className="flex items-center gap-2">
          <h2 id="batches-h" className="font-semibold">Your batches</h2>
          <button className={`${btn} ml-auto border border-zinc-300`} onClick={() => void refreshList()}>Refresh</button>
        </div>
        {listErr && <p className="mt-2 text-sm text-red-700" role="alert">{listErr}</p>}
        {batches === null ? (
          <div className="mt-3 space-y-2" aria-busy="true">{[0, 1].map((i) => <div key={i} className="h-14 animate-pulse rounded-lg bg-zinc-100" />)}</div>
        ) : batches.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">No batches yet. Add keywords above to make your first one.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {batches.map((b) => {
              const can = batchActions(b.status, b.failed_items);
              const pct = b.total_items ? Math.round(((b.done_items + b.failed_items) / b.total_items) * 100) : 0;
              return (
                <li key={b.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                  <button className="min-w-0 flex-1 text-left" onClick={() => setOpenId(openId === b.id ? null : b.id)} aria-expanded={openId === b.id}>
                    <span className="block truncate font-medium">{b.name}</span>
                    <span className="text-xs text-zinc-500">
                      {BATCH_STATUS_LABEL[b.status]} · {b.done_items}/{b.total_items} keywords · {b.pins_made} pins{b.failed_items ? ` · ${b.failed_items} failed` : ""} · {b.pins_per_keyword} per keyword
                    </span>
                    {(b.status === "running" || b.status === "queued") && (
                      <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-zinc-100"><span className="block h-full bg-sky-500 transition-all" style={{ width: `${pct}%` }} /></span>
                    )}
                  </button>
                  {can.start && <button className={`${btn} bg-zinc-900 text-white`} disabled={Boolean(busy)} onClick={() => act(b.id, "start")}>Start</button>}
                  {can.edit && <button className={`${btn} border border-zinc-300`} onClick={() => void editBatch(b)}>Edit</button>}
                  {can.cancel && <button className={`${btn} border border-zinc-300`} disabled={Boolean(busy)} onClick={() => act(b.id, "cancel")}>Cancel</button>}
                  {can.resume && <button className={`${btn} border border-zinc-300`} disabled={Boolean(busy)} onClick={() => act(b.id, "resume")}>Resume</button>}
                  {can.retryFailed && <button className={`${btn} border border-zinc-300`} disabled={Boolean(busy)} onClick={() => act(b.id, "retry_failed")}>Retry failed</button>}
                  {can.remove && <button className={`${btn} text-zinc-500 hover:text-red-700`} disabled={Boolean(busy)} onClick={() => void removeBatch(b)}>Delete</button>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 4. Open batch: keywords + pin preview ------------------------------------------- */}
      {openId && (
        <section className={card} aria-labelledby="detail-h">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="detail-h" className="font-semibold">{detail?.batch.name ?? "Batch"}</h2>
            {detail && <span className="text-xs text-zinc-500">{BATCH_STATUS_LABEL[detail.batch.status]}</span>}
            <button className={`${btn} ml-auto border border-zinc-300`} onClick={() => { setOpenId(null); setDetail(null); }}>Close</button>
          </div>
          {detailErr && <p className="mt-2 text-sm text-red-700" role="alert">{detailErr}</p>}
          {!detail ? (
            <div className="mt-3 h-24 animate-pulse rounded-lg bg-zinc-100" aria-busy="true" />
          ) : (
            <>
              {(detail.batch.status === "queued" || detail.batch.status === "running") && (
                <p className="mt-2 text-xs text-zinc-500">Working in the background. You can close this page; the batch keeps going and you get a notification when it&apos;s done.</p>
              )}
              <details className="mt-3" open={detail.drafts.length === 0}>
                <summary className="cursor-pointer text-sm font-medium">Keywords ({detail.items.length})</summary>
                <ul className="mt-2 divide-y divide-zinc-100 text-sm">
                  {detail.items.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5">
                      <span className="min-w-0 flex-1 truncate">{i.keyword}</span>
                      <span className={`text-xs font-medium ${ITEM_STYLE[i.status]}`}>{ITEM_LABEL[i.status]}{i.status === "done" ? ` · ${i.pins_made} pins` : ""}</span>
                      {i.attempts > 0 && i.status !== "done" && <span className="text-xs text-zinc-500">try {i.attempts}/{i.max_attempts}</span>}
                      {i.status === "pending" && i.attempts > 0 && <span className="text-xs text-zinc-500">next try {new Date(i.next_attempt_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
                      {i.last_error && i.status !== "done" && <span className={`basis-full text-xs ${i.last_error.startsWith("Waiting for tomorrow") ? "text-amber-600" : "text-red-700"}`}>{i.last_error}</span>}
                    </li>
                  ))}
                </ul>
              </details>

              {detail.drafts.length > 0 && (
                <>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">Pins ({detail.drafts.length})</h3>
                    <ImageProgress drafts={detail.drafts} />
                    <button className={`${btn} bg-zinc-900 text-white`} disabled={Boolean(busy) || readyDrafts.length === 0} onClick={() => submitForReview(readyDrafts.map((d) => d.id))}>
                      {busy === "submit" ? "Sending…" : `Send ${readyDrafts.length} ready pins for review`}
                    </button>
                    <button className={`${btn} border border-zinc-300`} disabled={Boolean(busy) || approvable(drafts.map((d) => d.id)).length === 0} onClick={() => approve(drafts.map((d) => d.id))}>
                      {busy === "approve" ? "Approving…" : `Approve ${approvable(drafts.map((d) => d.id)).length} valid pins`}
                    </button>
                    <button className={`${btn} border border-zinc-300`} disabled={Boolean(busy) || approvedIds.length === 0} onClick={openScheduler}>
                      Schedule {approvedIds.length} approved…
                    </button>
                    <button className={`${btn} border border-zinc-300`} onClick={() => setPicked(picked.size === drafts.length ? new Set() : new Set(drafts.map((d) => d.id)))}>
                      {picked.size === drafts.length ? "Clear selection" : "Select all"}
                    </button>
                    <Link href={`/w/${kind}/publish`} className={`${btn} border border-zinc-300`}>Approve & schedule →</Link>
                    <Link href={`/w/${kind}/drafts`} className={`${btn} border border-zinc-300`}>Edit in library →</Link>
                  </div>
                  <div className="mt-3 rounded-md border border-zinc-200 p-3">
                    <p className="mb-2 text-sm font-medium">Export this batch with SEO data <span className="font-normal text-zinc-500">· CSV has one row per pin; the PDF report includes the images.</span></p>
                    <PinExport kind={kind} tone="light" allIds={drafts.map((d) => d.id)} selectedIds={pickedIds} allLabel="batch" scope={detail.batch.name} />
                    {detail.items.some((i) => i.status === "pending" || i.status === "running") && (
                      <p className="mt-2 text-xs text-amber-800">
                        {detail.items.filter((i) => i.status === "pending" || i.status === "running").length} keywords are still generating, so their pins are not in the export yet. Export again when the batch is done.
                      </p>
                    )}
                  </div>
                  {pickedIds.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-zinc-50 p-2 text-sm">
                      <span className="font-medium">{pickedIds.length} selected:</span>
                      <button className={`${btn} border border-zinc-300 bg-white`} disabled={Boolean(busy)} onClick={() => submitForReview(pickedIds.filter((id) => readyDrafts.some((d) => d.id === id)))}>Send for review</button>
                      <button className={`${btn} border border-zinc-300 bg-white`} disabled={Boolean(busy)} onClick={() => approve(pickedIds)}>{busy === "approve" ? "Approving…" : "Approve"}</button>
                      <button className={`${btn} border border-zinc-300 bg-white`} disabled={Boolean(busy)} onClick={() => remakeImages(pickedIds)}>{busy === "images" ? "Making images…" : "Remake images"}</button>
                      <button className={`${btn} border border-zinc-300 bg-white`} disabled={Boolean(busy) || !pickedIds.some((id) => approvedIds.includes(id))} onClick={openScheduler}>Schedule…</button>
                      <button className={`${btn} border border-red-200 bg-white text-red-700`} disabled={Boolean(busy)} onClick={() => deletePins(pickedIds)}>{busy === "delete" ? "Deleting…" : "Delete"}</button>
                    </div>
                  )}
                  {scheduling && (
                    <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md border border-zinc-200 p-3 text-sm">
                      <label className="flex min-w-48 flex-col gap-1 font-medium text-zinc-700">
                        Board
                        <select className="rounded-md border border-zinc-300 px-2 py-2" value={boardId} onChange={(e) => setBoardId(e.target.value)} disabled={!boards?.length}>
                          {boards === null && <option>Loading boards…</option>}
                          {boards?.length === 0 && <option value="">No boards: connect the account first</option>}
                          {boards?.map((b) => (
                            <option key={b.board_id} value={b.board_id}>{b.name}</option>
                          ))}
                        </select>
                      </label>
                      {(() => {
                        const ids = pickedIds.length ? pickedIds.filter((id) => approvedIds.includes(id)) : approvedIds;
                        return (
                          <button className={`${btn} bg-zinc-900 text-white`} disabled={Boolean(busy) || !boardId || ids.length === 0} onClick={() => scheduleApproved(ids)}>
                            {busy === "schedule" ? "Scheduling…" : `Schedule ${ids.length} at my posting times`}
                          </button>
                        );
                      })()}
                      <button className={`${btn} border border-zinc-300`} onClick={() => setScheduling(false)}>Cancel</button>
                      <p className="basis-full text-xs text-zinc-500">One pin per posting time from Settings → Publishing defaults, starting with the next free time. Only approved pins are scheduled.</p>
                    </div>
                  )}
                  <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {detail.drafts.map((d) => {
                      const problems = pinProblems(d);
                      return (
                        <li key={d.id} className="overflow-hidden rounded-lg border border-zinc-200">
                          <label className="relative block">
                            <input type="checkbox" className="absolute left-2 top-2 h-5 w-5" checked={picked.has(d.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(d.id); else n.delete(d.id); return n; })} aria-label={`Select ${d.title}`} />
                            {d.image_url ? (
                              // eslint-disable-next-line @next/next/no-img-element -- signed storage URL
                              <img src={d.image_url} alt={d.alt_text || d.title} className="aspect-[2/3] w-full bg-zinc-100 object-cover" loading="lazy" />
                            ) : (
                              <span className="flex aspect-[2/3] w-full items-center justify-center bg-zinc-100 text-xs text-zinc-500">{d.image_status === "failed" ? "Image failed" : "Image coming…"}</span>
                            )}
                          </label>
                          <div className="space-y-0.5 p-2 text-xs">
                            <p className="line-clamp-2 font-medium text-zinc-900">{d.title || "Untitled"}</p>
                            <QualityBadge iq={d.image_quality} />
                            <p className="truncate text-zinc-500">{d.idea}</p>
                            <p className="text-zinc-600">{STATUS_LABELS[d.status] ?? d.status}{d.board_name ? ` · ${d.board_name}` : ""}{d.scheduled_for ? ` · ${new Date(d.scheduled_for).toLocaleString()}` : ""}</p>
                            {problems.length > 0 && <p className="text-red-700">{problems.join(" · ")}</p>}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

/** Image progress for a batch: made, checked, needing review and failed. */
function ImageProgress({ drafts }: { drafts: DraftRow[] }) {
  const made = drafts.filter((d) => d.image_status === "ready").length;
  const processing = drafts.filter((d) => d.image_status === "pending" || d.image_status === "not_generated").length;
  const failed = drafts.filter((d) => d.image_status === "failed").length;
  const checked = drafts.filter((d) => d.image_quality?.score != null);
  const review = checked.filter((d) => d.image_quality!.status === "needs_review" && !d.image_quality!.reviewed_at).length;
  const avg = checked.length ? Math.round(checked.reduce((n, d) => n + (d.image_quality!.score ?? 0), 0) / checked.length) : null;
  return (
    <p className="basis-full text-xs text-zinc-600">
      Images: {made}/{drafts.length} made{processing ? ` · ${processing} processing` : ""} · {checked.length - review} passed the quality check
      {review ? ` · ${review} need review` : ""}{failed ? ` · ${failed} failed` : ""}{avg !== null ? ` · average Visual Quality ${avg}/100` : ""}
    </p>
  );
}

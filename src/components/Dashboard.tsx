"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "./NavLink";
import { useRouter } from "next/navigation";
import { demoDisplayName, getDemoUser } from "@/lib/auth/demo";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { PinDraft, WorkspaceKind } from "@/lib/types";

interface Pin { draft: PinDraft; kind: WorkspaceKind }
interface WsInfo { kind: WorkspaceKind; name: string; brand: boolean; connected: boolean | null }
interface Usage { ledger: string; budget_usd: number; spent_usd: number; recent: unknown[] }
interface Status { storage: "supabase" | "demo"; text: { source: string; provider: string }; image: { source: string; provider: string }; pinterest: { configured: boolean } }
type Filter = "all" | WorkspaceKind;

const DAYS = 14;

function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function lastDays(n: number, today: Date) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (n - 1 - i));
    return d;
  });
}
/** Counts per day for the last `n` days, keyed by the given date field. */
function series(pins: Pin[], field: (d: PinDraft) => string | null | undefined, days: Date[]) {
  const idx = new Map(days.map((d, i) => [dayKey(d), i]));
  const out = new Array(days.length).fill(0) as number[];
  for (const p of pins) {
    const v = field(p.draft);
    if (!v) continue;
    const i = idx.get(dayKey(new Date(v)));
    if (i !== undefined) out[i] += 1;
  }
  return out;
}
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);



/** Home after sign-in. Every number comes from this app's own pins; nothing here is mock data. */
export function Dashboard() {
  const router = useRouter();
  const [name, setName] = useState<string | null>(null);
  const [hello, setHello] = useState("Welcome back");
  const [today, setToday] = useState<Date | null>(null);
  const [pins, setPins] = useState<Pin[] | null>(null);
  const [urls, setUrls] = useState<Record<string, string | null>>({});
  const [spaces, setSpaces] = useState<WsInfo[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [idea, setIdea] = useState("");
  const [target, setTarget] = useState<WorkspaceKind>("");
  const cmd = useRef<HTMLInputElement>(null);

  // ⌘K / Ctrl+K jumps to the create bar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        cmd.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Demo mode never needs the Supabase client, so it isn't downloaded there.
      const store = isSupabaseConfigured ? (await import("@/lib/store")).getStore() : (await import("@/lib/store/demo")).getDemoStore();
      const now = new Date();
      const h = now.getHours();
      setToday(now);
      setHello(h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening");
      if (store.mode === "demo") setName(demoDisplayName(getDemoUser()).split(" ")[0]);
      else
        // In the background: the pins must not wait for the greeting (it used to hold every number for seconds).
        fetch("/api/auth/profile")
          .then((r) => (r.ok ? r.json() : {}))
          .then((p: { full_name?: unknown }) => !cancelled && setName(typeof p.full_name === "string" ? p.full_name.trim().split(" ")[0] : ""))
          .catch(() => {});
      fetch("/api/usage").then((r) => (r.ok ? r.json() : null)).then((u) => !cancelled && setUsage(u)).catch(() => {});
      fetch("/api/status").then((r) => (r.ok ? r.json() : null)).then((s) => !cancelled && setStatus(s)).catch(() => {});
      try {
        const all: Pin[] = [];
        const ws: WsInfo[] = [];
        const list = await store.listWorkspaces();
        if (!cancelled && list[0]) setTarget((t) => (list.some((w) => w.kind === t) ? t : list[0].kind));
        // Any number of accounts: load them in parallel, keeping the user's order.
        const loaded = await Promise.all(
          list.map(async (w) => {
            const kind = w.kind;
            const [drafts, brand] = await Promise.all([store.listDrafts(w.id), store.getBrand(w.id)]);
            return { drafts, info: { kind, name: w.name, brand: Boolean(brand.brand_name?.trim() || brand.website_url?.trim()), connected: null as boolean | null } };
          }),
        );
        // Pinterest connection status comes from the server and can be slow: it fills in afterwards.
        if (store.mode === "supabase")
          for (const w of list)
            fetch(`/api/pinterest/status?workspace=${w.kind}`)
              .then((r) => r.json())
              .then((st) => !cancelled && setSpaces((all) => all.map((x) => (x.kind === w.kind ? { ...x, connected: st.connection?.status === "active" } : x))))
              .catch(() => {});
        for (const { drafts, info } of loaded) {
          for (const d of drafts) if (!d.archived_at) all.push({ draft: d, kind: info.kind });
          ws.push(info);
        }
        all.sort((a, b) => b.draft.created_at.localeCompare(a.draft.created_at));
        if (cancelled) return;
        setPins(all);
        setSpaces(ws);
        const firstTen = all.slice(0, 12);
        const pairs = await Promise.all(firstTen.map(async (p) => [p.draft.id, await store.imageUrl(p.draft).catch(() => null)] as const));
        if (!cancelled) setUrls(Object.fromEntries(pairs));
      } catch (e) {
        if (!cancelled) setErr((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const view = useMemo(() => (pins ?? []).filter((p) => filter === "all" || p.kind === filter), [pins, filter]);
  const days = useMemo(() => (today ? lastDays(DAYS, today) : []), [today]);
  const made = useMemo(() => series(view, (d) => d.created_at, days), [view, days]);
  const ws = filter === "all" ? target : filter;
  const accounts = spaces.map((w) => ({ kind: w.kind, name: w.name }));
  /** No accounts yet: every account link goes to "add your first account". */
  const ADD = "/overview?add=1";
  const at = (sub = "") => (ws ? `/w/${ws}${sub ? `/${sub}` : ""}` : `/start/${sub || "studio"}`);
  const noAccounts = pins !== null && spaces.length === 0;
  const nameOf = (k: WorkspaceKind) => accounts.find((a) => a.kind === k)?.name ?? k;
  /** More accounts than fit as buttons: show a dropdown instead. */
  const many = accounts.length > 3;

  function create(e: React.FormEvent) {
    e.preventDefault();
    const q = idea.trim();
    if (!target) return router.push(ADD);
    router.push(q ? `/w/${target}?idea=${encodeURIComponent(q)}` : `/w/${target}`);
  }

  const budget = usage?.budget_usd ?? 0;
  const spent = usage?.spent_usd ?? 0;
  const pct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
  const dateLabel = today?.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) ?? "";

  const count = (st: string) => view.filter((p) => p.draft.status === st).length;
  const week = sum(made.slice(-7));
  const n = (v: number) => (pins ? v.toLocaleString() : "…");
  const glass = "au-glass rounded-2xl";
  const stats = [
    { label: "Live", v: count("published"), href: "analytics", dot: "bg-emerald-400", glow: "rgba(52,211,153,0.35)" },
    { label: "Scheduled", v: count("scheduled"), href: "calendar", dot: "bg-violet-400", glow: "rgba(167,139,250,0.4)" },
    { label: "In review", v: count("in_review"), href: "publish", dot: "bg-amber-300", glow: "rgba(252,211,77,0.35)" },
    { label: "Pins made", v: view.length, href: "drafts", dot: "bg-rose-400", glow: "rgba(251,113,133,0.4)" },
    { label: "Failed", v: view.filter((p) => p.draft.status === "approved" && /^Publishing (failed|was interrupted)/.test(p.draft.review_note ?? "")).length, href: "queue?tab=failed", dot: "bg-red-500", glow: "rgba(239,68,68,0.35)" },
    { label: "Pinterest connected", v: spaces.filter((w) => (filter === "all" || w.kind === filter) && w.connected).length, href: "pinterest", dot: "bg-sky-400", glow: "rgba(56,189,248,0.35)" },
  ];
  const upcoming = view.filter((p) => p.draft.status === "scheduled" && p.draft.scheduled_for).sort((a, b) => a.draft.scheduled_for!.localeCompare(b.draft.scheduled_for!)).slice(0, 5);
  const recentlyPublished = view.filter((p) => p.draft.published_at).sort((a, b) => b.draft.published_at!.localeCompare(a.draft.published_at!)).slice(0, 5);
  const FRAME = ["from-orange-300 to-rose-600", "from-fuchsia-400 to-violet-700", "from-amber-200 to-orange-600", "from-rose-300 to-red-700", "from-violet-300 to-indigo-700"];

  return (
    <div className="flex flex-col gap-5">
      {/* Headline + create */}
      <section className="pt-2 sm:pt-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="au-glass inline-block min-w-[11rem] rounded-full px-3 py-1 text-center font-medium text-white/75">{dateLabel || "\u00a0"}</span>
          {!isSupabaseConfigured && <span className="rounded-full border border-amber-300/30 bg-amber-300/10 px-3 py-1 font-semibold text-amber-200">Demo mode · this browser</span>}
          {accounts.length < 2 ? null : many ? (
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show account" className="au-glass ml-auto max-w-[12rem] truncate rounded-full !border-0 px-3 py-1.5 text-[13px] font-semibold text-white outline-none">
              <option value="all" className="bg-[#1a1426]">All accounts</option>
              {accounts.map((a) => (
                <option key={a.kind} value={a.kind} className="bg-[#1a1426]">{a.name}</option>
              ))}
            </select>
          ) : (
          <div className="au-glass ml-auto flex gap-0.5 rounded-full p-0.5" role="radiogroup" aria-label="Show account">
            {(["all", ...accounts.map((a) => a.kind)] as Filter[]).map((f) => (
              <button
                key={f}
                role="radio"
                aria-checked={filter === f}
                onClick={() => setFilter(f)}
                className={`rounded-full px-3 py-1 text-[13px] font-semibold transition-colors ${filter === f ? "bg-[#fff] text-[#0b0912]" : "text-white/60 hover:text-white"}`}
              >
                {f === "all" ? "All" : nameOf(f)}
              </button>
            ))}
          </div>
          )}
        </div>
        <p className="mt-6 h-6 text-base font-semibold text-white/80">
          {hello}
          {name ? (
            <>, <span className="au-grad">{name}</span></>
          ) : name === null ? null : (
            <Link href="/account#name" className="ml-2 text-sm font-medium text-white/45 underline-offset-4 hover:text-white hover:underline">Add your name</Link>
          )}
        </p>
        <h1 className="mt-1 text-[2.5rem] font-bold leading-[1.02] tracking-tight sm:text-6xl">
          Ready to make
          <br />
          some <span className="au-grad">pins</span>?
        </h1>
        <p className="mt-3 max-w-lg text-[15px] text-white/60">One idea in, finished pins out: title, description, tags and a designed image.</p>
        <form onSubmit={create} className={`${glass} mt-6 flex flex-col gap-2 p-2 shadow-[0_20px_60px_-20px_rgba(230,0,35,0.5)] sm:flex-row sm:items-center`}>
          {accounts.length === 0 ? null : many ? (
            <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Account for new pins" className="max-w-full shrink-0 truncate rounded-xl !border-0 bg-gradient-to-r from-[#e60023] to-[#ff7a45] px-3.5 py-2 text-[13px] font-semibold text-white outline-none sm:max-w-[12rem]">
              {accounts.map((a) => (
                <option key={a.kind} value={a.kind} className="bg-[#1a1426]">{a.name}</option>
              ))}
            </select>
          ) : (
          <div className="flex shrink-0 gap-1 rounded-xl bg-black/25 p-1" role="radiogroup" aria-label="Account for new pins">
            {accounts.map(({ kind: k }) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={target === k}
                onClick={() => setTarget(k)}
                className={`flex-1 rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition-all ${target === k ? "bg-gradient-to-r from-[#e60023] to-[#ff7a45] text-white shadow-[0_6px_18px_-6px_rgba(255,90,60,0.8)]" : "text-white/60 hover:text-white"}`}
              >
                {nameOf(k)}
              </button>
            ))}
          </div>
          )}
          <input
            ref={cmd}
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            placeholder={noAccounts ? "Add an account first, then type a pin idea…" : "Type a pin idea, e.g. summer linen outfits…"}
            aria-label="Pin idea"
            className="min-w-0 flex-1 !border-0 !bg-transparent px-3 py-2.5 text-base text-white !shadow-none outline-none placeholder:text-white/40"
          />
          <button className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#fff] px-5 py-2.5 text-sm font-bold text-[#0b0912] transition hover:scale-[1.02]">✦ Create</button>
        </form>
      </section>

      {err && <p className="rounded-2xl border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">Could not load your pins: {err}</p>}

      {/* Glass stats */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Key numbers">
        {stats.map((st) => (
          <Link key={st.label} href={at(st.href)} className={`${glass} group relative overflow-hidden p-4 transition hover:bg-white/[0.1] sm:p-5`}>
            <div aria-hidden className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full blur-2xl transition-opacity group-hover:opacity-100" style={{ background: st.glow, opacity: 0.6 }} />
            <p className="relative flex items-center gap-2 text-[13px] font-medium text-white/65">
              <span className={`h-2 w-2 rounded-full ${st.dot}`} aria-hidden />
              {st.label}
            </p>
            <p className="relative mt-3 font-[family-name:var(--font-display)] text-5xl font-bold leading-none tracking-tight tabular-nums text-white">{n(st.v)}</p>
          </Link>
        ))}
      </section>

      {/* Upcoming + activity + quick links */}
      <section className="grid gap-3 lg:grid-cols-3" aria-label="Publishing">
        <div className={`${glass} p-4 sm:p-5`}>
          <h2 className="text-[15px] font-semibold">Upcoming</h2>
          {pins === null ? <div className="mt-3 h-16 animate-pulse rounded-lg bg-white/5" /> : upcoming.length === 0 ? <p className="mt-2 text-sm text-white/50">Nothing scheduled.</p> : (
            <ul className="mt-2 space-y-1.5 text-sm">
              {upcoming.map((p) => <li key={p.draft.id} className="flex gap-2"><span className="shrink-0 text-xs tabular-nums text-violet-300">{new Date(p.draft.scheduled_for!).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span><span className="truncate text-white/85">{p.draft.title}</span></li>)}
            </ul>
          )}
        </div>
        <div className={`${glass} p-4 sm:p-5`}>
          <h2 className="text-[15px] font-semibold">Recently published</h2>
          {pins === null ? <div className="mt-3 h-16 animate-pulse rounded-lg bg-white/5" /> : recentlyPublished.length === 0 ? <p className="mt-2 text-sm text-white/50">No pins published yet.</p> : (
            <ul className="mt-2 space-y-1.5 text-sm">
              {recentlyPublished.map((p) => <li key={p.draft.id} className="flex gap-2"><span className="shrink-0 text-xs tabular-nums text-emerald-300">{new Date(p.draft.published_at!).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span><span className="truncate text-white/85">{p.draft.title}</span></li>)}
            </ul>
          )}
        </div>
        <div className={`${glass} flex flex-col gap-2 p-4 sm:p-5`}>
          <h2 className="text-[15px] font-semibold">Quick actions</h2>
          <Link href={noAccounts ? ADD : at("bulk")} className="rounded-xl bg-white/[0.08] px-3 py-2 text-sm font-medium hover:bg-white/[0.14]">Bulk generate from keywords →</Link>
          <Link href={noAccounts ? ADD : at("calendar")} className="rounded-xl bg-white/[0.08] px-3 py-2 text-sm font-medium hover:bg-white/[0.14]">Publishing calendar →</Link>
          <Link href={noAccounts ? ADD : at("queue")} className="rounded-xl bg-white/[0.08] px-3 py-2 text-sm font-medium hover:bg-white/[0.14]">Queue & history →</Link>
        </div>
      </section>

      {/* Pins in glass frames */}
      <section className={`${glass} p-4 sm:p-5`}>
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">Recent pins</h2>
          <Link href={at("drafts")} className="text-xs font-medium text-white/60 hover:text-white">Open library →</Link>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => {
            const p = view[i];
            const url = p ? urls[p.draft.id] : null;
            return (
              <Link key={i} href={p ? `/w/${p.kind}/drafts` : at()} className={`group rounded-2xl border border-white/10 bg-white/[0.05] p-1.5 transition hover:-translate-y-1 hover:bg-white/[0.1] ${i >= 3 ? "hidden sm:block" : ""}`}>
                <div className={`aspect-[2/3] overflow-hidden rounded-xl bg-gradient-to-br ${FRAME[i]} ${p ? "" : "opacity-40"}`}>
                  {url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={url} alt={p!.draft.alt_text || p!.draft.title} className="h-full w-full object-cover" />
                  )}
                </div>
                <p className="mt-1.5 truncate px-1 text-xs font-medium text-white/80">{p ? p.draft.title || p.draft.idea : "Your next pin"}</p>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Chart + side */}
      <div className="grid gap-3 lg:grid-cols-3">
        <section className={`${glass} p-5 lg:col-span-2`}>
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-[15px] font-semibold">Pins made, last 14 days</h2>
              <p className="text-xs text-white/50">{pins ? `${week} in the last 7 days` : "Loading…"}</p>
            </div>
            <p className="font-[family-name:var(--font-display)] text-3xl font-bold tabular-nums">{n(sum(made))}</p>
          </div>
          <Bars values={made} days={days} />
        </section>
        <section className={`${glass} flex flex-col gap-4 p-5`}>
          <div>
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">AI budget</h2>
              <Link href={at("usage")} className="text-xs text-white/50 hover:text-white">Details</Link>
            </div>
            <p className="mt-2 font-[family-name:var(--font-display)] text-3xl font-bold tabular-nums">
              {usage ? <>${spent.toFixed(2)} <span className="text-sm font-medium text-white/70">/ ${budget.toFixed(2)}</span></> : <span className="text-white/40">…</span>}
            </p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Budget used">
              <div className="h-full rounded-full bg-gradient-to-r from-[#e60023] to-[#ff9a5a]" style={{ width: `${Math.max(pct, 2)}%` }} />
            </div>
          </div>
          <div className="border-t border-white/10 pt-4">
            <h2 className="text-[15px] font-semibold">Connections</h2>
            <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px]">
              <Row label="Storage" ok={status?.storage === "supabase"} on="Cloud" off="Browser" loading={!status} />
              <Row label="Writing" ok={status?.text.source === "ai"} on="Live" off="Demo" loading={!status} title={status?.text.provider} />
              <Row label="Images" ok={status?.image.source === "ai"} on="Live" off={status?.image.source === "error" ? "Setup" : "Demo"} loading={!status} title={status?.image.provider} />
              <Row label="Pinterest" ok={status?.pinterest.configured === true} on="Ready" off="Not set" loading={!status} />
            </ul>
            {status && !status.pinterest.configured && (
              <Link href={noAccounts ? ADD : at("pinterest")} className="mt-2 block rounded-xl bg-amber-300/10 px-3 py-2 text-xs text-amber-100 ring-1 ring-amber-300/30 hover:bg-amber-300/15">
                Pinterest keys are not on the server yet, so connecting, publishing, Analytics and Autopilot are off. See the steps →
              </Link>
            )}
          </div>
        </section>
      </div>

      {/* Workspaces */}
      <div className="grid gap-3 sm:grid-cols-2">
        {spaces.map((w, i) => {
          const mine = (pins ?? []).filter((p) => p.kind === w.kind);
          const next = !w.brand ? { href: `/w/${w.kind}/settings`, label: "Set up brand" } : w.connected !== true ? { href: `/w/${w.kind}/pinterest`, label: "Connect Pinterest" } : { href: `/w/${w.kind}`, label: "Make pins" };
          return (
            <section key={w.kind} className={`${glass} relative overflow-hidden p-5`}>
              <div aria-hidden className={`pointer-events-none absolute -left-10 -top-16 h-40 w-40 rounded-full blur-3xl ${i % 2 === 0 ? "bg-rose-500/30" : "bg-violet-500/30"}`} />
              <div className="relative flex items-center gap-3">
                <span className={`grid h-10 w-10 place-items-center rounded-xl text-sm font-bold text-white ${i % 2 === 0 ? "bg-gradient-to-br from-[#e60023] to-[#ff7a45]" : "bg-gradient-to-br from-violet-500 to-indigo-600"}`}>{w.name.charAt(0).toUpperCase()}</span>
                <div>
                  <h2 className="text-base font-semibold leading-tight">{w.name}</h2>
                  <p className="text-xs text-white/50">{mine.length} pins · {mine.filter((p) => p.draft.status === "in_review").length} review · {mine.filter((p) => p.draft.status === "published").length} live</p>
                </div>
                <Link href={`/w/${w.kind}`} className="ml-auto rounded-xl bg-[#fff] px-3.5 py-1.5 text-sm font-bold text-[#0b0912]">Open</Link>
              </div>
              <Link href={next.href} className="relative mt-4 flex items-center justify-between rounded-xl bg-white/[0.06] px-3.5 py-2.5 text-[13px] text-white/80 ring-1 ring-white/10 hover:bg-white/[0.1]">
                Next: {next.label} <span aria-hidden>→</span>
              </Link>
            </section>
          );
        })}
        {noAccounts && (
          <Link href={ADD} className={`${glass} relative flex flex-col items-center justify-center gap-2 overflow-hidden p-8 text-center sm:col-span-2`}>
            <div aria-hidden className="pointer-events-none absolute -top-16 left-1/2 h-40 w-40 -translate-x-1/2 rounded-full bg-[#ff7a45]/25 blur-3xl" />
            <span className="relative grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-[#e60023] to-[#ff7a45] text-2xl font-bold text-white" aria-hidden>+</span>
            <span className="relative text-lg font-semibold text-white">Add your first account</span>
            <span className="relative max-w-sm text-sm text-white/60">Give it a name, connect Pinterest, and start making pins. Add as many accounts as you run.</span>
          </Link>
        )}
        {spaces.length > 0 && (
          <Link href="/overview?add=1" className={`${glass} flex min-h-[8.5rem] flex-col items-center justify-center gap-1.5 border border-dashed border-white/20 p-5 text-center text-white/70 transition hover:bg-white/[0.08] hover:text-white`}>
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-white/[0.08] text-xl font-bold" aria-hidden>+</span>
            <span className="text-sm font-semibold">Add another account</span>
            <span className="text-xs text-white/50">Name it here, then connect it to Pinterest on the next page</span>
          </Link>
        )}
      </div>
    </div>
  );
}

function Row({ label, ok, on, off, loading, title }: { label: string; ok: boolean | undefined; on: string; off: string; loading: boolean; title?: string }) {
  return (
    <li className="flex items-center gap-2" title={title}>
      <span className={`h-1.5 w-1.5 rounded-full ${loading ? "bg-white/20" : ok ? "bg-emerald-400" : "bg-amber-300"}`} aria-hidden />
      <span className="text-white/60">{label}</span>
      <span className={`ml-auto whitespace-nowrap text-xs font-semibold ${loading ? "text-white/40" : ok ? "text-emerald-300" : "text-amber-200"}`}>{loading ? "…" : ok ? on : off}</span>
    </li>
  );
}

/** 14 thin columns; today on the right. Values are in each bar's tooltip and the hidden table. */
function Bars({ values, days }: { values: number[]; days: Date[] }) {
  const max = Math.max(1, ...values);
  return (
    <div className="mt-4">
      <div className="flex h-36 items-end gap-[3px]" aria-hidden>
        {values.map((v, i) => (
          <div key={i} className="group relative flex h-full flex-1 items-end justify-center">
            <div className="w-full max-w-[18px] rounded-t-[4px] bg-gradient-to-t from-[#e60023] to-[#ff9a5a]" style={{ height: v === 0 ? 3 : `${Math.max(8, (v / max) * 100)}%`, opacity: v === 0 ? 0.2 : 1 }} />
            <span className="pointer-events-none absolute -top-7 hidden whitespace-nowrap rounded-md border border-white/15 bg-[#1a1426] px-1.5 py-0.5 text-[11px] font-semibold text-white group-hover:block">
              {v} · {days[i]?.toLocaleDateString(undefined, { day: "numeric", month: "short" })}
            </span>
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] font-medium text-white/65" aria-hidden>
        <span>{days[0]?.toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
        <span>Today</span>
      </div>
      <table className="sr-only">
        <caption>Pins made per day</caption>
        <tbody>
          {days.map((d, i) => (
            <tr key={i}>
              <th scope="row">{d.toDateString()}</th>
              <td>{values[i]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


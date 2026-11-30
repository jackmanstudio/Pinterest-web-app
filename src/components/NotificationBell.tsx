"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { notificationTone, type AppNotification } from "@/lib/notifications/types";

const TONE = { good: "bg-emerald-400", bad: "bg-red-400", info: "bg-sky-400" } as const;

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/** In-app notifications: publishes, failures, reconnects, finished batches. Checks every minute. */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  async function load() {
    try {
      const r = await fetch("/api/notifications");
      if (r.status === 401) return;
      const b = await r.json();
      if (!r.ok) throw new Error(b.error ?? "Could not load notifications");
      setItems(b.notifications);
      setUnread(b.unread);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load from the server
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  async function markAll() {
    await fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ all: true }) }).catch(() => {});
    setItems((l) => l?.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })) ?? l);
    setUnread(0);
  }
  async function markOne(n: AppNotification) {
    if (n.read_at) return;
    setUnread((u) => Math.max(0, u - 1));
    setItems((l) => l?.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)) ?? l);
    await fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [n.id] }) }).catch(() => {});
  }

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => {
          setOpen((o) => !o);
          if (!open) void load();
        }}
        className="relative rounded-xl p-2.5 text-white/80 hover:bg-white/10 hover:text-white"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10.3 21a1.94 1.94 0 0 0 3.4 0" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {unread > 0 && <span className="absolute right-1 top-1 min-w-[1.1rem] rounded-full bg-[#e60023] px-1 text-center text-[10px] font-bold leading-[1.1rem] text-white">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-14 z-50 max-h-[70vh] overflow-y-auto rounded-xl border border-white/10 bg-[#171222] p-2 text-white shadow-2xl sm:left-auto sm:right-4 sm:w-96 lg:left-4 lg:right-auto lg:top-16" role="dialog" aria-label="Notifications">
          <div className="flex items-center gap-2 px-2 py-1.5">
            <p className="text-sm font-semibold">Notifications</p>
            {unread > 0 && <button onClick={markAll} className="ml-auto text-xs text-white/60 underline-offset-2 hover:text-white hover:underline">Mark all read</button>}
          </div>
          {err && <p className="px-2 py-1 text-xs text-red-300" role="alert">{err}</p>}
          {items === null ? (
            <div className="space-y-2 p-2" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded bg-white/5" />)}</div>
          ) : items.length === 0 ? (
            <p className="px-2 py-4 text-center text-sm text-white/50">Nothing yet. You&apos;ll see published pins, failures and finished batches here.</p>
          ) : (
            <ul className="divide-y divide-white/5">
              {items.map((n) => {
                const inner = (
                  <>
                    <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE[notificationTone(n.kind)]} ${n.read_at ? "opacity-30" : ""}`} />
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm ${n.read_at ? "text-white/60" : "font-medium"}`}>{n.title}</span>
                      {n.body && <span className="block text-xs text-white/50">{n.body}</span>}
                      <span className="block text-[11px] text-white/35">{ago(n.created_at)}</span>
                    </span>
                  </>
                );
                return (
                  <li key={n.id}>
                    {n.link ? (
                      <Link href={n.link} onClick={() => { void markOne(n); setOpen(false); }} className="flex gap-2 rounded-lg px-2 py-2 hover:bg-white/5">{inner}</Link>
                    ) : (
                      <button onClick={() => void markOne(n)} className="flex w-full gap-2 rounded-lg px-2 py-2 text-left hover:bg-white/5">{inner}</button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

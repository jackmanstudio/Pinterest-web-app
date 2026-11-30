"use client";
import { useState } from "react";
import { getStore } from "@/lib/store";
import type { PinDraft, WorkspaceKind } from "@/lib/types";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";
import { downloadFile } from "@/lib/client/download";
import { runPool } from "@/lib/client/pinImages";
import { buildSeoRows, exportFileName, isGenerating, seoRowsToCsv } from "@/lib/export/seo";

type Format = "csv" | "pdf";
type Which = "all" | "selected";

interface Props {
  kind: WorkspaceKind;
  /**
   * Pins that "All" means, in display order. Omit for every pin in the account
   * (archived pins excluded).
   */
  allIds?: string[];
  /** Ticked pins. Omit to hide the "selected" actions (e.g. a single pin's menu). */
  selectedIds?: string[];
  /** Pins with edits that aren't saved yet: the file has their last saved text. */
  unsavedIds?: string[];
  /** Word used on the "All" buttons, e.g. "batch" → "Download batch as CSV". */
  allLabel?: string;
  /** Part of the file name, e.g. the batch name. */
  scope?: string;
  tone?: "dark" | "light";
  /** "row": a row of buttons. "menu": stacked items inside an existing menu. */
  variant?: "row" | "menu";
}

const fileScope = (s?: string) => (s ? s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) : "");

async function json<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Download pins with their full SEO data as CSV (one row per pin) or as an A4 PDF report
 * with the pin images. Always re-reads the pins as saved right now, so the file never has
 * stale text or an old score; pins whose image is still being made are left out and named.
 */
export function PinExport({ kind, allIds, selectedIds, unsavedIds = [], allLabel = "all", scope, tone = "dark", variant = "row" }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(format: Format, which: Which) {
    const wanted = which === "selected" ? selectedIds ?? [] : allIds;
    if (which === "selected" && !wanted?.length) {
      setMsg({ ok: false, text: "No pins selected. Tick the box on the pins you want, then try again — or use “All”." });
      return;
    }
    if (wanted && !wanted.length) {
      setMsg({ ok: false, text: "There are no pins to export yet." });
      return;
    }
    setMsg(null);
    setBusy(format === "csv" ? "Preparing CSV…" : "Preparing PDF…");
    try {
      const store = getStore();
      const workspace = await store.getWorkspace(kind);
      // Fresh read: the latest saved text, score inputs and images — never what is on screen.
      const [drafts, categories, brand, plans, prefsBody, analytics] = await Promise.all([
        store.listDrafts(workspace.id),
        store.listCategories(workspace.id).catch(() => []),
        store.getBrand(workspace.id).catch(() => null),
        store.listBoardPlans(workspace.id).catch(() => []),
        store.mode === "supabase" ? json<{ preferences: typeof DEFAULT_PREFERENCES }>(`/api/preferences?workspace=${encodeURIComponent(kind)}`) : Promise.resolve(null),
        store.mode === "supabase" ? json<{ snapshots?: { trends?: { data?: { keyword?: string }[] } } }>(`/api/analytics?workspace=${encodeURIComponent(kind)}`) : Promise.resolve(null),
      ]);
      const byId = new Map(drafts.map((d) => [d.id, d]));
      const picked: PinDraft[] = wanted ? wanted.map((id) => byId.get(id)).filter((d): d is PinDraft => Boolean(d)) : drafts.filter((d) => !d.archived_at);
      const gone = wanted ? wanted.length - picked.length : 0;
      const generating = picked.filter(isGenerating);
      const ready = picked.filter((d) => !isGenerating(d));
      const notes: string[] = [];
      if (generating.length) notes.push(`${generating.length} ${generating.length === 1 ? "pin is" : "pins are"} still generating and ${generating.length === 1 ? "was" : "were"} left out: ${generating.slice(0, 3).map((d) => `“${d.title || d.idea}”`).join(", ")}${generating.length > 3 ? "…" : ""}. Export again when ${generating.length === 1 ? "it is" : "they are"} done.`);
      if (gone) notes.push(`${gone} ${gone === 1 ? "pin was" : "pins were"} deleted and left out.`);
      if (!ready.length) {
        setMsg({ ok: false, text: notes.join(" ") || "There are no pins to export yet." });
        return;
      }

      const prefs = prefsBody?.preferences ?? DEFAULT_PREFERENCES;
      const timezone = prefs.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const trendKeywords = (analytics?.snapshots?.trends?.data ?? []).map((t) => t.keyword ?? "").filter(Boolean).slice(0, 50);
      const now = new Date();
      // Image links in the CSV stay valid for 7 days.
      const imageUrls: Record<string, string | null> = {};
      await runPool(ready.filter((d) => d.image_status === "ready"), 8, async (d) => {
        imageUrls[d.id] = await store.imageUrl(d, 7 * 24 * 3600).catch(() => null);
      });
      const rows = buildSeoRows(ready, {
        categories,
        boardPlans: plans,
        quality: { bannedWords: brand?.banned_words, focusKeywords: brand?.focus_keywords, trendKeywords, today: now },
        publishTimes: prefs.publish_times,
        timezone,
        now,
        imageUrls,
      });
      const name = exportFileName(format, now, fileScope(scope));

      if (format === "csv") {
        downloadFile(name, seoRowsToCsv(rows));
      } else {
        const [{ buildSeoPdf }, { loadPinImage, renderTextImage }] = await Promise.all([import("@/lib/export/pdf"), import("@/lib/export/browser")]);
        const withImage = ready.filter((d) => imageUrls[d.id]);
        const images: Record<string, Awaited<ReturnType<typeof loadPinImage>>> = {};
        let done = 0;
        await runPool(withImage, 6, async (d) => {
          images[d.id] = await loadPinImage(imageUrls[d.id]!);
          done++;
          setBusy(`Adding images ${done}/${withImage.length}…`);
        });
        setBusy("Building PDF…");
        const missing = withImage.filter((d) => !images[d.id]).length;
        if (missing) notes.push(`${missing} ${missing === 1 ? "image" : "images"} could not be loaded and ${missing === 1 ? "shows" : "show"} as a placeholder.`);
        const bytes = await buildSeoPdf(rows, { account: workspace.name, now, images, renderText: renderTextImage, notes });
        downloadFile(name, new Blob([bytes as BlobPart], { type: "application/pdf" }));
      }

      const unsaved = ready.filter((d) => unsavedIds.includes(d.id)).length;
      const parts = [`Downloaded ${rows.length} ${rows.length === 1 ? "pin" : "pins"} as ${format.toUpperCase()} (${name}).`, ...notes];
      if (unsaved) parts.push(`${unsaved} ${unsaved === 1 ? "pin has" : "pins have"} unsaved edits, so the file has the last saved text. Save, then export again to include them.`);
      setMsg({ ok: !generating.length && !unsaved, text: parts.join(" ") });
    } catch (e) {
      setMsg({ ok: false, text: `Export failed: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  }

  const dark = tone === "dark";
  const btn = dark
    ? "rounded-lg bg-white/[0.06] px-3 py-1.5 text-[13px] font-medium text-white/85 ring-1 ring-white/10 hover:bg-white/[0.12] hover:text-white disabled:opacity-40"
    : "inline-flex min-h-10 items-center rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50";
  const item = dark
    ? "rounded-lg px-3 py-2 text-left text-[13px] font-medium text-white/85 hover:bg-white/[0.08] disabled:opacity-40"
    : "rounded-md px-3 py-2 text-left text-sm text-zinc-800 hover:bg-zinc-100 disabled:opacity-40";
  const sel = selectedIds?.length ?? 0;
  const actions: { f: Format; w: Which; label: string }[] = [
    { f: "csv", w: "all", label: `Download ${allLabel} as CSV` },
    { f: "pdf", w: "all", label: `Download ${allLabel} as PDF` },
    ...(selectedIds
      ? ([
          { f: "csv", w: "selected", label: `Download selected${sel ? ` (${sel})` : ""} as CSV` },
          { f: "pdf", w: "selected", label: `Download selected${sel ? ` (${sel})` : ""} as PDF` },
        ] as const)
      : []),
  ];

  const status = (
    <>
      {busy && <span className={`text-xs ${dark ? "text-white/70" : "text-zinc-600"}`} role="status">{busy}</span>}
      {msg && (
        <span className={`text-xs ${msg.ok ? (dark ? "text-emerald-300" : "text-emerald-700") : dark ? "text-amber-200" : "text-amber-800"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </span>
      )}
    </>
  );

  if (variant === "menu")
    return (
      <div className="flex flex-col">
        {actions.map((a) => (
          <button key={`${a.f}-${a.w}`} className={item} disabled={Boolean(busy)} onClick={() => run(a.f, a.w)}>{a.label}</button>
        ))}
        <div className="px-3 empty:hidden">{status}</div>
      </div>
    );

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((a) => (
          <button key={`${a.f}-${a.w}`} className={btn} disabled={Boolean(busy)} onClick={() => run(a.f, a.w)}>{a.label}</button>
        ))}
      </div>
      {status}
    </div>
  );
}

"use client";

import { useState } from "react";
import type { ImageQualityInfo, PinDraft, WorkspaceKind } from "@/lib/types";

type Tone = "light" | "dark";

const BAND: Record<string, { light: string; dark: string }> = {
  Excellent: { light: "bg-emerald-50 text-emerald-800 ring-emerald-200", dark: "bg-emerald-400/15 text-emerald-200 ring-emerald-300/30" },
  Good: { light: "bg-sky-50 text-sky-800 ring-sky-200", dark: "bg-sky-400/15 text-sky-200 ring-sky-300/30" },
  "Needs Improvement": { light: "bg-amber-50 text-amber-800 ring-amber-200", dark: "bg-amber-400/15 text-amber-200 ring-amber-300/30" },
  Poor: { light: "bg-rose-50 text-rose-800 ring-rose-200", dark: "bg-rose-400/15 text-rose-200 ring-rose-300/30" },
};

/** Small "Visual 86 · Good" pill. Not Pinterest's ranking: it only rates the picture. */
export function QualityBadge({ iq, tone = "light" }: { iq: ImageQualityInfo | null | undefined; tone?: Tone }) {
  if (!iq || iq.score == null) return null;
  const cls = BAND[iq.category ?? ""]?.[tone] ?? "";
  const review = iq.status === "needs_review" && !iq.reviewed_at;
  return (
    <span title="Visual Quality Score: how well-made the picture is (not Pinterest reach)" className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${cls}`}>
      Visual {iq.score} · {iq.category}
      {review && <span aria-label="needs review">⚠</span>}
    </span>
  );
}

interface Compare {
  before: { url: string | null; quality: ImageQualityInfo | null };
  after: { url: string | null; quality: ImageQualityInfo; brief: { style: string } | null };
  better: boolean;
}

async function call(body: Record<string, unknown>) {
  const res = await fetch("/api/images/improve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? `Request failed (${res.status})`);
  return out;
}

function Scores({ q, tone }: { q: ImageQualityInfo | null; tone: Tone }) {
  if (!q || q.score == null) return <p className={tone === "dark" ? "text-white/50" : "text-zinc-500"}>Not scored yet.</p>;
  const muted = tone === "dark" ? "text-white/55" : "text-zinc-500";
  return (
    <div className="flex flex-col gap-1 text-xs">
      <QualityBadge iq={q} tone={tone} />
      <ul className="flex flex-col gap-0.5">
        {(q.categories ?? []).map((c) => (
          <li key={c.id} className="flex justify-between gap-2" title={c.note}>
            <span className={muted}>{c.label}</span>
            <span className="tabular-nums">{c.points === null ? "—" : `${c.points}/${c.max}`}</span>
          </li>
        ))}
      </ul>
      {(q.problems ?? []).length > 0 && <p className={tone === "dark" ? "text-amber-200" : "text-amber-800"}>{q.problems!.join(" ")}</p>}
    </div>
  );
}

/**
 * The image's quality summary plus "Improve image quality": makes a better version with a new
 * creative direction, shows before and after side by side, and only replaces the pin's image
 * when the user accepts. "Mark reviewed" clears the publish gate after a person has looked.
 */
export function ImproveImage({ kind, draft, onChanged, tone = "light", demo = false }: { kind: WorkspaceKind; draft: PinDraft; onChanged: () => void | Promise<void>; tone?: Tone; demo?: boolean }) {
  const [busy, setBusy] = useState<"improve" | "accept" | "discard" | "review" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cmp, setCmp] = useState<Compare | null>(null);
  const iq = draft.image_quality ?? null;
  if (demo || draft.image_status !== "ready" || !draft.image_path || draft.image_source === "demo") return null;
  const locked = draft.status === "published" || draft.status === "scheduled";
  const needsReview = iq?.status === "needs_review" && !iq.reviewed_at;
  const link = tone === "dark" ? "text-white/80 underline decoration-white/30 hover:text-white" : "text-zinc-700 underline decoration-zinc-300 hover:text-zinc-950";
  const run = async (action: "improve" | "accept" | "discard" | "review") => {
    setBusy(action);
    setError(null);
    try {
      const out = await call({ workspace: kind, draftId: draft.id, action });
      if (action === "improve") setCmp(out as Compare);
      else {
        setCmp(null);
        await onChanged();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <QualityBadge iq={iq} tone={tone} />
        {!locked && (
          <button type="button" onClick={() => run("improve")} disabled={Boolean(busy)} className={`${link} disabled:opacity-50`}>
            {busy === "improve" ? "Improving… (up to a minute)" : "Improve image quality"}
          </button>
        )}
        {needsReview && !locked && (
          <button type="button" onClick={() => run("review")} disabled={Boolean(busy)} className={`${link} disabled:opacity-50`}>
            {busy === "review" ? "Saving…" : "Looks fine, mark reviewed"}
          </button>
        )}
      </div>
      {needsReview && iq?.problems?.[0] && <p className={tone === "dark" ? "text-amber-200" : "text-amber-800"}>Needs review: {iq.problems[0]}</p>}
      {error && <p className={tone === "dark" ? "text-rose-300" : "text-red-700"}>{error}</p>}
      {cmp && (
        <div className={`mt-1 rounded-xl p-2.5 ring-1 ${tone === "dark" ? "bg-white/[0.04] ring-white/10" : "bg-zinc-50 ring-zinc-200"}`}>
          <p className="mb-2 font-semibold">{cmp.better ? "The new version scores higher." : "The new version doesn't score higher; you can still pick it."}</p>
          <div className="grid grid-cols-2 gap-2">
            {(["before", "after"] as const).map((k) => (
              <figure key={k} className="flex min-w-0 flex-col gap-1.5">
                <figcaption className="font-semibold">{k === "before" ? "Current" : `New${cmp.after.brief ? ` · ${cmp.after.brief.style}` : ""}`}</figcaption>
                {cmp[k].url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- signed storage URL
                  <img src={cmp[k].url!} alt={k === "before" ? "Current pin image" : "Improved pin image"} className="aspect-[2/3] w-full rounded-lg bg-black/10 object-contain" />
                ) : (
                  <span className="aspect-[2/3] w-full rounded-lg bg-black/10" />
                )}
                <Scores q={cmp[k].quality} tone={tone} />
              </figure>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-3">
            <button type="button" onClick={() => run("accept")} disabled={Boolean(busy)} className="rounded-lg bg-gradient-to-r from-[#e60023] to-[#ff7a45] px-3 py-1.5 font-bold text-white disabled:opacity-50">
              {busy === "accept" ? "Saving…" : "Use new image"}
            </button>
            <button type="button" onClick={() => run("discard")} disabled={Boolean(busy)} className={`${link} disabled:opacity-50`}>
              {busy === "discard" ? "…" : "Keep current"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

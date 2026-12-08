"use client";
import { useEffect, useState } from "react";
import type { Store } from "@/lib/store";
import type { PinDraft } from "@/lib/types";
import { shownImageStatus } from "@/lib/drafts/imageState";
import { SourceBadge } from "./DraftEditor";
import { CopyButton, pinAsText } from "./CopyButton";
import { downloadImage } from "@/lib/client/download";
import type { DesignReport } from "@/lib/brand/check";
import { toHashtag } from "@/lib/drafts/hashtag";
import { overlaySvg, pinSize, readTemplate } from "@/lib/brand/template";

interface Props {
  store: Store;
  draft: PinDraft;
  error?: string;
  disabled: boolean;
  /** Design self-check for the image just made. */
  design?: DesignReport;
  onRetry: () => void;
  /** The brand's pin template, so the card can show the finished design while the photo is made. */
  template?: unknown;
  /** When this card started waiting for its image (ms), for the live seconds counter. */
  startedAt?: number;
}

/** Shows the pin's real headline and layout at once, over a soft moving gradient, until the photo lands. */
function PendingPin({ draft, template, startedAt }: { draft: PinDraft; template?: unknown; startedAt?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const tpl = readTemplate(template);
  const size = pinSize(tpl);
  const svg = overlaySvg({ width: 400, height: Math.round((400 * size.height) / size.width), title: draft.title, template: tpl, angle: draft.angle, tone: { top: 0.35, middle: 0.35, bottom: 0.35 } });
  const secs = startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : null;
  return (
    <div className="relative h-full w-full overflow-hidden">
      <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-stone-500 via-zinc-600 to-stone-800" />
      <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} />
      <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/55 px-3 py-1 text-xs font-medium text-white">
        Adding photo…{secs !== null ? ` ${secs}s` : ""}
      </span>
    </div>
  );
}

/** Read-only preview of a finished pin from the one-step flow. */
export function AutoPinCard({ store, draft, error, disabled, onRetry, design, template, startedAt }: Props) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (draft.image_status === "ready") store.imageUrl(draft).then((u) => !cancelled && setUrl(u)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [store, draft]);

  const shown = draft.image_status === "ready" ? url : null;
  const size = pinSize(readTemplate(template));
  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
      <div className="relative bg-zinc-100" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- signed/data URLs, not optimisable
          <img src={shown} alt={draft.alt_text} className="h-full w-full object-contain" />
        ) : error || shownImageStatus(draft) === "failed" ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center text-xs text-red-700">
            <span role="alert">{error ?? "Image failed"}</span>
            <button onClick={onRetry} disabled={disabled} className="rounded border border-red-300 px-2 py-1 font-medium disabled:opacity-50">
              Retry image
            </button>
          </div>
        ) : (
          <PendingPin draft={draft} template={template} startedAt={startedAt} />
        )}
      </div>
      <div className="flex flex-col gap-1.5 p-3">
        <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">{draft.angle}</p>
        <h3 className="text-sm font-semibold leading-snug">{draft.title}</h3>
        <p className="line-clamp-3 text-xs text-zinc-600">{draft.description}</p>
        <p className="line-clamp-2 text-xs text-zinc-500">{draft.tags.map(toHashtag).filter(Boolean).join(" ")}</p>
        <div className="flex flex-wrap gap-1">
          <SourceBadge source={draft.source} />
          {draft.image_source && draft.image_status === "ready" && <SourceBadge source={draft.image_source} what="image" />}
        </div>
        {design && draft.image_source !== "demo" && design.quality && <VisualQualityPanel design={design} onRetry={onRetry} disabled={disabled} />}
        {design && draft.image_source !== "demo" && !design.quality && (
          <details className="text-xs">
            <summary className="cursor-pointer text-zinc-600">
              Design check: <span className="font-semibold text-zinc-800">{design.score}/100</span> · {design.layout}
            </summary>
            <ul className="mt-1 flex flex-col gap-0.5">
              {design.checks.map((c) => (
                <li key={c.id}>
                  {c.status === "pass" ? "✓" : c.status === "manual" ? "👀" : c.status === "warn" ? "!" : "✗"} {c.question} <span className="text-zinc-500">{c.detail}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {design && draft.image_source === "demo" && <p className="text-xs text-zinc-500">Layout: {design.layout} (design check runs on real AI images)</p>}
        <div className="mt-1 flex flex-wrap gap-3 border-t border-zinc-100 pt-2">
          <CopyButton text={pinAsText(draft)} label="Copy text" />
          {shown && (
            <button type="button" onClick={() => downloadImage(shown, draft.title).catch(() => {})} className="text-xs text-zinc-500 underline decoration-zinc-300 hover:text-zinc-900">
              Download image
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

const CATEGORY_STYLE: Record<string, string> = {
  Excellent: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  Good: "bg-sky-50 text-sky-800 ring-sky-200",
  "Needs Improvement": "bg-amber-50 text-amber-800 ring-amber-200",
  Poor: "bg-rose-50 text-rose-800 ring-rose-200",
};

/** Visual Quality Score: measured categories, problems and fixes. Not Pinterest's ranking. */
function VisualQualityPanel({ design, onRetry, disabled }: { design: DesignReport; onRetry: () => void; disabled?: boolean }) {
  const q = design.quality!;
  return (
    <details className="text-xs">
      <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 text-zinc-600">
        <span>Visual quality</span>
        <span className={`rounded-full px-2 py-0.5 font-semibold ring-1 ${CATEGORY_STYLE[q.category] ?? ""}`}>
          {q.score}/100 · {q.category}
        </span>
        {q.status === "needs_review" && <span className="text-amber-700">Needs review</span>}
      </summary>
      <div className="mt-1.5 flex flex-col gap-1.5">
        {design.brief && (
          <p className="text-zinc-500">
            Style: <span className="text-zinc-700">{design.brief.style}</span>
            {design.brief.direction && <> · Direction: <span className="text-zinc-700">{design.brief.direction}</span></>}
            {` · ${design.layout} layout`}
          </p>
        )}
        <ul className="flex flex-col gap-0.5">
          {q.categories.map((c) => (
            <li key={c.id} className="flex justify-between gap-2">
              <span title={c.note}>{c.label}</span>
              <span className={c.points === null ? "text-zinc-400" : "tabular-nums text-zinc-700"}>{c.points === null ? "check by eye" : `${c.points}/${c.max}`}</span>
            </li>
          ))}
        </ul>
        {q.problems.length > 0 && (
          <ul className="list-disc pl-4 text-amber-800">
            {q.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {q.recommendations.length > 0 && <p className="text-zinc-600">Try: {q.recommendations.join(" ")}</p>}
        {design.attempts && design.attempts.length > 1 && (
          <p className="text-zinc-500">Remade automatically: {design.attempts.map((a) => a.score).join(" → ")} (best kept).</p>
        )}
        <p className="text-zinc-400">Scored from {q.measured} measured points. This rates the picture, not Pinterest reach.</p>
        {q.status === "needs_review" && (
          <button onClick={onRetry} disabled={disabled} className="self-start underline disabled:opacity-50">
            Make a new image
          </button>
        )}
      </div>
    </details>
  );
}

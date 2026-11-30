import type { DraftContent } from "@/lib/types";
import { seasonTiming } from "@/lib/seo/seasonality";
import { autoFixDraft, type FixChange, type FixContext, type FixResult } from "./autofix";
import { reviewDraft, type QualityCheck } from "./quality";

/**
 * "Fix all issues": one button for every Pin score note.
 *   1. Safe rule fixes (instant, free) — spacing, length, claims, hashtags, link…
 *   2. An AI rewrite of only the flagged fields for what rules can't fix (keyword use,
 *      title/description mismatch, thin copy, unrelated tags, generic wording, alt text…).
 *      Kept only when the score really goes up.
 *   3. Whatever is left (a missing link, seasonal timing) is explained with what to do,
 *      so the button never just looks broken.
 */

/** Notes the AI rewrite can fix. */
const AI_FIXABLE = new Set([
  "title-short", "title-shortish", "title-trim", "title-keyword", "title-vague", "title-front", "generic", "desc-short", "mismatch", "stuffing",
  "tags-few", "tags-unrelated", "tags-dupe", "focus", "double-word", "punct", "shouting", "ending", "capital", "cliche", "claims", "banned",
  "alt-missing", "alt-short", "alt-prefix", "alt-title", "hashtags",
]);

export interface StillOpen {
  check: QualityCheck;
  /** What the user can do about it (plain words). */
  todo: string;
  /** For timing notes: the best day to schedule this pin. */
  scheduleOn?: string | null;
}

export interface FixAllResult extends FixResult {
  /** True when the AI step ran and its version was kept. */
  usedAi: boolean;
  /** Why the AI step didn't run or wasn't kept (shown quietly). */
  aiNote: string | null;
  stillOpen: StillOpen[];
}

export interface AiFixer {
  (input: { content: DraftContent; issues: string[] }): Promise<Pick<DraftContent, "title" | "description" | "tags" | "alt_text">>;
}

/** Notes the AI step should handle, in words it can act on. */
export function aiIssues(checks: QualityCheck[], content: DraftContent, ctx: FixContext): string[] {
  const out = checks.filter((c) => AI_FIXABLE.has(c.id)).map((c) => `${c.area}: ${c.message}`);
  // A season the idea never mentioned (e.g. "Autumn" on a "shoes" pin) makes an evergreen pin look badly timed.
  const t = ctx.today ? seasonTiming(`${content.title} ${content.description} ${content.tags.join(" ")}`, ctx.today) : null;
  if (t?.event && (t.status === "off" || t.status === "late") && ctx.idea && seasonTiming(ctx.idea, ctx.today).status === "evergreen")
    out.push(`Timing: the pin mentions ${t.event.label}, but the idea ("${ctx.idea}") isn't seasonal. Make the copy evergreen: remove the ${t.event.label} reference.`);
  return out;
}

function bestDay(check: QualityCheck, content: DraftContent, today: Date): string | null {
  const t = seasonTiming(`${content.title} ${content.description} ${content.tags.join(" ")}`, today);
  if (!t.event || t.days === undefined) return null;
  const ideal = Math.round(t.event.lead * 0.75);
  const days = t.status === "late" ? t.days + 365 - ideal : t.days - ideal;
  if (days <= 0) return null;
  void check;
  return new Date(today.getTime() + days * 86400_000).toISOString().slice(0, 10);
}

/** Plain next step for a note the button could not fix. */
export function todoFor(c: QualityCheck, content: DraftContent, ctx: FixContext): StillOpen {
  if (c.id === "link-missing") return { check: c, todo: "Add your page link with Edit text (or set your website in Brand settings, then press Fix again)." };
  if (c.id === "link-http") return { check: c, todo: "Use the https:// version of your link." };
  if (c.id.startsWith("season")) {
    const on = ctx.today ? bestDay(c, content, ctx.today) : null;
    return { check: c, scheduleOn: on, todo: on ? `Text can't fix timing. Schedule this pin for around ${new Date(on).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}.` : "Text can't fix timing; schedule it closer to the season." };
  }
  if (c.id === "title-long" || c.id === "desc-long" || c.id === "tags-many") return { check: c, todo: "Shorten it with Edit text." };
  return { check: c, todo: "Edit this by hand; the automatic fix couldn't improve it without changing the meaning." };
}

function diff(a: DraftContent, b: DraftContent, why: string): FixChange[] {
  const out: FixChange[] = [];
  if (a.title !== b.title) out.push({ field: "Title", before: a.title, after: b.title, why });
  if (a.description !== b.description) out.push({ field: "Description", before: a.description, after: b.description, why });
  if (a.tags.join("|") !== b.tags.join("|")) out.push({ field: "Tags", before: a.tags.join(", "), after: b.tags.join(", "), why });
  if (a.alt_text !== b.alt_text) out.push({ field: "Alt text", before: a.alt_text, after: b.alt_text, why });
  return out;
}

const weight = (checks: QualityCheck[]) => checks.reduce((n, c) => n + (c.severity === "error" ? 100 : c.severity === "warning" ? 10 : c.severity === "info" ? 1 : 0), 0);

export async function fixAllIssues(d: DraftContent, link: string | null | undefined, ctx: FixContext, ai?: AiFixer | null): Promise<FixAllResult> {
  const original = reviewDraft(d, { ...ctx, link: link ?? null });
  const rules = autoFixDraft(d, link, ctx);
  let content = rules.content;
  let changes = [...rules.changes];
  let report = reviewDraft(content, { ...ctx, link: rules.link });
  let usedAi = false;
  let aiNote: string | null = null;

  const issues = aiIssues(report.checks.filter((c) => c.severity !== "ok"), content, ctx);
  if (issues.length && ai) {
    try {
      const out = await ai({ content, issues });
      // Re-run the safe rules on the AI text (spacing, claims, limits), then keep it only if it's really better.
      const candidate = autoFixDraft({ ...content, ...out }, rules.link, ctx).content;
      const next = reviewDraft(candidate, { ...ctx, link: rules.link });
      const before = report.checks.filter((c) => c.severity !== "ok");
      const after = next.checks.filter((c) => c.severity !== "ok");
      const newErrors = after.some((c) => c.severity === "error" && !before.some((b) => b.id === c.id));
      if (!newErrors && (next.score > report.score || (next.score === report.score && weight(after) < weight(before)))) {
        // Show one before → after per field, from the pin as it was.
        const merged = diff(d, candidate, "rewritten by AI to fix the notes");
        const ruleWhy = new Map(changes.map((c) => [c.field, c.why]));
        changes = [...merged.map((c) => (ruleWhy.has(c.field) ? { ...c, why: `${ruleWhy.get(c.field)}; then ${c.why}` } : c)), ...changes.filter((c) => c.field === "Link")];
        content = candidate;
        report = next;
        usedAi = true;
      } else aiNote = "The AI rewrite didn't score higher, so it wasn't used.";
    } catch (e) {
      aiNote = (e as Error).message || "The AI step failed; only the automatic rule fixes were applied.";
    }
  } else if (issues.length) aiNote = "AI fixes need a real text AI; only the automatic rule fixes were applied.";

  const left = report.checks.filter((c) => c.severity !== "ok");
  return {
    content,
    link: rules.link,
    changes,
    before: original.score,
    after: report.score,
    manual: left,
    usedAi,
    aiNote,
    stillOpen: left.map((c) => todoFor(c, content, ctx)),
  };
}

/** Whether the button can try something for this pin (rules or AI). */
export function canFixAll(d: DraftContent, link: string | null | undefined, ctx: FixContext, aiAvailable: boolean): boolean {
  const r = autoFixDraft(d, link, ctx);
  if (r.changes.length) return true;
  return aiAvailable && aiIssues(r.manual, r.content, ctx).length > 0;
}

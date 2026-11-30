import type { BoardPlan } from "@/lib/boards/automation";
import { reviewDraft, scoreLabel, type QualityContext } from "@/lib/drafts/quality";
import { buildKeywordPlan } from "@/lib/seo/keywords";
import { nextSlots } from "@/lib/preferences";
import { pinFileName } from "@/lib/client/download";
import { toCsv } from "@/lib/tools/csv";
import { STATUS_LABELS, type Category, type PinDraft } from "@/lib/types";

/** Everything the CSV and PDF exports show for one pin, read from the saved pin. */
export interface PinSeoRow {
  id: string;
  /** The idea/title the user typed. */
  original_title: string;
  seo_title: string;
  seo_description: string;
  primary_keyword: string;
  secondary_keywords: string[];
  tags: string[];
  alt_text: string;
  image_filename: string;
  /** A link to the image (signed, time-limited) — empty when there is no image or it only lives in this browser. */
  image_url: string;
  image_status: string;
  destination_url: string;
  board: string;
  category: string;
  /** YYYY-MM-DD in `timezone`. Empty when nothing can be suggested. */
  publish_date: string;
  /** HH:MM (24 h) in `timezone`. */
  publish_time: string;
  timezone: string;
  /** "Scheduled", "Published" or "Suggested" (next free posting time). */
  schedule_note: string;
  seo_score: number;
  score_label: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface SeoExportContext {
  categories: Category[];
  boardPlans?: BoardPlan[];
  quality?: Omit<QualityContext, "idea" | "link">;
  /** Posting times (HH:MM) and time zone used to suggest a time for unscheduled pins. */
  publishTimes?: string[];
  timezone?: string;
  now?: Date;
  /** Image link per pin id (from the store, fetched fresh at export time). */
  imageUrls?: Record<string, string | null | undefined>;
}

export const CSV_COLUMNS: { key: keyof PinSeoRow; label: string }[] = [
  { key: "id", label: "Pin ID" },
  { key: "original_title", label: "Original title" },
  { key: "seo_title", label: "SEO title" },
  { key: "seo_description", label: "SEO description" },
  { key: "primary_keyword", label: "Primary keyword" },
  { key: "secondary_keywords", label: "Secondary keywords" },
  { key: "tags", label: "Tags" },
  { key: "alt_text", label: "Alt text" },
  { key: "image_url", label: "Image URL" },
  { key: "image_filename", label: "Image filename" },
  { key: "image_status", label: "Image status" },
  { key: "destination_url", label: "Destination URL" },
  { key: "board", label: "Recommended board" },
  { key: "category", label: "Category" },
  { key: "publish_date", label: "Recommended publish date" },
  { key: "publish_time", label: "Recommended publish time" },
  { key: "timezone", label: "Time zone" },
  { key: "schedule_note", label: "Schedule" },
  { key: "seo_score", label: "SEO score" },
  { key: "score_label", label: "Score rating" },
  { key: "status", label: "Pin status" },
  { key: "created_at", label: "Created" },
  { key: "updated_at", label: "Last saved" },
];

const IMAGE_STATUS: Record<string, string> = { not_generated: "No image", pending: "Generating", ready: "Ready", failed: "Failed" };

/** Pins whose image is still being made are left out of a finished export. */
export const isGenerating = (d: Pick<PinDraft, "image_status">) => d.image_status === "pending";

function zoned(at: Date, tz: string): { date: string; time: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function safeZone(tz: string | undefined): string {
  if (tz) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {
      /* fall through */
    }
  }
  return "UTC";
}

const uniqCi = (list: string[]) => {
  const seen = new Set<string>();
  return list.map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && (seen.add(s.toLowerCase()), true));
};

/**
 * Builds one export row per pin from the pins as saved now. Pins keep the order given.
 * Unscheduled pins get the next free posting times (one per slot, in order), skipping
 * times already taken by this export's scheduled pins.
 */
export function buildSeoRows(drafts: PinDraft[], ctx: SeoExportContext): PinSeoRow[] {
  const now = ctx.now ?? new Date();
  const tz = safeZone(ctx.timezone);
  const catName = (id: string | null) => {
    const c = ctx.categories.find((x) => x.id === id);
    if (!c) return "";
    const p = c.parent_id ? ctx.categories.find((x) => x.id === c.parent_id) : null;
    return p ? `${p.name} › ${c.name}` : c.name;
  };
  const plans = new Map((ctx.boardPlans ?? []).map((p) => [p.draft_id, p]));
  const open = drafts.filter((d) => !d.scheduled_for && !d.published_at);
  const taken = new Set(drafts.map((d) => d.scheduled_for).filter(Boolean).map((s) => new Date(s!).getTime()));
  const slots = ctx.publishTimes?.length ? nextSlots(open.length + taken.size, ctx.publishTimes, tz, now).filter((s) => !taken.has(s.getTime())) : [];
  let slot = 0;

  return drafts.map((d) => {
    const plan = buildKeywordPlan({ idea: d.idea, category: catName(d.category_id), trendKeywords: ctx.quality?.trendKeywords, focusKeywords: ctx.quality?.focusKeywords, today: now });
    const primary = plan.primary || d.tags[0] || "";
    const fromTags = d.tags.filter((t) => t.trim().toLowerCase() !== primary.toLowerCase());
    // Tags are the pin's own researched keywords; fall back to the keyword plan when a pin has few.
    const secondary = uniqCi([...fromTags, ...(fromTags.length < 3 ? [...plan.longTail, ...plan.related] : [])])
      .filter((k) => k.toLowerCase() !== primary.toLowerCase())
      .slice(0, 5);

    const review = reviewDraft(
      { angle: d.angle, concept: d.concept, title: d.title, description: d.description, tags: d.tags, alt_text: d.alt_text, image_prompt: d.image_prompt },
      { ...ctx.quality, idea: d.idea, link: d.link, today: ctx.quality?.today ?? now },
    );

    let when: Date | null = null;
    let note = "";
    if (d.published_at) {
      when = new Date(d.published_at);
      note = "Published";
    } else if (d.scheduled_for) {
      when = new Date(d.scheduled_for);
      note = "Scheduled";
    } else if (slots[slot]) {
      when = slots[slot++];
      note = "Suggested (next free posting time)";
    }
    const at = when ? zoned(when, tz) : { date: "", time: "" };

    const url = ctx.imageUrls?.[d.id] ?? "";
    const ext = /\.png(\?|$)/i.test(url) || /^data:image\/png/.test(url) ? "png" : "jpg";
    const status = d.archived_at ? `${STATUS_LABELS[d.status] ?? d.status} (archived)` : STATUS_LABELS[d.status] ?? d.status;

    return {
      id: d.id,
      original_title: d.idea,
      seo_title: d.title,
      seo_description: d.description,
      primary_keyword: primary,
      secondary_keywords: secondary,
      tags: d.tags,
      alt_text: d.alt_text,
      image_filename: d.image_status === "ready" ? pinFileName(d.title || d.idea, ext) : "",
      // Inline/browser-only images can't be opened from a spreadsheet; the PDF embeds them instead.
      image_url: /^https?:\/\//i.test(url) ? url : "",
      image_status: IMAGE_STATUS[d.image_status] ?? d.image_status,
      destination_url: d.link ?? "",
      board: d.board_name || plans.get(d.id)?.board_name || catName(d.category_id),
      category: catName(d.category_id),
      publish_date: at.date,
      publish_time: at.time,
      timezone: when ? tz : "",
      schedule_note: note,
      seo_score: review.score,
      score_label: scoreLabel(review.score),
      status,
      created_at: d.created_at,
      updated_at: d.updated_at,
    };
  });
}

/** One row per pin, one column per field. Lists are joined with ", " inside their own cell. */
export function seoRowsToCsv(rows: PinSeoRow[]): string {
  return toCsv(
    CSV_COLUMNS.map((c) => c.label),
    rows.map((r) => CSV_COLUMNS.map((c) => r[c.key])),
  );
}

/** "pins-seo-export-2026-11-30.csv" */
export function exportFileName(kind: "csv" | "pdf", now = new Date(), scope = ""): string {
  const day = now.toISOString().slice(0, 10);
  const base = kind === "csv" ? "pins-seo-export" : "pins-seo-report";
  return `${base}${scope ? `-${scope}` : ""}-${day}.${kind}`;
}

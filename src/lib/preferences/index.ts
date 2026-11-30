import { z } from "zod";
import { NOTIFICATION_KINDS } from "@/lib/notifications/types";

export const TITLE_STYLES = {
  natural: { label: "Natural", hint: "clear, natural titles that read like a person wrote them" },
  how_to: { label: "How-to", hint: "titles that promise a how-to or a method" },
  list: { label: "List", hint: "list-style titles with a number where it fits" },
  question: { label: "Question", hint: "titles phrased as the question the reader is asking" },
  benefit: { label: "Benefit first", hint: "titles that lead with the reader's benefit" },
} as const;
export const DESCRIPTION_STYLES = {
  helpful: { label: "Helpful", hint: "useful descriptions that explain what the reader gets" },
  short: { label: "Short", hint: "short descriptions of one or two sentences" },
  story: { label: "Story", hint: "descriptions that open with a short relatable moment" },
  step_by_step: { label: "Step by step", hint: "descriptions that summarise the key steps" },
} as const;
export type TitleStyle = keyof typeof TITLE_STYLES;
export type DescriptionStyle = keyof typeof DESCRIPTION_STYLES;

/** Only 2:3 (1000×1500) is generated today: it is Pinterest's recommended pin shape. */
export const IMAGE_RATIOS = { "2:3": "2:3 portrait, 1000 × 1500 px (Pinterest's recommended size)" } as const;

export interface AccountPreferences {
  timezone: string | null;
  publish_times: string[];
  spacing_minutes: number;
  title_style: TitleStyle;
  description_style: DescriptionStyle;
  image_ratio: keyof typeof IMAGE_RATIOS;
  muted_notifications: string[];
}

export const DEFAULT_PREFERENCES: AccountPreferences = {
  timezone: null,
  publish_times: ["09:00", "13:00", "19:00"],
  spacing_minutes: 60,
  title_style: "natural",
  description_style: "helpful",
  image_ratio: "2:3",
  muted_notifications: [],
};

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM times");
export const PreferencesSchema = z.object({
  timezone: z.string().max(64).nullable(),
  publish_times: z.array(Time).max(12),
  spacing_minutes: z.number().int().min(5).max(10080),
  title_style: z.enum(Object.keys(TITLE_STYLES) as [TitleStyle, ...TitleStyle[]]),
  description_style: z.enum(Object.keys(DESCRIPTION_STYLES) as [DescriptionStyle, ...DescriptionStyle[]]),
  image_ratio: z.literal("2:3"),
  muted_notifications: z.array(z.enum(NOTIFICATION_KINDS)).max(NOTIFICATION_KINDS.length),
});

/** Writing-style line added to the brand voice the AI writes with. */
export function styleHint(p: Pick<AccountPreferences, "title_style" | "description_style">): string {
  return `Write ${TITLE_STYLES[p.title_style]?.hint ?? TITLE_STYLES.natural.hint}, and ${DESCRIPTION_STYLES[p.description_style]?.hint ?? DESCRIPTION_STYLES.helpful.hint}.`;
}

/** Offset (ms) of `tz` from UTC at instant `at`. */
function offsetMs(at: Date, tz: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The UTC instant of wall-clock y-m-d hh:mm in `tz` (handles DST). */
export function zonedTime(y: number, m: number, d: number, hh: number, mm: number, tz: string): Date {
  const guess = Date.UTC(y, m, d, hh, mm);
  const first = guess - offsetMs(new Date(guess), tz);
  return new Date(guess - offsetMs(new Date(first), tz));
}

/**
 * The next `count` posting slots from the account's default times, in its
 * time zone, starting at least `leadMin` minutes from now.
 */
export function nextSlots(count: number, times: string[], tz: string, now = new Date(), leadMin = 10): Date[] {
  const sorted = [...new Set(times)].sort();
  if (!sorted.length || count <= 0) return [];
  const out: Date[] = [];
  const earliest = now.getTime() + leadMin * 60_000;
  const today = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map((p) => [p.type, p.value]));
  for (let day = 0; out.length < count && day < 400; day++) {
    for (const t of sorted) {
      const [hh, mm] = t.split(":").map(Number);
      const at = zonedTime(+today.year, +today.month - 1, +today.day + day, hh, mm, tz);
      if (at.getTime() >= earliest) out.push(at);
      if (out.length >= count) break;
    }
  }
  return out;
}

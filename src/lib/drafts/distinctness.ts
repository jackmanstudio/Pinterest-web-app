import type { DraftContent } from "@/lib/types";

const STOP = new Set([
  "a", "an", "and", "the", "for", "to", "of", "in", "on", "with", "your", "you", "how", "is", "are", "this", "that", "it", "at", "by", "from", "or",
]);

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

export function jaccard(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 && tb.size === 0) return 1;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Two drafts are near-duplicates if their titles or descriptions overlap heavily. */
export const NEAR_DUPLICATE_THRESHOLD = 0.7;

export interface DuplicatePair {
  a: number;
  b: number;
  field: "title" | "description";
  score: number;
}

export function findNearDuplicates(drafts: DraftContent[]): DuplicatePair[] {
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < drafts.length; i++) {
    for (let j = i + 1; j < drafts.length; j++) {
      for (const field of ["title", "description"] as const) {
        const score = jaccard(drafts[i][field], drafts[j][field]);
        if (score >= NEAR_DUPLICATE_THRESHOLD) pairs.push({ a: i, b: j, field, score });
      }
    }
  }
  return pairs;
}

/** A short hook for each angle, used when two pins of a set come back with the same title. */
const ANGLE_HOOKS: Record<string, string[]> = {
  "How-to / tutorial": ["Step by Step", "How to Get the Look"],
  "List / roundup": ["Top Picks", "Ideas to Try"],
  "Inspiration / mood": ["Inspiration", "Looks to Love"],
  "Problem → solution": ["Easy Fixes", "Simple Solutions"],
  "Seasonal / timely": ["This Season", "Ideas for Right Now"],
  "Gift guide: for her": ["Gifts She'll Love", "Thoughtful Picks for Her"],
  "Gift guide: for him": ["Gifts He'll Love", "Practical Picks for Him"],
  "Gift guide: under a budget": ["Affordable Picks", "Budget-Friendly Ideas"],
  "Gift guide: last-minute": ["Last-Minute Picks", "Quick Gift Ideas"],
  "Gift guide: by occasion": ["Gifts for Every Occasion", "Picks by Occasion"],
  "Gift guide: by interest": ["Gifts by Interest", "Picks for Every Personality"],
  "Gift guide: by hobby": ["Gifts by Hobby", "Picks for Every Hobby"],
};
const FALLBACK_HOOKS = ["Fresh Ideas", "Our Picks", "Ideas to Save", "More Ideas"];
const normTitle = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Pins of a set are written in parallel, so two can come back with the same title.
 * A repeat keeps its keyword lead ("Holiday Gift Guide for Her:") and gets a hook from its
 * own angle instead, so every pin in the set has its own title.
 */
export function distinctTitles<T extends { title: string; angle?: string | null }>(drafts: T[]): T[] {
  const seen: string[] = [];
  return drafts.map((d) => {
    const clash = (t: string) => seen.some((s) => s === normTitle(t) || jaccard(s, t) >= 0.85);
    if (!clash(d.title)) {
      seen.push(normTitle(d.title));
      return d;
    }
    const lead = d.title.includes(":") ? d.title.slice(0, d.title.indexOf(":")).trim() : d.title.trim();
    const hooks = [...(ANGLE_HOOKS[d.angle ?? ""] ?? []), ...FALLBACK_HOOKS];
    const title = hooks.map((h) => `${lead}: ${h}`.slice(0, 100)).find((t) => !clash(t)) ?? d.title;
    seen.push(normTitle(title));
    return { ...d, title };
  });
}

import { seasonTiming } from "@/lib/seo/seasonality";

/**
 * Small, safe clean-ups for English pin titles from any provider: repeated
 * words or phrases, a second season tacked on, "Ideas Is", and capitalised
 * joining words in Title Case. tidyTitle never adds words; ensureSeoTitle
 * (used by tidyDrafts) adds the main keyword or length when a title lacks them.
 */
const SEASONS = ["spring", "summer", "autumn", "fall", "winter"];
const SMALL = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "with", "vs", "from", "into", "nor"]);
const NOT_PLURAL = new Set(["this", "his", "its", "is", "was", "yes", "us", "plus", "bus", "gas", "bias", "chaos", "canvas", "kudos", "always", "perhaps", "whereas"]);

function fixCase(title: string): string {
  const words = title.split(" ");
  const caps = words.filter((w) => /^[A-Z]/.test(w)).length;
  if (words.length < 3 || caps / words.length < 0.6) return title; // not Title Case: leave it
  return words
    .map((w, i) => {
      const prev = words[i - 1] ?? "";
      const startsClause = i === 0 || /[:?!.–—-]$/.test(prev);
      return !startsClause && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w;
    })
    .join(" ");
}

export function tidyTitle(raw: string, idea = ""): string {
  let t = raw.replace(/\s+/g, " ").trim();
  // "Ideas Ideas" → "Ideas"
  t = t.replace(/\b([\p{L}\p{N}']+)(\s+\1\b)+/giu, "$1");
  // "for Autumn for Autumn", "Trench Coat Trench Coat" (2-3 word repeats)
  t = t.replace(/\b((?:[\p{L}\p{N}']+\s+){1,2}[\p{L}\p{N}']+)\s+\1\b/giu, "$1");
  // A repeated "for <season>" anywhere: keep the first.
  for (const s of SEASONS) {
    const re = new RegExp(`\\s+(?:for|this|in)\\s+${s}\\b`, "gi");
    const hits = t.match(re);
    if (hits && hits.length > 1) {
      let seen = false;
      t = t.replace(re, (m) => (seen ? "" : ((seen = true), m)));
    }
  }
  // A different season added on top of the idea's own season: drop the added phrase.
  const ideaSeason = SEASONS.find((s) => new RegExp(`\\b${s}\\b`, "i").test(idea));
  if (ideaSeason) {
    for (const s of SEASONS) {
      if (s === ideaSeason || (["autumn", "fall"].includes(s) && ["autumn", "fall"].includes(ideaSeason))) continue;
      const re = new RegExp(`\\s+(?:for|this|in)\\s+${s}\\b`, "i");
      if (re.test(t) && new RegExp(`\\b${ideaSeason}\\b`, "i").test(t)) t = t.replace(re, "");
    }
  }
  // "Outfit Ideas Is the Easy Fix" → "Outfit Ideas Are the Easy Fix"
  t = t.replace(/\b([\p{L}']+s)\s+(Is|is)\s+(the|a|an|your|my|our)\b/gu, (m, w: string, is: string, art: string) =>
    NOT_PLURAL.has(w.toLowerCase()) || /ss$/i.test(w) ? m : `${w} ${is === "Is" ? "Are" : "are"} ${art}`,
  );
  return fixCase(t.replace(/\s+([:?!,])/g, "$1").trim());
}

const GENERIC = new Set(["ideas", "idea", "tips", "guide", "inspiration", "easy", "best", "simple", "ways", "budget"]);
const TRAIL = new Set(["ideas", "idea", "tips", "guide", "inspiration"]);
const keyWords = (s: string) => s.toLowerCase().replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !GENERIC.has(w));

/** Does the title carry the idea's main keyword? (At least half of its key words, or the one there is.) */
export function hasMainKeyword(title: string, idea: string): boolean {
  const keys = [...new Set(keyWords(idea))];
  if (!keys.length) return true;
  const t = title.toLowerCase();
  const hits = keys.filter((w) => t.includes(w.replace(/s$/, ""))).length;
  return hits >= (keys.length >= 3 ? Math.ceil(keys.length / 2) : 1);
}

/** The idea as a headline keyword: Title Case, without trailing filler like "ideas" or "tips", at most ~50 characters. */
export function mainKeyword(idea: string): string {
  // "How to Style a Wool Coat: 12 Chic Ideas" → the headline before the colon; "(Warm + Stylish)" asides are dropped.
  let base = idea.trim().replace(/\s*\([^)]*\)?/g, " ").replace(/\s+/g, " ").trim();
  const head = base.split(/\s*(?::|\s[|–—-]\s)\s*/)[0];
  if (head.split(/\s+/).length >= 2) base = head;
  let words = base.replace(/[.!?]+$/, "").split(/\s+/);
  while (words.length > 2 && TRAIL.has(words[words.length - 1].toLowerCase())) words = words.slice(0, -1);
  let out = "";
  for (const w of words) {
    if ((out + " " + w).trim().length > 50) break;
    out = `${out} ${w}`.trim();
  }
  out = out.replace(/[\s+&,/–—-]+$/, "").replace(/\s+(for|on|with|in|and|to|of|a|the)$/i, "");
  return fixCase(out.split(" ").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" "));
}

export const MIN_TITLE = 40;

/**
 * Makes sure an English title works for Pinterest search: it leads with the
 * idea's main keyword when it lacks it, and short titles are lengthened.
 * Titles are never cut, and never longer than the 100-character limit.
 */
/** Hooks that say nothing about the pin ("Elegant Christmas Outfits: Create Your Own"). */
const EMPTY_HOOK = /^(?:create your own(?: look| style)?|elevate your (?:style|look)|elevated style|polish your look|upgrade your (?:style|look|wardrobe)|easy style|stylish ideas|style inspo)$/i;
const words4 = (s: string) => s.toLowerCase().replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter((w) => (w.length > 1 || /\d/.test(w)) && !SMALL.has(w));
/** Every content word of `part` already appears in `whole` (so `part` only repeats it). */
const repeats = (part: string, whole: string) => {
  const ws = words4(part);
  const w = whole.toLowerCase();
  return ws.length > 0 && ws.every((x) => w.includes(x.replace(/s$/, "")));
};

/** "A: B: B again" → "A: B"; a later colon part that only repeats an earlier one is dropped. */
export function dedupeTitleParts(title: string): string {
  const parts = title.split(/\s*:\s*/).filter(Boolean);
  const kept: string[] = [];
  for (const p of parts) {
    const last = kept[kept.length - 1];
    // "12 Chic: 12 Chic Ideas" → keep the fuller "12 Chic Ideas".
    if (last && kept.length > 1 && repeats(last, p) && !repeats(p, kept.slice(0, -1).join(" "))) kept[kept.length - 1] = p;
    else if (!kept.length || !repeats(p, kept.join(" "))) kept.push(p);
  }
  const out = kept.join(": ");
  // A two-part title is only shortened when it stays a full-length title ("…Weeknights: easy meals" stays).
  return parts.length >= 3 || out.length >= MIN_TITLE ? out : title;
}

export function ensureSeoTitle(title: string, idea: string, max = 100): string {
  let t = dedupeTitleParts(title.trim());
  {
    const [h, ...r] = t.split(":");
    if (r.length && EMPTY_HOOK.test(r.join(":").trim())) t = h.trim();
  }
  const [head, ...rest] = t.split(":");
  const hook = rest.join(":").trim();
  if (!hasMainKeyword(t, idea)) {
    const k = mainKeyword(idea);
    const candidate = `${k}: ${hook || head.trim()}`;
    if (k && candidate.length <= max) t = candidate;
  }
  if (t.length < MIN_TITLE && hook) {
    // Short "Head: hook" → lead with the full keyword instead of the short head.
    const k = mainKeyword(idea);
    // The full keyword may already say what the hook says ("… That Never Fails" + "Never Fail"): use it alone.
    if (k.length > head.trim().length) t = repeats(hook, k) && k.length >= MIN_TITLE ? k : `${k}: ${hook}`.length <= max ? `${k}: ${hook}` : t;
  }
  if (t.length < MIN_TITLE) {
    // Lengthen with the idea's own words (never generic filler like "to Save and Try").
    const extra = specificTail(t, idea);
    if (extra && (t + extra).length <= max) t = t + extra;
  }
  return dedupeTitleParts(t);
}

const LEAD_IN = /^(?:\d+\s+|the\s+|best\s+|top\s+|how\s+to\s+)+/i;
const MOD = /\s+(?=(?:on a|for|with|without|under|in|at|from)\s)/i;

/**
 * Specific words from the idea that a short title is missing: its modifier
 * ("on a Budget", "for Busy Weeknights"), else the full main keyword as the hook.
 */
export function specificTail(title: string, idea: string): string {
  const t = title.toLowerCase();
  const clean = idea.trim().replace(/[.!?]+$/, "").replace(LEAD_IN, "");
  const [, ...mods] = clean.split(MOD);
  const mod = mods.join(" ").trim();
  // Mid-title phrase: joining words stay lower-case ("on a Budget").
  const cap = (s: string) => s.split(" ").map((w) => (SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
  if (mod && !t.includes(mod.toLowerCase())) return ` ${cap(mod)}`;
  // The idea's own subtitle ("…: 12 Chic Ideas") when the title has none yet.
  const sub = idea.split(":").slice(1).join(":").trim();
  if (sub && !t.includes(":") && !repeats(sub, t)) return `: ${sub}`;
  const k = mainKeyword(idea);
  if (k && !t.includes(k.toLowerCase())) return t.includes(":") ? ` with ${k}` : `: ${k}`;
  return "";
}

/** ", Save this pin for later." → ". Save this pin for later." */
export function tidyDescription(desc: string): string {
  return desc.replace(/,\s+(Save|Pin|Tap|Click)\b/g, ". $1").replace(/,\s*$/, ".");
}

/**
 * A season the idea never mentions, out of season today ("Summer … refresh"
 * in November), is dropped from the title.
 */
export function dropOffSeason(title: string, idea: string, now = new Date()): string {
  let t = title;
  for (const s of SEASONS) {
    const status = seasonTiming(s, now).status;
    if (status === "ahead" || status === "peak" || status === "evergreen" || new RegExp(`\\b${s}\\b`, "i").test(idea)) continue;
    t = t.replace(new RegExp(`\\b${s}('s)?\\s+`, "i"), "").replace(new RegExp(`\\s+(for|this|in)\\s+${s}\\b`, "i"), "");
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Tidies English titles and descriptions in a set of drafts (other languages are left as written). */
export function tidyDrafts<T extends { title: string; description?: string }>(drafts: T[], idea: string, language?: string | null, now = new Date()): T[] {
  if (language && !/^english$/i.test(language.trim())) return drafts;
  return drafts.map((d) => ({
    ...d,
    title: ensureSeoTitle(tidyTitle(dropOffSeason(d.title, idea, now), idea), idea),
    ...(typeof d.description === "string" ? { description: tidyDescription(d.description) } : {}),
  }));
}

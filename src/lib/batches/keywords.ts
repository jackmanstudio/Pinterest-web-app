import { parseCsv } from "@/lib/tools/csv";

/** Limits for one bulk batch. */
export const BATCH_LIMITS = { keywords: 100, minLength: 2, maxLength: 100, minPins: 1, maxPins: 5 } as const;
export const PIN_QUANTITY_PRESETS = [1, 2, 3, 5] as const;

export type KeywordState = "valid" | "duplicate" | "too_short" | "too_long" | "empty" | "over_limit";

export interface KeywordRow {
  /** Exactly what the user typed (trimmed, inner spaces collapsed). Never dropped silently. */
  keyword: string;
  state: KeywordState;
  /** Plain-language reason shown next to a rejected keyword. */
  reason: string | null;
}

export interface KeywordAnalysis {
  rows: KeywordRow[];
  total: number;
  valid: number;
  invalid: number;
  duplicates: number;
  /** Valid keywords in order, ready to save. */
  keywords: string[];
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Splits pasted text on new lines, commas, semicolons and tabs. Empty pieces are kept so they can be counted. */
export function splitKeywords(text: string): string[] {
  return text.split(/[\n\r,;\t]+/).map(clean);
}

/**
 * Keywords from a CSV file. Uses a "keyword" (or "keywords") column when there
 * is a header with one; otherwise every non-empty cell, row by row.
 */
export function keywordsFromCsv(text: string): string[] {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map((c) => c.trim().toLowerCase());
  const col = head.findIndex((h) => h === "keyword" || h === "keywords");
  if (col >= 0) return rows.slice(1).map((r) => clean(r[col] ?? ""));
  return rows.flatMap((r) => r.map(clean));
}

/**
 * Classifies every keyword. Nothing is discarded: duplicates, empty, too
 * short/long and over-the-limit keywords stay in `rows` with a reason.
 */
export function analyzeKeywords(input: string[], limit: number = BATCH_LIMITS.keywords): KeywordAnalysis {
  const seen = new Set<string>();
  const rows: KeywordRow[] = [];
  const keywords: string[] = [];
  let duplicates = 0;
  for (const raw of input) {
    const keyword = clean(raw);
    let state: KeywordState = "valid";
    let reason: string | null = null;
    const key = keyword.toLowerCase();
    if (!keyword) {
      state = "empty";
      reason = "Empty line";
    } else if (keyword.length < BATCH_LIMITS.minLength) {
      state = "too_short";
      reason = `Use at least ${BATCH_LIMITS.minLength} characters`;
    } else if (keyword.length > BATCH_LIMITS.maxLength) {
      state = "too_long";
      reason = `Keep it under ${BATCH_LIMITS.maxLength} characters (now ${keyword.length})`;
    } else if (seen.has(key)) {
      state = "duplicate";
      reason = "Already in the list";
      duplicates++;
    } else if (keywords.length >= limit) {
      state = "over_limit";
      reason = `Only ${limit} keywords per batch. Put this one in the next batch.`;
    }
    if (keyword && state !== "too_short" && state !== "too_long") seen.add(key);
    if (state === "valid") keywords.push(keyword);
    rows.push({ keyword, state, reason });
  }
  // Blank lines from pasting are counted but not shown as rows.
  const visible = rows.filter((r) => r.state !== "empty");
  return {
    rows: visible,
    total: visible.length,
    valid: keywords.length,
    invalid: visible.length - keywords.length - duplicates,
    duplicates,
    keywords,
  };
}

/** True for a whole number of pins per keyword the app supports (1 to 5). */
export function isValidPinQuantity(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= BATCH_LIMITS.minPins && n <= BATCH_LIMITS.maxPins;
}

export interface Workload {
  keywords: number;
  pinsPerKeyword: number;
  pins: number;
  /** One AI text call per keyword. */
  textCalls: number;
  /** One AI image per pin (a weak image may be remade once, so up to twice that). */
  images: number;
  maxImages: number;
  /** Rough minutes, assuming ~12 s text + ~15 s per image, two keywords at a time. */
  estMinutes: number;
}

export function workload(keywords: number, pinsPerKeyword: number): Workload {
  const k = Math.max(0, Math.floor(keywords));
  const p = isValidPinQuantity(pinsPerKeyword) ? pinsPerKeyword : 0;
  const pins = k * p;
  const seconds = (k * 12 + pins * 15) / 2;
  return { keywords: k, pinsPerKeyword: p, pins, textCalls: p ? k : 0, images: pins, maxImages: pins * 2, estMinutes: pins ? Math.max(1, Math.ceil(seconds / 60)) : 0 };
}

export type BatchStatus = "draft" | "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
export type BatchItemStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export const BATCH_STATUS_LABEL: Record<BatchStatus, string> = {
  draft: "Not started",
  queued: "Waiting to start",
  running: "Generating",
  completed: "Done",
  partial: "Done with some failures",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Which actions a batch in this status allows. */
export function batchActions(status: BatchStatus, failedItems = 0) {
  return {
    edit: status === "draft",
    start: status === "draft",
    cancel: status === "queued" || status === "running",
    retryFailed: (status === "partial" || status === "failed" || status === "cancelled") && failedItems > 0,
    resume: status === "cancelled",
    remove: status !== "queued" && status !== "running",
  };
}

/** The free AI allowance for today is used up: the keyword can run again after it resets (midnight UTC). */
export function isDailyLimitError(message: string): boolean {
  return /daily ai limit reached/i.test(message);
}

/** A few minutes after the next midnight UTC, when Cloudflare's free daily allowance resets. */
export function nextDailyReset(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
}

/** Errors that will fail again however often we retry (bad input, budget, missing setup). */
export function isPermanentGenerationError(message: string): boolean {
  return /budget|limit reached|not configured|invalid|not found|402|400|403|unauthori[sz]ed|forbidden/i.test(message);
}

/** Wait before the next try of a keyword: 1, 4, then 16 minutes. */
export function retryDelayMs(attempt: number): number {
  return 60_000 * 4 ** Math.max(0, attempt - 1);
}

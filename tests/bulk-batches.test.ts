import { describe, expect, it } from "vitest";
import { analyzeKeywords, batchActions, isPermanentGenerationError, isValidPinQuantity, keywordsFromCsv, retryDelayMs, splitKeywords, workload } from "@/lib/batches/keywords";
import { BatchBody } from "@/lib/batches/schema";
import { PinterestApiError } from "@/lib/pinterest/api";
import { ReconnectRequired } from "@/lib/pinterest/sync";
import { isRetryable, MAX_RETRY_WAIT_SEC, PermanentPublishError, retryWaitSec } from "@/lib/workflow/runner";

describe("bulk keyword input", () => {
  it("splits pasted text on lines, commas, semicolons and tabs", () => {
    expect(splitKeywords("a b\nc,d;e\tf").filter(Boolean)).toEqual(["a b", "c", "d", "e", "f"]);
  });
  it("counts valid, invalid and duplicate keywords without dropping any", () => {
    const a = analyzeKeywords(["chicken curry", "Chicken  Curry", "x", "", "y".repeat(101), "meal prep"]);
    expect(a.total).toBe(5); // the blank line isn't shown
    expect(a.valid).toBe(2);
    expect(a.duplicates).toBe(1);
    expect(a.invalid).toBe(2);
    expect(a.keywords).toEqual(["chicken curry", "meal prep"]);
    expect(a.rows.map((r) => r.state)).toEqual(["valid", "duplicate", "too_short", "too_long", "valid"]);
    expect(a.rows.every((r) => r.state === "valid" || r.reason)).toBe(true);
  });
  it("keeps keywords over the 100 limit visible with a reason", () => {
    const a = analyzeKeywords(Array.from({ length: 105 }, (_, i) => `keyword ${i}`));
    expect(a.valid).toBe(100);
    expect(a.rows.filter((r) => r.state === "over_limit")).toHaveLength(5);
    expect(a.rows[104].reason).toMatch(/next batch/);
  });
  it("100 unique titles stay 100 keywords, in order, none skipped", () => {
    const titles = Array.from({ length: 100 }, (_, i) => `Pin title number ${i + 1}`);
    const a = analyzeKeywords(["", ...titles, "  ", titles[3]]);
    expect(a.valid).toBe(100);
    expect(a.keywords).toEqual(titles);
    expect(a.duplicates).toBe(1);
  });
  it("reads keywords from a CSV with or without a header", () => {
    expect(keywordsFromCsv("keyword,notes\nchicken curry,x\n\"meal, prep\",y\n")).toEqual(["chicken curry", "meal, prep"]);
    expect(keywordsFromCsv("a,b\nc\n")).toEqual(["a", "b", "c"]);
    expect(keywordsFromCsv("﻿Keywords\nsoup\n")).toEqual(["soup"]);
  });
});

describe("pin quantity and workload", () => {
  it("accepts only 1 to 5 whole pins", () => {
    expect([1, 2, 3, 5].every(isValidPinQuantity)).toBe(true);
    expect([0, 6, 2.5, -1, NaN, "3"].some(isValidPinQuantity)).toBe(false);
  });
  it("50 keywords × 3 pins = 150 pins and 150 images", () => {
    const w = workload(50, 3);
    expect(w.pins).toBe(150);
    expect(w.images).toBe(150);
    expect(w.textCalls).toBe(50);
    expect(w.estMinutes).toBeGreaterThan(0);
  });
  it("100 titles × 1 pin = exactly 100 pins and 100 images", () => {
    const w = workload(100, 1);
    expect(w.pins).toBe(100);
    expect(w.images).toBe(100);
    expect(w.textCalls).toBe(100);
  });
  it("an unsupported quantity gives no workload", () => {
    expect(workload(10, 7).pins).toBe(0);
  });
  it("the API refuses bad quantities and links", () => {
    const base = { workspace: "fashion", keywords: ["a b"], pinsPerKeyword: 3 };
    expect(BatchBody.safeParse(base).success).toBe(true);
    expect(BatchBody.safeParse({ ...base, pinsPerKeyword: 6 }).success).toBe(false);
    expect(BatchBody.safeParse({ ...base, pinsPerKeyword: 0 }).success).toBe(false);
    expect(BatchBody.safeParse({ ...base, link: "javascript:alert(1)" }).success).toBe(false);
    expect(BatchBody.safeParse({ ...base, link: "https://site.com/post" }).success).toBe(true);
  });
});

describe("batch actions and retries", () => {
  it("allows the right actions per status", () => {
    expect(batchActions("draft")).toMatchObject({ edit: true, start: true, cancel: false, remove: true });
    expect(batchActions("running")).toMatchObject({ edit: false, start: false, cancel: true, remove: false });
    expect(batchActions("partial", 2).retryFailed).toBe(true);
    expect(batchActions("completed", 0).retryFailed).toBe(false);
    expect(batchActions("cancelled").resume).toBe(true);
  });
  it("does not retry permanent generation errors", () => {
    expect(isPermanentGenerationError("Monthly AI budget reached")).toBe(true);
    expect(isPermanentGenerationError("socket hang up")).toBe(false);
  });
  it("backs off 1, 4, 16 minutes", () => {
    expect([1, 2, 3].map(retryDelayMs)).toEqual([60_000, 240_000, 960_000]);
  });
});

describe("publish retry rules", () => {
  it("retries rate limits, server errors and network errors", () => {
    expect(isRetryable(new PinterestApiError("x", 429))).toBe(true);
    expect(isRetryable(new PinterestApiError("x", 503))).toBe(true);
    expect(isRetryable(new Error("ETIMEDOUT"))).toBe(true);
  });
  it("never retries auth, board, image or other client errors", () => {
    expect(isRetryable(new ReconnectRequired("expired"))).toBe(false);
    expect(isRetryable(new PinterestApiError("x", 401))).toBe(false);
    expect(isRetryable(new PinterestApiError("board not found", 404))).toBe(false);
    expect(isRetryable(new PinterestApiError("bad image", 400))).toBe(false);
    expect(isRetryable(new PermanentPublishError("no image"))).toBe(false);
  });
  it("respects Retry-After, capped", () => {
    expect(retryWaitSec(new PinterestApiError("x", 429, null, 90), 1)).toBe(90);
    expect(retryWaitSec(new PinterestApiError("x", 429, null, 10 ** 7), 1)).toBe(MAX_RETRY_WAIT_SEC);
    expect([1, 2, 3].map((n) => retryWaitSec(new Error("x"), n))).toEqual([60, 120, 240]);
  });
});

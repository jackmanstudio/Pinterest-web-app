import { describe, expect, it } from "vitest";
import { sortDrafts, SORT_LABELS, type LibrarySort } from "@/lib/library/filter";
import { isBatchPositionLimit } from "@/lib/supabase/compat";
import type { PinDraft } from "@/lib/types";

const d = (id: string, title: string, status: PinDraft["status"], created: string, updated = created) =>
  ({ id, title, status, created_at: created, updated_at: updated }) as PinDraft;

const pins = [
  d("a", "banana bread", "published", "2026-11-01T10:00:00Z", "2026-11-29T10:00:00Z"),
  d("b", "Apple pie", "draft", "2026-11-03T10:00:00Z"),
  d("c", "cherry tart", "approved", "2026-11-02T10:00:00Z"),
];
const scores: Record<string, number> = { a: 70, b: 90, c: 40 };
const ids = (s: LibrarySort) => sortDrafts(pins, s, (p) => scores[p.id]).map((p) => p.id);

describe("pin library sorting", () => {
  it("sorts by date, edit time, title, status and SEO score", () => {
    expect(ids("newest")).toEqual(["b", "c", "a"]);
    expect(ids("oldest")).toEqual(["a", "c", "b"]);
    expect(ids("updated")).toEqual(["a", "b", "c"]);
    expect(ids("title")).toEqual(["b", "a", "c"]);
    expect(ids("status")).toEqual(["b", "c", "a"]);
    expect(ids("score_high")).toEqual(["b", "a", "c"]);
    expect(ids("score_low")).toEqual(["c", "a", "b"]);
  });
  it("never changes the original list and has a label for every option", () => {
    const before = pins.map((p) => p.id);
    sortDrafts(pins, "title");
    expect(pins.map((p) => p.id)).toEqual(before);
    expect(Object.keys(SORT_LABELS)).toHaveLength(7);
  });
});

describe("bulk batch database limit", () => {
  it("recognises the old 50-keyword position limit error only", () => {
    expect(isBatchPositionLimit({ code: "23514", message: 'new row for relation "keyword_batch_items" violates check constraint "keyword_batch_items_position_check"' })).toBe(true);
    expect(isBatchPositionLimit({ code: "23514", message: "keyword_batch_items_keyword_check" })).toBe(false);
    expect(isBatchPositionLimit(null)).toBe(false);
  });
});

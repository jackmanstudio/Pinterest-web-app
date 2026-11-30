import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES, nextSlots, PreferencesSchema, styleHint, zonedTime } from "@/lib/preferences";

describe("account preferences", () => {
  it("accepts the defaults and rejects bad times, styles and ratios", () => {
    expect(PreferencesSchema.safeParse(DEFAULT_PREFERENCES).success).toBe(true);
    expect(PreferencesSchema.safeParse({ ...DEFAULT_PREFERENCES, publish_times: ["25:00"] }).success).toBe(false);
    expect(PreferencesSchema.safeParse({ ...DEFAULT_PREFERENCES, title_style: "shouty" }).success).toBe(false);
    expect(PreferencesSchema.safeParse({ ...DEFAULT_PREFERENCES, image_ratio: "1:1" }).success).toBe(false);
    expect(PreferencesSchema.safeParse({ ...DEFAULT_PREFERENCES, spacing_minutes: 1 }).success).toBe(false);
    expect(PreferencesSchema.safeParse({ ...DEFAULT_PREFERENCES, muted_notifications: ["nope"] }).success).toBe(false);
    expect(PreferencesSchema.safeParse({ ...DEFAULT_PREFERENCES, muted_notifications: ["pin_published"] }).success).toBe(true);
  });

  it("turns styles into a writing hint", () => {
    expect(styleHint({ title_style: "question", description_style: "short" })).toMatch(/question.*short descriptions/);
  });

  it("converts wall-clock times in a time zone, across DST", () => {
    expect(zonedTime(2026, 0, 15, 9, 0, "Asia/Karachi").toISOString()).toBe("2026-01-15T04:00:00.000Z");
    expect(zonedTime(2026, 0, 15, 9, 0, "America/New_York").toISOString()).toBe("2026-01-15T14:00:00.000Z");
    expect(zonedTime(2026, 6, 15, 9, 0, "America/New_York").toISOString()).toBe("2026-07-15T13:00:00.000Z");
  });

  it("plans the next posting slots after a lead time, rolling into later days", () => {
    const now = new Date("2026-01-15T07:55:00Z"); // 12:55 in Karachi
    const slots = nextSlots(4, ["19:00", "09:00", "13:00"], "Asia/Karachi", now).map((d) => d.toISOString());
    // 13:00 is only 5 minutes away (< 10 min lead), so it is skipped.
    expect(slots).toEqual(["2026-01-15T14:00:00.000Z", "2026-01-16T04:00:00.000Z", "2026-01-16T08:00:00.000Z", "2026-01-16T14:00:00.000Z"]);
    expect(nextSlots(3, [], "UTC", now)).toEqual([]);
  });
});

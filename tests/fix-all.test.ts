import { describe, expect, it } from "vitest";
import { fixAllIssues, aiIssues, canFixAll } from "@/lib/drafts/fixAll";
import { reviewDraft } from "@/lib/drafts/quality";
import type { DraftContent } from "@/lib/types";

const today = new Date("2026-11-30T12:00:00Z");
const base: DraftContent = {
  angle: "How-to / tutorial",
  concept: "Shoe care",
  title: "Autumn Shoe Care: Keep Leather Boots Looking New",
  description: "Leather shoes last longer with a simple routine. Clean, condition and polish your boots once a month to keep them soft and shiny all autumn.",
  tags: ["shoe care", "leather boots", "shoe polish"],
  alt_text: "Brown leather boots next to a polish tin and a soft brush on a wooden table.",
  image_prompt: "Brown leather boots next to a polish tin and brush on a wooden table, soft daylight.",
};
const ctx = { idea: "shoes", today, link: "https://example.com/shoes" };

/** A stand-in for the AI: returns a clean evergreen pin that fixes the notes. */
const goodAi = async () => ({
  title: "Shoes Care Guide: Keep Leather Boots Soft, Clean and Shiny",
  description:
    "Shoes last for years with a simple care routine. Clean leather boots with a soft brush, condition them monthly and polish the toes so scuffs disappear. Save this shoe care routine for your next cleaning day.",
  tags: ["shoes", "shoe care", "leather boots", "shoe polish", "leather care"],
  alt_text: "Brown leather boots beside a polish tin and a soft brush on a wooden table in daylight.",
});

describe("Fix all issues", () => {
  it("clears the seasonal tip on an evergreen pin and other notes with the AI step", async () => {
    const before = reviewDraft(base, ctx);
    expect(before.checks.some((c) => c.id.startsWith("season"))).toBe(true);
    expect(aiIssues(before.checks, base, ctx).join(" ")).toMatch(/evergreen/);
    const r = await fixAllIssues(base, ctx.link, ctx, goodAi);
    expect(r.usedAi).toBe(true);
    expect(r.after).toBeGreaterThan(r.before);
    expect(r.manual.filter((c) => c.severity === "warning" || c.severity === "error")).toEqual([]);
    expect(r.manual.some((c) => c.id.startsWith("season"))).toBe(false);
    expect(r.changes.map((c) => c.field)).toContain("Title");
  });

  it("never keeps an AI rewrite that scores lower", async () => {
    const worse = async () => ({ title: "TIPS!!", description: "x", tags: ["a"], alt_text: "img" });
    const r = await fixAllIssues(base, ctx.link, ctx, worse);
    expect(r.usedAi).toBe(false);
    expect(r.aiNote).toMatch(/didn't score higher/);
    expect(r.content.title).not.toBe("TIPS!!");
  });

  it("explains what text can't fix, with a schedule date for seasonal pins", async () => {
    const seasonal = { ...base, title: "Autumn Boots Outfits: Cosy Fall Looks to Copy", description: "Autumn boots outfits for cosy fall days: knee-high leather boots with knit dresses, ankle boots with jeans and a camel coat. Save these fall looks for your next cold morning." };
    const r = await fixAllIssues(seasonal, null, { ...ctx, idea: "autumn boots outfits", link: null }, null);
    const timing = r.stillOpen.find((o) => o.check.id.startsWith("season"));
    expect(timing?.todo).toMatch(/Schedule this pin for around/);
    expect(timing?.scheduleOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.stillOpen.find((o) => o.check.id === "link-missing")?.todo).toMatch(/Add your page link/);
    expect(r.aiNote).toMatch(/real text AI/);
  });

  it("falls back to rule fixes when the AI call fails", async () => {
    const r = await fixAllIssues({ ...base, title: "shoe  care  tips!!" }, ctx.link, ctx, async () => {
      throw new Error("Daily AI limit reached");
    });
    expect(r.usedAi).toBe(false);
    expect(r.aiNote).toMatch(/Daily AI limit/);
    expect(r.content.title).not.toMatch(/!!|  /);
  });

  it("offers the button whenever the AI can still help", () => {
    expect(canFixAll(base, ctx.link, ctx, true)).toBe(true);
  });
});

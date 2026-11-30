import { describe, expect, it, vi } from "vitest";
import { anglesFor, anglePosition, ideaAudience } from "@/lib/drafts/angles";
import { distinctTitles } from "@/lib/drafts/distinctness";
import { buildKeywordPlan } from "@/lib/seo/keywords";
import { checkSpelling, correctSpelling } from "@/lib/drafts/spelling";
import { reviewDraft } from "@/lib/drafts/quality";
import { autoFixDraft } from "@/lib/drafts/autofix";
import { beforeDeadline, imageStuck, shownImageStatus } from "@/lib/drafts/imageState";
import { detectBoardCategory } from "@/lib/boards/automation";
import { sortDrafts } from "@/lib/library/filter";
import { groupUsageRows } from "@/components/Usage";
import type { PinDraft } from "@/lib/types";

describe("issue 5: gift angles follow the idea", () => {
  it("a 'for her' set never gets a 'for him' pin", () => {
    const labels = anglesFor("gift_guide", "Holiday gift guide for her").map((a) => a.label);
    expect(labels).not.toContain("Gift guide: for him");
    expect(labels[0]).toBe("Gift guide: for her");
    expect(labels).toHaveLength(5);
  });
  it("a 'for him' set never gets a 'for her' pin", () => {
    expect(anglesFor("gift_guide", "Gifts for dad").map((a) => a.label)).not.toContain("Gift guide: for her");
  });
  it("keeps five different layouts", () => {
    const pos = anglesFor("gift_guide", "Holiday gift guide for her").map((a) => anglePosition(a.label));
    expect(new Set(pos).size).toBe(5);
  });
  it("leaves neutral ideas alone", () => {
    expect(ideaAudience("Holiday gift guide")).toBeNull();
    expect(anglesFor("gift_guide", "Holiday gift guide").map((a) => a.key)).toContain("gift_him");
  });
});

describe("issue 6: no two pins in a set share a title", () => {
  it("rewrites the repeat with its own angle hook", () => {
    const out = distinctTitles([
      { title: "Holiday Gift Guide for Her: Ideas for Her", angle: "Gift guide: for her" },
      { title: "Holiday Gift Guide for Her: Ideas for Her", angle: "Gift guide: by interest" },
      { title: "Holiday Gift Guide for Her: Affordable Ideas", angle: "Gift guide: under a budget" },
    ]);
    expect(new Set(out.map((d) => d.title.toLowerCase())).size).toBe(3);
    expect(out[1].title).toBe("Holiday Gift Guide for Her: Gifts by Interest");
    expect(out[2].title).toBe("Holiday Gift Guide for Her: Affordable Ideas");
  });
});

describe("issue 7: gift ideas get gift keywords, not travel", () => {
  it("holiday gift guide is a gifts idea", () => {
    const plan = buildKeywordPlan({ idea: "Holiday gift guide for her", today: new Date("2026-11-30") });
    expect(plan.niche).toBe("gifts");
    const all = [...plan.related, ...plan.longTail].join(" | ");
    expect(all).not.toMatch(/travel|packing|getaway/);
    expect(all).not.toMatch(/for him/);
  });
  it("trips are still travel", () => {
    expect(buildKeywordPlan({ idea: "Weekend getaway packing list" }).niche).toBe("travel");
  });
});

describe("issue 16: board categories", () => {
  it("a winter style board is fashion, not holidays", () => {
    expect(detectBoardCategory({ name: "Winter & Autumn Style", description: "Coats, trench coats, sweaters and layering" })).toBe("Fashion");
  });
  it("a real holiday board is still seasonal", () => {
    expect(detectBoardCategory({ name: "Halloween & Thanksgiving", description: "Autumn holiday ideas" })).toBe("Holidays & Seasonal");
  });
});

describe("issue 21: spelling", () => {
  it("corrects the old titles", () => {
    expect(correctSpelling("Nikah Pins in Marrage Hal")).toBe("Nikah Pins in Marriage Hall");
    expect(correctSpelling("Jwellt for Winter Ideas")).toBe("Jewelry for Winter Ideas");
    expect(correctSpelling("Lipstick apply like pro")).toBe("Lipstick apply like a pro");
    expect(correctSpelling("Halloween hall")).toBe("Halloween hall");
  });
  it("leaves correct words alone", () => {
    expect(checkSpelling("Hal's elegant jewellery for a marriage hall").fixes).toEqual([]);
  });
  const draft = {
    title: "Nikah Pins in Marrage Hal: Easy DIY",
    description: "Decor ideas for a nikah in a marrage hal, simple and elegant for every guest at the wedding.",
    tags: ["nikah decor", "marrage hal"],
    alt_text: "A decorated wedding stage with flowers and lights in a hall",
    concept: "",
    image_prompt: "",
    angle: "How-to / tutorial",
  };
  it("the Pin score flags it", () => {
    const r = reviewDraft(draft as never, { idea: "Nikah Pins in Marrage Hal" });
    expect(r.checks.find((c) => c.id === "spelling")?.message).toMatch(/Marrage.*Marriage/);
  });
  it("Fix all corrects it and says so", () => {
    const r = autoFixDraft(draft as never, null, { idea: "Nikah Pins in Marrage Hal" });
    expect(r.content.title).toMatch(/Marriage Hall/);
    expect(r.content.title).not.toMatch(/Marrage|Hal\b/);
    expect(r.changes.find((c) => c.field === "Title")?.why).toMatch(/spelling corrected/);
  });
});

describe("issues 2-3: stuck images", () => {
  const now = Date.parse("2026-11-30T18:00:00Z");
  it("a pending image older than 5 minutes is shown as failed", () => {
    expect(imageStuck({ image_status: "pending", updated_at: "2026-11-30T17:50:00Z" }, now)).toBe(true);
    expect(shownImageStatus({ image_status: "pending", updated_at: "2026-11-30T17:50:00Z" }, now)).toBe("failed");
    expect(shownImageStatus({ image_status: "pending", updated_at: "2026-11-30T17:58:00Z" }, now)).toBe("pending");
  });
  it("the deadline guard rejects a request that runs too long", async () => {
    const slow = new Promise((r) => setTimeout(r, 200));
    await expect(beforeDeadline(slow, Date.now() + 20, () => new Error("too slow"))).rejects.toThrow("too slow");
    await expect(beforeDeadline(Promise.resolve(1), Date.now() + 50, () => new Error("x"))).resolves.toBe(1);
  });
});

describe("issue 18: image rows made together are grouped", () => {
  it("two images in the same second are one row", () => {
    const base = { workspace_id: "w", workspace_kind: "fashion", kind: "image" as const, provider: "CF", model: null, source: "ai" as const, input_tokens: 0, output_tokens: 0, images: 1, est_cost_usd: 0, status: "ok" as const, error: null };
    const rows = groupUsageRows([
      { ...base, created_at: "2026-11-27T21:57:22.030Z" },
      { ...base, created_at: "2026-11-27T21:57:20.891Z" },
      { ...base, created_at: "2026-11-27T21:50:00.000Z" },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].images).toBe(2);
    expect(rows[0].group).toBe(2);
  });
});

describe("issue 19: library keeps the Studio order", () => {
  it("pins saved together sort by their set position", () => {
    const mk = (id: string, angle: string) => ({ id, angle, created_at: "2026-11-30T17:27:34Z", updated_at: "2026-11-30T17:27:34Z" }) as unknown as PinDraft;
    const sorted = sortDrafts([mk("a", "List / roundup"), mk("b", "Inspiration / mood"), mk("c", "How-to / tutorial")], "newest");
    expect(sorted.map((d) => d.angle)).toEqual(["How-to / tutorial", "List / roundup", "Inspiration / mood"]);
  });
});

describe("issues 2-3: the client never reports a pending image as done", () => {
  const draft = { id: "d1", workspace_id: "w1", image_status: "not_generated", image_path: null, image_source: null } as unknown as PinDraft;
  const fakeStore = (states: string[]) => {
    const calls: string[] = [];
    let i = 0;
    return {
      calls,
      store: {
        mode: "supabase",
        getDraft: async () => ({ ...draft, image_status: states[Math.min(i++, states.length - 1)] }),
        setImage: async (_w: string, _id: string, img: { image_status: string }) => {
          calls.push(img.image_status);
          return { ...draft, image_status: img.image_status };
        },
      } as never,
    };
  };

  it("a server cut-off (504) marks the pin failed with a clear message", async () => {
    const { generateDraftImage } = await import("@/lib/client/pinImages");
    const f = fakeStore(["pending"]);
    globalThis.fetch = (async () => new Response("An error occurred FUNCTION_INVOCATION_TIMEOUT", { status: 504 })) as typeof fetch;
    const r = await generateDraftImage("fashion", f.store, draft);
    expect(r.draft.image_status).toBe("failed");
    expect(r.error).toMatch(/took too long/);
    expect(f.calls).toEqual(["failed"]);
  });

  it("a 409 waits for the other request instead of finishing early", async () => {
    vi.useFakeTimers();
    const { generateDraftImage } = await import("@/lib/client/pinImages");
    const f = fakeStore(["pending", "ready"]);
    globalThis.fetch = (async () => Response.json({ error: "busy" }, { status: 409 })) as typeof fetch;
    const p = generateDraftImage("fashion", f.store, draft);
    await vi.advanceTimersByTimeAsync(11_000);
    const r = await p;
    vi.useRealTimers();
    expect(r.draft.image_status).toBe("ready");
    expect(r.error).toBeNull();
  });
});

describe("issues 8 and 17: category detection", () => {
  it("lipstick looks is makeup, not outfit inspiration", async () => {
    const { detectCategory, TAXONOMY_40 } = await import("@/lib/categories/taxonomy");
    const cats = TAXONOMY_40.map((n) => ({ id: n, name: n, parent_id: null }));
    expect(detectCategory("Red lipstick looks", cats)?.category.name).toBe("Makeup");
  });
});

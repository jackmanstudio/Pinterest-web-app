import { describe, expect, it } from "vitest";
import { CloudflareTextProvider, CLOUDFLARE_PHOTO_MODEL, normalizePhotoPin } from "@/lib/ai/text/cloudflare";
import { ProviderError } from "@/lib/ai/text/types";

const brand = { brand_name: "", voice: "", audience: "", website_url: "", focus_keywords: [], banned_words: [] };

describe("Cloudflare photo pins (vision model)", () => {
  it("sends each photo to the vision model and returns one pin per photo", async () => {
    const calls: { url: string; body: { messages: { content: unknown }[] } }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body });
      const n = calls.length;
      const reply = `Here you go:\n{"pins":[{"title":"Camel Wool Coat Outfit: belted look ${n}","description":"A camel wool coat worn belted over a cream knit, with a slim scarf and ankle boots for winter.","tags":"camel coat, #Winter Outfit","alt_text":"Woman in a belted camel coat on a city street."}]}`;
      return new Response(JSON.stringify({ success: true, result: { response: reply, usage: { prompt_tokens: 10, completion_tokens: 5 } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new CloudflareTextProvider({ accountId: "acc", apiToken: "tok", fetchImpl });
    const out = await p.describePhotos({ photos: [{ topic: "" }, { topic: "scarf" }], topic: "", brand }, [
      { base64: "AAAA", mediaType: "image/jpeg" },
      { base64: "BBBB", mediaType: "image/jpeg" },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain(CLOUDFLARE_PHOTO_MODEL);
    expect(JSON.stringify(calls[0].body.messages[1].content)).toContain("data:image/jpeg;base64,AAAA");
    expect(out.pins).toHaveLength(2);
    expect(out.pins[0].tags).toEqual(["camel coat", "winter outfit"]);
    expect(out.model).toBe(CLOUDFLARE_PHOTO_MODEL);
    expect(out.usage).toEqual({ input_tokens: 20, output_tokens: 10 });
  });

  it("reports the daily limit and bad replies clearly", async () => {
    const limit = new CloudflareTextProvider({ accountId: "a", apiToken: "t", fetchImpl: (async () => new Response(JSON.stringify({ success: false, errors: [{ message: "daily neuron limit" }] }), { status: 429 })) as unknown as typeof fetch });
    await expect(limit.describePhotos({ photos: [{ topic: "" }], topic: "", brand }, [{ base64: "A", mediaType: "image/jpeg" }])).rejects.toMatchObject({ status: 429, retryable: false });
    const junk = new CloudflareTextProvider({ accountId: "a", apiToken: "t", fetchImpl: (async () => new Response(JSON.stringify({ success: true, result: { response: "I can't" } }), { status: 200 })) as unknown as typeof fetch });
    await expect(junk.describePhotos({ photos: [{ topic: "" }], topic: "", brand }, [{ base64: "A", mediaType: "image/jpeg" }])).rejects.toBeInstanceOf(ProviderError);
  });

  it("trims over-long fields instead of failing", () => {
    const pin = normalizePhotoPin({ title: "x".repeat(300), description: "d".repeat(900), tags: ["a"], alt_text: "alt" });
    expect(pin?.title.length).toBe(100);
    expect(pin?.description.length).toBe(500);
    expect(normalizePhotoPin({ title: "", description: "", tags: [], alt_text: "" })).toBeNull();
  });
});

import { ensureSeoTitle, mainKeyword, dedupeTitleParts, tidyDrafts } from "@/lib/drafts/tidyTitle";
import { autoFixDraft } from "@/lib/drafts/autofix";
import { reviewDraft } from "@/lib/drafts/quality";

describe("titles from ideas that are already full titles (live 2026-12-08)", () => {
  it("never repeats the subtitle or keeps a broken '(Warm +' keyword", () => {
    expect(mainKeyword("How to Style a Wool Coat: 12 Chic Ideas")).toBe("How to Style a Wool Coat");
    expect(mainKeyword("What to Wear Black Friday Shopping (Warm + Stylish)")).toBe("What to Wear Black Friday Shopping");
    const now = new Date("2026-12-08T12:00:00Z");
    const t = (idea: string, ai: string) => tidyDrafts([{ title: ai }], idea, "English", now)[0].title;
    expect(t("How to Style a Wool Coat: 12 Chic Ideas", "How to Style a Wool Coat: 12 Chic Ideas")).toBe("How to Style a Wool Coat: 12 Chic Ideas");
    expect(t("How to Style a Wool Coat: 12 Chic Ideas", "How to Style a Wool Coat")).toBe("How to Style a Wool Coat: 12 Chic Ideas");
    expect(t("The Trench Coat Outfit Formula That Never Fails", "Trench Coat Outfit Formula: Never Fail")).toBe("The Trench Coat Outfit Formula That Never Fails");
    expect(t("What to Wear Black Friday Shopping (Warm + Stylish)", "Warm & Stylish Shopping Day Layers")).not.toContain("(Warm +");
    expect(t("25 Elegant Christmas Outfits for Every Holiday Party", "Elegant Christmas Outfits: Create Your Own")).toBe("Elegant Christmas Outfits for Every Holiday Party");
    expect(ensureSeoTitle("Cozy Winter Outfits: 7 Layered Looks for Cold Mornings", "cozy winter outfits for women")).toBe("Cozy Winter Outfits: 7 Layered Looks for Cold Mornings");
  });

  it("flags titles already saved with a repeat, and Fix all repairs them", () => {
    expect(dedupeTitleParts("How to Style a Wool Coat: 12 Chic: 12 Chic Ideas")).toBe("How to Style a Wool Coat: 12 Chic Ideas");
    const idea = "How to Style a Wool Coat: 12 Chic Ideas";
    const d = { title: "How to Style a Wool Coat: 12 Chic: 12 Chic Ideas", description: "Twelve ways to style a wool coat for winter, from camel coats over knitwear to long black coats with boots for city days.", tags: ["wool coat outfits", "winter coat", "camel coat"], alt_text: "Woman in a camel wool coat", concept: "", image_prompt: "", angle: "" };
    expect(reviewDraft(d, { idea }).checks.some((c) => c.id === "title-repeat")).toBe(true);
    const fixed = autoFixDraft(d, "https://example.com", { idea });
    expect(fixed.content.title).toBe("How to Style a Wool Coat: 12 Chic Ideas");
    expect(reviewDraft(fixed.content, { idea }).checks.some((c) => c.id === "title-repeat")).toBe(false);
  });
});

describe("Cloudflare daily limit detection", () => {
  const reply = (status: number, message: string) => (async () => new Response(JSON.stringify({ success: false, errors: [{ message }] }), { status })) as unknown as typeof fetch;
  it("says 'daily limit' only for the real allowance, with Cloudflare's own words kept", async () => {
    const spent = new CloudflareTextProvider({ accountId: "a", apiToken: "t", fetchImpl: reply(400, "you have used up your daily free allocation of 10,000 neurons") });
    await expect(spent.generateDrafts({ workspace: "w", idea: "wool coat outfits", brand, count: 1 } as never)).rejects.toThrow(/Daily AI limit reached.*Cloudflare: you have used up/);
    const other = new CloudflareTextProvider({ accountId: "a", apiToken: "t", fetchImpl: reply(400, "max_tokens exceeds the model limit") });
    await expect(other.generateDrafts({ workspace: "w", idea: "wool coat outfits", brand, count: 1 } as never)).rejects.toThrow(/Text generation failed: max_tokens exceeds/);
  });
});

import { cloudflareSize, cloudflareTiles } from "@/lib/ai/image/cloudflare";
import { freeAllowanceToday, PIN_NEURONS } from "@/lib/usage/neurons";

describe("more pins from Cloudflare's free daily allowance", () => {
  it("makes every preset in as few billed tiles as possible, never smaller than the pin", () => {
    const cases: [number, number, number][] = [
      [1000, 1500, 6], [1000, 1250, 6], [1000, 1000, 4], [1600, 900, 8], [1080, 1920, 12], [1000, 2100, 8],
    ];
    for (const [w, h, tiles] of cases) {
      const s = cloudflareSize({ width: w, height: h });
      expect(cloudflareTiles(s), `${w}x${h}`).toBe(tiles);
      // Never upscaled: 1:2.1 is capped by the model's 1920 px side, as before.
      if (h <= 1920 && w <= 1920) {
        expect(s.width).toBeGreaterThanOrEqual(w);
        expect(s.height).toBeGreaterThanOrEqual(h);
      }
      expect(Math.abs(s.height / s.width - h / w)).toBeLessThan(0.02);
      expect(s.width % 16 + (s.height % 16)).toBe(0);
    }
  });

  it("estimates today's use and the pins left", () => {
    const now = new Date("2026-12-09T10:00:00Z");
    const row = (o: object) => ({ workspace_id: "w", kind: "text", provider: "Cloudflare llama-3.3-70b-instruct-fp8-fast", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", source: "ai", input_tokens: 1570, output_tokens: 220, images: 0, est_cost_usd: 0, status: "ok", error: null, created_at: "2026-12-09T09:00:00Z", ...o }) as never;
    const img = row({ kind: "image", provider: "Cloudflare flux-2-klein-4b", model: "@cf/black-forest-labs/flux-2-klein-4b", input_tokens: 0, output_tokens: 0, images: 1 });
    const yesterday = row({ created_at: "2026-12-08T23:00:00Z" });
    const t = freeAllowanceToday([row({}), img, yesterday], now);
    expect(t.used).toBeGreaterThan(250);
    expect(t.used).toBeLessThan(350);
    expect(t.pinsLeft).toBe(Math.floor((10_000 - t.used) / PIN_NEURONS));
    expect(t.resetsAt).toBe("2026-12-10T00:00:00.000Z");
    const hit = freeAllowanceToday([row({ status: "error", error: "Daily AI limit reached: …" })], now);
    expect(hit.limitHit).toBe(true);
    expect(hit.pinsLeft).toBe(0);
  });
});

import { cloudflareImageCostUsd } from "@/lib/ai/image/cloudflare";
import { USD_PER_NEURON } from "@/lib/usage/neurons";

describe("Cloudflare Workers Paid", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const img = (cost: number) =>
    ({ workspace_id: "w", kind: "image", provider: "Cloudflare flux-2-klein-4b", model: "@cf/black-forest-labs/flux-2-klein-4b", source: "ai", input_tokens: 0, output_tokens: 0, images: 1, est_cost_usd: cost, status: "ok", error: null, created_at: "2026-12-10T09:00:00Z" }) as never;

  it("prices each image by its billed tiles plus the quality check", () => {
    expect(cloudflareImageCostUsd({ width: 1024, height: 1280 })).toBeCloseTo((6 * 26.05 + 60) * USD_PER_NEURON, 8);
    expect(cloudflareImageCostUsd({ width: 1024, height: 1024 })).toBeLessThan(cloudflareImageCostUsd({ width: 1088, height: 1920 }));
  });

  it("switches to paid mode once the free 10,000 neurons are passed without a limit error", () => {
    const perImage = cloudflareImageCostUsd({ width: 1024, height: 1280 });
    const t = freeAllowanceToday(Array.from({ length: 60 }, () => img(perImage)), now);
    expect(t.paid).toBe(true);
    expect(t.pinsToday).toBe(60);
    expect(t.total).toBeGreaterThan(10_000);
    expect(t.extraUsd).toBeCloseTo((t.total - 10_000) * USD_PER_NEURON, 6);
    const few = freeAllowanceToday([img(perImage)], now);
    expect(few.paid).toBe(false);
    expect(few.extraUsd).toBe(0);
  });
});

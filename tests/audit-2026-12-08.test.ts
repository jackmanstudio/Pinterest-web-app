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

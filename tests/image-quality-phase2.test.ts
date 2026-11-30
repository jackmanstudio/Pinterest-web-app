import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

vi.mock("server-only", () => ({}));

const { _parseVision, CloudflareVision, getVisionProvider, ClaudeVision } = await import("@/lib/ai/image/vision");
const { visualQuality } = await import("@/lib/brand/quality");
const { imageReviewBlocker, publishBlockers } = await import("@/lib/workflow/checks");
const { altIsOurs, bestPinImage } = await import("@/lib/brand/server");
const { readTemplate } = await import("@/lib/brand/template");
const { resolvePalette } = await import("@/lib/brand/design");

const meta = { layout: "paper" as const, palette: resolvePalette("ivory", "#000"), headline: "x", headlineSize: 70, lines: 2, contrast: 9 };
const photo = { sharpness: 20, brightness: 0.5, saturation: 0.3, clipped: 0.01, focus: 2.6 };
const goodVision = { relevance: 9, composition: 8, subject_clear: true, artifacts: [], text_in_image: false, seen: "A linen shirt on a hanger." };

describe("vision check", () => {
  it("parses model JSON, including numbers sent as strings and fenced text", () => {
    const v = _parseVision('```json\n{"relevance":"8","composition":7,"subject_clear":true,"artifacts":["extra finger"],"text_in_image":false,"seen":"A woman in a trench coat.","alt_text":"Woman in a camel trench coat walking on a city street."}\n```');
    expect(v?.relevance).toBe(8);
    expect(v?.artifacts).toEqual(["extra finger"]);
    expect(_parseVision("no json here")).toBeNull();
  });

  it("calls Cloudflare with the photo and returns the review", async () => {
    const img = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: "#c9b79c" } }).png().toBuffer();
    let sent: Record<string, unknown> | null = null;
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ success: true, result: { response: { ...goodVision, alt_text: "Linen shirt on a wooden hanger against a white wall." } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await new CloudflareVision({ accountId: "a", apiToken: "t", fetchImpl }).review({ bytes: new Uint8Array(img), title: "Linen Shirt Outfits" });
    expect(r?.relevance).toBe(9);
    expect(r?.alt_text).toMatch(/hanger/);
    const user = (sent!.messages as { content: unknown }[])[1].content as { type: string; image_url?: { url: string } }[];
    expect(user.some((c) => c.type === "image_url" && c.image_url!.url.startsWith("data:image/jpeg;base64,"))).toBe(true);
  });

  it("is picked from env and can be turned off", () => {
    expect(getVisionProvider({})).toBeNull();
    expect(getVisionProvider({ CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" })).toBeInstanceOf(CloudflareVision);
    expect(getVisionProvider({ TEXT_AI_API_KEY: "k", CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" })).toBeInstanceOf(ClaudeVision);
    expect(getVisionProvider({ IMAGE_VISION: "off", CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" })).toBeNull();
  });
});

describe("score with vision", () => {
  it("scores relevance when a vision model looked, out of the full 100", () => {
    const q = visualQuality({ photo, meta, resolution: 1, width: 1000, height: 1500, vision: goodVision });
    expect(q.measured).toBe(100);
    expect(q.categories.find((c) => c.id === "relevance")?.points).toBe(14);
    expect(q.status).toBe("ready");
  });
  it("sends an off-topic, artifact or lettered photo back for a remake", () => {
    for (const v of [{ ...goodVision, relevance: 3 }, { ...goodVision, artifacts: ["melted hands"] }, { ...goodVision, text_in_image: true }]) {
      const q = visualQuality({ photo, meta, resolution: 1, width: 1000, height: 1500, vision: v });
      expect(q.retry).toBe(true);
      expect(q.status).toBe("needs_review");
    }
  });
});

describe("remake uses the vision verdict", () => {
  it("remakes an off-topic image and keeps the better one", async () => {
    const base = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: "#8a9a7b" } }).png().toBuffer();
    let calls = 0;
    const gen = async () => {
      calls++;
      return { bytes: new Uint8Array(base), contentType: "image/png", extension: "png", source: "ai" as const, provider: "t", model: "t", est_cost_usd: 0 };
    };
    let reviews = 0;
    const review = async () => ({ ...goodVision, relevance: reviews++ === 0 ? 2 : 9, alt_text: "x".repeat(90), model: "m" });
    const { attempts, image } = await bestPinImage(gen, "Sage Green Kitchen Ideas", { template: readTemplate({}), logo: null }, { review, maxAttempts: 2 });
    expect(calls).toBe(2);
    expect(attempts).toBe(2);
    expect(image.vision?.relevance).toBe(9);
  });
});

describe("ready-to-publish image gate", () => {
  const iq = { score: 48, category: "Poor", status: "needs_review" as const, problems: ["The photo looks blurry."] };
  it("blocks a flagged image until it is improved or reviewed", () => {
    expect(imageReviewBlocker(iq)).toMatch(/needs a look.*blurry/);
    expect(imageReviewBlocker({ ...iq, reviewed_at: new Date().toISOString() })).toBeNull();
    expect(imageReviewBlocker({ ...iq, status: "ready" })).toBeNull();
    expect(imageReviewBlocker(null)).toBeNull(); // pins from before the check
  });
  it("is part of the publish checks", () => {
    const d = { status: "approved" as const, title: "t", description: "d", alt_text: "a", image_status: "ready" as const, image_path: "w/x.jpg", image_source: "ai" as const, link: null, external_pin_id: null, image_quality: iq };
    const ctx = { connected: true, connectionActive: true, grantedScopes: ["boards:read", "boards:write", "pins:read", "pins:write"], boardId: "b" };
    expect(publishBlockers(d, ctx).join(" ")).toMatch(/Improve image quality/);
    expect(publishBlockers({ ...d, image_quality: null }, ctx)).toEqual([]);
  });
});

describe("alt text from the final image", () => {
  it("replaces AI alt text but never the user's own edit", () => {
    expect(altIsOurs({ alt_text: "old ai text", image_quality: null, hadImage: false })).toBe(true);
    expect(altIsOurs({ alt_text: "user wrote this", image_quality: null, hadImage: true })).toBe(false);
    expect(altIsOurs({ alt_text: "from image", image_quality: { alt_text: "from image" } })).toBe(true);
    expect(altIsOurs({ alt_text: "user changed it", image_quality: { alt_text: "from image" } })).toBe(false);
  });
});

describe("bulk: 1, 10, 50 and 100 pins", async () => {
  const { makeAiPinImage, imageQualityRecord } = await import("@/lib/brand/server");
  const { hammingHex, DUPLICATE_BITS } = await import("@/lib/brand/quality");
  const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0), 2166136261);
  /** A fake provider whose picture depends on the prompt, so a new brief gives a new picture. */
  const provider = {
    name: "fake",
    source: "ai" as const,
    async generate(prompt: string) {
      const h = hash(prompt);
      const w = 256;
      const ht = 384;
      const px = Buffer.alloc(w * ht * 3);
      const a = 20 + (h % 60);
      const b = 25 + ((h >> 8) % 70);
      const ph = (h >> 16) % 628;
      for (let y = 0; y < ht; y++)
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 3;
          px[i] = 128 + 90 * Math.sin(x / a + ph / 100);
          px[i + 1] = 128 + 80 * Math.cos(y / b);
          px[i + 2] = 128 + 60 * Math.sin((x + y) / (a + b));
        }
      const bytes = await sharp(px, { raw: { width: w, height: ht, channels: 3 } }).resize(1024, 1536).png().toBuffer();
      return { bytes: new Uint8Array(bytes), contentType: "image/png", extension: "png", source: "ai" as const, provider: "fake", model: "fake", est_cost_usd: 0 };
    },
  };
  const topics = ["linen summer outfits", "small living room decor", "meal prep checklist", "monstera care tips", "rustic wedding invitation", "budget travel europe", "home office setup", "fall nail art"];

  for (const n of [1, 10, 50, 100]) {
    it(`makes ${n} checked, varied pins`, async () => {
      const looks = { hashes: [] as string[], signatures: [] as string[] };
      const records: ReturnType<typeof imageQualityRecord>[] = [];
      for (let i = 0; i < n; i++) {
        const t = topics[i % topics.length];
        const title = `${t.replace(/\b\w/g, (c) => c.toUpperCase())}: Idea ${Math.floor(i / topics.length) + 1}`;
        const { image, brief } = await makeAiPinImage({ provider, title, scene: `a styled scene about ${t}`, kind: "macro", angle: ["How-to / tutorial", "List / roundup", "Inspiration / mood"][i % 3], art: { template: readTemplate({}), logo: null }, keyword: t, looks, maxAttempts: 2 });
        const r = imageQualityRecord(image, brief);
        expect(r.score).not.toBeNull();
        expect([r.width, r.height]).toEqual([1000, 1500]);
        records.push(r);
        if (r.hash) looks.hashes.push(r.hash);
        if (r.signature) looks.signatures.push(r.signature);
      }
      // Every pin has its own brief; a bulk run doesn't repeat one look.
      expect(new Set(records.map((r) => r.signature)).size).toBeGreaterThanOrEqual(Math.min(n, Math.ceil(n * 0.7)));
      // A picture that is still a near-duplicate of an earlier pin after its remakes is never
      // silently accepted: it is flagged for review with the reason.
      for (let i = 0; i < records.length; i++) {
        const dupOfEarlier = records.slice(0, i).some((o) => hammingHex(records[i].hash!, o.hash!) <= DUPLICATE_BITS);
        if (dupOfEarlier) {
          expect(records[i].status).toBe("needs_review");
          expect(records[i].problems.join(" ")).toMatch(/duplicate|nearly the same/);
        }
      }
    }, 120_000);
  }
});

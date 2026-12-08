import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { buildCreativeBrief, chooseStyle } from "@/lib/ai/image/brief";
import { buildImageRequest } from "@/lib/ai/image/prompt";
import { CLOUDFLARE_PIN_SIZE } from "@/lib/ai/image/cloudflare";
import { categoryFor, DUPLICATE_BITS, hammingHex, nearestHash, visualQuality } from "@/lib/brand/quality";
import { composePin, photoHash } from "@/lib/brand/compose";
import { readTemplate } from "@/lib/brand/template";
import { resolvePalette } from "@/lib/brand/design";

const meta = { layout: "paper" as const, palette: resolvePalette("ivory", "#000"), headline: "x", headlineSize: 70, lines: 2, contrast: 9 };
const goodPhoto = { sharpness: 20, brightness: 0.5, saturation: 0.3, clipped: 0.01, focus: 2.6 };

describe("creative brief", () => {
  it("chooses the style from the topic, not at random", () => {
    expect(chooseStyle({ title: "Rustic Wedding Invitation Ideas", kind: "macro" })).toBe("luxury_minimal");
    expect(chooseStyle({ title: "Weekly Meal Prep Checklist", kind: "macro" })).toBe("educational_flatlay");
    expect(chooseStyle({ title: "Small Living Room Decor on a Budget", kind: "macro" })).toBe("scandinavian_minimal");
    expect(chooseStyle({ title: "Fall Capsule Wardrobe Outfits", kind: "fashion" })).toBe("premium_editorial");
    expect(chooseStyle({ title: "Monstera Care Tips", kind: "macro", angle: "Inspiration / mood" })).toBe("modern_botanical");
  });

  it("is specific to each pin and keeps a batch varied", () => {
    const titles = Array.from({ length: 40 }, (_, i) => `Cozy Bedroom Decor Idea Number ${i}: Warm Layers`);
    const used: string[] = [];
    for (const t of titles) used.push(buildCreativeBrief({ title: t, scene: "a bedroom", kind: "macro", avoid: used }).signature);
    // 40 pins of the same topic still get many different compositions/lighting combinations.
    expect(new Set(used).size).toBeGreaterThanOrEqual(30);
  });

  it("changes the concept on a remake and carries the fixes into the prompt", () => {
    const a = buildImageRequest({ title: "Linen Summer Outfits", scene: "a woman in linen", kind: "fashion", variant: 0 });
    const b = buildImageRequest({ title: "Linen Summer Outfits", scene: "a woman in linen", kind: "fashion", variant: 1, fixes: ["Use a clearer focal point."] });
    expect(a.brief.signature).not.toBe(b.brief.signature);
    expect(b.prompt).toMatch(/Fix from the last attempt: Use a clearer focal point/);
    expect(a.prompt).toMatch(/Main subject, shown clearly and literally/);
    expect(a.prompt).not.toMatch(/"/);
  });

  it("keeps big headlines off art and invitation pins", () => {
    expect(buildCreativeBrief({ title: "Minimalist Wedding Invitation Suite", scene: "", kind: "macro" }).textOverlay).toBe("minimal");
    expect(buildCreativeBrief({ title: "How to Clean a Cast Iron Pan", scene: "", kind: "macro" }).textOverlay).toBe("headline");
  });
});

describe("native HD", () => {
  it("asks the free provider for at least 1000×1500 pixels (no upscaling)", () => {
    expect(CLOUDFLARE_PIN_SIZE.width).toBeGreaterThanOrEqual(1000);
    expect(CLOUDFLARE_PIN_SIZE.height).toBeGreaterThanOrEqual(1500);
    expect(CLOUDFLARE_PIN_SIZE.width / CLOUDFLARE_PIN_SIZE.height).toBeCloseTo(2 / 3, 3);
  });
});

describe("Visual Quality Score", () => {
  it("scores only what it measured and never counts relevance it can't see", () => {
    const q = visualQuality({ photo: goodPhoto, meta, resolution: 1, width: 1000, height: 1500, nearestDuplicate: 30 });
    expect(q.score).toBe(100);
    expect(q.measured).toBe(85);
    expect(q.categories.find((c) => c.id === "relevance")?.points).toBeNull();
    expect(q.status).toBe("ready");
    expect(q.category).toBe("Excellent");
  });

  it("flags an upscaled, blurry, low-contrast pin and asks for a remake", () => {
    const q = visualQuality({ photo: { ...goodPhoto, sharpness: 2, focus: 1.1 }, meta: { ...meta, contrast: 2, headlineSize: 40, lines: 5 }, resolution: 0.5, width: 1000, height: 1500 });
    expect(q.retry).toBe(true);
    expect(q.status).toBe("needs_review");
    expect(q.score).toBeLessThan(50);
    expect(q.problems.join(" ")).toMatch(/blurry/);
    expect(q.recommendations.join(" ")).toMatch(/focal point/);
  });

  it("treats a near-identical picture as a duplicate", () => {
    const q = visualQuality({ photo: goodPhoto, meta, resolution: 1, width: 1000, height: 1500, nearestDuplicate: DUPLICATE_BITS - 1 });
    expect(q.retry).toBe(true);
    expect(q.categories.find((c) => c.id === "originality")?.points).toBe(0);
    expect(q.problems.join(" ")).toMatch(/nearly the same/);
  });

  it("uses the agreed score bands", () => {
    expect([categoryFor(95), categoryFor(80), categoryFor(60), categoryFor(10)]).toEqual(["Excellent", "Good", "Needs Improvement", "Poor"]);
  });
});

describe("duplicate detection", () => {
  async function scene(seed: number, shift = 0) {
    const w = 512;
    const h = 768;
    const px = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        // Smooth, photo-like shapes (low frequencies), different per seed.
        const v = Math.sin((x + shift) / (40 + seed * 9)) * Math.cos(y / (55 + seed * 5)) + Math.sin((x * seed + y) / 120);
        px[i] = Math.round(128 + 60 * v);
        px[i + 1] = Math.round(128 + 50 * Math.sin(y / (30 + seed * 7)));
        px[i + 2] = Math.round(128 + 40 * Math.cos((x - y) / (70 + seed * 3)));
      }
    return sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  }

  it("finds exact and near duplicates but not different pictures", async () => {
    const a = await photoHash(await scene(2));
    const same = await photoHash(await scene(2));
    const resized = await photoHash(await sharp(await scene(2)).resize(300).jpeg({ quality: 70 }).toBuffer());
    const other = await photoHash(await scene(9));
    expect(hammingHex(a, same)).toBe(0);
    expect(hammingHex(a, resized)).toBeLessThanOrEqual(DUPLICATE_BITS);
    expect(hammingHex(a, other)).toBeGreaterThan(DUPLICATE_BITS);
    expect(nearestHash(a, [other, resized])).toBeLessThanOrEqual(DUPLICATE_BITS);
    expect(nearestHash(a, [])).toBeNull();
  });

  it("composes an sRGB 1000×1500 pin with a photo hash and measurements", async () => {
    const base = await scene(4);
    const out = await composePin({ base, title: "Cosy Winter Layers: Seasonal Edit", template: readTemplate({}), size: { width: 1000, height: 1500 } });
    const m = await sharp(Buffer.from(out.bytes)).metadata();
    expect([m.width, m.height, m.space]).toEqual([1000, 1500, "srgb"]);
    expect(out.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(out.measured.photo?.focus).toBeGreaterThan(0);
    expect(out.measured.resolution).toBeLessThan(1); // 512 px source enlarged to 1000: flagged, not called HD
  });
});

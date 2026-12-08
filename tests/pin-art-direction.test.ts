import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import sharp from "sharp";
import { buildImageRequest, shapeWords } from "@/lib/ai/image/prompt";
import { categoryDirection, DIRECTIONS, DIRECTION_LABELS, directionFor, isFashionTopic } from "@/lib/ai/image/direction";
import { nativeSize } from "@/lib/ai/image/types";
import { _parseVision } from "@/lib/ai/image/vision";
import { visualQuality } from "@/lib/brand/quality";
import { composePin } from "@/lib/brand/compose";
import { layoutFor, overlaySvg, pinSize, readTemplate, shapeLabel, sizeProblem, drawnStyle } from "@/lib/brand/template";
import { brandPinImage } from "@/lib/brand/server";

const ANGLES = ["How-to / tutorial", "List / roundup", "Inspiration / mood", "Problem → solution", "Seasonal / timely"];
const base = { title: "Chic Fall Outfits: Camel Coat and Cream Knit", scene: "a woman in a camel coat on a city street", kind: "fashion" as const, keyword: "fall outfits" };

describe("five creative directions", () => {
  it("gives the five pins of a batch five different directions", () => {
    const dirs = ANGLES.map((angle) => buildImageRequest({ ...base, angle }).brief.direction);
    expect(new Set(dirs).size).toBe(5);
    expect(dirs.sort()).toEqual(Object.values(DIRECTION_LABELS).sort());
  });

  it("moves to a new direction on a remake / Improve", () => {
    const a = buildImageRequest({ ...base, angle: ANGLES[0] }).brief.direction;
    const b = buildImageRequest({ ...base, angle: ANGLES[0], variant: 1 }).brief.direction;
    expect(a).not.toBe(b);
  });

  it("spreads no-text pins across directions too", () => {
    expect(new Set(DIRECTIONS.map((_, i) => directionFor(null, i))).size).toBe(5);
    const dirs = ANGLES.map((angle) => buildImageRequest({ ...base, angle, textMode: "no_text" }).brief.direction);
    expect(new Set(dirs).size).toBe(5);
  });
});

describe("category and editorial art direction", () => {
  it("matches the fashion category", () => {
    expect(categoryDirection("wedding guest dresses for summer")?.category).toBe("Wedding guest");
    expect(categoryDirection("easy denim jacket outfits")?.category).toBe("Denim");
    expect(categoryDirection("work outfits with a blazer")?.category).toBe("Workwear");
    expect(categoryDirection("easy braid hairstyles")?.category).toBe("Hair");
    expect(categoryDirection("gold jewelry layering")?.category).toBe("Accessories");
    expect(categoryDirection("monstera plant care")).toBeNull();
    expect(categoryDirection("fall outfits for women")?.category).toBe("Seasonal outfits");
  });

  it("doesn't treat recipes, decor or DIY as fashion (word boundaries, seasonal needs clothing)", () => {
    for (const t of ["crispy onion rings", "summer salad recipes", "home office decor ideas", "spring cleaning checklist", "what to bring on a trip", "top 10 cookie recipes", "tea bags storage hacks"]) {
      expect(isFashionTopic(t)).toBe(false);
      const p = buildImageRequest({ title: t, scene: "a scene", kind: "macro", keyword: t, angle: ANGLES[3] }).prompt;
      expect(p).not.toMatch(/model|outfit|garment|Category art direction/i);
    }
    expect(isFashionTopic("gold jewelry layering")).toBe(true);
    expect(isFashionTopic("easy braid hairstyles")).toBe(true);
  });

  it("a fashion account gets the fashion direction for every topic", () => {
    const p = buildImageRequest({ title: "Weekend Brunch Ideas", scene: "brunch", kind: "fashion", angle: ANGLES[0] }).prompt;
    expect(p).toMatch(/premium fashion editorial/);
  });

  it("adds the editorial direction, category and fashion avoid list to the prompt", () => {
    const p = buildImageRequest({ ...base, title: "Timeless Denim Styling: Straight Jeans and a White Shirt", keyword: "denim outfits", angle: ANGLES[2] }).prompt;
    expect(p).toMatch(/Creative direction: luxury fashion editorial: full-bleed/);
    expect(p).toMatch(/Category art direction \(Denim\)/);
    expect(p).toMatch(/premium fashion editorial/);
    expect(p).toMatch(/duplicated accessories/);
    expect(p).toMatch(/absolutely no text/);
  });

  it("keeps the generic copy ban: no 'worth saving' in the art direction", () => {
    const p = buildImageRequest({ ...base, angle: ANGLES[1] }).prompt;
    expect(p).not.toMatch(/worth saving/i);
  });
});

describe("text or no text", () => {
  it("no-text pins draw no headline and ask for a full-frame photo", () => {
    const t = readTemplate({ text_mode: "no_text", handle: "@thestyleedits" });
    expect(drawnStyle(t)).toBe("none");
    expect(layoutFor(t, ANGLES[0], "Some Title")).toBeNull();
    const svg = overlaySvg({ width: 400, height: 600, title: "Chic Fall Outfits", template: t });
    expect(svg).not.toMatch(/<text/);
    const p = buildImageRequest({ ...base, angle: ANGLES[0], textMode: "no_text", overlay: "none" }).prompt;
    expect(p).toMatch(/is the whole pin/);
    expect(p).toMatch(/uses the full frame/);
    expect(p).not.toMatch(/headline will/);
  });

  it("text pins still get the layout and calm space for the headline", () => {
    const t = readTemplate({});
    expect(t.text_mode).toBe("text");
    expect(layoutFor(t, ANGLES[0], "Some Title")).toBe("paper");
    expect(buildImageRequest({ ...base, angle: ANGLES[0] }).prompt).toMatch(/headline will be written/);
  });
});

describe("custom pin size", () => {
  it("defaults to 1000×1500 and old templates keep it", () => {
    expect(pinSize(readTemplate({}))).toEqual({ width: 1000, height: 1500 });
    expect(pinSize(readTemplate({ style: "paper" }))).toEqual({ width: 1000, height: 1500 });
  });

  it("supports presets and a valid custom size", () => {
    expect(pinSize(readTemplate({ size: "1:2.1" }))).toEqual({ width: 1000, height: 2100 });
    expect(pinSize(readTemplate({ size: "1:1" }))).toEqual({ width: 1000, height: 1000 });
    expect(pinSize(readTemplate({ size: "custom", width: 1200, height: 1800 }))).toEqual({ width: 1200, height: 1800 });
  });

  it("rejects bad custom sizes and falls back to 1000×1500", () => {
    expect(sizeProblem(300, 450)).toMatch(/at least/);
    expect(sizeProblem(2000, 1000)).toMatch(/Too wide/);
    expect(sizeProblem(1500, 1000)).toBeNull();
    expect(sizeProblem(1000, 3000)).toMatch(/Too tall/);
    expect(sizeProblem(1000, 1500)).toBeNull();
    expect(sizeProblem(1000, 2100)).toBeNull();
    expect(sizeProblem(1000, 2200)).toMatch(/Too tall/);
    expect(pinSize(readTemplate({ size: "custom", width: 2000, height: 600 }))).toEqual({ width: 1000, height: 1500 });
    expect(readTemplate({ size: "huge" }).size).toBe("2:3");
  });

  it("asks the image model for the pin's shape at native HD", () => {
    expect(nativeSize({ width: 1000, height: 1500 })).toEqual({ width: 1024, height: 1536 });
    // Bigger custom pins ask for their own pixels (no enlarging), within the model's max side.
    expect(nativeSize({ width: 1200, height: 1800 })).toEqual({ width: 1200, height: 1808 });
    expect(nativeSize({ width: 2000, height: 3000 })).toEqual({ width: 1280, height: 1920 });
    for (const s of [{ width: 1000, height: 2100 }, { width: 1000, height: 1000 }, { width: 1080, height: 1920 }, { width: 1000, height: 1250 }]) {
      const n = nativeSize(s);
      expect(n.width % 16).toBe(0);
      expect(n.height % 16).toBe(0);
      expect(Math.max(n.width, n.height)).toBeLessThanOrEqual(1920);
      expect(Math.abs(n.height / n.width - s.height / s.width)).toBeLessThan(0.03);
    }
  });

  it("names the shape in the prompt and labels", () => {
    expect(shapeWords({ width: 1000, height: 1500 })).toBe("Vertical 2:3 portrait");
    expect(shapeWords({ width: 1000, height: 1000 })).toBe("Square 1:1");
    expect(shapeLabel({ width: 1000, height: 2100 })).toBe("1:2.1 portrait");
    expect(buildImageRequest({ ...base, size: { width: 1000, height: 1000 } }).prompt).toMatch(/^Square 1:1 photo/);
  });

  it("composes the final pin at the chosen size", async () => {
    const img = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: { r: 180, g: 150, b: 120 } } }).jpeg().toBuffer();
    const art = { template: readTemplate({ size: "1:1" }), logo: null };
    const out = await brandPinImage({ bytes: new Uint8Array(img), contentType: "image/jpeg", extension: "jpg", source: "ai", provider: "t", model: null, est_cost_usd: 0 }, "Chic Fall Outfits", art);
    const meta = await sharp(Buffer.from(out.bytes)).metadata();
    expect([meta.width, meta.height]).toEqual([1000, 1000]);
    const tall = await composePin({ base: new Uint8Array(img), title: "Chic Fall Outfits", template: readTemplate({}), size: { width: 1000, height: 2100 } });
    const m2 = await sharp(Buffer.from(tall.bytes)).metadata();
    expect([m2.width, m2.height]).toEqual([1000, 2100]);
  });
});

describe("demo placeholder fills any pin size", () => {
  it("has no black bars on square or long pins", async () => {
    const { DemoImageProvider } = await import("@/lib/ai/image/demo");
    for (const size of [{ width: 1000, height: 1000 }, { width: 1000, height: 2100 }]) {
      const raw = await new DemoImageProvider().generate("a camel coat outfit on a city street", size);
      const art = { template: readTemplate({ size: size.height === 1000 ? "1:1" : "1:2.1", text_mode: "no_text" }), logo: null };
      const out = await brandPinImage(raw, "Chic Fall Outfits", art, { demo: true });
      const { data, info } = await sharp(Buffer.from(out.bytes)).raw().toBuffer({ resolveWithObject: true });
      for (const [x, y] of [[2, 2], [info.width - 3, 2], [2, info.height - 3], [info.width - 3, info.height - 3]]) {
        const i = (y * info.width + x) * info.channels;
        expect(data[i] + data[i + 1] + data[i + 2]).toBeGreaterThan(60);
      }
      expect(info.height / info.width).toBeCloseTo(size.height / size.width, 1);
    }
  });
});

describe("creative director quality check", () => {
  const photo = { sharpness: 20, brightness: 0.5, saturation: 0.3, clipped: 0.01, focus: 2.6 };
  const vision = { relevance: 9, composition: 8, subject_clear: true, artifacts: [], text_in_image: false, seen: "a woman in a camel coat" };

  it("is left for a person when there is no vision check", () => {
    const q = visualQuality({ photo, meta: null, width: 1000, height: 1500 });
    expect(q.categories.find((c) => c.id === "editorial")?.points).toBeNull();
  });

  it("scores the editorial verdict and passes on the director's note", () => {
    const good = visualQuality({ photo, meta: null, width: 1000, height: 1500, vision: { ...vision, editorial: 9 } });
    expect(good.categories.find((c) => c.id === "editorial")?.points).toBe(10);
    const weak = visualQuality({ photo, meta: null, width: 1000, height: 1500, vision: { ...vision, editorial: 4, director_note: "Use softer daylight and a cleaner backdrop." } });
    expect(weak.categories.find((c) => c.id === "editorial")?.points).toBe(3);
    expect(weak.problems.join(" ")).toMatch(/premium editorial/);
    expect(weak.recommendations).toContain("Use softer daylight and a cleaner backdrop.");
  });

  it("reads the new vision fields and still accepts older replies", () => {
    const base = { relevance: 8, composition: 7, subject_clear: true, artifacts: [], text_in_image: false, seen: "x", alt_text: "y" };
    expect(_parseVision(JSON.stringify(base))?.editorial).toBeUndefined();
    expect(_parseVision(JSON.stringify({ ...base, editorial: "8", director_note: "More negative space." }))).toMatchObject({ editorial: 8, director_note: "More negative space." });
  });
});

describe("image matches the title", () => {
  it("puts the title subject first and keeps the prompt short", () => {
    const p = buildImageRequest({ title: "10 Cozy Fall Outfits With Trench Coats", scene: "a woman in a beige trench coat", kind: "fashion", keyword: "fall outfits", textMode: "no_text" }).prompt;
    expect(p.split("\n")[0]).toMatch(/cozy fall outfits with trench coats/);
    expect(p).toMatch(/Main subject, shown clearly and literally/);
    expect(p.split(/\s+/).length).toBeLessThan(380);
  });

  it("never turns a cozy outfit into an interior or a macro shot", () => {
    for (let v = 0; v < 6; v++) {
      const r = buildImageRequest({ title: "Cozy Fall Outfits for Women", scene: "a woman in a knit sweater", kind: "fashion", variant: v });
      expect(r.prompt).not.toMatch(/Scandinavian minimalist interior|macro-style|overhead top-down|tight close-up/);
    }
  });

  it("a recipe in a fashion account shows the food, not a model", () => {
    const p = buildImageRequest({ title: "Easy Pumpkin Soup Recipe", scene: "a bowl of pumpkin soup", kind: "fashion" }).prompt;
    expect(p).not.toMatch(/fashion editorial|realistic model|outfit/i);
  });
});

describe("landscape 16:9", () => {
  it("allows 1600 × 900 and names it landscape", async () => {
    const { sizeProblem, PIN_SIZES, pinSize } = await import("@/lib/brand/template");
    expect(PIN_SIZES["16:9"]).toMatchObject({ width: 1600, height: 900 });
    expect(sizeProblem(1600, 900)).toBeNull();
    expect(sizeProblem(2000, 900)).toMatch(/16:9/);
    expect(pinSize({ size: "16:9", width: 1600, height: 900 })).toEqual({ width: 1600, height: 900 });
    expect(shapeWords({ width: 1600, height: 900 })).toBe("Wide 16:9 landscape");
  });
});

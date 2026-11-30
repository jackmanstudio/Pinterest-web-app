import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { buildSeoRows, CSV_COLUMNS, exportFileName, isGenerating, seoRowsToCsv } from "@/lib/export/seo";
import { buildSeoPdf } from "@/lib/export/pdf";
import { parseCsv } from "@/lib/tools/csv";
import { autoFixDraft } from "@/lib/drafts/autofix";
import type { Category, PinDraft } from "@/lib/types";

const NOW = new Date("2026-11-30T10:00:00Z");
const cats: Category[] = [
  { id: "c1", name: "Home Decor", parent_id: null },
  { id: "c2", name: "Living Room", parent_id: "c1" },
];

function pin(i: number, over: Partial<PinDraft> = {}): PinDraft {
  return {
    id: `p${i}`,
    workspace_id: "w",
    category_id: "c2",
    batch_id: "b1",
    idea: "small living room decor ideas",
    angle: "Tips",
    concept: "",
    title: `Small Living Room Decor Ideas That Make ${i} Square Metres Feel Bigger`,
    description: "Small living room decor ideas: a pale rug, a slim sofa and one tall mirror open up a tight room. Save these layouts for your next weekend refresh.",
    tags: ["small living room decor", "living room ideas", "apartment decor", "neutral living room"],
    alt_text: "Bright small living room with a slim beige sofa, round mirror and pale jute rug",
    image_prompt: "",
    image_status: "ready",
    image_path: "path/x.jpg",
    image_source: "ai",
    status: "draft",
    link: "https://example.com/small-living-room",
    board_id: null,
    board_name: null,
    review_note: null,
    approved_at: null,
    scheduled_for: null,
    published_at: null,
    external_pin_id: null,
    source: "ai",
    created_at: "2026-11-29T10:00:00Z",
    updated_at: "2026-11-29T10:00:00Z",
    ...over,
  };
}

const ctx = { categories: cats, publishTimes: ["09:00", "19:00"], timezone: "Asia/Karachi", now: NOW, imageUrls: { p1: "https://cdn.example.com/p1.png?token=a,b" } };

describe("SEO rows", () => {
  it("fills every SEO field from the saved pin", () => {
    const [r] = buildSeoRows([pin(1)], ctx);
    expect(r.original_title).toBe("small living room decor ideas");
    expect(r.primary_keyword).toBe("small living room decor");
    expect(r.secondary_keywords).not.toContain("small living room decor");
    expect(r.secondary_keywords.length).toBeGreaterThanOrEqual(3);
    expect(r.board).toBe("Home Decor › Living Room");
    expect(r.image_filename).toMatch(/^Small-Living-Room-Decor-Ideas.*\.png$/);
    expect(r.image_url).toBe("https://cdn.example.com/p1.png?token=a,b");
    expect(r.seo_score).toBeGreaterThan(0);
    expect(r.status).toBe("Draft");
    // 10:00 UTC = 15:00 Karachi, so the next free slot is 19:00 the same day.
    expect([r.publish_date, r.publish_time, r.timezone, r.schedule_note]).toEqual(["2026-11-30", "19:00", "Asia/Karachi", "Suggested (next free posting time)"]);
  });

  it("gives unscheduled pins different times and keeps scheduled ones", () => {
    const rows = buildSeoRows([pin(1, { scheduled_for: "2026-11-30T14:00:00Z", status: "scheduled" }), pin(2), pin(3)], ctx);
    expect(rows[0]).toMatchObject({ publish_date: "2026-11-30", publish_time: "19:00", schedule_note: "Scheduled" });
    // 19:00 today is taken by the scheduled pin.
    expect(rows.slice(1).map((r) => `${r.publish_date} ${r.publish_time}`)).toEqual(["2026-12-01 09:00", "2026-12-01 19:00"]);
  });

  it("uses a planned board when the pin has none, and its own board first", () => {
    const plans = [{ draft_id: "p1", board_id: "b", board_name: "Cozy Homes", category: null, reason: null, method: "rule" as const, confidence: null }];
    expect(buildSeoRows([pin(1)], { ...ctx, boardPlans: plans })[0].board).toBe("Cozy Homes");
    expect(buildSeoRows([pin(1, { board_name: "My Board" })], { ...ctx, boardPlans: plans })[0].board).toBe("My Board");
  });

  it("handles missing optional fields without inventing data", () => {
    const [r] = buildSeoRows([pin(1, { link: null, tags: [], alt_text: "", image_status: "not_generated", image_path: null, category_id: null })], { categories: [], now: NOW });
    expect(r.destination_url).toBe("");
    expect(r.image_filename).toBe("");
    expect(r.image_url).toBe("");
    expect(r.board).toBe("");
    expect(r.publish_date).toBe("");
    expect(r.alt_text).toBe("");
    expect(r.seo_score).toBeLessThan(100);
  });

  it("reflects the latest score after the automatic fix is saved", () => {
    const weak = pin(1, { title: "living room", description: "nice", alt_text: "" });
    const before = buildSeoRows([weak], ctx)[0].seo_score;
    const fix = autoFixDraft(weak, weak.link, { idea: weak.idea, today: NOW });
    const after = buildSeoRows([{ ...weak, ...fix.content, link: fix.link }], ctx)[0];
    expect(after.seo_score).toBeGreaterThan(before);
    expect(after.seo_title).toBe(fix.content.title);
  });

  it("marks pins that are still generating", () => {
    expect(isGenerating(pin(1, { image_status: "pending" }))).toBe(true);
    expect(isGenerating(pin(1))).toBe(false);
  });
});

describe("CSV export", () => {
  const nasty = pin(1, {
    idea: 'Eid "Mubarak", outfits',
    title: 'Eid Outfits: "Green, Gold" & More — 2026',
    description: "Line one,\nline two with “quotes”, commas and émojis 🎉\r\nلباس عید کے لیے",
    tags: ["=SUM(A1)", "eid, outfits", "عید"],
    alt_text: "+danger",
  });

  it("has one row per pin and one column per field", () => {
    for (const n of [1, 10, 100]) {
      const csv = seoRowsToCsv(buildSeoRows(Array.from({ length: n }, (_, i) => pin(i)), ctx));
      const table = parseCsv(csv);
      expect(table.length).toBe(n + 1);
      expect(table[0]).toEqual(CSV_COLUMNS.map((c) => c.label));
      for (const row of table) expect(row.length).toBe(CSV_COLUMNS.length);
    }
  });

  it("escapes commas, quotes, new lines and keeps Unicode", () => {
    const csv = seoRowsToCsv(buildSeoRows([nasty], ctx));
    const [header, row] = parseCsv(csv);
    const col = (label: string) => row[header.indexOf(label)];
    expect(col("SEO title")).toBe('Eid Outfits: "Green, Gold" & More — 2026');
    expect(col("Original title")).toBe('Eid "Mubarak", outfits');
    expect(col("SEO description")).toBe("Line one,\nline two with “quotes”, commas and émojis 🎉\r\nلباس عید کے لیے");
    // Formula-looking cells are neutralised so spreadsheets don't run them.
    expect(col("Tags")).toBe("'=SUM(A1), eid, outfits, عید");
    expect(col("Alt text")).toBe("'+danger");
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("names files clearly", () => {
    expect(exportFileName("csv", NOW)).toBe("pins-seo-export-2026-11-30.csv");
    expect(exportFileName("pdf", NOW, "eid-batch")).toBe("pins-seo-report-eid-batch-2026-11-30.pdf");
  });
});

describe("PDF report", () => {
  const jpg = async () => new Uint8Array(await sharp({ create: { width: 200, height: 300, channels: 3, background: "#c96" } }).jpeg().toBuffer());

  it.each([1, 10, 100])("builds an A4 report for %i pins with images and page numbers", async (n) => {
    const drafts = Array.from({ length: n }, (_, i) => pin(i));
    const img = await jpg();
    const images = Object.fromEntries(drafts.map((d) => [d.id, { bytes: img, type: "jpg" as const }]));
    const bytes = await buildSeoPdf(buildSeoRows(drafts, ctx), { account: "Home", now: NOW, images });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(Math.ceil(n / 3));
    const { width, height } = doc.getPage(0).getSize();
    expect([Math.round(width), Math.round(height)]).toEqual([595, 842]);
    expect(doc.getTitle()).toBe("Pin SEO report");
  }, 60_000);

  it("handles long text, special characters and missing images without failing", async () => {
    const long = "Long description with many words ".repeat(15).trim() + ".";
    const rows = buildSeoRows(
      [
        pin(1, { description: long, tags: Array.from({ length: 10 }, (_, i) => `very long keyword phrase number ${i}`), link: "https://example.com/" + "x".repeat(300) }),
        pin(2, { title: "Eid Outfits — “Green & Gold” ✨", description: "عید کے لیے سبز اور سنہری لباس", image_status: "failed", image_path: null }),
        pin(3, { link: null, tags: [], alt_text: "", image_status: "not_generated", image_path: null }),
      ],
      ctx,
    );
    const bytes = await buildSeoPdf(rows, { now: NOW, images: { p1: { bytes: new Uint8Array([1, 2, 3]), type: "jpg" } }, notes: ["1 pin is still generating and was left out."] });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it("draws text the built-in font can't show with the renderer", async () => {
    const png = new Uint8Array(await sharp({ create: { width: 30, height: 10, channels: 4, background: "#0000" } }).png().toBuffer());
    const seen: string[] = [];
    const rows = buildSeoRows([pin(1, { description: "لباس عید کے لیے" })], ctx);
    await buildSeoPdf(rows, { now: NOW, renderText: async (t) => (seen.push(t), { bytes: png, width: 100, height: 14 }) });
    expect(seen).toContain("لباس عید کے لیے");
  });

  it("an empty export still makes a valid file", async () => {
    expect((await PDFDocument.load(await buildSeoPdf([], { now: NOW }))).getPageCount()).toBe(1);
  });
});

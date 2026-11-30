import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import type { PinSeoRow } from "./seo";

/** A pin image ready to embed (already resized in the browser). */
export interface PdfImage {
  bytes: Uint8Array;
  type: "jpg" | "png";
}

/** Text drawn as a picture (PNG), sized in PDF points. */
export interface TextImage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

export type TextRenderer = (text: string, o: { size: number; width: number; bold: boolean; color: string }) => Promise<TextImage | null>;

export interface PdfOptions {
  title?: string;
  account?: string;
  now?: Date;
  /** Image per pin id. Missing/null → a "no image" box. */
  images?: Record<string, PdfImage | null | undefined>;
  /**
   * Draws text the built-in PDF font can't show (Urdu, Arabic, Hindi, emoji…) as a picture,
   * so it is never lost or garbled. Browser only; without it those characters become "?".
   */
  renderText?: TextRenderer;
  /** Short lines under the report header, e.g. which pins were left out and why. */
  notes?: string[];
}

// A4 in points.
const W = 595.28;
const H = 841.89;
const M = 40;
const TOP = H - M;
const BOTTOM = M + 24; // room for the footer
const IMG_W = 140;
const IMG_H = 210;
const GAP = 16;
const TX = M + IMG_W + GAP;
const TW = W - M - TX;

const INK = rgb(0.11, 0.1, 0.13);
const MUTED = rgb(0.42, 0.42, 0.47);
const LINE = rgb(0.87, 0.87, 0.9);
const SOFT = rgb(0.965, 0.96, 0.975);
const ACCENT = rgb(0.9, 0, 0.14);

const scoreColor = (s: number): RGB => (s >= 85 ? rgb(0.05, 0.55, 0.33) : s >= 65 ? rgb(0.1, 0.42, 0.75) : s >= 40 ? rgb(0.78, 0.5, 0.02) : rgb(0.8, 0.12, 0.16));

const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[​-‍⁠﻿]/g, "").trim();

function encodable(font: PDFFont, s: string): boolean {
  try {
    font.encodeText(s);
    return true;
  } catch {
    return false;
  }
}

/** Replaces characters the standard font can't encode with "?" (only used when no renderer is given). */
function encodeSafe(font: PDFFont, s: string): string {
  if (encodable(font, s)) return s;
  return [...s].map((ch) => (encodable(font, ch) ? ch : "?")).join("");
}

/** Word-wraps text to `width`, breaking words that are longer than a line (URLs, long tags). */
export function wrapText(text: string, font: PDFFont, size: number, width: number, firstWidth = width): string[] {
  const out: string[] = [];
  const room = () => (out.length === 0 ? firstWidth : width);
  for (const para of text.split("\n")) {
    const words = para.split(/ +/).filter(Boolean);
    if (!words.length) {
      out.push("");
      continue;
    }
    let line = "";
    const fits = (s: string) => font.widthOfTextAtSize(s, size) <= room();
    for (let word of words) {
      const next = line ? `${line} ${word}` : word;
      if (fits(next)) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      line = "";
      while (!fits(word)) {
        let cut = word.length - 1;
        while (cut > 1 && !fits(word.slice(0, cut))) cut--;
        if (cut <= 1 && out.length === 0 && firstWidth < width) {
          out.push(""); // nothing fits beside the label: start on the next line
          continue;
        }
        out.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      line = word;
    }
    if (line) out.push(line);
  }
  return out;
}

interface Field {
  label: string;
  value: string;
  bold?: boolean;
  size?: number;
  /** Shown in grey when the value is empty. */
  empty?: string;
  /** Label on the same line as the value (short fields), instead of above it. */
  inline?: boolean;
}

type Block =
  | { kind: "label"; text: string }
  | { kind: "lines"; lines: string[]; size: number; bold: boolean; color: RGB; lead?: string }
  | { kind: "pic"; img: TextImage };

const LABEL_SIZE = 7.5;
const lh = (size: number) => size * 1.38;
const blockHeight = (b: Block) => (b.kind === "label" ? lh(LABEL_SIZE) + 1 : b.kind === "pic" ? b.img.height + 2 : b.lines.length * lh(b.size));

/** Builds the A4 SEO report: header, then one section per pin (image left, SEO fields right), page numbers. */
export async function buildSeoPdf(rows: PinSeoRow[], o: PdfOptions = {}): Promise<Uint8Array> {
  const now = o.now ?? new Date();
  const title = o.title ?? "Pin SEO report";
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setSubject("SEO titles, descriptions, keywords, alt text and schedule for each pin");
  doc.setCreator("Pin AI Studio");
  doc.setProducer("Pin AI Studio");
  doc.setCreationDate(now);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page: PDFPage = doc.addPage([W, H]);
  let y = TOP;
  const newPage = () => {
    page = doc.addPage([W, H]);
    y = TOP;
  };
  const text = (s: string, x: number, yy: number, size: number, f: PDFFont, color: RGB = INK) =>
    page.drawText(encodeSafe(f, s), { x, y: yy, size, font: f, color });

  /** Turns a field into drawable blocks; text the font can't show becomes a picture. */
  const toBlocks = async (f: Field, width: number): Promise<Block[]> => {
    const size = f.size ?? 9.5;
    const f2 = f.bold ? bold : font;
    const lead = `${f.label}: `;
    const leadW = bold.widthOfTextAtSize(lead, size);
    const v = clean(f.value);
    const out: Block[] = f.inline ? [] : [{ kind: "label", text: f.label.toUpperCase() }];
    if (!v) {
      out.push({ kind: "lines", lines: [f.empty ?? "Not set"], size, bold: false, color: MUTED, lead: f.inline ? lead : undefined });
      return out;
    }
    if (!encodable(f2, v.replace(/\n/g, " ")) && o.renderText) {
      const img = await o.renderText(v, { size, width, bold: Boolean(f.bold), color: "#1c1a21" }).catch(() => null);
      if (img) {
        if (f.inline) out.push({ kind: "label", text: f.label.toUpperCase() });
        out.push({ kind: "pic", img });
        return out;
      }
    }
    out.push({
      kind: "lines",
      lines: wrapText(encodeSafe(f2, v), f2, size, width, f.inline ? width - leadW : width),
      size,
      bold: Boolean(f.bold),
      color: INK,
      lead: f.inline ? lead : undefined,
    });
    return out;
  };

  const drawBlock = async (b: Block, x: number) => {
    if (b.kind === "label") {
      y -= lh(LABEL_SIZE);
      text(b.text, x, y + 2, LABEL_SIZE, bold, MUTED);
      y -= 1;
    } else if (b.kind === "pic") {
      const png = await doc.embedPng(b.img.bytes);
      y -= b.img.height;
      page.drawImage(png, { x, y, width: b.img.width, height: b.img.height });
      y -= 2;
    }
  };

  // ---- Report header -----------------------------------------------------------
  const scores = rows.map((r) => r.seo_score);
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
  page.drawRectangle({ x: M, y: y - 4, width: 36, height: 4, color: ACCENT });
  y -= 30;
  text(title, M, y, 22, bold);
  y -= 18;
  const stamp = now.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const sub = [o.account, `Exported ${stamp}`, `${rows.length} ${rows.length === 1 ? "pin" : "pins"}`, rows.length ? `Average SEO score ${avg}/100` : ""].filter(Boolean).join("  ·  ");
  for (const l of wrapText(encodeSafe(font, sub), font, 10, W - 2 * M)) {
    text(l, M, y, 10, font, MUTED);
    y -= 14;
  }
  for (const n of o.notes ?? []) {
    for (const l of wrapText(encodeSafe(font, n), font, 9, W - 2 * M - 16)) {
      text(l, M + 8, y, 9, font, rgb(0.6, 0.35, 0));
      y -= 12;
    }
  }
  y -= 6;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: LINE });
  y -= 18;
  if (!rows.length) text("No pins to show.", M, y, 11, font, MUTED);

  // ---- One section per pin ---------------------------------------------------
  for (const [i, r] of rows.entries()) {
    const fields: Field[] = [
      { label: "SEO title", value: r.seo_title, bold: true, size: 12, empty: "No title" },
      { label: "Original title", value: r.original_title, inline: true },
      { label: "SEO description", value: r.seo_description },
      { label: "Primary keyword", value: r.primary_keyword, inline: true },
      { label: "Secondary keywords", value: r.secondary_keywords.join(", ") },
      { label: "Tags", value: r.tags.join(", ") },
      { label: "Alt text", value: r.alt_text },
      { label: "Destination URL", value: r.destination_url, empty: "No link", inline: true },
      { label: "Recommended board", value: r.board, inline: true },
      {
        label: "Publishing schedule",
        value: r.publish_date ? `${r.publish_date} at ${r.publish_time} (${r.timezone})${r.schedule_note ? ` · ${r.schedule_note}` : ""}` : "",
        empty: "No posting times set",
        inline: true,
      },
      { label: "Image file", value: r.image_filename, empty: r.image_status === "Failed" ? "Image failed" : "No image", inline: true },
    ];
    const blocks: Block[] = [];
    for (const f of fields) {
      blocks.push(...(await toBlocks(f, TW)));
      blocks.push({ kind: "lines", lines: [""], size: 2.2, bold: false, color: INK }); // small gap
    }
    const textH = blocks.reduce((s, b) => s + blockHeight(b), 0);
    const HEADER = 26;
    // Keep a pin together: start it on a new page when it doesn't fit here but would on a fresh one.
    // A pin taller than a whole page starts here if its header, image and first lines fit, and flows on.
    const whole = HEADER + 4 + Math.max(IMG_H, textH);
    const fitsFresh = TOP - whole >= BOTTOM;
    if (y - whole < BOTTOM && (fitsFresh || y - (HEADER + Math.min(IMG_H, textH) + 6) < BOTTOM) && y < TOP) newPage();

    // Header bar: pin number + status, score on the right.
    page.drawRectangle({ x: M, y: y - 20, width: W - 2 * M, height: 22, color: SOFT });
    text(`Pin ${i + 1} of ${rows.length}`, M + 8, y - 13, 9.5, bold);
    const statusText = encodeSafe(font, `${r.status} · ${r.image_status === "Ready" ? "image ready" : r.image_status.toLowerCase()}`);
    text(statusText, M + 8 + bold.widthOfTextAtSize(`Pin ${i + 1} of ${rows.length}`, 9.5) + 10, y - 13, 9, font, MUTED);
    const sc = `SEO score ${r.seo_score}/100 · ${r.score_label}`;
    const scW = bold.widthOfTextAtSize(sc, 9.5);
    page.drawCircle({ x: W - M - 8 - scW - 9, y: y - 9.5, size: 3.5, color: scoreColor(r.seo_score) });
    text(sc, W - M - 8 - scW, y - 13, 9.5, bold, scoreColor(r.seo_score));
    y -= HEADER + 4;

    // Image (or a placeholder) on the left.
    const imgTop = y;
    const pageOfImage = page;
    const pic = o.images?.[r.id];
    let embedded: PDFImage | null = null;
    if (pic) {
      try {
        embedded = pic.type === "png" ? await doc.embedPng(pic.bytes) : await doc.embedJpg(pic.bytes);
      } catch {
        embedded = null;
      }
    }
    if (embedded) {
      const scale = Math.min(IMG_W / embedded.width, IMG_H / embedded.height);
      const w = embedded.width * scale;
      const h = embedded.height * scale;
      page.drawRectangle({ x: M, y: imgTop - IMG_H, width: IMG_W, height: IMG_H, color: SOFT });
      page.drawImage(embedded, { x: M + (IMG_W - w) / 2, y: imgTop - (IMG_H + h) / 2, width: w, height: h });
    } else {
      page.drawRectangle({ x: M, y: imgTop - IMG_H, width: IMG_W, height: IMG_H, color: SOFT, borderColor: LINE, borderWidth: 0.8 });
      const t = r.image_status === "Failed" ? "Image failed" : r.image_status === "Ready" ? "Image unavailable" : "No image yet";
      text(t, M + (IMG_W - font.widthOfTextAtSize(t, 9)) / 2, imgTop - IMG_H / 2, 9, font, MUTED);
    }

    // SEO fields on the right, flowing onto the next page when long.
    let continued = false;
    for (const b of blocks) {
      if (b.kind === "lines") {
        for (const [li, l] of b.lines.entries()) {
          if (y - lh(b.size) < BOTTOM) {
            newPage();
            continued = true;
            text(encodeSafe(font, `Pin ${i + 1} (continued)`), TX, y - 9, 8.5, bold, MUTED);
            y -= 18;
          }
          y -= lh(b.size);
          const base = y + b.size * 0.3;
          if (li === 0 && b.lead) {
            text(b.lead, TX, base, b.size, bold, MUTED);
            if (l) text(l, TX + bold.widthOfTextAtSize(b.lead, b.size), base, b.size, b.bold ? bold : font, b.color);
          } else if (l) text(l, TX, base, b.size, b.bold ? bold : font, b.color);
        }
      } else {
        if (y - blockHeight(b) < BOTTOM) {
          newPage();
          continued = true;
          text(encodeSafe(font, `Pin ${i + 1} (continued)`), TX, y - 9, 8.5, bold, MUTED);
          y -= 18;
        }
        await drawBlock(b, TX);
      }
    }
    if (!continued && page === pageOfImage) y = Math.min(y, imgTop - IMG_H);
    y -= 14;
    if (i < rows.length - 1 && y - 10 > BOTTOM) {
      page.drawLine({ start: { x: M, y: y + 4 }, end: { x: W - M, y: y + 4 }, thickness: 0.6, color: LINE });
      y -= 12;
    }
  }

  // ---- Footer with page numbers ------------------------------------------------
  const pages = doc.getPages();
  const day = now.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  pages.forEach((p, n) => {
    const label = `Page ${n + 1} of ${pages.length}`;
    p.drawLine({ start: { x: M, y: M + 12 }, end: { x: W - M, y: M + 12 }, thickness: 0.5, color: LINE });
    p.drawText(encodeSafe(font, `${title} · ${day}`), { x: M, y: M, size: 8, font, color: MUTED });
    p.drawText(label, { x: W - M - font.widthOfTextAtSize(label, 8), y: M, size: 8, font, color: MUTED });
  });
  return doc.save();
}

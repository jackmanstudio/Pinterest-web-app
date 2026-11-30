"use client";
import type { PdfImage, TextImage } from "./pdf";

const toBytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

function canvasBlob(c: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not draw"))), type, quality));
}

/**
 * Downloads a pin image and shrinks it to a print-friendly JPEG (≈450 px wide),
 * so a 100-pin report stays a few MB. Returns null when the image can't be read.
 */
export async function loadPinImage(url: string, maxWidth = 450): Promise<PdfImage | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, maxWidth / bmp.width);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#fff"; // transparent PNGs get a white background, like on a pin
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return { bytes: await toBytes(await canvasBlob(c, "image/jpeg", 0.82)), type: "jpg" };
  } catch {
    return null;
  }
}

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

/**
 * Draws text the PDF's built-in font can't show (Urdu, Arabic, Hindi, emoji…) with the
 * browser's own fonts, which shape and join letters correctly. Width/height are in PDF points.
 */
export async function renderTextImage(text: string, o: { size: number; width: number; bold: boolean; color: string }): Promise<TextImage | null> {
  const SCALE = 3;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  // Paragraph direction from the first letter, like dir="auto": "Eid Outfits: عید…" stays left-to-right.
  const first = text.match(/\p{L}/u)?.[0] ?? "";
  const rtl = RTL.test(first);
  const arabicScript = RTL.test(text);
  const font = `${o.bold ? "600 " : ""}${o.size * SCALE}px ${arabicScript ? '"Noto Naskh Arabic", "Noto Nastaliq Urdu", "Segoe UI", Tahoma, ' : ""}system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif`;
  ctx.font = font;
  const maxW = o.width * SCALE;
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= maxW || !line) line = next;
      else {
        lines.push(line);
        line = word;
      }
      // A single word wider than the column (a long link): break it by characters.
      while (ctx.measureText(line).width > maxW && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > maxW) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  const lineH = o.size * (arabicScript ? 1.9 : 1.45) * SCALE;
  c.width = Math.ceil(maxW);
  c.height = Math.ceil(lines.length * lineH + o.size * 0.4 * SCALE);
  ctx.font = font; // resizing the canvas resets its state
  ctx.fillStyle = o.color;
  ctx.textBaseline = "alphabetic";
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textAlign = rtl ? "right" : "left";
  lines.forEach((l, i) => ctx.fillText(l, rtl ? c.width : 0, (i + 1) * lineH - lineH * 0.28));
  return { bytes: await toBytes(await canvasBlob(c, "image/png")), width: c.width / SCALE, height: c.height / SCALE };
}

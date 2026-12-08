import type { DesignMeta } from "./template";
import type { PhotoStats } from "./check";

/**
 * Visual Quality Score (0-100). A separate score from SEO, and nothing to do with
 * Pinterest's ranking: it only says how well-made the picture is. Every point comes
 * from a measurement made by code on the finished pin. A category that code can't
 * measure (whether the picture matches the title) is listed as "needs a look" and
 * left out of the score instead of being guessed, so the score is never padded.
 */

export type QualityCategoryId = "resolution" | "composition" | "hierarchy" | "relevance" | "colour" | "typography" | "mobile" | "originality" | "editorial";

export interface QualityCategory {
  id: QualityCategoryId;
  label: string;
  max: number;
  /** Null when this wasn't measured (see `note`). */
  points: number | null;
  note: string;
}

export interface VisualQuality {
  score: number;
  category: "Excellent" | "Good" | "Needs Improvement" | "Poor";
  /** Points that were actually measured (out of 100). */
  measured: number;
  categories: QualityCategory[];
  problems: string[];
  recommendations: string[];
  /** True when a new image is worth making (blurry, dark, duplicate, unreadable…). */
  retry: boolean;
  /** "ready" = passes every measured check; "needs_review" = a person should look before publishing. */
  status: "ready" | "needs_review";
  /** Closest other pin (bits different out of 64; 0 = identical). */
  nearestDuplicate: number | null;
  width: number;
  height: number;
}

export interface QualityInput {
  photo: PhotoStats | null;
  meta: DesignMeta | null;
  /** Source pixels per pin pixel across the width (1 = native HD, below 1 = enlarged). */
  resolution?: number;
  width: number;
  height: number;
  /** Hamming distance to the most similar other pin in this batch/account. */
  nearestDuplicate?: number | null;
  /** True when this pin carries only a small caption on purpose (art, invitations, products). */
  minimalText?: boolean;
  /** What a vision model saw (relevance, artifacts, painted text); null when it's off or failed. */
  vision?: { relevance: number; composition: number; subject_clear: boolean; artifacts: string[]; text_in_image: boolean; seen: string; editorial?: number; director_note?: string } | null;
}

/** At or below this many differing bits (of 64), two pictures are treated as duplicates. */
export const DUPLICATE_BITS = 6;

export function hammingHex(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

/** Distance to the closest hash in `others` (null when there's nothing to compare). */
export function nearestHash(hash: string | null, others: (string | null | undefined)[]): number | null {
  if (!hash) return null;
  let best: number | null = null;
  for (const o of others) if (o && o.length === hash.length) best = Math.min(best ?? 64, hammingHex(hash, o));
  return best;
}

export function categoryFor(score: number): VisualQuality["category"] {
  return score >= 90 ? "Excellent" : score >= 75 ? "Good" : score >= 50 ? "Needs Improvement" : "Poor";
}

export function visualQuality(q: QualityInput): VisualQuality {
  const cats: QualityCategory[] = [];
  const problems: string[] = [];
  const recs: string[] = [];
  const p = q.photo;
  const meta = q.meta;

  // 1. Resolution and sharpness (15).
  if (p || q.resolution !== undefined) {
    const r = q.resolution ?? 1;
    const resPts = r >= 0.98 ? 7 : r >= 0.85 ? 5 : r >= 0.6 ? 2 : 0;
    const sharpPts = !p ? 8 : p.sharpness >= 7 ? 8 : p.sharpness >= 4 ? 4 : 0;
    if (resPts < 7) problems.push(r >= 0.98 ? "" : `The source image was enlarged ${(1 / r).toFixed(2)}× to fit ${q.width}×${q.height}, so it isn't native HD.`);
    if (p && sharpPts < 8) problems.push(p.sharpness >= 4 ? "The photo is a little soft." : "The photo looks blurry.");
    if (resPts + sharpPts < 12) recs.push("Make a new image at native HD with a sharp, in-focus subject.");
    cats.push({ id: "resolution", label: "Resolution and sharpness", max: 15, points: resPts + sharpPts, note: `${q.width}×${q.height}${r >= 0.98 ? ", native HD" : `, enlarged ${(1 / r).toFixed(2)}×`}${p ? `, sharpness ${p.sharpness.toFixed(1)}` : ""}` });
  }

  // 2. Composition (15): is there one clear focal point, and is the light balanced?
  if (p) {
    const f = p.focus ?? 1.6;
    const focusPts = f >= 2.2 ? 10 : f >= 1.6 ? 7 : f >= 1.25 ? 4 : 1;
    const expOk = p.brightness >= 0.14 && p.brightness <= 0.88 && p.clipped < 0.18;
    const expPts = expOk ? 5 : p.clipped > 0.35 || p.brightness < 0.08 || p.brightness > 0.95 ? 0 : 2;
    if (focusPts < 7) {
      problems.push("No clear focal point: detail is spread evenly across the picture.");
      recs.push("Use a clearer focal point: one subject, closer, with a softer background.");
    }
    if (!expOk) {
      problems.push(p.brightness < 0.14 ? "The photo is very dark." : p.brightness > 0.88 ? "The photo is very bright." : "Parts of the photo are blown out or crushed.");
      recs.push("Use softer, more even light.");
    }
    cats.push({ id: "composition", label: "Composition", max: 15, points: focusPts + expPts, note: `Focal clarity ${f.toFixed(1)} (2+ is a clear subject); estimated by code` });
  }

  // 3. Visual hierarchy (15): headline size, line count, separation from the photo.
  if (meta) {
    const sizePts = meta.headlineSize >= 64 ? 8 : meta.headlineSize >= 50 ? 6 : meta.headlineSize >= 44 ? 3 : 0;
    const linePts = meta.lines <= 3 ? 4 : meta.lines === 4 ? 2 : 0;
    const sepPts = meta.contrast >= 4.5 ? 3 : meta.contrast >= 3 ? 2 : 0;
    if (sizePts + linePts < 8) {
      problems.push(`The headline is small or long (${Math.round(meta.headlineSize)}px on ${meta.lines} lines).`);
      recs.push("Simplify the text overlay: a shorter headline reads bigger.");
    }
    cats.push({ id: "hierarchy", label: "Visual hierarchy", max: 15, points: sizePts + linePts + sepPts, note: `${meta.layout} layout, headline ${Math.round(meta.headlineSize)}px on ${meta.lines} line${meta.lines === 1 ? "" : "s"}` });
  } else if (p && q.minimalText) {
    const f = p.focus ?? 1.6;
    cats.push({ id: "hierarchy", label: "Visual hierarchy", max: 15, points: f >= 2.2 ? 15 : f >= 1.6 ? 11 : 6, note: "Image-led pin (small caption by design): judged by the focal point" });
  }

  // 4. Relevance (15): only scored when a vision model looked at the picture; otherwise left for a person.
  const v = q.vision ?? null;
  if (v) {
    const pts = Math.round((v.relevance / 10) * 15);
    if (v.relevance < 6) {
      problems.push(`The picture doesn't clearly show the topic (AI check saw: ${v.seen.replace(/\.$/, "")}).`);
      recs.push("Improve title-image relevance: show the exact subject of the title.");
    } else if (!v.subject_clear) {
      problems.push("The main subject is hard to make out.");
      recs.push("Use a clearer focal point: one subject, closer, with a softer background.");
    }
    cats.push({ id: "relevance", label: "Image relevance", max: 15, points: pts, note: `Vision check: ${v.relevance}/10. Saw: ${v.seen}` });
  } else {
    cats.push({ id: "relevance", label: "Image relevance", max: 15, points: null, note: "Not measured: check the picture shows what the title promises." });
  }
  if (v?.artifacts.length) {
    problems.push(`Visible AI artifacts: ${v.artifacts.join(", ")}.`);
    recs.push("Remake without artifacts: simpler scene, fewer hands and small objects.");
  }
  if (v?.text_in_image) {
    problems.push("The photo has AI-painted letters in it (the real headline is added separately).");
    recs.push("Remake with no lettering, signs or labels in the scene.");
  }

  // 5. Colour harmony (10).
  if (p) {
    const pts = p.saturation <= 0.55 ? 10 : p.saturation <= 0.7 ? 6 : 2;
    if (pts < 10) {
      problems.push("Colours are very saturated.");
      recs.push("Use a softer, more restrained colour palette.");
    }
    cats.push({ id: "colour", label: "Colour harmony", max: 10, points: pts, note: `Average saturation ${Math.round(p.saturation * 100)}%` });
  }

  // 6. Typography readability (10): contrast of the headline against what is behind it.
  if (meta) {
    const pts = meta.contrast >= 7 ? 10 : meta.contrast >= 4.5 ? 8 : meta.contrast >= 3 ? 5 : 1;
    if (pts < 8) {
      problems.push(`Headline contrast is only ${meta.contrast.toFixed(1)}:1.`);
      recs.push("Improve image contrast behind the headline (a calmer area or a darker fade).");
    }
    cats.push({ id: "typography", label: "Typography readability", max: 10, points: pts, note: `Contrast ${meta.contrast.toFixed(1)}:1 (4.5:1 or more is easy to read); real fonts, exact wording` });
  }

  // 7. Mobile readability (10): headline size on a ~236px-wide phone thumbnail.
  if (meta) {
    const thumb = meta.headlineSize * 0.236;
    const pts = thumb >= 15 && meta.lines <= 3 ? 10 : thumb >= 12 ? 6 : 2;
    if (pts < 10) {
      problems.push(`On a phone the headline is about ${Math.round(thumb)}px tall.`);
      recs.push("Improve mobile readability: fewer words, larger type.");
    }
    cats.push({ id: "mobile", label: "Mobile readability", max: 10, points: pts, note: `About ${Math.round(thumb)}px on a phone thumbnail` });
  } else if (p && q.minimalText) {
    cats.push({ id: "mobile", label: "Mobile readability", max: 10, points: (p.focus ?? 1.6) >= 1.6 ? 10 : 6, note: "Image-led pin: subject size at thumbnail scale" });
  }

  // 8. Originality and diversity (10): distance to the closest other pin.
  const d = q.nearestDuplicate ?? null;
  {
    const pts = d === null ? 10 : d >= 16 ? 10 : d >= 11 ? 7 : d > DUPLICATE_BITS ? 4 : 0;
    if (d !== null && d <= DUPLICATE_BITS) {
      problems.push(d === 0 ? "This picture is an exact duplicate of another pin." : "This picture is nearly the same as another pin.");
      recs.push("Create a different composition so it doesn't repeat another pin.");
    } else if (pts < 10) recs.push("Vary the composition or background a little more from your other pins.");
    cats.push({ id: "originality", label: "Originality and diversity", max: 10, points: pts, note: d === null ? "No other pins to compare yet" : `${d} of 64 bits differ from the closest pin` });
  }

  // 9. Creative director check (10): premium editorial finish, realism, save-worthy. Only with a vision check.
  if (v && typeof v.editorial === "number") {
    const e = v.editorial;
    const pts = e >= 9 ? 10 : e >= 7 ? 8 : e >= 6 ? 6 : e >= 4 ? 3 : 0;
    if (e < 6) {
      problems.push("It doesn't look like premium editorial artwork yet (creative director check).");
      recs.push(v.director_note?.trim() || "Remake with a stronger creative direction: realistic model and garments, editorial light and deliberate negative space.");
    } else if (e < 8 && v.director_note?.trim()) recs.push(v.director_note.trim());
    cats.push({ id: "editorial", label: "Creative director check", max: 10, points: pts, note: `Premium editorial finish ${e}/10${v.director_note ? `. ${v.director_note}` : ""}` });
  } else {
    cats.push({ id: "editorial", label: "Creative director check", max: 10, points: null, note: "Not measured: check it looks premium, realistic and something your audience would save." });
  }

  const measuredCats = cats.filter((c) => c.points !== null);
  const measured = measuredCats.reduce((n, c) => n + c.max, 0);
  const earned = measuredCats.reduce((n, c) => n + (c.points ?? 0), 0);
  const score = measured ? Math.round((earned / measured) * 100) : 0;
  const hardFail =
    (p && (p.sharpness < 4 || p.clipped > 0.35 || p.brightness < 0.08 || p.brightness > 0.95)) ||
    (q.resolution !== undefined && q.resolution < 0.6) ||
    (meta && meta.contrast < 3) ||
    (d !== null && d <= DUPLICATE_BITS) ||
    (v && (v.relevance < 6 || v.artifacts.length > 0 || v.text_in_image));
  return {
    score,
    category: categoryFor(score),
    measured,
    categories: cats,
    problems: problems.filter(Boolean),
    recommendations: [...new Set(recs)],
    retry: Boolean(hardFail) || score < 60,
    status: !hardFail && score >= 75 ? "ready" : "needs_review",
    nearestDuplicate: d,
    width: q.width,
    height: q.height,
  };
}

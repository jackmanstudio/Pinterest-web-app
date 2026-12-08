import type { TemplateStyle } from "@/lib/brand/template";
import { LAYOUT_PALETTE, layoutForAngle, type Layout, type PaletteName } from "@/lib/brand/design";
import type { WorkspaceNiche } from "@/lib/types";
import { briefLines, buildCreativeBrief, subjectText, type CreativeBrief } from "./brief";
import { artDirectionLines, DIRECTIONS, DIRECTION_LABELS, FASHION_AVOID, isFashionTopic, LAYOUT_DIRECTION, type CreativeDirection } from "./direction";

/**
 * Builds the final prompt sent to the image model. The draft's image prompt
 * gives the scene; this adds the pin title (so the picture matches it), a
 * Pinterest-style aesthetic, lighting and composition cues, room for the title
 * overlay, and things to avoid. Written as plain sentences, which FLUX, GPT
 * Image and Nano Banana all follow well (none of them take a negative prompt).
 */
export interface ImagePromptInput {
  title: string;
  scene: string;
  kind: WorkspaceNiche;
  /** Where the title overlay will sit, so the image keeps that area calm. */
  overlay?: TemplateStyle;
  /** The draft's angle (key or label); picks a distinct art direction per pin. */
  angle?: string;
  /** Brand palette choice, so the photo's colours match the design. */
  palette?: PaletteName;
  /** Brand's preferred image style, e.g. "Editorial photography". */
  imageStyle?: string;
  /** SEO keyword and description, so the brief knows what searchers expect to see. */
  keyword?: string;
  description?: string;
  /** 0 = first image; retries and "Improve" use 1, 2… for a different concept. */
  variant?: number;
  /** Brief signatures already used by sibling pins (keeps bulk batches varied). */
  avoid?: string[];
  /** Extra fixes for this attempt, from the last quality check (e.g. "make the subject larger"). */
  fixes?: string[];
  /** "no_text" = clean photo pin with no headline drawn on it. */
  textMode?: "text" | "no_text";
  /** Pin canvas size (default 1000 × 1500). */
  size?: { width: number; height: number };
}

/** Colour stories from the design guide; the photo is styled to match the pin's palette. */
const COLOR_STORY: Record<Exclude<PaletteName, "auto" | "brand">, string> = {
  ivory: "Colour story: cream, beige and warm ivory with soft natural wood or linen, gentle warm highlights.",
  sage: "Colour story: sage green with soft neutrals (oatmeal, stone, off-white), fresh and calm.",
  noir: "Colour story: black, white and champagne gold, high-end and moody with refined contrast.",
  blush: "Colour story: dusty rose and muted blush with warm neutrals, soft and romantic.",
  navy: "Colour story: deep navy with elegant cream and a touch of warm brass, timeless and crisp.",
};

const AESTHETIC: Record<WorkspaceNiche, string> = {
  fashion:
    "High-end fashion editorial photograph, luxury fashion magazine and Pinterest aesthetic: a stylish, well-fitted outfit with realistic fabric texture, tasteful accessories, refined and harmonious colour palette, aspirational yet wearable.",
  macro:
    "Premium editorial photograph with a clean, modern Pinterest aesthetic: one clear subject, tasteful styling, refined and harmonious colour palette, aspirational and trustworthy.",
};

/** Where the headline goes for each Designer-mix layout, so the subject stays clear of it. */
const LAYOUT_SPACE: Record<Layout, string> = {
  paper: "Place the main subject in the lower two thirds of the frame; a bold headline will be written straight over the top third, so keep only soft, simple background there.",
  framed: "Centre the main subject in the upper three quarters of the frame; a big number and headline will be written over the bottom third, so keep it simple.",
  caption: "Keep the bottom third of the frame calm and simple (floor, table, soft shadow) because an elegant headline will sit there.",
  editorial: "Keep the top third of the frame calm and simple (sky, wall or soft background) because a magazine-style headline will sit there.",
  centered: "Keep the lower-middle of the frame soft and uncluttered (no faces there) because a centred headline will sit across it.",
};

const SPACE: Record<Exclude<TemplateStyle, Layout | "auto">, string> = {
  subtle: "Keep the bottom edge of the frame simple, because a small caption will sit there.",
  bold: "Keep the lower third of the frame calm and softly blurred (simple background, no important details) because a big headline will be written over it.",
  minimal: "Keep the lower third of the frame darker and uncluttered because a white title will be placed there.",
  elegant: "Keep the upper third of the frame calm and uncluttered (sky, wall or soft background) because a headline will be written over it.",
  none: "Use the full frame.",
};

const clean = (s: string) =>
  s
    .replace(/\s+/g, " ")
    // Ask for one scene: strip leftover requests for text, numbers or layouts models render badly.
    .replace(/\b(vertical\s+)?2:3\b/gi, "")
    .replace(/,?\s*(with\s+)?(bold\s+)?(number(ed)?\s+(badges|labels|panels)|text overlay space[^,.]*|minimal text[^,.]*)/gi, "")
    .trim();

export function buildImagePrompt(input: ImagePromptInput): string {
  return buildImageRequest(input).prompt;
}

/** Shape words for the prompt: "Vertical 2:3 portrait", "Square 1:1"… */
export function shapeWords({ width, height }: { width: number; height: number }): string {
  const r = height / width;
  const known: [number, string][] = [[1.5, "2:3"], [2.1, "1:2.1"], [1.25, "4:5"], [1, "1:1"], [16 / 9, "9:16"]];
  const ratio = known.find(([k]) => Math.abs(k - r) < 0.02)?.[1] ?? `1:${r.toFixed(2)}`;
  return r > 1.02 ? `Vertical ${ratio} portrait` : r < 0.98 ? `Slightly wide ${ratio}` : `Square ${ratio}`;
}

/** The pin's creative brief and the final image prompt written from it. */
export function buildImageRequest({ title, scene, kind, overlay = "auto", angle, palette = "auto", imageStyle, keyword, description, variant = 0, avoid, fixes, textMode = "text", size = { width: 1000, height: 1500 } }: ImagePromptInput): {
  brief: CreativeBrief;
  prompt: string;
} {
  const noText = textMode === "no_text" || overlay === "none";
  const layout: Layout | null = noText
    ? null
    : overlay === "auto" ? layoutForAngle(angle, title) : (["paper", "framed", "caption", "editorial", "centered"] as string[]).includes(overlay) ? (overlay as Layout) : null;
  const space = noText ? SPACE.none : layout ? LAYOUT_SPACE[layout] : SPACE[overlay as keyof typeof SPACE];
  // One of the five creative directions: from the layout (or, without text, the pin's place in the batch);
  // each remake / "Improve" moves to the next direction so it is a genuinely different design.
  const baseDirection: CreativeDirection = LAYOUT_DIRECTION[layout ?? layoutForAngle(angle, title)];
  const direction = DIRECTIONS[(DIRECTIONS.indexOf(baseDirection) + variant) % DIRECTIONS.length];
  const shape = shapeWords(size);
  // A brand palette is kept; with "auto" the first image follows the layout's palette and later attempts vary it.
  const fixed = palette === "auto" || palette === "brand" ? (layout && variant === 0 ? COLOR_STORY[LAYOUT_PALETTE[layout]] : "") : COLOR_STORY[palette];
  // Never quote the title: image models copy quoted words into the picture as (misspelled) text.
  const t = subjectText(title);
  const sceneText = clean(scene).slice(0, 700) || t;
  const brief = buildCreativeBrief({
    title, scene: sceneText, kind, angle, keyword, description, imageStyle, variant, avoid,
    paletteStory: fixed ? fixed.replace(/^Colour story:\s*/, "").replace(/\.$/, "") : undefined,
  });
  brief.direction = DIRECTION_LABELS[direction];
  const medium = brief.style === "artistic_illustration" ? "illustration" : "photo";
  // Keyword and title only: descriptions use words like "wear" in other senses.
  const topic = `${keyword ?? ""} ${title}`;
  const fashion = kind === "fashion" || isFashionTopic(topic);
  const prompt = [
    `A clean ${medium === "photo" ? "photograph" : "illustration"} with absolutely no text, lettering or typography anywhere in the image.`,
    `${shape} ${medium} for a Pinterest pin about ${t}. The photo must clearly show this subject.`,
    `Scene: ${sceneText}`,
    medium === "photo" ? AESTHETIC[kind] : "",
    imageStyle ? `Preferred style for this brand: ${imageStyle.slice(0, 80)}.` : "",
    ...briefLines(brief),
    ...artDirectionLines({ topic, direction, textMode: noText ? "no_text" : "text", fashion: kind === "fashion", shape: shape.toLowerCase() }),
    "Quality bar: looks like the work of a premium creative agency, polished and intentional, instantly communicates the subject, still reads clearly as a small thumbnail on a phone.",
    "Make it distinctive and original, not a generic stock photo: one unexpected but tasteful detail, a harmonious, restrained colour palette and a single strong focal point.",
    "Finish: balanced layout with generous negative space, true-to-life textures, rich but natural colours, tack-sharp focus on the subject, native high resolution, magazine-quality retouching.",
    ...(fixes ?? []).slice(0, 4).map((f) => `Fix from the last attempt: ${f}`),
    space,
    `Again: no text, letters, words, numbers, captions, headlines, signs, logos, watermarks or signatures; collages, grids, split screens, borders or frames; extra or distorted fingers, hands or faces; clutter, harsh flash, oversaturated colours, heavy gradients, plastic or artificial-looking skin and objects, blur, awkward or unintended cropping, cliché stock-photo poses, random decorative elements${fashion ? `; ${FASHION_AVOID}` : ""}.`,
  ]
    .filter(Boolean)
    .join("\n");
  return { brief, prompt };
}

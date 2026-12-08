import type { WorkspaceNiche } from "@/lib/types";

/**
 * The creative brief: what a Pinterest art director would decide before any
 * image is made. It is built for each pin from its title, keyword, angle and
 * scene, so two pins never get the same generic prompt. Pure code (no AI call,
 * no cost): the style is chosen by what the topic is, and composition, light,
 * framing and background are varied across pins so a batch of 100 pins does
 * not repeat one template.
 */

export const VISUAL_STYLES = [
  "premium_editorial",
  "luxury_minimal",
  "modern_professional",
  "elegant_typography",
  "educational_flatlay",
  "lifestyle_photo",
  "product_photo",
  "scandinavian_minimal",
  "modern_botanical",
  "artistic_illustration",
  "contemporary_design",
  "social_graphic",
] as const;
export type VisualStyle = (typeof VISUAL_STYLES)[number];

export const STYLE_LABELS: Record<VisualStyle, string> = {
  premium_editorial: "Premium editorial",
  luxury_minimal: "Luxury minimalism",
  modern_professional: "Modern professional",
  elegant_typography: "Elegant typography",
  educational_flatlay: "Clean educational",
  lifestyle_photo: "Lifestyle photography",
  product_photo: "Realistic product photography",
  scandinavian_minimal: "Scandinavian minimalism",
  modern_botanical: "Modern botanical",
  artistic_illustration: "Artistic illustration",
  contemporary_design: "Contemporary design",
  social_graphic: "Premium social graphic",
};

/** How each style looks, written as art direction an image model follows well. */
const STYLE_LOOK: Record<VisualStyle, string> = {
  premium_editorial: "high-end magazine editorial photograph, refined styling, aspirational yet believable, retouched like a print feature",
  luxury_minimal: "luxury minimalist photograph, very few objects, generous empty space, rich materials (marble, silk, brushed brass), quiet and expensive-looking",
  modern_professional: "clean modern professional photograph, tidy workspace or real setting, crisp and trustworthy, calm neutral tones with one accent colour",
  elegant_typography: "elegant, calm photograph with a large uncluttered area and soft tonal background, designed to carry refined typography",
  educational_flatlay: "clean overhead flat lay, items neatly arranged with even spacing (knolling), bright soft daylight, easy to read at a glance like a visual guide",
  lifestyle_photo: "authentic lifestyle photograph of a real moment, natural candid feel, believable people and places, warm and relatable",
  product_photo: "realistic premium product photograph, true-to-life materials and texture, studio-quality light, the product is the clear hero",
  scandinavian_minimal: "Scandinavian minimalist interior photograph, light oak, white and soft grey, natural textiles, airy daylight, calm and uncluttered",
  modern_botanical: "modern botanical photograph, lush green plants and natural textures, fresh daylight, organic shapes",
  artistic_illustration: "refined artistic illustration with a painterly hand-made feel, harmonious limited palette, gallery-quality finish, no text",
  contemporary_design: "contemporary art-directed photograph, bold graphic shapes and colour blocking, modern and confident, still realistic",
  social_graphic: "polished art-directed still life on a seamless coloured backdrop, graphic and modern, made to stand out in a feed",
};

/** Topic → the styles that best communicate it, best first. First matching rule wins. */
const TOPIC_STYLES: [RegExp, VisualStyle[]][] = [
  // Clothing first: "cozy fall outfits" is an outfit, not a living room.
  [/\b(outfits?|fashion|dress(es)?|jackets?|coats?|shoes|sneakers?|jeans|denim|wardrobe|capsule|sweaters?|knitwear|blazers?|skirts?|trousers|boots)\b/i, ["premium_editorial", "lifestyle_photo", "contemporary_design"]],
  [/wedding|bridal|bride|invitation|engagement|anniversary/i, ["luxury_minimal", "premium_editorial", "elegant_typography"]],
  [/wall ?art|art print|painting|drawing|illustrat|poster|wallpaper|tattoo/i, ["artistic_illustration", "contemporary_design", "luxury_minimal"]],
  [/plant|garden|monstera|pothos|fern|cactus|orchid|botanical|flower|floral|succulent|herb|leaf|leaves/i, ["modern_botanical", "lifestyle_photo", "scandinavian_minimal"]],
  [/checklist|step[- ]by[- ]step|tutorial|how to|guide|tips|cheat ?sheet|planner|printable|schedule|routine/i, ["educational_flatlay", "modern_professional", "lifestyle_photo"]],
  [/living room|bedroom|kitchen|bathroom|interior|home decor|decor|apartment|nursery|shelf|furniture/i, ["scandinavian_minimal", "lifestyle_photo", "luxury_minimal"]],
  [/recipe|food|dinner|lunch|breakfast|dessert|cake|cookie|salad|soup|drink|cocktail|coffee|meal|snack|bake|baking/i, ["lifestyle_photo", "product_photo", "educational_flatlay"]],
  [/skincare|makeup|beauty|lipstick|serum|nail|perfume|fragrance|hair ?care/i, ["product_photo", "luxury_minimal", "premium_editorial"]],
  [/travel|trip|destination|beach|city|vacation|holiday|hotel|itinerary/i, ["lifestyle_photo", "premium_editorial", "contemporary_design"]],
  [/business|money|finance|budget|saving|invest|marketing|career|productiv|office|work from home|blog|seo|side hustle/i, ["modern_professional", "educational_flatlay", "contemporary_design"]],
  [/fitness|workout|yoga|gym|health|wellness|self[- ]care|meditat/i, ["lifestyle_photo", "modern_professional", "modern_botanical"]],
  [/gift|product|buy|shop|review|best .* for|essentials/i, ["product_photo", "social_graphic", "luxury_minimal"]],
  [/diy|craft|sewing|knit|crochet|handmade/i, ["educational_flatlay", "lifestyle_photo", "artistic_illustration"]],
  [/kids|baby|toddler|parent|mom|family/i, ["lifestyle_photo", "scandinavian_minimal", "educational_flatlay"]],
];

/** Angle nudges the style: a how-to wants a clear guide, inspiration wants mood. */
const ANGLE_STYLE: [RegExp, VisualStyle][] = [
  [/how|tutorial|step|guide/i, "educational_flatlay"],
  [/inspir|mood/i, "premium_editorial"],
  [/problem|solution|fix|mistake|myth/i, "contemporary_design"],
  [/roundup|shop|gift|product|pick/i, "product_photo"],
];

const COMPOSITIONS = [
  "subject placed on the left third with clean breathing room to the right",
  "subject centred and symmetrical, strong and calm",
  "subject on the right third, leading lines guiding the eye towards it",
  "low-angle hero framing that makes the subject feel important",
  "tight close-up that fills most of the frame with tactile detail",
  "layered depth: soft foreground element, sharp subject in the middle, blurred background",
  "diagonal arrangement that gives gentle movement through the frame",
];

const FRAMING = [
  "shot on a 50mm lens at eye level, shallow depth of field",
  "overhead top-down view, perfectly square to the surface",
  "three-quarter angle from slightly above, 35mm lens",
  "85mm portrait lens, creamy background blur",
  "wide environmental shot showing the setting, 28mm lens, still one clear subject",
  "macro-style detail shot with crisp texture",
];

const LIGHTING = [
  "soft diffused window light from the side with gentle shadows",
  "warm golden-hour light with a soft glow",
  "bright, airy, even daylight",
  "moody low-key light with one soft key light and deep but detailed shadows",
  "crisp studio light with a soft fill, clean highlights",
  "overcast natural light, soft and even, true colours",
];

const BACKGROUNDS = [
  "a softly blurred real setting that matches the topic",
  "a seamless plain backdrop in a muted tone",
  "a natural textured surface such as linen, plaster, stone or warm wood",
  "an airy, light-filled room with minimal props",
  "a clean outdoor setting with depth and soft bokeh",
];

const MOODS = ["calm and aspirational", "warm and inviting", "fresh and energising", "refined and confident", "cosy and personal", "clear and helpful"];

const PALETTE_STORIES = [
  "cream, beige and warm ivory with natural wood or linen accents",
  "sage green with soft neutrals (oatmeal, stone, off-white)",
  "black, white and champagne gold, moody with refined contrast",
  "dusty rose and muted blush with warm neutrals",
  "deep navy with elegant cream and a touch of warm brass",
  "terracotta, sand and olive, earthy and warm",
  "soft white and pale grey with one clear accent colour from the subject",
];

/** Topics where a big headline usually hurts the pin; a small caption is enough. */
const MINIMAL_TEXT = /wedding invitation|invitation|wall ?art|art print|wallpaper|tattoo|nail art|painting|aesthetic|mood ?board/i;

export interface CreativeBrief {
  style: VisualStyle;
  styleLabel: string;
  concept: string;
  subject: string;
  secondary: string;
  background: string;
  palette: string;
  composition: string;
  framing: string;
  lighting: string;
  mood: string;
  focalPoint: string;
  /** "headline" = a full on-image title; "minimal" = small caption only (product, art, invitations). */
  textOverlay: "headline" | "minimal";
  audience: string;
  /** Short key of the look, used to keep a batch varied ("style|composition|lighting"). */
  signature: string;
  variant: number;
  /** One of the five creative directions (set by the image prompt), e.g. "Premium magazine cover". */
  direction?: string;
}

export interface BriefInput {
  title: string;
  scene: string;
  kind: WorkspaceNiche;
  angle?: string;
  keyword?: string;
  description?: string;
  audience?: string;
  imageStyle?: string;
  /** A fixed colour story (from the brand palette); otherwise one is chosen per pin. */
  paletteStory?: string;
  /** 0 for the first image; each retry or "Improve" bumps it to get a different concept. */
  variant?: number;
  /** Signatures already used by other pins in this batch/account, to avoid repeats. */
  avoid?: string[];
  /** The subject is a person, outfit or look that must be seen whole (no macro, overhead or tight crops). */
  wholeSubject?: boolean;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const pick = <T,>(list: readonly T[], n: number): T => list[n % list.length];

/** Strips quotes and numbers so models don't paint the title as (misspelled) text. */
export function subjectText(title: string): string {
  return title
    .replace(/["“”'‘’:!?|]/g, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 140);
}

/** Picks the visual style that best fits the topic (not random). */
export function chooseStyle(input: Pick<BriefInput, "title" | "keyword" | "angle" | "kind" | "imageStyle" | "description">, variant = 0): VisualStyle {
  const topic = `${input.keyword ?? ""} ${input.title} ${input.description ?? ""}`;
  const preferred = (input.imageStyle ?? "").toLowerCase();
  const fromBrand = VISUAL_STYLES.find((s) => preferred && STYLE_LABELS[s].toLowerCase().split(" ").some((w) => w.length > 4 && preferred.includes(w)));
  const fits = TOPIC_STYLES.find(([re]) => re.test(topic))?.[1] ?? (input.kind === "fashion" ? ["premium_editorial", "lifestyle_photo", "contemporary_design"] : ["premium_editorial", "lifestyle_photo", "modern_professional"]);
  const byAngle = ANGLE_STYLE.find(([re]) => re.test(input.angle ?? ""))?.[1];
  // Brand preference and angle only win when they still suit the topic.
  const ordered = [...new Set([...(fromBrand && fits.includes(fromBrand) ? [fromBrand] : []), ...(byAngle && fits.includes(byAngle) ? [byAngle] : []), ...fits])];
  return ordered[variant % ordered.length];
}

export function buildCreativeBrief(input: BriefInput): CreativeBrief {
  const variant = Math.max(0, input.variant ?? 0);
  const subject = subjectText(input.title) || subjectText(input.keyword ?? "");
  const style = chooseStyle(input, variant);
  const avoid = new Set(input.avoid ?? []);
  const seed = hash(`${input.title}|${input.angle ?? ""}`);
  // Step through combinations until one isn't already used by a sibling pin.
  let n = seed + variant * 7919;
  let composition = "";
  let lighting = "";
  let signature = "";
  for (let tries = 0; tries < 24; tries++, n += 3571) {
    composition = pick(input.wholeSubject ? COMPOSITIONS.filter((c) => !c.startsWith("tight close-up")) : COMPOSITIONS, n);
    lighting = pick(LIGHTING, n >>> 5);
    signature = `${style}|${COMPOSITIONS.indexOf(composition)}|${LIGHTING.indexOf(lighting)}`;
    if (!avoid.has(signature)) break;
  }
  const flat = style === "educational_flatlay" && !input.wholeSubject;
  const framing = flat
    ? FRAMING[1]
    : input.wholeSubject
      ? pick([FRAMING[0], FRAMING[3], FRAMING[4], FRAMING[2]], n >>> 9)
      : style === "product_photo" ? pick([FRAMING[2], FRAMING[5], FRAMING[3]], n >>> 9) : pick(FRAMING.filter((f) => !f.startsWith("overhead")), n >>> 9);
  const background = pick(BACKGROUNDS, n >>> 13);
  const palette = input.paletteStory || pick(PALETTE_STORIES, n >>> 17);
  const mood = /how|tutorial|guide|step|checklist|tips/i.test(`${input.angle} ${input.title}`) ? "clear and helpful" : pick(MOODS.slice(0, 5), n >>> 21);
  const scene = input.scene.replace(/\s+/g, " ").trim();
  const minimal = MINIMAL_TEXT.test(`${input.keyword ?? ""} ${input.title}`);
  return {
    style,
    styleLabel: STYLE_LABELS[style],
    concept: `${STYLE_LABELS[style]} image that instantly shows ${subject}, the way someone searching for it hopes to see it`,
    subject: scene ? scene.slice(0, 400) : subject,
    secondary: flat ? "a few supporting items that belong to the topic, neatly spaced" : "one or two tasteful supporting props that belong to the topic, never clutter",
    background,
    palette,
    composition: flat ? "items arranged in a clean grid-like order with even gaps, one hero item slightly larger" : composition,
    framing,
    lighting,
    mood,
    focalPoint: `the ${subject.split(" ").slice(0, 6).join(" ") || "main subject"}, sharp and clearly separated from the background`,
    textOverlay: minimal ? "minimal" : "headline",
    audience: input.audience?.trim() || (input.kind === "fashion" ? "style-conscious Pinterest users looking for outfits they can wear" : "Pinterest users searching for practical, beautiful ideas on this topic"),
    signature,
    variant,
  };
}

/** The art-direction lines the brief adds to the image prompt. */
export function briefLines(b: CreativeBrief): string[] {
  return [
    `Style: ${STYLE_LOOK[b.style]}.`,
    `Composition: ${b.composition}; ${b.framing}. Focal point: ${b.focalPoint}. Background: ${b.background}.`,
    `Lighting: ${b.lighting}. Mood: ${b.mood}. Colour story: ${b.palette}.`,
  ];
}

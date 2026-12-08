import type { Layout } from "@/lib/brand/design";

/**
 * The brand's pin design criteria ("Elite pin art direction" master prompt), as code.
 * Pure (no AI call, no cost). It adds three things to every pin image:
 *  1. one of five distinct creative directions, so a batch of five pins never repeats a design,
 *  2. category-specific art direction (dresses, denim, workwear, hair…),
 *  3. the photographic and finish standards from the brief.
 * The brand name comes from the brand settings and is only used in the art direction text
 * and the checks, never painted into the photo (the real headline is drawn separately).
 */

export const DIRECTIONS = ["luxury_editorial", "magazine_cover", "minimal_luxury", "lookbook", "campaign"] as const;
export type CreativeDirection = (typeof DIRECTIONS)[number];

export const DIRECTION_LABELS: Record<CreativeDirection, string> = {
  luxury_editorial: "Luxury fashion editorial",
  magazine_cover: "Premium magazine cover",
  minimal_luxury: "Minimalist luxury photography",
  lookbook: "Sophisticated fashion lookbook",
  campaign: "Contemporary advertising campaign",
};

/** What each direction changes: composition, camera, light and colour, not just the headline. */
const DIRECTION_LOOK: Record<CreativeDirection, string> = {
  luxury_editorial:
    "luxury fashion editorial: full-bleed photograph, model placed asymmetrically on one third, cinematic natural daylight with soft architectural shadows, warm ivory, champagne and taupe tones with one rich accent",
  magazine_cover:
    "premium magazine cover: confident three-quarter or full-length portrait, strong eye line, clean sophisticated backdrop, polished studio-meets-daylight light, generous calm space at the top for an oversized masthead-style headline",
  minimal_luxury:
    "minimalist luxury photograph: one hero subject, very few elements, deliberate negative space, refined fabric texture and detail, quiet expensive palette, soft even light",
  lookbook:
    "sophisticated fashion lookbook: full outfit clearly visible head to toe, styled like a designer lookbook page, structured pose that shows silhouette and fit, coordinated colour story across the outfit",
  campaign:
    "contemporary advertising campaign: bold art-directed composition, dynamic pose or movement, striking location or architecture, confident modern colour accent, editorial yet energetic",
};

/** Each Designer-mix layout carries one direction, so the photo and the typography match. */
export const LAYOUT_DIRECTION: Record<Layout, CreativeDirection> = {
  caption: "luxury_editorial",
  editorial: "magazine_cover",
  centered: "minimal_luxury",
  framed: "lookbook",
  paper: "campaign",
};

/** The direction for one pin: from its layout, or (no-text pins) spread across the batch by position. */
export function directionFor(layout: Layout | null, position = 0): CreativeDirection {
  return layout ? LAYOUT_DIRECTION[layout] : DIRECTIONS[Math.abs(position) % DIRECTIONS.length];
}

/** Category-specific art direction, first match wins. */
const CATEGORY_RULES: [RegExp, string, string][] = [
  [/wedding guest|guest (dress|outfit)|occasion ?wear/i, "Wedding guest", "refined occasionwear, elegant venue or garden location, sophisticated styling, graceful pose"],
  [/evening|gown|cocktail dress|party dress|prom|formal/i, "Evening wear", "elegant silhouettes, beautiful fabric movement, luxury occasionwear photography, soft glamorous light"],
  [/dress|dresses|skirt|maxi|midi/i, "Dresses", "elegant silhouette, fabric movement and drape, the full dress clearly visible, occasion-appropriate setting"],
  [/denim|jeans|jean jacket|chambray/i, "Denim", "contemporary denim styling, effortless outfits, true denim texture and wash, modern editorial photography"],
  [/street ?style|streetwear|urban|city outfit/i, "Street style", "confident styling, urban architecture, dynamic street composition, candid movement"],
  [/work ?wear|office|business casual|workwear|blazer|suit|professional/i, "Workwear", "polished outfits, structured silhouettes, tailored fit, sophisticated professional environment"],
  [/fall|autumn|winter|spring|summer|holiday|christmas|season/i, "Seasonal outfits", "season-specific clothing and fabrics, colours of the season, atmospheric background and light that match the season"],
  [/bag|handbag|purse|tote|jewel|necklace|earring|ring|bracelet|watch|belt|scarf|sunglasses|hat|shoe|heel|boot|sneaker|accessor/i, "Accessories", "premium close-up product photography, beautiful arrangement, refined detail and material texture, the accessory is the clear hero"],
  [/hair|hairstyle|braid|bun|ponytail|curls|bob|updo/i, "Hair", "the hairstyle clearly visible from an attractive angle, realistic hair texture and shine, simple background that doesn't compete"],
  [/beauty|makeup|skincare|lipstick|nail|blush|eyeshadow|serum/i, "Beauty", "detailed beauty photography, sophisticated colour palette, natural skin texture, the product or look clearly visible"],
  [/outfit|fashion|look|wear|style|wardrobe|capsule|coat|jacket|sweater|knit|trouser|pants|top|blouse/i, "Fashion & clothing", "beautiful outfit styling, editorial model, sophisticated fashion composition, every garment realistic and well fitted"],
];

export function categoryDirection(topic: string): { category: string; look: string } | null {
  const hit = CATEGORY_RULES.find(([re]) => re.test(topic));
  return hit ? { category: hit[1], look: hit[2] } : null;
}

/** True when the topic is fashion, hair or beauty (where the full editorial art direction applies). */
export function isFashionTopic(topic: string): boolean {
  return Boolean(categoryDirection(topic));
}

export interface ArtDirectionInput {
  topic: string;
  direction: CreativeDirection;
  /** "text" = a headline will be drawn on the image; "no_text" = clean, full-frame photograph. */
  textMode: "text" | "no_text";
  /** The workspace is a fashion account (applies the full editorial direction to every topic). */
  fashion: boolean;
  /** Orientation of the canvas, e.g. "2:3 portrait". */
  shape: string;
}

/** The art-direction lines added to the image prompt. */
export function artDirectionLines(i: ArtDirectionInput): string[] {
  const cat = categoryDirection(i.topic);
  const fashion = i.fashion || Boolean(cat);
  const lines = [
    `Creative direction: ${DIRECTION_LOOK[i.direction]}.`,
    cat ? `Category art direction (${cat.category}): ${cat.look}.` : "",
    fashion
      ? "Signature aesthetic: premium fashion editorial for a luxury magazine campaign. Colours chosen for the subject and season (warm ivory, cream, champagne, beige and taupe, or rich chocolate, burgundy and black where they suit), natural daylight, soft architectural shadows, beautiful fabric texture, balanced negative space."
      : "Signature aesthetic: premium editorial art direction, colours chosen for the subject, natural light, refined detail, balanced negative space.",
    fashion
      ? "Photography: a professionally commissioned fashion editorial photograph. Natural pose and body language, realistic outfit styling and garment construction, true clothing silhouette and fabric movement, natural skin texture, deliberate camera perspective and lighting direction, depth in the background."
      : "",
    i.textMode === "no_text"
      ? `The ${i.shape} photograph is the whole pin: a complete, finished image that uses the full frame, with no space left for text.`
      : "",
  ];
  return lines.filter(Boolean);
}

/** Extra things to avoid in fashion imagery (added to the image prompt's avoid list). */
export const FASHION_AVOID = "artificial-looking models, distorted anatomy, unrealistic or melted garments, duplicated accessories, generic stock imagery that doesn't show the category";

/** The creative director's final checklist, asked of the vision check. */
export const DIRECTOR_CHECKLIST = [
  "Does it immediately attract attention?",
  "Does it look like premium editorial artwork?",
  "Is the photography exceptional and realistic (model, garments, fabric, anatomy)?",
  "Is the composition balanced with deliberate negative space?",
  "Are the colours harmonious?",
  "Is it relevant to the topic and category?",
  "Does it look original rather than templated or stock?",
  "Would the target audience want to save it?",
];

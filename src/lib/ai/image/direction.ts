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

/**
 * What each direction changes: composition, camera, light and colour, not just the headline.
 * Where the headline goes is decided by the layout (separate prompt line), never here, so a
 * direction never asks for headline space on a no-text pin or on the wrong side of the frame.
 */
const DIRECTION_LOOK: Record<CreativeDirection, string> = {
  luxury_editorial:
    "luxury fashion editorial: full-bleed photograph, model placed asymmetrically on one third, cinematic natural daylight with soft architectural shadows, warm ivory, champagne and taupe tones with one rich accent",
  magazine_cover:
    "premium magazine cover: confident three-quarter or full-length portrait, strong eye line, clean sophisticated backdrop, polished studio-meets-daylight light",
  minimal_luxury:
    "minimalist luxury photograph: one hero subject, very few elements, deliberate negative space, refined fabric texture and detail, quiet expensive palette, soft even light",
  lookbook:
    "sophisticated fashion lookbook: full outfit clearly visible head to toe, styled like a designer lookbook page, structured pose that shows silhouette and fit, coordinated colour story across the outfit",
  campaign:
    "contemporary advertising campaign: bold art-directed composition, dynamic pose or movement, striking location or architecture, confident modern colour accent, editorial yet energetic",
};

/** The same five directions for topics that aren't fashion (recipes, decor, travel…): no models or outfits. */
const DIRECTION_LOOK_GENERAL: Record<CreativeDirection, string> = {
  luxury_editorial: "luxury editorial: full-bleed photograph, subject placed asymmetrically on one third, cinematic natural daylight with soft architectural shadows, warm refined tones with one rich accent",
  magazine_cover: "premium magazine cover: one bold, confident hero subject, strong clean composition, sophisticated backdrop, polished light",
  minimal_luxury: "minimalist luxury photograph: one hero subject, very few elements, deliberate negative space, refined texture and detail, quiet expensive palette, soft even light",
  lookbook: "curated lookbook: the subject shown complete and clearly, styled like a designer catalogue page, orderly arrangement with a coordinated colour story",
  campaign: "contemporary advertising campaign: bold art-directed composition, a sense of movement or a striking setting, confident modern colour accent, editorial yet energetic",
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

/** Clothing words: a season or occasion only counts as a fashion topic next to one of these. */
const CLOTHING = /\b(outfits?|fashion|clothes|clothing|wear|wardrobe|capsule wardrobe|dress(es)?|skirts?|coats?|jackets?|sweaters?|knitwear|cardigans?|trousers|blouses?|jeans|denim|blazers?|streetwear|workwear)\b/i;
/** Words that make a topic fashion, hair or beauty on their own ("onion rings" and "tea bags" don't). */
const FASHION_WORDS = /\b(jewel(le)?ry|handbags?|hairstyles?|haircuts?|braids?|updos?|makeup|make-up|lipsticks?|nail art|eyeshadow|skincare|accessories|sneakers|heels)\b/i;

/** Category-specific art direction, first match wins. Whole words only ("spring" is not "ring"). */
const CATEGORY_RULES: [RegExp, string, string, boolean?][] = [
  [/\bwedding guests?\b|\bguest (dress(es)?|outfits?)\b|\boccasion ?wear\b/i, "Wedding guest", "refined occasionwear, elegant venue or garden location, sophisticated styling, graceful pose"],
  [/\b(evening (dress(es)?|gowns?|wear|looks?|outfits?)|gowns?|cocktail dress(es)?|party dress(es)?|prom dress(es)?|formal (dress(es)?|wear|outfits?))\b/i, "Evening wear", "elegant silhouettes, beautiful fabric movement, luxury occasionwear photography, soft glamorous light"],
  [/\b(dress(es)?|skirts?|maxi|midi)\b/i, "Dresses", "elegant silhouette, fabric movement and drape, the full dress clearly visible, occasion-appropriate setting"],
  [/\b(denim|jeans|jean jackets?|chambray)\b/i, "Denim", "contemporary denim styling, effortless outfits, true denim texture and wash, modern editorial photography"],
  [/\b(street ?style|streetwear|city outfits?|urban outfits?)\b/i, "Street style", "confident styling, urban architecture, dynamic street composition, candid movement"],
  [/\b(work ?wear|office (outfits?|looks?|wear|style)|business casual|work outfits?|blazers?|pant ?suits?|suits? for women)\b/i, "Workwear", "polished outfits, structured silhouettes, tailored fit, sophisticated professional environment"],
  // Seasonal only with clothing words: "summer salad" stays a recipe.
  [/\b(fall|autumn|winter|spring|summer|holiday|christmas|seasonal|eid)\b/i, "Seasonal outfits", "season-specific clothing and fabrics, colours of the season, atmospheric background and light that match the season", true],
  [/\b(bags?|handbags?|purses?|totes?|jewel(le)?ry|necklaces?|earrings?|rings?|bracelets?|watches|belts?|scarf|scarves|sunglasses|hats?|shoes|heels|boots|sneakers|accessories|accessory)\b/i, "Accessories", "premium close-up product photography, beautiful arrangement, refined detail and material texture, the accessory is the clear hero"],
  [/\b(hair|hairstyles?|haircuts?|braids?|braided|buns?|ponytails?|curls|curly hair|bob|updos?)\b/i, "Hair", "the hairstyle clearly visible from an attractive angle, realistic hair texture and shine, simple background that doesn't compete"],
  [/\b(beauty|makeup|make-up|skincare|lipsticks?|nails?|nail art|eyeshadow|serums?)\b/i, "Beauty", "detailed beauty photography, sophisticated colour palette, natural skin texture, the product or look clearly visible"],
  [CLOTHING, "Fashion & clothing", "beautiful outfit styling, editorial model, sophisticated fashion composition, every garment realistic and well fitted"],
];

export function categoryDirection(topic: string): { category: string; look: string } | null {
  const hit = CATEGORY_RULES.find(([re, , , needsClothing]) => re.test(topic) && (!needsClothing || CLOTHING.test(topic)));
  return hit ? { category: hit[1], look: hit[2] } : null;
}

/** True when the topic is clearly fashion, hair or beauty (where the full editorial art direction applies). */
export function isFashionTopic(topic: string): boolean {
  return CLOTHING.test(topic) || FASHION_WORDS.test(topic);
}

/** Topics that are clearly not about clothes: a fashion account's soup recipe must show soup, not a model. */
const OTHER_TOPIC = /\b(recipes?|soups?|salads?|dinners?|lunch|breakfast|desserts?|cakes?|cookies|baking|meals?|snacks?|drinks?|cocktails?|coffee|food|living rooms?|bedrooms?|kitchens?|bathrooms?|interiors?|home decor|decor|furniture|plants?|gardens?|garden(ing)?|flowers?|travel|trips?|destinations?|hotels?|itinerary|budget|finance|investing|business|marketing|workouts?|fitness|yoga|gym|diy|crafts?|crochet|nursery|kids|toddlers?|baby)\b/i;

/** Fashion art direction applies when the topic is fashion, or a fashion account's topic isn't clearly something else. */
export function wantsFashionDirection(topic: string, fashionAccount: boolean): boolean {
  if (isFashionTopic(topic)) return true;
  return fashionAccount && !OTHER_TOPIC.test(topic);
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
  const fashion = wantsFashionDirection(i.topic, i.fashion);
  // Category direction only for fashion topics, so a recipe never gets "Accessories" or "Seasonal outfits".
  const cat = fashion ? categoryDirection(i.topic) : null;
  // Kept short on purpose: small image models (FLUX klein) read about 500 tokens, and every extra
  // style sentence pulls the picture away from the title's subject.
  const lines = [
    `Creative direction: ${(fashion ? DIRECTION_LOOK : DIRECTION_LOOK_GENERAL)[i.direction]}.`,
    cat ? `Category art direction (${cat.category}): ${cat.look}.` : "",
    fashion
      ? "Signature aesthetic: premium fashion editorial, realistic model with a natural pose, true garment silhouette and fabric texture, natural skin, colours chosen for the subject and season."
      : "Signature aesthetic: premium editorial art direction, colours chosen for the subject, natural light, refined detail.",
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

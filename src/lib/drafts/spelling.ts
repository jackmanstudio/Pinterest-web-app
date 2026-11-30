/**
 * Common English misspellings in pin titles and ideas ("Marrage", "Jwellt", "Lipstik").
 * Only clear-cut mistakes are listed, never a real word, so a fix can't change the meaning.
 * Used by the Pin score (a "Spelling" note), "Fix all issues", and the Studio's
 * "did you mean" hint. Nothing is changed without the user pressing a button.
 */
const WORDS: Record<string, string> = {
  marrage: "marriage", marrige: "marriage", mariage: "marriage", marraige: "marriage", marriege: "marriage",
  jwellt: "jewelry", jwelry: "jewelry", jewlery: "jewelry", jewelery: "jewelry", jwellery: "jewelry", jewllery: "jewelry", jwelery: "jewelry",
  jweely: "jewelry", jewelly: "jewelry", jewlry: "jewelry", jwelley: "jewelry", jewelary: "jewelry", jewellry: "jewelry",
  accesories: "accessories", accessores: "accessories", acessories: "accessories", accessries: "accessories", accesory: "accessory",
  beautifull: "beautiful", beutiful: "beautiful", beatiful: "beautiful", beautful: "beautiful",
  weding: "wedding", weddding: "wedding", fashon: "fashion", fasion: "fashion", fashoin: "fashion",
  outift: "outfit", oufit: "outfit", outfitt: "outfit", outifts: "outfits", oufits: "outfits",
  lipstik: "lipstick", lipistick: "lipstick", lipstic: "lipstick", lipstics: "lipsticks", lipistik: "lipstick",
  makup: "makeup", makeupp: "makeup", elegent: "elegant", stylsh: "stylish", perfum: "perfume",
  occassion: "occasion", ocasion: "occasion", occation: "occasion", recieve: "receive", definately: "definitely", seperate: "separate",
  untill: "until", thier: "their", begining: "beginning", buisness: "business", bussiness: "business", calender: "calendar",
  neccessary: "necessary", tommorow: "tomorrow", christmass: "Christmas", chrismas: "Christmas", cristmas: "Christmas",
  reciepe: "recipe", recepie: "recipe", sumer: "summer", autum: "autumn", wintr: "winter",
  neckless: "necklace", earings: "earrings", braclet: "bracelet", bracelate: "bracelet", sandles: "sandals",
  sneekers: "sneakers", jaket: "jacket", sweather: "sweater", jeens: "jeans", hairsyle: "hairstyle", hairstlye: "hairstyle",
  skincre: "skincare", skin_care: "skincare", decore: "decor", dinning: "dining", kichen: "kitchen", bedrom: "bedroom",
};

/** Mistakes that are only clear as a phrase ("hal" alone is a name; "marriage hal" is a typo). */
const PHRASES: [RegExp, string][] = [
  [/\b(marriage|wedding|banquet|reception|marquee)\s+hal\b/gi, "$1 hall"],
  [/\blike\s+pro\b/gi, "like a pro"],
  [/\bout\s+fits\b/gi, "outfits"],
  [/\bout\s+fit\b/gi, "outfit"],
  [/\bmake\s+up\s+(look|looks|tips|ideas|tutorial)\b/gi, "makeup $2"],
];

const matchCase = (src: string, word: string) =>
  word === "Christmas" ? word : src === src.toUpperCase() && src.length > 1 ? word.toUpperCase() : src[0] === src[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word;

export interface SpellingFix {
  wrong: string;
  right: string;
}

/** Gives each word of `fixed` the case of the word in the same place of `src` ("Marriage Hal" → "Marriage Hall"). */
function casePhrase(src: string, fixed: string): string {
  const a = src.split(/\s+/);
  const b = fixed.split(/\s+/);
  // An inserted word ("like a pro") shifts the rest: match from both ends.
  return b
    .map((w, i) => {
      const fromEnd = a.length - (b.length - i);
      const ref = i < a.length && a[i].toLowerCase() === w.toLowerCase().slice(0, a[i].length) ? a[i] : fromEnd >= 0 && fromEnd >= i ? a[fromEnd] : null;
      return ref ? matchCase(ref, w) : w;
    })
    .join(" ");
}

/** The text with known misspellings corrected, and the list of what changed (in the user's own words). */
export function checkSpelling(text: string): { text: string; fixes: SpellingFix[] } {
  const words: { wrong: string; right: string }[] = [];
  let out = text.replace(/\p{L}+/gu, (w) => {
    const right = WORDS[w.toLowerCase()];
    if (!right) return w;
    const fixed = matchCase(w, right);
    words.push({ wrong: w, right: fixed });
    return fixed;
  });
  const fixes: SpellingFix[] = [];
  for (const [re, to] of PHRASES) {
    out = out.replace(re, (m, ...groups) => {
      const fixed = casePhrase(m, to.replace(/\$(\d)/g, (_, n) => String(groups[Number(n) - 1] ?? "")));
      if (fixed === m) return m;
      // Report "Marrage Hal" → "Marriage Hall" once, not as two separate fixes.
      let wrong = m;
      for (let i = words.length - 1; i >= 0; i--) {
        if (new RegExp(`\\b${words[i].right}\\b`).test(wrong)) {
          wrong = wrong.replace(words[i].right, words[i].wrong);
          words.splice(i, 1);
        }
      }
      fixes.push({ wrong, right: fixed });
      return fixed;
    });
  }
  return { text: out, fixes: [...words, ...fixes] };
}

export const correctSpelling = (text: string) => checkSpelling(text).text;

/** Corrects the copy of a pin (title, description, tags, alt text). English only. */
export function correctDraftSpelling<T extends { title: string; description: string; tags: string[]; alt_text: string }>(d: T): T {
  return { ...d, title: correctSpelling(d.title), description: correctSpelling(d.description), alt_text: correctSpelling(d.alt_text), tags: d.tags.map(correctSpelling) };
}

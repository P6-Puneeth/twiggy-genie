/**
 * Reads safety limits and yes/no out of a chat message with plain code, before the model runs.
 * If the model misses "no peanuts", the server has already recorded it. Understands Hinglish too.
 */
import { ALLERGEN_VOCABULARY, normalizeAllergens, type Diet } from '../domain/food';

const VOCAB = ALLERGEN_VOCABULARY.map((w) => w.replace(/[_ ]/g, '[ _-]')).join('|');
const LIST = `((?:(?:any|the|and|or|aur|ya|,|&|\\s)*\\b(?:${VOCAB})(?:s|es)?\\b)+)`;
const AVOID = [
  new RegExp(`\\b(?:allerg(?:y|ic|ies)\\s+(?:to|of|from|hai)?|no|without|avoid|skip|bina|not? (?:eat|have))\\s*${LIST}`, 'gi'),
  new RegExp(`${LIST}[\\s-]*(?:free\\b|allerg|(?:ke|ki|se)?\\s*(?:bina|allerg)|(?:mat|nahi|nahin)\\b)`, 'gi'),
];

export interface Limits { allergens: string[]; diet: Diet | null; max_total: number | null }

export function readLimits(message: string): Limits {
  const text = message.toLowerCase().replace(/[’']/g, "'");
  const allergens = new Set<string>();
  if (!/\bnot allergic\b/.test(text)) {
    for (const pattern of AVOID) {
      for (const m of text.matchAll(pattern)) {
        for (const w of m[1].matchAll(new RegExp(`\\b(?:${VOCAB})`, 'gi'))) normalizeAllergens([w[0]]).forEach((a) => allergens.add(a));
      }
    }
  }

  let diet: Diet | null = null;
  const plain = text.replace(/\bnon[\s-]?veg(etarian)?\b/g, '').replace(/\bnot? (a )?veg(etarian)?\b/g, '');
  if (/\bjain\b/.test(plain)) diet = 'jain';
  else if (/\b(vegetarian|pure veg|shakahari)\b|\b(i'?m|i am|only|sirf|strictly) veg\b|\bveg (only|hoon|hu|food|khana)\b/.test(plain)) diet = 'veg';
  else if (/\begg[ei]tarian\b/.test(plain)) diet = 'eggetarian';

  const money = /(?:under|below|within|less than|max(?:imum)?|up ?to|budget(?: of| is)?)\s*(?:rs\.?|inr|₹|rupees)?\s*(\d[\d,]{1,6})(?!\s*(?:min|m\b|hour|km))/.exec(text)
    ?? /(?:rs\.?|₹)?\s*(\d[\d,]{1,6})\s*(?:rs|rupees|rupaye|₹)?\s*(?:ke andar|se kam|tak\b|ke neeche)/.exec(text);
  const max_total = money ? Number(money[1].replace(/,/g, '')) : null;
  return { allergens: [...allergens].sort(), diet, max_total: max_total && max_total >= 20 ? max_total : null };
}

const YES = /^(yes|yep|yeah|yup|ya|ok|okay|sure|confirm(ed)?|go ahead|do it|proceed|place (it|the order|order)|order it|book it|haan?|han|ji|theek hai|thik hai|kar do|mangwa do|order kar do|sounds good|looks good|perfect|great|done)\b/;
const NOT_JUST_YES = /\b(but|no|not|don'?t|nahi|nahin|mat|wait|ruko|cancel|instead|change|make|swap|replace|remove|add|also|more|less|extra|another|badal|hata|aur|what|how|which|why|if|when|kya|kab|only)\b|\d|\?/;

/** True only for a clean yes. "Yes but make it two" is an edit, and the edited cart needs its own yes. */
export function isYes(message: string): boolean {
  const text = message.trim().toLowerCase().replace(/[!.,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length <= 80 && YES.test(text) && !NOT_JUST_YES.test(text);
}

const HINDI = /\b(bhai|yaar|kuch|khana|khaana|chahiye|hai|hain|mujhe|mera|meri|aur|nahi|nahin|kya|haan?|karo?|kar do|mangwa|andar|teekha|accha|theek|thik|wala|wali|bina|dikhao|batao|abhi|jaldi|bhook)\b/i;

/** Decided in code because the small model answered plain English messages in Hinglish. */
export const isHinglish = (message: string) => HINDI.test(message);

const NUMBERS: Record<string, number> = {
  one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, das: 10,
};
export const NUM = `(\\d{1,2}|${Object.keys(NUMBERS).join('|')})`;
export const toNumber = (s: string) => NUMBERS[s] ?? Number(s);

const QUANTITY = [
  new RegExp(`\\bfor ${NUM}\\b(?!\\s*(?:min|rs|rupees))`),
  new RegExp(`\\bmake (?:it|that|them) ${NUM}\\b`),
  new RegExp(`(?:^|\\b(?:order|get|me|want|need|like|add|bhai|send)\\s)\\s*${NUM}\\s+(?!min|rs|rupees|of (?:it|them|those))[a-z]`),
];
/** How many the user asked for, if this message says so. "Spice House 7" is a name, not a quantity. */
export function readQuantity(message: string): number | null {
  const text = message.toLowerCase().trim();
  for (const pattern of QUANTITY) {
    const m = pattern.exec(text);
    if (m) return toNumber(m[1]);
  }
  return null;
}

/** "Swap the paneer for something less spicy" -> "paneer". */
export const readSwap = (message: string): string | null =>
  (/\b(?:swap|replace|change)\s+(?:the |my |this |that )?([a-z ]+?)\s+(?:for|with|to)\b/i.exec(message)
    ?? /\binstead of\s+(?:the |my )?([a-z ]+)/i.exec(message))?.[1].toLowerCase().trim() ?? null;

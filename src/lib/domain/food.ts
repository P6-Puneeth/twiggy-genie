/**
 * Food safety rules. Pure functions with no I/O: every path that can put a dish in a cart
 * or an order goes through dishConflicts().
 */
export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';

export interface DishSafety {
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
}
export interface FoodRules {
  diet: Diet;
  allergens: string[];
}
export interface Conflict {
  code: 'ALLERGEN_CONFLICT' | 'DIET_CONFLICT';
  message: string;
}

/** The allergens the dataset labels. Anything else can only be matched by dish name. */
export const LABELLED_ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];

const ALLERGEN_WORDS: Record<string, string[]> = {
  peanut: ['peanut', 'groundnut', 'moongfali', 'mungfali', 'moongphali'],
  tree_nut: ['tree_nut', 'tree nut', 'treenut', 'cashew', 'kaju', 'almond', 'badam', 'walnut', 'pistachio', 'pista'],
  dairy: ['dairy', 'milk', 'lactose', 'doodh', 'cheese', 'curd', 'ghee'],
  gluten: ['gluten', 'wheat', 'maida', 'atta'],
  soy: ['soy', 'soya', 'soybean', 'soya bean'],
  egg: ['egg', 'anda', 'ande'],
  shellfish: ['shellfish', 'prawn', 'shrimp', 'crab', 'lobster', 'jhinga'],
  fish: ['fish', 'machli', 'machhi'],
};
const CANONICAL = new Map<string, string[]>(
  Object.entries(ALLERGEN_WORDS).flatMap(([key, words]) => words.map((w) => [w, [key]] as [string, string[]])),
);
CANONICAL.set('nut', ['peanut', 'tree_nut']); // "allergic to nuts" must cover both
CANONICAL.set('seafood', ['shellfish', 'fish']);

const singular = (s: string) => CANONICAL.has(s) ? s : s.replace(/s$/, '');

/** "Peanuts" -> ["peanut"], "nuts" -> ["peanut", "tree_nut"]. Unknown words are kept, never dropped. */
export function normalizeAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const word = raw.trim().toLowerCase().replace(/[-_\s]+/g, ' ');
    if (!word || word === 'none') continue;
    const key = singular(word);
    for (const a of CANONICAL.get(key) ?? [key.replace(/ /g, '_')]) out.add(a);
  }
  return [...out].sort();
}

/** Every word that names an allergen, for reading chat messages. Longest first so "tree nut" beats "nut". */
export const ALLERGEN_VOCABULARY = [...CANONICAL.keys()].sort((a, b) => b.length - a.length);

export function parseDiet(input: string): Diet | null {
  const s = input.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (['veg', 'vegetarian', 'pureveg'].includes(s)) return 'veg';
  if (s === 'jain') return 'jain';
  if (['eggetarian', 'eggitarian', 'egg'].includes(s)) return 'eggetarian';
  if (['nonveg', 'nonvegetarian'].includes(s)) return 'nonveg';
  return null;
}

const STRICTNESS: Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];
export const stricterDiet = (a: Diet, b: Diet | null | undefined): Diet =>
  b && STRICTNESS.indexOf(b) > STRICTNESS.indexOf(a) ? b : a;

/** Labels plus what the name gives away. The dataset has no "fish" label, so Fish Fry needs this. */
function allergensOf(dish: DishSafety): Set<string> {
  const found = new Set(normalizeAllergens(dish.allergens));
  const name = ` ${dish.name.toLowerCase()} `;
  for (const [key, words] of Object.entries(ALLERGEN_WORDS)) {
    if (words.some((w) => new RegExp(`\\b${w}s?\\b`).test(name))) found.add(key);
  }
  return found;
}

export function dishConflicts(dish: DishSafety, rules: FoodRules): Conflict[] {
  const conflicts: Conflict[] = [];
  const contains = allergensOf(dish);
  for (const a of normalizeAllergens(rules.allergens)) {
    if (contains.has(a) || ` ${dish.name.toLowerCase()}`.includes(` ${a.replace(/_/g, ' ')}`)) {
      conflicts.push({ code: 'ALLERGEN_CONFLICT', message: `${dish.name} contains ${a.replace('_', ' ')}, which this user avoids.` });
    }
  }
  const dietOk =
    rules.diet === 'nonveg' ||
    (rules.diet === 'eggetarian' && dish.veg_type !== 'nonveg') ||
    (rules.diet === 'veg' && dish.veg_type === 'veg') ||
    (rules.diet === 'jain' && dish.veg_type === 'veg' && dish.jain_friendly);
  if (!dietOk) {
    const what = dish.veg_type === 'veg' ? 'not Jain-friendly' : dish.veg_type === 'egg' ? 'made with egg' : 'non-vegetarian';
    conflicts.push({ code: 'DIET_CONFLICT', message: `${dish.name} is ${what}, and this user's diet is ${rules.diet}.` });
  }
  return conflicts;
}

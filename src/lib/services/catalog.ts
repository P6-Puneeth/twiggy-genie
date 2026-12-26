import { db, type Queryable } from '../db';
import { AppError } from '../errors';
import { dishConflicts, normalizeAllergens, stricterDiet, type Diet, type FoodRules, type VegType } from '../domain/food';
import { parseCity, travelMinutes } from '../domain/geo';
import { safeDescription } from '../domain/sanitize';
import type { Profile } from './users';

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: VegType; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export const publicRestaurant = (r: Restaurant, travel: number) => ({
  id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, ...safeDescription(r),
  rating: round1(r.rating), is_open: r.is_open, open_hours: r.open_hours, price_band: r.price_band, travel_minutes: travel,
});
export const publicDish = (d: Dish, travel: number) => ({
  id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
  spice_level: d.spice_level, allergens: d.allergens, rating: round1(d.rating),
  prep_minutes: d.prep_minutes, eta_minutes: d.prep_minutes + travel,
});

export async function getRestaurant(id: string, q?: Queryable): Promise<Restaurant> {
  const [r] = await (q ?? (await db())).query('SELECT * FROM twiggy.restaurants WHERE id = $1', [id.trim().toUpperCase()]);
  if (!r) throw new AppError('RESTAURANT_NOT_FOUND', `No restaurant with id ${id}.`, {}, 404);
  return r as Restaurant;
}
export async function getDish(id: string, q?: Queryable): Promise<Dish> {
  const [d] = await (q ?? (await db())).query('SELECT * FROM twiggy.dishes WHERE id = $1', [id.trim().toUpperCase()]);
  if (!d) throw new AppError('DISH_NOT_FOUND', `No dish with id ${id}.`, {}, 404);
  return d as Dish;
}

export interface SearchFilters {
  query?: string; city?: string; cuisine?: string; veg?: boolean; min_price?: number; max_price?: number;
  min_rating?: number; max_eta_minutes?: number; min_spice?: number; max_spice?: number;
  exclude_allergens?: string[]; include_closed?: boolean; sort_by?: 'relevance' | 'rating' | 'price' | 'eta'; limit?: number;
}

// Words that carry no dish name. Diet and allergy words are here because rules handle them, not text search.
const STOP = new Set((
  'a an the and or for with some any me i my of in to on is am please order get want need food dish meal lunch ' +
  'dinner breakfast snack good best nice something restaurant from near under below jain vegetarian free without ' +
  'no allergy allergic light mild spicy hot cheap quick fast'
).split(' '));
/** "10 paneer biryanis" -> ["paneer", "biryani"] */
export function searchTerms(query: string): string[] {
  return query.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/)
    .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w))
    .filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
}

/**
 * Finds dishes the user can actually eat, grouped by restaurant. Diet and allergens come from
 * the user's stored rules, so a caller cannot forget them or switch them off.
 */
export async function searchRestaurants(profile: Profile, rules: FoodRules, f: SearchFilters) {
  const found = await search(profile, rules, f);
  // Agents often guess a cuisine next to a dish name. A wrong guess should not hide the dish.
  if (f.cuisine && searchTerms(f.query ?? '').length && !found.total_restaurants && !found.hidden_for_safety.count) {
    return search(profile, rules, { ...f, cuisine: undefined });
  }
  return found;
}

/** Tells the agent what to do next, at the moment it reads the results. */
function searchNote(city: string, exact: boolean, shown: number, hidden: number): string {
  if (shown && exact) return '';
  if (shown) return `Nobody in ${city} has exactly this right now. These are the closest dishes. Another search will not find it, so offer one of these as a substitute and say so.`;
  if (hidden) return 'Matches exist, but all of them break the diet or allergy rules. Say so, then search for a different dish.';
  return 'Nothing matches. Search again without the query, or with fewer filters.';
}

async function search(profile: Profile, rules: FoodRules, f: SearchFilters) {
  const city = f.city ? parseCity(f.city) : profile.city;
  if (!city) throw new AppError('UNKNOWN_CITY', `Twiggy does not serve ${f.city}.`);
  const strict: FoodRules = {
    diet: f.veg ? stricterDiet(rules.diet, 'veg') : rules.diet,
    allergens: normalizeAllergens([...rules.allergens, ...(f.exclude_allergens ?? [])]),
  };
  const rows = await (await db()).query(
    `SELECT to_jsonb(r) AS r, to_jsonb(d) AS d FROM twiggy.dishes d JOIN twiggy.restaurants r ON r.id = d.restaurant_id
      WHERE r.city = $1 AND (r.is_open OR $2) AND r.rating >= $3 AND d.price BETWEEN $4::numeric AND $5::numeric
        AND d.spice_level BETWEEN $6::numeric AND $7::numeric AND ($8::text IS NULL OR r.cuisine ILIKE '%' || $8 || '%')`,
    [city, f.include_closed ?? false, f.min_rating ?? 0, f.min_price ?? 0, f.max_price ?? 1_000_000,
      f.min_spice ?? (/\bspicy\b/i.test(f.query ?? '') && !/\b(less|not|non|no)\b/i.test(f.query ?? '') ? 3 : 0), f.max_spice ?? 5, f.cuisine?.trim().replace(/s$/i, '') || null],
  );

  const words = searchTerms(f.query ?? '');
  const terms = words.length === 1 && words[0] === 'veg' ? [] : words; // "veg food" is a diet, not a dish name
  const numbers: string[] = (f.query ?? '').match(/\b\d+\b/g) ?? [];
  const scored = rows.flatMap(({ r, d }) => {
    const travel = travelMinutes(r, profile);
    if (d.prep_minutes + travel > (f.max_eta_minutes ?? Infinity)) return [];
    const inDish = d.name.toLowerCase();
    const cuisine = r.cuisine.toLowerCase();
    // Restaurant names say little about the food ("Biryani Express 93" sells street food), so a word from
    // one counts only when the user really named the place: its number, or two words of its name.
    const place = r.name.toLowerCase().split(' ');
    const placeWords = terms.filter((t) => place.includes(t));
    const numbered = placeWords.length > 0 && numbers.includes(place.at(-1)!);
    const named = numbered || (placeWords.length >= 2 && !numbers.length) || (f.query ?? '').toUpperCase().includes(r.id);
    const hits = terms.filter((t) => inDish.includes(t) || cuisine.includes(t) || (named && (place.includes(t) || r.id.toLowerCase() === t)));
    const score = hits.reduce((n, t) => n + (inDish.includes(t) ? 2 : 1), numbered ? 5 : 0);
    const matched = hits.length;
    return [{ r: r as Restaurant, d: d as Dish, travel, score, matched, conflicts: dishConflicts(d, strict) }];
  });

  // Prefer results matching every word. If there are none, fall back to the closest and say so.
  const bestMatch = Math.max(0, ...scored.map((s) => s.matched));
  const candidates = terms.length ? scored.filter((s) => s.matched === bestMatch && bestMatch > 0) : scored;
  const allowed = candidates.filter((s) => s.conflicts.length === 0);
  const hidden = candidates.filter((s) => s.conflicts.length > 0);

  const order = {
    relevance: (a: any, b: any) => b.score - a.score || b.d.rating + b.r.rating - (a.d.rating + a.r.rating),
    rating: (a: any, b: any) => b.r.rating - a.r.rating || b.d.rating - a.d.rating,
    price: (a: any, b: any) => a.d.price - b.d.price,
    eta: (a: any, b: any) => a.d.prep_minutes + a.travel - (b.d.prep_minutes + b.travel),
  }[f.sort_by ?? 'relevance'];
  allowed.sort((a, b) => order(a, b) || a.d.id.localeCompare(b.d.id));

  const groups = new Map<string, typeof allowed>();
  for (const s of allowed) groups.set(s.r.id, [...(groups.get(s.r.id) ?? []), s]);
  const restaurants = [...groups.values()].slice(0, f.limit ?? 5).map((list) => ({
    ...publicRestaurant(list[0].r, list[0].travel),
    dishes: list.slice(0, 5).map((s) => publicDish(s.d, s.travel)),
  }));

  const exact = terms.length === 0 || bestMatch === terms.length;
  return {
    city,
    note: searchNote(city, exact, groups.size, hidden.length),
    total_restaurants: groups.size,
    restaurants,
    exact_match: exact,
    applied_rules: { diet: strict.diet, allergens: strict.allergens },
    hidden_for_safety: {
      count: hidden.length,
      examples: [...new Set(hidden.flatMap((h) => h.conflicts.map((c) => c.message)))].slice(0, 3),
    },
  };
}

export async function getMenu(
  profile: Profile, rules: FoodRules, restaurantId: string,
  f: { max_price?: number; max_spice?: number; only_allowed?: boolean } = {},
) {
  const r = await getRestaurant(restaurantId);
  const travel = travelMinutes(r, profile);
  const dishes = (await (await db()).query('SELECT * FROM twiggy.dishes WHERE restaurant_id = $1 ORDER BY id', [r.id])) as Dish[];
  const items = dishes
    .filter((d) => d.price <= (f.max_price ?? Infinity) && d.spice_level <= (f.max_spice ?? 5))
    .map((d) => {
      const conflicts = dishConflicts(d, rules);
      return { ...publicDish(d, travel), allowed: conflicts.length === 0, blocked_reasons: conflicts.map((c) => c.message) };
    })
    .filter((d) => d.allowed || !f.only_allowed);
  return {
    restaurant: publicRestaurant(r, travel),
    deliverable: r.is_open && r.city === profile.city,
    applied_rules: { diet: rules.diet as Diet, allergens: rules.allergens },
    items,
  };
}

/** Every word used in a dish, cuisine or restaurant name. Lets basic mode tell "biryani" from "something". */
export async function catalogWords(): Promise<Set<string>> {
  const rows = await (await db()).query(
    `SELECT DISTINCT name AS n FROM twiggy.dishes UNION SELECT cuisine FROM twiggy.restaurants UNION SELECT name FROM twiggy.restaurants`,
  );
  const variants = new Set(['regular', 'large', 'special', 'combo', 'street', 'co']);
  return new Set(rows.flatMap((r) => searchTerms(r.n)).filter((w) => !variants.has(w)));
}

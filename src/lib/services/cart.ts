import { db, type Queryable } from '../db';
import { AppError } from '../errors';
import { dishConflicts, LABELLED_ALLERGENS, normalizeAllergens, stricterDiet, type Diet, type FoodRules } from '../domain/food';
import { travelMinutes } from '../domain/geo';
import { getDish, getRestaurant, publicDish, type Dish } from './catalog';
import { getProfile, type Profile } from './users';

export const MAX_QUANTITY = 50;

/** What applies to this user right now: their profile, tightened by what they said in this conversation. */
export interface ActiveRules extends FoodRules {
  /** The lower of the profile budget and any "under 300" said in chat. Null = no limit. */
  limit: number | null;
}

/** Creates the cart if needed and locks it, so parallel calls for one user run one after another. */
export async function lockCart(q: Queryable, userId: string) {
  await q.query('INSERT INTO twiggy.carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  const [cart] = await q.query('SELECT * FROM twiggy.carts WHERE user_id = $1 FOR UPDATE', [userId]);
  return cart;
}

export function rulesFrom(profile: Profile, cart?: Record<string, any>): ActiveRules {
  const limits = [profile.budget, cart?.request_max_total].filter((n): n is number => n != null);
  return {
    diet: stricterDiet(profile.diet, cart?.request_diet),
    allergens: normalizeAllergens([...profile.allergens, ...(cart?.request_allergens ?? [])]),
    limit: limits.length ? Math.min(...limits) : null,
  };
}

export async function activeRules(userId: string): Promise<{ profile: Profile; rules: ActiveRules }> {
  const d = await db();
  const [profile, [cart]] = await Promise.all([
    getProfile(userId),
    d.query('SELECT * FROM twiggy.carts WHERE user_id = $1', [userId]),
  ]);
  return { profile, rules: rulesFrom(profile, cart) };
}

/** Records limits said in conversation. Allergens add up; a stricter diet sticks; the latest budget wins. */
export async function tightenRules(userId: string, t: { allergens?: string[]; diet?: Diet | null; max_total?: number | null }) {
  await (await db()).tx(async (q) => {
    const cart = await lockCart(q, userId);
    await q.query(
      `UPDATE twiggy.carts SET request_allergens = $2, request_diet = $3, request_max_total = $4 WHERE user_id = $1`,
      [
        userId,
        normalizeAllergens([...cart.request_allergens, ...(t.allergens ?? [])]),
        t.diet ? stricterDiet(cart.request_diet ?? 'nonveg', t.diet) : cart.request_diet,
        t.max_total ?? cart.request_max_total,
      ],
    );
  });
}

/** Starting a new chat empties the cart and forgets limits said in the old one. The profile stays. */
export async function resetCart(userId: string) {
  await (await db()).query('DELETE FROM twiggy.carts WHERE user_id = $1', [userId]);
}

type Line = Dish & { quantity: number };

export async function readCart(userId: string, q?: Queryable) {
  const c = q ?? (await db());
  const profile = await getProfile(userId, c);
  const [cart] = await c.query('SELECT * FROM twiggy.carts WHERE user_id = $1', [userId]);
  const lines = (await c.query(
    `SELECT d.*, i.quantity FROM twiggy.cart_items i JOIN twiggy.dishes d ON d.id = i.dish_id
      WHERE i.user_id = $1 ORDER BY i.added_at`,
    [userId],
  )) as Line[];
  const rules = rulesFrom(profile, cart);
  const restaurant = lines.length ? await getRestaurant(lines[0].restaurant_id, c) : null;
  const travel = restaurant ? travelMinutes(restaurant, profile) : 0;
  const prep = Math.max(0, ...lines.map((l) => l.prep_minutes));
  const total = lines.reduce((s, l) => s + l.price * l.quantity, 0);

  const warnings: string[] = [];
  if (rules.limit !== null && total > rules.limit) warnings.push(`Total ₹${total} is over the ₹${rules.limit} budget.`);
  const unlabelled = rules.allergens.filter((a) => !LABELLED_ALLERGENS.includes(a));
  if (unlabelled.length && lines.length) {
    warnings.push(`Restaurants do not label ${unlabelled.join(', ')}. Only dish names were checked, so please ask the restaurant.`);
  }
  return {
    profile, rules, restaurant, lines, prep, travel, warnings,
    view: {
      restaurant: restaurant && { id: restaurant.id, name: restaurant.name },
      items: lines.map((l) => ({
        dish_id: l.id, name: l.name, quantity: l.quantity, unit_price: l.price, line_total: l.price * l.quantity,
        spice_level: l.spice_level, veg_type: l.veg_type, allergens: l.allergens,
      })),
      total,
      budget: rules.limit,
      eta_minutes: lines.length ? prep + travel : null,
      warnings,
    },
  };
}
export type CartView = Awaited<ReturnType<typeof readCart>>['view'];

/** A few dishes from the same place that this user can have, to offer when one is refused. */
async function alternatives(q: Queryable, dish: Dish, rules: FoodRules, travel: number) {
  const all = (await q.query('SELECT * FROM twiggy.dishes WHERE restaurant_id = $1 ORDER BY rating DESC, id', [dish.restaurant_id])) as Dish[];
  return all.filter((d) => dishConflicts(d, rules).length === 0).slice(0, 3).map((d) => publicDish(d, travel));
}

export interface AddInput {
  dish_id: string;
  quantity?: number;
  /** add: on top of what is there. set: exactly this many, 0 removes the dish. */
  mode?: 'add' | 'set';
  /** Swap: removes this dish in the same step. */
  replace_dish_id?: string;
  /** Needed to drop a cart from another restaurant. */
  clear_cart?: boolean;
}

export async function addToCart(userId: string, input: AddInput): Promise<CartView> {
  const quantity = input.quantity ?? 1;
  const setting = input.mode === 'set';
  if (!Number.isInteger(quantity) || quantity < (setting ? 0 : 1) || quantity > MAX_QUANTITY) {
    throw new AppError('BAD_QUANTITY', `Quantity must be a whole number from 1 to ${MAX_QUANTITY}. Use mode "set" with 0 to remove a dish.`);
  }
  return (await db()).tx(async (q) => {
    const cart = await lockCart(q, userId);
    const profile = await getProfile(userId, q);
    const dish = await getDish(input.dish_id, q);

    if (setting && quantity === 0) {
      await q.query('DELETE FROM twiggy.cart_items WHERE user_id = $1 AND dish_id = $2', [userId, dish.id]);
      return (await readCart(userId, q)).view;
    }

    const restaurant = await getRestaurant(dish.restaurant_id, q);
    const rules = rulesFrom(profile, cart);
    const travel = travelMinutes(restaurant, profile);

    // Safety first, so the answer to an unsafe dish is always "unsafe", not "closed".
    const conflicts = dishConflicts(dish, rules);
    if (conflicts.length) {
      throw new AppError(conflicts[0].code, `Not added. ${conflicts.map((c) => c.message).join(' ')}`, {
        conflicts, safe_alternatives: await alternatives(q, dish, rules, travel),
      });
    }
    if (!restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders.`);
    if (restaurant.city !== profile.city) {
      throw new AppError('OUT_OF_AREA', `${restaurant.name} is in ${restaurant.city} and cannot deliver to ${profile.city}.`);
    }

    const [{ other }] = await q.query(
      `SELECT count(*)::int AS other FROM twiggy.cart_items i JOIN twiggy.dishes d ON d.id = i.dish_id
        WHERE i.user_id = $1 AND d.restaurant_id <> $2 AND i.dish_id <> $3`,
      [userId, restaurant.id, input.replace_dish_id?.trim().toUpperCase() ?? ''],
    );
    if (other > 0 && !input.clear_cart) {
      throw new AppError('DIFFERENT_RESTAURANT', 'The cart has dishes from another restaurant. Call again with clear_cart: true to start over with this one.');
    }
    if (input.clear_cart) await q.query('DELETE FROM twiggy.cart_items WHERE user_id = $1', [userId]);
    if (input.replace_dish_id) {
      const gone = await q.query('DELETE FROM twiggy.cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING 1', [
        userId, input.replace_dish_id.trim().toUpperCase(),
      ]);
      if (!gone.length && !input.clear_cart) throw new AppError('NOT_IN_CART', `${input.replace_dish_id} is not in the cart, so it cannot be replaced.`);
    }

    const [existing] = await q.query('SELECT quantity FROM twiggy.cart_items WHERE user_id = $1 AND dish_id = $2', [userId, dish.id]);
    const next = setting ? quantity : (existing?.quantity ?? 0) + quantity;
    if (next > MAX_QUANTITY) throw new AppError('BAD_QUANTITY', `At most ${MAX_QUANTITY} of one dish per order.`);
    await q.query(
      `INSERT INTO twiggy.cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, dish.id, next],
    );
    return (await readCart(userId, q)).view;
  });
}

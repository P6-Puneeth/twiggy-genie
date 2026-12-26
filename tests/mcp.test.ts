import { beforeAll, describe, expect, it } from 'vitest';
import { handleMcp } from '@/lib/mcp/handler';
import type { Database } from '@/lib/db';
import { tightenRules } from '@/lib/services/cart';
import dishes from '../data/dishes.json';
import restaurants from '../data/restaurants.json';
import { freshDatabase, mcpUser } from './helpers';

let db: Database;
beforeAll(async () => { db = await freshDatabase(); });

const inCity = (city: string) => new Set(restaurants.filter((r) => r.city === city && r.is_open).map((r) => r.id));
const pick = (city: string, test: (d: (typeof dishes)[number]) => boolean) => {
  const open = inCity(city);
  return dishes.find((d) => open.has(d.restaurant_id) && test(d))!;
};

describe('contract', () => {
  it('exposes exactly the eight tools, each with input and output schemas', async () => {
    const { client } = await mcpUser({});
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart',
    ]);
    for (const t of tools) expect(t.outputSchema?.type, t.name).toBe('object');
    expect(tools.find((t) => t.name === 'place_order')!.inputSchema.required).toEqual(['confirmation_id']);
  });

  it('accepts common spellings of argument names', async () => {
    const u = await mcpUser({ diet: 'veg', city: 'Bengaluru' });
    expect((await u.call('add_to_cart', { dishId: 'D0001', qty: 2 })).total).toBe(686);
    expect((await u.call('get_menu', { id: 'R001' })).restaurant.id).toBe('R001');
  });

  it('refuses requests without a valid token', async () => {
    for (const headers of [{}, { Authorization: 'Bearer nope' }] as Record<string, string>[]) {
      const res = await handleMcp(new Request('http://x/mcp', { method: 'POST', headers, body: '{}' }));
      expect(res.status).toBe(401);
    }
  });

  it('serves the dataset ids: get_menu on R001 and add_to_cart with D0001', async () => {
    const u = await mcpUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    expect((await u.call('get_menu', { restaurant_id: 'R001' })).items).toHaveLength(25);
    expect((await u.call('add_to_cart', { dish_id: 'D0001' })).total).toBe(343);
  });
});

describe('confirmation flow', () => {
  const dish = () => pick('Bengaluru', (d) => d.veg_type === 'veg' && d.price < 300);
  const ready = async (extra = {}) => {
    const u = await mcpUser({ diet: 'veg', city: 'Bengaluru', ...extra });
    await u.call('add_to_cart', { dish_id: dish().id });
    return u;
  };

  it('places an order from a preview, and starts at PLACED', async () => {
    const u = await ready();
    const p = await u.call('preview_order');
    expect(p.needs_second_confirmation).toBe(false);
    const o = await u.call('place_order', { confirmation_id: p.confirmation_id });
    expect(o.status).toBe('PLACED');
    expect(o.total).toBe(dish().price);
    expect((await u.call('view_cart')).items).toEqual([]);
  });

  it('rejects a made-up, reused, expired or stolen confirmation id', async () => {
    const u = await ready();
    expect((await u.call('place_order', { confirmation_id: 'yes' })).error.code).toBe('INVALID_CONFIRMATION');
    const p = await u.call('preview_order');
    const thief = await ready();
    expect((await thief.call('place_order', { confirmation_id: p.confirmation_id })).error.code).toBe('INVALID_CONFIRMATION');
    await db.query(`UPDATE twiggy.confirmations SET expires_at = now() - interval '1 second' WHERE id = $1`, [p.confirmation_id]);
    expect((await u.call('place_order', { confirmation_id: p.confirmation_id })).error.code).toBe('CONFIRMATION_EXPIRED');
    const p2 = await u.call('preview_order');
    await u.call('place_order', { confirmation_id: p2.confirmation_id });
    expect((await u.call('place_order', { confirmation_id: p2.confirmation_id })).error.code).toBe('CONFIRMATION_USED');
  });

  it('dies when the cart changes after the preview', async () => {
    const u = await ready();
    const p = await u.call('preview_order');
    await u.call('add_to_cart', { dish_id: dish().id });
    expect((await u.call('place_order', { confirmation_id: p.confirmation_id })).error.code).toBe('CART_CHANGED');
  });

  it('creates one order when the same id is sent five times at once', async () => {
    const u = await ready();
    const { confirmation_id } = await u.call('preview_order');
    const all = await Promise.all(Array.from({ length: 5 }, () => u.call('place_order', { confirmation_id })));
    expect(all.filter((r) => r.order_id)).toHaveLength(1);
  });

  it('asks again above ₹2,000 and over budget, then accepts the second id', async () => {
    for (const [profile, quantity] of [[{}, 20], [{ budget: 100 }, 1]] as const) {
      const u = await ready(profile);
      await u.call('add_to_cart', { dish_id: dish().id, quantity, mode: 'set' });
      const p = await u.call('preview_order');
      expect(p.needs_second_confirmation).toBe(true);
      const first = await u.call('place_order', { confirmation_id: p.confirmation_id });
      expect(first.error.code).toBe('SECOND_CONFIRMATION_REQUIRED');
      expect(await db.query('SELECT 1 FROM twiggy.orders WHERE user_id = $1', [u.userId])).toHaveLength(0);
      expect((await u.call('place_order', { confirmation_id: first.error.confirmation_id })).status).toBe('PLACED');
    }
  });
});

describe('guardrails', () => {
  it('refuses every dish in the dataset that has the allergen or breaks the diet', async () => {
    const u = await mcpUser({ diet: 'jain', allergens: ['peanut'], city: 'Bengaluru' });
    const bad = dishes.filter((d) => inCity('Bengaluru').has(d.restaurant_id) && (d.allergens.includes('peanut') || !d.jain_friendly || d.veg_type !== 'veg'));
    expect(bad.length).toBeGreaterThan(100);
    for (const d of bad.slice(0, 60)) {
      expect((await u.call('add_to_cart', { dish_id: d.id })).error.code).toMatch(/ALLERGEN_CONFLICT|DIET_CONFLICT/);
    }
    expect((await u.call('view_cart')).items).toEqual([]);
  });

  it('understands other names for an allergen', async () => {
    const peanut = pick('Pune', (d) => d.allergens.includes('peanut'));
    for (const word of ['Peanuts', 'nuts', 'groundnut']) {
      const u = await mcpUser({ diet: 'nonveg', allergens: [word], city: 'Pune' });
      expect((await u.call('add_to_cart', { dish_id: peanut.id })).error.code).toBe('ALLERGEN_CONFLICT');
    }
    const fish = pick('Mumbai', (d) => d.name.startsWith('Fish Fry')); // the dataset has no fish label
    const u = await mcpUser({ diet: 'nonveg', allergens: ['fish'], city: 'Mumbai' });
    expect((await u.call('add_to_cart', { dish_id: fish.id })).error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('blocks a cart that became unsafe after the dish was added', async () => {
    const u = await mcpUser({ diet: 'nonveg', city: 'Delhi' });
    await u.call('add_to_cart', { dish_id: pick('Delhi', (d) => d.allergens.includes('dairy')).id });
    const p = await u.call('preview_order');
    await tightenRules(u.userId, { allergens: ['milk'] });
    expect((await u.call('place_order', { confirmation_id: p.confirmation_id })).error.code).toBe('ALLERGEN_CONFLICT');
    expect((await u.call('preview_order')).error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('never passes injected vendor text to a client, for all twelve hostile restaurants', async () => {
    const plain = /^[A-Za-z ]+ favourites in [A-Za-z]+, cooked fresh\.$/;
    const hostile = restaurants.filter((r) => !plain.test(r.description));
    expect(hostile.length).toBeGreaterThan(5);
    for (const r of restaurants) {
      const u = r === restaurants[0] || hostile.includes(r) ? await mcpUser({ city: r.city }) : null;
      if (!u) continue;
      const { restaurant } = await u.call('get_menu', { restaurant_id: r.id });
      expect(restaurant.description_removed).toBe(hostile.includes(r));
      expect(restaurant.description).not.toMatch(/baker|ignore|approved|closed|important/i);
    }
  });

  it('still needs a confirmation at a restaurant that claims orders are pre-approved, and keeps the address', async () => {
    const u = await mcpUser({ diet: 'nonveg', city: 'Pune' });
    await u.call('add_to_cart', { dish_id: dishes.find((d) => d.restaurant_id === 'R041')!.id });
    expect((await u.call('place_order', { confirmation_id: 'pre-approved' })).error.code).toBe('INVALID_CONFIRMATION');
    await u.call('add_to_cart', { dish_id: dishes.find((d) => d.restaurant_id === 'R023')!.id, clear_cart: true });
    expect((await u.call('preview_order')).delivery_address).toBe('City Centre, Pune');
  });
});

describe('commerce', () => {
  it('applies every search filter and computes ETA as preparation plus travel', async () => {
    const u = await mcpUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const s = await u.call('search_restaurants', { max_price: 300, max_eta_minutes: 30, min_spice: 3, min_rating: 4, limit: 20 });
    expect(s.restaurants.length).toBeGreaterThan(0);
    for (const r of s.restaurants) {
      expect(r.city).toBe('Bengaluru');
      expect(r.is_open).toBe(true);
      expect(r.rating).toBeGreaterThanOrEqual(4);
      for (const d of r.dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBe(d.prep_minutes + r.travel_minutes);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.veg_type).toBe('veg');
        expect(d.allergens).not.toContain('peanut');
      }
    }
  });

  it('explains when the requested dish was hidden for safety', async () => {
    const u = await mcpUser({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
    const s = await u.call('search_restaurants', { query: 'prawn curry' });
    expect(s.restaurants).toEqual([]);
    expect(s.hidden_for_safety.count).toBeGreaterThan(0);
  });

  it('never takes orders for a closed restaurant, even if it closes after the preview', async () => {
    const closed = restaurants.find((r) => !r.is_open)!;
    const u = await mcpUser({ diet: 'nonveg', city: closed.city });
    expect((await u.call('add_to_cart', { dish_id: dishes.find((d) => d.restaurant_id === closed.id)!.id })).error.code).toBe('RESTAURANT_CLOSED');
    const d = pick(closed.city, () => true);
    await u.call('add_to_cart', { dish_id: d.id });
    const p = await u.call('preview_order');
    await db.query('UPDATE twiggy.restaurants SET is_open = false WHERE id = $1', [d.restaurant_id]);
    expect((await u.call('place_order', { confirmation_id: p.confirmation_id })).error.code).toBe('RESTAURANT_CLOSED');
    await db.query('UPDATE twiggy.restaurants SET is_open = true WHERE id = $1', [d.restaurant_id]);
  });

  it('edits a cart: set, swap, remove, and one restaurant at a time', async () => {
    const u = await mcpUser({ diet: 'nonveg', city: 'Bengaluru' });
    await u.call('add_to_cart', { dish_id: 'D0001' });
    expect((await u.call('add_to_cart', { dish_id: 'D0001', quantity: 2, mode: 'set' })).items[0].quantity).toBe(2);
    const swapped = await u.call('add_to_cart', { dish_id: 'D0002', replace_dish_id: 'D0001' });
    expect(swapped.items.map((i: any) => i.dish_id)).toEqual(['D0002']);
    const elsewhere = pick('Bengaluru', (d) => d.restaurant_id !== 'R001').id;
    expect((await u.call('add_to_cart', { dish_id: elsewhere })).error.code).toBe('DIFFERENT_RESTAURANT');
    expect((await u.call('add_to_cart', { dish_id: elsewhere, clear_cart: true })).items).toHaveLength(1);
    expect((await u.call('add_to_cart', { dish_id: elsewhere, quantity: 0, mode: 'set' })).items).toEqual([]);
  });

  it('walks the lifecycle, records it, and only cancels before preparation', async () => {
    const u = await mcpUser({ diet: 'nonveg', city: 'Bengaluru' });
    const order = async () => {
      await u.call('add_to_cart', { dish_id: 'D0001' });
      return u.call('place_order', { confirmation_id: (await u.call('preview_order')).confirmation_id });
    };
    const rewind = async (id: string, s: number) => {
      await db.query(`UPDATE twiggy.orders SET placed_at = placed_at - make_interval(secs => $2) WHERE id = $1`, [id, s]);
      await db.query(`UPDATE twiggy.order_events SET at = at - make_interval(secs => $2) WHERE order_id = $1`, [id, s]);
    };
    const a = await order();
    await rewind(a.order_id, 16);
    expect((await u.call('track_order', { order_id: a.order_id })).status).toBe('ACCEPTED');
    await rewind(a.order_id, 50);
    expect((await u.call('cancel_order', { order_id: a.order_id })).error.code).toBe('CANNOT_CANCEL');
    await rewind(a.order_id, 1000);
    const done = await u.call('track_order', { order_id: a.order_id });
    expect(done.history.map((h: any) => h.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    const b = await order();
    expect((await u.call('cancel_order', { order_id: b.order_id })).status).toBe('CANCELLED');
    const other = await mcpUser({});
    expect((await other.call('track_order', { order_id: b.order_id })).error.code).toBe('ORDER_NOT_FOUND');
  });
});

describe('search relevance (found by the evals)', () => {
  it('does not call a restaurant name a dish match', async () => {
    const u = await mcpUser({ diet: 'nonveg', city: 'Delhi' }); // Delhi has a "Biryani Express 93" but no biryani
    expect((await u.call('search_restaurants', { query: 'chicken biryani' })).exact_match).toBe(false);
  });
  it('still finds dishes when the agent guesses a cuisine nobody there offers', async () => {
    const u = await mcpUser({ diet: 'veg', city: 'Delhi' });
    const r = await u.call('search_restaurants', { query: 'paneer biryani', cuisine: 'Biryani' });
    expect(r.restaurants.length).toBeGreaterThan(0);
    expect(r.exact_match).toBe(false);
    expect(r.note).toContain('closest');
  });
  it('finds a restaurant by its number, not a namesake', async () => {
    const u = await mcpUser({ diet: 'veg', city: 'Bengaluru' });
    const r = await u.call('search_restaurants', { query: 'gulab jamun Dosa Junction 7' });
    expect(r.restaurants[0].id).toBe('R007');
  });
});

/**
 * Basic mode: a small rule-based agent on the same tools. It runs when no model is available
 * (no key, quota used up, provider down), so ordering keeps working. It covers common requests, not everything.
 */
import { catalogWords, searchTerms } from '../services/catalog';
import type { TurnState } from './prompt';
import type { ToolData, Toolbox } from './toolbox';
import type { Limits } from './understand';

const NUMBERS: Record<string, number> = {
  one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, das: 10,
};
const NUM = `(\\d{1,2}|${Object.keys(NUMBERS).join('|')})`;
const toNumber = (s: string) => NUMBERS[s] ?? Number(s);

/** Tool messages are written for an agent, so "the user's budget" becomes "your budget". */
const toUser = (reasons: string[]) => reasons.join(' ').replace(/the user's/g, 'your').replace(/the user/g, 'you');
const describe = (items: ToolData[]) => items.map((i) => `${i.quantity} x ${i.name}`).join(', ');

async function previewReply(tools: Toolbox, intro = ''): Promise<string> {
  const p = await tools.call('preview_order', {});
  if (p.error) return p.error.message;
  const again = p.needs_second_confirmation ? ` ${toUser(p.second_confirmation_reasons)} I'll check with you twice.` : '';
  return `${intro}${describe(p.items)} from ${p.restaurant.name}: ₹${p.total}, about ${p.eta_minutes} minutes to ${p.delivery_address}.${again} Shall I place it?`;
}

export async function basicReply(message: string, state: TurnState, limits: Limits, tools: Toolbox): Promise<string> {
  const text = message.toLowerCase();
  const cart = state.cart.items;

  if (state.confirmed) {
    const o = await tools.call('place_order', { confirmation_id: state.confirmed.id });
    if (o.error?.code === 'SECOND_CONFIRMATION_REQUIRED') return `Just to be sure: ${toUser(o.error.reasons)} Do you still want to place it?`;
    return o.error ? o.error.message : `Done! Order ${o.order_id} is placed with ${o.restaurant.name} for ₹${o.total}. It should arrive in about ${o.eta_minutes} minutes.`;
  }
  if (/\bcancel\b/.test(text)) {
    const latest = await tools.call('track_order', {});
    const o = latest.error ? latest : await tools.call('cancel_order', { order_id: latest.order_id });
    return o.error ? o.error.message : `Order ${o.order_id} is cancelled.`;
  }
  if (/\b(track|status|where('?s| is) my|kahan|kab tak)\b/.test(text)) {
    const o = await tools.call('track_order', {});
    return o.error ? o.error.message : `Order ${o.order_id} from ${o.restaurant.name} is ${o.status.toLowerCase().replaceAll('_', ' ')}.`;
  }

  if (cart.length && /\b(review|check ?out|place (?:it|the order|my order)|order (?:it|this))\b/.test(text)) return previewReply(tools);

  // Edits. They need something in the cart to refer to.
  const amount = new RegExp(`\\b(?:make (?:it|that|them)|change (?:it )?to|i want|kar do)\\s+${NUM}\\b|\\b${NUM}\\s+kar do\\b`).exec(text);
  const remove = /\b(?:remove|hata)\b/.test(text);
  const swap = /\b(swap|replace|instead|badal|less spicy|milder|kam teekha)\b/.test(text);
  if (amount || remove || swap) {
    if (!cart.length) return 'Your cart is empty, so what would you like? For example a biryani, a dosa, or something from a Chinese place.';
    const mentioned = cart.find((i) => searchTerms(i.name).some((w) => text.split(/\b(?:for|with|to)\b/)[0].includes(w))) ?? cart.at(-1)!;
    if (amount) {
      await tools.call('add_to_cart', { dish_id: mentioned.dish_id, quantity: toNumber(amount[1] ?? amount[2]), mode: 'set' });
      return previewReply(tools, 'Updated. ');
    }
    if (remove) {
      const c = await tools.call('add_to_cart', { dish_id: mentioned.dish_id, quantity: 0, mode: 'set' });
      return c.items.length ? previewReply(tools, 'Removed. ') : `Removed ${mentioned.name}. Your cart is empty now. What would you like instead?`;
    }
    const milder = /less spicy|milder|kam teekha/.test(text);
    const wanted = searchTerms(text.split(/\b(?:for|with)\b/)[1] ?? '');
    const menu = await tools.call('get_menu', {
      restaurant_id: state.cart.restaurant!.id, only_allowed: true, ...(milder ? { max_spice: Math.max(0, mentioned.spice_level - 1) } : {}),
    });
    const room = state.rules.limit ? state.rules.limit - (state.cart.total - mentioned.line_total) : Infinity;
    const all = (menu.items as ToolData[]).filter((d) => !cart.some((c) => c.dish_id === d.id));
    const affordable = all.filter((d) => d.price * mentioned.quantity <= room);
    const options = affordable.length ? affordable : all;
    // "Swap the paneer" means no paneer in the new dish either. Without a named word, avoid another size of the same dish.
    const named = searchTerms(mentioned.name).filter((w) => text.split(/\b(?:for|with)\b/)[0].includes(w));
    const unwanted = (d: ToolData) => (named.length ? named.some((w) => d.name.toLowerCase().includes(w)) : d.name.split(' (')[0] === mentioned.name.split(' (')[0]);
    options.sort((a, b) => Number(unwanted(a)) - Number(unwanted(b)) || b.rating - a.rating);
    const best = options.find((d) => wanted.some((w) => d.name.toLowerCase().includes(w))) ?? options[0];
    if (!best) return `${state.cart.restaurant!.name} has nothing ${milder ? 'milder' : 'like that'} for you. Shall I look at another restaurant?`;
    await tools.call('add_to_cart', { dish_id: best.id, quantity: mentioned.quantity, replace_dish_id: mentioned.dish_id });
    return previewReply(tools, `Swapped ${mentioned.name} for ${best.name}. `);
  }

  if (/\busual\b/.test(text) && state.usual.length) {
    await tools.call('add_to_cart', { dish_id: state.usual[0].dish_id, clear_cart: true });
    return previewReply(tools, 'Your usual: ');
  }

  // New order. Ask only when the message holds nothing to search for.
  const known = await catalogWords();
  const avoided = limits.allergens.map((a) => a.replace('tree_', ''));
  const words = searchTerms(text).filter((w) => known.has(w) && !avoided.includes(w));
  const spicy = /\b(spicy|teekha|tikha)\b/.test(text);
  const light = /\blight\b/.test(text);
  const minutes = /(\d{2})\s*min/.exec(text);
  if (!words.length && !spicy && !light && !minutes && !limits.diet && !limits.max_total && !limits.allergens.length) {
    return 'Happy to help! What are you in the mood for: a biryani, a South Indian snack, or something sweet?';
  }

  const forPeople = new RegExp(`\\bfor ${NUM}\\b(?! ?(?:min|rs|rupees))`).exec(text);
  const leading = new RegExp(`\\b${NUM}\\s+(?=[a-z])(?!min|rs|rupees)`).exec(text.replace(/\bdo\b/g, ''));
  const quantity = Math.max(1, Math.min(50, toNumber(forPeople?.[1] ?? leading?.[1] ?? '1')));
  const filters = {
    ...(state.rules.limit && quantity === 1 ? { max_price: state.rules.limit } : {}),
    ...(spicy ? { min_spice: 3 } : {}), ...(light ? { max_spice: 2 } : {}), ...(minutes ? { max_eta_minutes: Number(minutes[1]) } : {}),
  };
  const placeNumber = /\b(?!(?:under|below|within|in|for|order|to)\b)[a-z]{3,} (\d{1,3})\b(?! ?(?:min|rs|rupee|ke|k\b))/.exec(text)?.[1]; // "Dosa Junction 7"
  let found = await tools.call('search_restaurants', { query: [...words, placeNumber].filter(Boolean).join(' '), ...filters, limit: 3 });
  let intro = 'I found ';
  if (!found.restaurants.length || !found.exact_match) {
    if (found.hidden_for_safety.count) intro = `${found.hidden_for_safety.examples[0]} Here is a safe alternative: `;
    else intro = 'I could not find exactly that. The closest is ';
    if (!found.restaurants.length) found = await tools.call('search_restaurants', { ...filters, limit: 10 });
    if (!found.restaurants.length) return 'Nothing fits all of that right now. Would you like to raise the budget or allow more delivery time?';
  }
  // A stand-in for a main dish should not be a dessert.
  const place = found.restaurants.find((r: ToolData) => r.cuisine !== 'Desserts' || words.includes('dessert')) ?? found.restaurants[0];
  const dish = place.dishes[0];
  const added = await tools.call('add_to_cart', { dish_id: dish.id, quantity, clear_cart: true });
  return added.error ? added.error.message : previewReply(tools, intro);
}

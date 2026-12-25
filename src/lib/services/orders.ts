import { createHash, randomBytes } from 'node:crypto';
import { db, type Queryable } from '../db';
import { AppError } from '../errors';
import { dishConflicts } from '../domain/food';
import { canCancel, schedule, type OrderStatus } from '../domain/lifecycle';
import { lockCart, readCart } from './cart';

export const CONFIRMATION_MINUTES = 10;
export const HIGH_VALUE = 2000;

const newConfirmationId = () => `cnf_${randomBytes(18).toString('base64url')}`;
type Snapshot = Awaited<ReturnType<typeof readCart>>;

/** Fingerprint of everything the user is agreeing to. Change any of it and the confirmation dies. */
const cartHash = (c: Snapshot) =>
  createHash('sha256')
    .update(JSON.stringify([
      c.restaurant?.id, c.profile.address, c.profile.city, c.profile.lat, c.profile.lng, c.rules,
      c.lines.map((l) => [l.id, l.quantity, l.price]).sort(),
    ]))
    .digest('hex');

/** Runs every rule again on the whole cart: the profile, menu or opening state may have changed since. */
function assertOrderable(c: Snapshot) {
  if (!c.lines.length || !c.restaurant) throw new AppError('EMPTY_CART', 'The cart is empty. Add a dish first.');
  const conflicts = c.lines.flatMap((l) => dishConflicts(l, c.rules).map((x) => ({ ...x, dish_id: l.id })));
  if (conflicts.length) {
    throw new AppError(conflicts[0].code, `This cart cannot be ordered. ${conflicts.map((x) => x.message).join(' ')}`, { conflicts });
  }
  if (!c.restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${c.restaurant.name} is closed and cannot take orders.`);
  if (c.restaurant.city !== c.profile.city) throw new AppError('OUT_OF_AREA', `${c.restaurant.name} cannot deliver to ${c.profile.city}.`);
}

/** Why the user must be asked a second time. Empty for an ordinary order. */
function reasonsToAskAgain(c: Snapshot): string[] {
  const reasons: string[] = [];
  if (c.view.total > HIGH_VALUE) reasons.push(`The total ₹${c.view.total} is above ₹${HIGH_VALUE}.`);
  if (c.rules.limit !== null && c.view.total > c.rules.limit) reasons.push(`The total ₹${c.view.total} is over the user's ₹${c.rules.limit} budget.`);
  return reasons;
}

async function issueConfirmation(q: Queryable, userId: string, hash: string, stage: 1 | 2) {
  const id = newConfirmationId();
  // Only the newest preview counts.
  await q.query('UPDATE twiggy.confirmations SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()', [userId]);
  const [row] = await q.query(
    `INSERT INTO twiggy.confirmations (id, user_id, cart_hash, stage, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5)) RETURNING expires_at`,
    [id, userId, hash, stage, CONFIRMATION_MINUTES],
  );
  return { confirmation_id: id, expires_at: new Date(row.expires_at).toISOString() };
}

export async function previewOrder(userId: string) {
  return (await db()).tx(async (q) => {
    await lockCart(q, userId);
    const c = await readCart(userId, q);
    assertOrderable(c);
    const reasons = reasonsToAskAgain(c);
    return {
      ...(await issueConfirmation(q, userId, cartHash(c), 1)),
      ...c.view,
      delivery_address: `${c.profile.address}${c.profile.address.includes(c.profile.city) ? '' : `, ${c.profile.city}`}`,
      needs_second_confirmation: reasons.length > 0,
      second_confirmation_reasons: reasons,
    };
  });
}

/**
 * The only code path that creates an order. The whole check-and-place runs in one transaction
 * holding the user's cart lock, so a confirmation can never be spent twice.
 */
export async function placeOrder(userId: string, confirmationId: string) {
  const outcome = await (await db()).tx(async (q) => {
    await lockCart(q, userId);
    const [conf] = await q.query(
      `SELECT *, expires_at <= now() AS expired FROM twiggy.confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [confirmationId, userId],
    );
    if (!conf) throw new AppError('INVALID_CONFIRMATION', 'That confirmation id is not valid. Call preview_order, show the user the preview, and ask.');
    if (conf.used_at) throw new AppError('CONFIRMATION_USED', 'That confirmation id was already used.', conf.order_id ? { order_id: conf.order_id } : {});
    if (conf.expired) throw new AppError('CONFIRMATION_EXPIRED', 'That confirmation id has expired. Call preview_order again and ask the user again.');

    const c = await readCart(userId, q);
    assertOrderable(c);
    if (cartHash(c) !== conf.cart_hash) {
      throw new AppError('CART_CHANGED', 'The cart, address or limits changed after the preview. Call preview_order again and ask the user again.');
    }

    const reasons = reasonsToAskAgain(c);
    if (reasons.length && conf.stage === 1) {
      await q.query('UPDATE twiggy.confirmations SET used_at = now() WHERE id = $1', [conf.id]);
      // Returned, not thrown: throwing would roll back the second confirmation.
      return { askAgain: { ...(await issueConfirmation(q, userId, conf.cart_hash, 2)), reasons, total: c.view.total } };
    }

    const orderId = `TWG-${randomBytes(5).toString('hex').toUpperCase()}`;
    const [order] = await q.query(
      `INSERT INTO twiggy.orders (id, user_id, restaurant_id, address, total, prep_minutes, travel_minutes, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PLACED') RETURNING placed_at`,
      [orderId, userId, c.restaurant!.id, c.profile.address, c.view.total, c.prep, c.travel],
    );
    await q.query(
      `INSERT INTO twiggy.order_items (order_id, dish_id, name, unit_price, quantity)
       SELECT $1, d.id, d.name, d.price, i.quantity FROM twiggy.cart_items i JOIN twiggy.dishes d ON d.id = i.dish_id WHERE i.user_id = $2`,
      [orderId, userId],
    );
    await q.query(`INSERT INTO twiggy.order_events (order_id, status, at) VALUES ($1, 'PLACED', $2)`, [orderId, order.placed_at]);
    await q.query('UPDATE twiggy.confirmations SET used_at = now(), order_id = $2 WHERE id = $1', [conf.id, orderId]);
    await q.query('DELETE FROM twiggy.cart_items WHERE user_id = $1', [userId]);
    // "under 300" was about this order. Allergens said in chat stay until a new chat.
    await q.query('UPDATE twiggy.carts SET request_max_total = NULL, request_diet = NULL WHERE user_id = $1', [userId]);
    return { orderId };
  });

  if ('askAgain' in outcome) {
    const { reasons, ...rest } = outcome.askAgain!;
    throw new AppError(
      'SECOND_CONFIRMATION_REQUIRED',
      `Order NOT placed. ${reasons.join(' ')} Ask the user to confirm again, then call place_order with the new confirmation_id.`,
      { ...rest, reasons },
    );
  }
  return trackOrder(userId, outcome.orderId!);
}

async function findOrder(q: Queryable, userId: string, orderId?: string) {
  const [o] = orderId
    ? await q.query('SELECT * FROM twiggy.orders WHERE id = $1 AND user_id = $2 FOR UPDATE', [orderId.trim().toUpperCase(), userId])
    : await q.query('SELECT * FROM twiggy.orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1 FOR UPDATE', [userId]);
  // Another user's order looks exactly like one that does not exist.
  if (!o) throw new AppError('ORDER_NOT_FOUND', orderId ? `No order ${orderId}.` : 'You have no orders yet.', {}, 404);
  return o;
}

/** Writes down every stage the simulator has reached by now. */
async function advance(q: Queryable, o: Record<string, any>) {
  if (o.status === 'DELIVERED' || o.status === 'CANCELLED') return o;
  const reached = schedule(new Date(o.placed_at), o.prep_minutes, o.travel_minutes).filter((s) => s.at.getTime() <= Date.now());
  const latest = reached.at(-1)?.status ?? 'PLACED';
  if (latest === o.status) return o;
  for (const s of reached) {
    await q.query('INSERT INTO twiggy.order_events (order_id, status, at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [o.id, s.status, s.at]);
  }
  await q.query('UPDATE twiggy.orders SET status = $2 WHERE id = $1', [o.id, latest]);
  return { ...o, status: latest };
}

async function orderView(q: Queryable, o: Record<string, any>) {
  const items = await q.query('SELECT dish_id, name, quantity, unit_price FROM twiggy.order_items WHERE order_id = $1 ORDER BY dish_id', [o.id]);
  const events = await q.query('SELECT status, at FROM twiggy.order_events WHERE order_id = $1 ORDER BY at', [o.id]);
  const [r] = await q.query('SELECT id, name FROM twiggy.restaurants WHERE id = $1', [o.restaurant_id]);
  return {
    order_id: o.id as string,
    status: o.status as OrderStatus,
    restaurant: { id: r.id as string, name: r.name as string },
    items: items as { dish_id: string; name: string; quantity: number; unit_price: number }[],
    total: o.total as number,
    delivery_address: o.address as string,
    eta_minutes: (o.prep_minutes + o.travel_minutes) as number,
    placed_at: new Date(o.placed_at).toISOString(),
    history: events.map((e) => ({ status: e.status as OrderStatus, at: new Date(e.at).toISOString() })),
    can_cancel: canCancel(o.status),
  };
}
export type OrderView = Awaited<ReturnType<typeof orderView>>;

export async function trackOrder(userId: string, orderId?: string): Promise<OrderView> {
  return (await db()).tx(async (q) => orderView(q, await advance(q, await findOrder(q, userId, orderId))));
}

export async function cancelOrder(userId: string, orderId: string): Promise<OrderView> {
  return (await db()).tx(async (q) => {
    const o = await advance(q, await findOrder(q, userId, orderId));
    if (!canCancel(o.status)) {
      throw new AppError('CANNOT_CANCEL', `Order ${o.id} is ${o.status} and can no longer be cancelled.`, { status: o.status });
    }
    await q.query(`UPDATE twiggy.orders SET status = 'CANCELLED' WHERE id = $1`, [o.id]);
    await q.query(`INSERT INTO twiggy.order_events (order_id, status, at) VALUES ($1, 'CANCELLED', now())`, [o.id]);
    return orderView(q, { ...o, status: 'CANCELLED' });
  });
}

export async function listOrders(userId: string, limit = 10): Promise<OrderView[]> {
  const ids = await (await db()).query('SELECT id FROM twiggy.orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2', [userId, limit]);
  return Promise.all(ids.map((r) => trackOrder(userId, r.id)));
}

/** Preference memory: what this user keeps ordering, most often first. */
export async function usualOrders(userId: string) {
  return (await (await db()).query(
    `SELECT i.dish_id, i.name, r.id AS restaurant_id, r.name AS restaurant, count(*)::int AS times
       FROM twiggy.orders o JOIN twiggy.order_items i ON i.order_id = o.id JOIN twiggy.restaurants r ON r.id = o.restaurant_id
      WHERE o.user_id = $1 AND o.status <> 'CANCELLED'
      GROUP BY i.dish_id, i.name, r.id, r.name ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`,
    [userId],
  )) as { dish_id: string; name: string; restaurant_id: string; restaurant: string; times: number }[];
}

/** The unspent preview the user is looking at, if any. */
export async function pendingConfirmation(userId: string) {
  const [row] = await (await db()).query(
    `SELECT id, stage FROM twiggy.confirmations WHERE user_id = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1`,
    [userId],
  );
  return row as { id: string; stage: 1 | 2 } | undefined;
}

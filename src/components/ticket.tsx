import type { CartView, Order } from './api';

const STEPS = [['PLACED', 'Placed'], ['ACCEPTED', 'Accepted'], ['PREPARING', 'Cooking'], ['OUT_FOR_DELIVERY', 'On the way'], ['DELIVERED', 'Delivered']];

/** The live order, updated by server-sent events. */
export function OrderStatus({ order, onCancel }: { order: Order; onCancel: () => void }) {
  const at = STEPS.findIndex(([id]) => id === order.status);
  return (
    <section className="tracker" aria-live="polite">
      <h2>{order.status === 'CANCELLED' ? 'Order cancelled' : STEPS[at][1]}</h2>
      <p>{order.restaurant.name}, ₹{order.total}</p>
      {at >= 0 && <ol>{STEPS.map(([id, label], i) => <li key={id} data-done={i <= at} aria-label={label} title={label} />)}</ol>}
      {order.can_cancel && <button className="link" onClick={onCancel}>Cancel order</button>}
    </section>
  );
}

/** The cart, drawn as a kitchen order ticket. */
export function Ticket({ cart, busy, onQuantity, onPreview }: {
  cart: CartView | null; busy: boolean; onQuantity: (dishId: string, quantity: number) => void; onPreview: () => void;
}) {
  if (!cart?.items.length) {
    return <section className="ticket empty"><h2>Your cart</h2><p>Nothing here yet. Whatever Genie picks shows up on this ticket as it happens.</p></section>;
  }
  const over = cart.budget !== null && cart.total > cart.budget;
  return (
    <section className="ticket" aria-label="Your cart">
      <h2>{cart.restaurant!.name}</h2>
      {cart.eta_minutes !== null && <p className="eta">About {cart.eta_minutes} minutes</p>}
      <ul>
        {cart.items.map((i) => (
          <li key={i.dish_id}>
            <span className={`mark ${i.veg_type}`} role="img" aria-label={i.veg_type === 'nonveg' ? 'Non-vegetarian' : i.veg_type === 'egg' ? 'Contains egg' : 'Vegetarian'} />
            <span className="dish">{i.name}</span>
            <span className="qty">
              <button disabled={busy} aria-label={`One less ${i.name}`} onClick={() => onQuantity(i.dish_id, i.quantity - 1)}>−</button>
              <b>{i.quantity}</b>
              <button disabled={busy} aria-label={`One more ${i.name}`} onClick={() => onQuantity(i.dish_id, i.quantity + 1)}>+</button>
            </span>
            <span className="money">₹{i.line_total}</span>
          </li>
        ))}
      </ul>
      <p className="total"><span>Total</span><span className="money">₹{cart.total}</span></p>
      {cart.budget !== null && <p className={over ? 'budget over' : 'budget'}>{over ? `₹${cart.total - cart.budget} over your ₹${cart.budget} budget` : `Within your ₹${cart.budget} budget`}</p>}
      {cart.warnings.map((w) => <p key={w} className="warning">{w}</p>)}
      <button className="primary" disabled={busy} onClick={onPreview}>Review order</button>
    </section>
  );
}

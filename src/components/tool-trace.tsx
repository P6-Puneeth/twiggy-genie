type Data = Record<string, any>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One plain sentence about what a tool call did. */
function describe(name: string, input: Data, output?: Data): string {
  const doing: Record<string, string> = {
    search_restaurants: 'Searching restaurants', get_menu: 'Reading a menu', add_to_cart: 'Updating the cart', view_cart: 'Checking the cart',
    preview_order: 'Pricing the order', place_order: 'Placing the order', track_order: 'Checking the order', cancel_order: 'Cancelling the order',
  };
  if (!output) return `${doing[name] ?? name}…`;
  if (output.error?.code === 'SECOND_CONFIRMATION_REQUIRED') return 'Not placed yet. This order needs a second yes';
  if (output.error?.code === 'WAITING_FOR_USER') return 'Held back until you say yes';
  if (output.error) return output.error.message;
  switch (name) {
    case 'search_restaurants': {
      const limits = [input.max_price && `under ₹${input.max_price}`, input.max_eta_minutes && `within ${input.max_eta_minutes} min`].filter(Boolean).join(', ');
      const hidden = output.hidden_for_safety?.count ? `, hid ${plural(output.hidden_for_safety.count, 'dish', 'dishes')} you can't eat` : '';
      return `Searched ${output.city}${input.query ? ` for “${input.query}”` : ''}${limits ? ` ${limits}` : ''}: ${plural(output.restaurants.length, 'place')}${hidden}`;
    }
    case 'get_menu': return `Read the menu at ${output.restaurant.name}: ${plural(output.items.length, 'dish', 'dishes')}`;
    case 'add_to_cart': return output.items.length ? `Cart is now ${output.items.map((i: Data) => `${i.quantity} × ${i.name}`).join(', ')}` : 'Cart is now empty';
    case 'view_cart': return `Cart has ${plural(output.items.length, 'dish', 'dishes')}, ₹${output.total}`;
    case 'preview_order': return `Priced the order at ₹${output.total}. Waiting for your yes`;
    case 'place_order': return `Placed order ${output.order_id}`;
    case 'track_order': return `Order is ${String(output.status).toLowerCase().replaceAll('_', ' ')}`;
    case 'cancel_order': return 'Order cancelled';
    default: return name;
  }
}

export function ToolTrace({ parts }: { parts: Data[] }) {
  if (!parts.length) return null;
  return (
    <ol className="trace" aria-label="What Genie did">
      {parts.map((p) => {
        const name = String(p.type).slice(5);
        const state = p.output?.error || p.state === 'output-error' ? 'refused' : p.output ? 'done' : 'running';
        return (
          <li key={p.toolCallId} data-state={state}>
            <details>
              <summary>{p.state === 'output-error' ? 'That step failed' : describe(name, p.input ?? {}, p.output)}</summary>
              <div className="raw">
                <p>{name}</p>
                <pre>{JSON.stringify(p.input ?? {}, null, 2)}</pre>
                {p.output && <pre>{JSON.stringify(p.output, null, 2)}</pre>}
              </div>
            </details>
          </li>
        );
      })}
    </ol>
  );
}

import { requireUser, route } from '@/lib/http';
import { trackOrder } from '@/lib/services/orders';

export const maxDuration = 300;

/** Server-Sent Events: pushes the order each time its status changes, and ends when it is over. */
export const GET = route(async (req, ctx: { params: Promise<{ id: string }> }) => {
  const userId = await requireUser(req);
  const { id } = await ctx.params;
  let order = await trackOrder(userId, id); // a 404 here is a normal JSON error
  const over = () => order.status === 'DELIVERED' || order.status === 'CANCELLED';

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (s: string) => controller.enqueue(encoder.encode(s));
      const stopAt = Date.now() + 280_000; // before the platform limit; EventSource reconnects by itself
      try {
        send(`retry: 1000\ndata: ${JSON.stringify(order)}\n\n`);
        while (!over() && !req.signal.aborted && Date.now() < stopAt) {
          await new Promise((r) => setTimeout(r, 2000));
          const before = order.status;
          order = await trackOrder(userId, id);
          send(order.status !== before ? `data: ${JSON.stringify(order)}\n\n` : ': still here\n\n');
        }
      } catch (e) {
        if (!req.signal.aborted) console.error('order stream failed', e);
      }
      try { controller.close(); } catch { /* the browser already left */ }
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' } });
});

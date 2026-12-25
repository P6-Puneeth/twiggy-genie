import { z } from 'zod';
import { body, requireUser, route } from '@/lib/http';
import { listOrders, placeOrder } from '@/lib/services/orders';

export const GET = route(async (req) => ({ orders: await listOrders(await requireUser(req)) }));
export const POST = route(async (req) =>
  placeOrder(await requireUser(req), (await body(req, z.object({ confirmation_id: z.string() }))).confirmation_id));

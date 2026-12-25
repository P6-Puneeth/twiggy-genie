import { z } from 'zod';
import { body, requireUser, route } from '@/lib/http';
import { addToCart, readCart } from '@/lib/services/cart';

const input = z.object({ dish_id: z.string(), quantity: z.number().int().optional(), mode: z.enum(['add', 'set']).optional(), clear_cart: z.boolean().optional() });
export const GET = route(async (req) => (await readCart(await requireUser(req))).view);
export const POST = route(async (req) => addToCart(await requireUser(req), await body(req, input)));

import { z } from 'zod';
import { AppError } from '@/lib/errors';
import { requireUser, route } from '@/lib/http';
import { activeRules } from '@/lib/services/cart';
import { searchRestaurants } from '@/lib/services/catalog';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true').optional();
const num = z.coerce.number().min(0).optional();
const query = z.object({
  query: z.string().max(200).optional(), city: z.string().optional(), cuisine: z.string().optional(), veg: flag,
  min_price: num, max_price: num, min_rating: num, max_eta_minutes: num, min_spice: num, max_spice: num,
  include_closed: flag, sort_by: z.enum(['relevance', 'rating', 'price', 'eta']).optional(), limit: z.coerce.number().int().min(1).max(20).optional(),
});
export const GET = route(async (req) => {
  const parsed = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new AppError('BAD_REQUEST', z.prettifyError(parsed.error));
  const { profile, rules } = await activeRules(await requireUser(req));
  return searchRestaurants(profile, rules, parsed.data);
});

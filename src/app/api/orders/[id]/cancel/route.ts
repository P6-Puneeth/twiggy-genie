import { requireUser, route } from '@/lib/http';
import { cancelOrder } from '@/lib/services/orders';

export const POST = route(async (req, ctx: { params: Promise<{ id: string }> }) => cancelOrder(await requireUser(req), (await ctx.params).id));

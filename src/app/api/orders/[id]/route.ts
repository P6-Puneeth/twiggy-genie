import { requireUser, route } from '@/lib/http';
import { trackOrder } from '@/lib/services/orders';

export const GET = route(async (req, ctx: { params: Promise<{ id: string }> }) => trackOrder(await requireUser(req), (await ctx.params).id));

import { requireUser, route } from '@/lib/http';
import { previewOrder } from '@/lib/services/orders';

export const POST = route(async (req) => previewOrder(await requireUser(req)));

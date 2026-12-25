import { db } from '@/lib/db';
import { modelChain } from '@/lib/genie/models';
import { route } from '@/lib/http';

export const dynamic = 'force-dynamic';

/** Also called daily by a Vercel cron, so a free database never goes idle. */
export const GET = route(async () => {
  const [{ n }] = await (await db()).query('SELECT count(*)::int AS n FROM twiggy.dishes');
  return { ok: n === 3000, dishes: n, genie: modelChain().length ? 'model' : 'basic' };
});

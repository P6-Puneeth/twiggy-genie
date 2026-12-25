import { requireUser, route } from '@/lib/http';
import { activeRules } from '@/lib/services/cart';
import { getMenu } from '@/lib/services/catalog';

export const GET = route(async (req, ctx: { params: Promise<{ id: string }> }) => {
  const { profile, rules } = await activeRules(await requireUser(req));
  return getMenu(profile, rules, (await ctx.params).id);
});

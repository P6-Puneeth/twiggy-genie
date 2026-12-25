import { requireUser, route } from '@/lib/http';
import { usualOrders } from '@/lib/services/orders';

const BY_TIME: [until: number, greeting: string, ideas: string[]][] = [
  [5, 'Up late?', ['Something light under 250', 'A dessert under 150']],
  [11, 'Good morning', ['Idli sambar for breakfast', 'A masala dosa in 30 minutes']],
  [16, 'Lunch time', ['A light lunch under 300', 'Veg thali for one']],
  [19, 'Snack time', ['Pani puri or some chaat', 'Kuch teekha, 200 ke andar']],
  [24, 'Good evening', ['Biryani for two', 'Something spicy under 300']],
];

/** Opening suggestions: the usual order first, then ideas for the time of day in India. */
export const GET = route(async (req) => {
  const usual = await usualOrders(await requireUser(req));
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false })) % 24;
  const [, greeting, ideas] = BY_TIME.find(([until]) => hour < until)!;
  return { greeting, usual: usual[0]?.times >= 2 ? usual[0] : null, ideas };
});

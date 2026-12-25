import { z } from 'zod';
import { body, route, setSession } from '@/lib/http';
import { logIn } from '@/lib/services/users';

const input = z.object({ email: z.string().max(200), password: z.string().max(200) });
export const POST = route(async (req) => {
  const { email, password } = await body(req, input);
  await setSession(await logIn(email, password));
});

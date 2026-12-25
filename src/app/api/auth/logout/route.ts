import { clearSession, route } from '@/lib/http';
import { revokeToken } from '@/lib/services/users';

export const POST = route(async () => {
  const token = await clearSession();
  if (token) await revokeToken(token);
});

import { body, route, setSession } from '@/lib/http';
import { signUp, signupInput } from '@/lib/services/users';

export const POST = route(async (req) => setSession(await signUp(await body(req, signupInput))));

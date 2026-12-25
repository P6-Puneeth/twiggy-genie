import { body, route } from '@/lib/http';
import { createEvalUser, evalProfileInput } from '@/lib/services/users';

/** Contract for the automated tests: a profile in, a fresh user's MCP bearer token out. */
export const POST = route(async (req) => ({ token: await createEvalUser(await body(req, evalProfileInput)) }));

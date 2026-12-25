import { requireUser, route } from '@/lib/http';
import { issueToken } from '@/lib/services/users';

/** Lets a signed-in user connect Claude, Cursor or MCP Inspector. The token is shown once. */
export const POST = route(async (req) => ({ token: await issueToken(await requireUser(req), 'mcp') }));

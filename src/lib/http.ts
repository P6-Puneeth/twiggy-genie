import { cookies } from 'next/headers';
import { z } from 'zod';
import { AppError } from './errors';
import { userIdForToken } from './services/users';

const COOKIE = 'twiggy_session';

export async function setSession(token: string) {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 14 * 24 * 3600,
  });
}
export async function clearSession(): Promise<string | undefined> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  jar.delete(COOKIE);
  return token;
}

/** The signed-in user, from the session cookie (web app) or a bearer token (scripts, evals). */
export async function requireUser(req: Request): Promise<string> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  const id = bearer
    ? await userIdForToken(bearer, ['session', 'mcp'])
    : await userIdForToken((await cookies()).get(COOKIE)?.value ?? '', ['session']);
  if (!id) throw new AppError('UNAUTHENTICATED', 'Please log in.', {}, 401);
  return id;
}

export async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.output<T>> {
  // Browsers cannot send JSON cross-site without a CORS check, so this also blocks form-based CSRF.
  if (!req.headers.get('content-type')?.includes('application/json')) throw new AppError('BAD_REQUEST', 'Send JSON.', {}, 415);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('BAD_REQUEST', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  return parsed.data;
}

/** Wraps a route handler: AppError becomes a clean JSON error, anything else is logged and hidden. */
export function route<C = unknown>(fn: (req: Request, ctx: C) => Promise<unknown>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    try {
      const out = await fn(req, ctx);
      return out instanceof Response ? out : Response.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof AppError) return Response.json({ error: { code: e.code, message: e.message, ...e.details } }, { status: e.status });
      console.error(`${req.method} ${new URL(req.url).pathname} failed`, e);
      return Response.json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }, { status: 500 });
    }
  };
}

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db, type Queryable } from '../db';
import { AppError } from '../errors';
import { normalizeAllergens, parseDiet, type Diet } from '../domain/food';
import { CITIES, distanceKm, parseCity } from '../domain/geo';
import { hashPassword, verifyPassword } from './password';

export interface Profile {
  user_id: string;
  name: string;
  email: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number | null;
}

// ---------- input ----------
const diet = z.string().transform((s, ctx) => {
  const d = parseDiet(s);
  if (!d) ctx.addIssue({ code: 'custom', message: 'diet must be veg, jain, eggetarian or nonveg' });
  return d as Diet;
});
const city = z.string().transform((s, ctx) => {
  const c = parseCity(s);
  if (!c) ctx.addIssue({ code: 'custom', message: `city must be one of ${Object.keys(CITIES).join(', ')}` });
  return c as string;
});
const allergens = z.array(z.string().max(40)).max(20).nullish().transform((a) => normalizeAllergens(a ?? []));
const budget = z.number().positive().max(100_000).nullish().transform((b) => (b ? Math.floor(b) : null));

export const evalProfileInput = z.object({
  diet: diet.default('nonveg'),
  allergens,
  city: city.default('Bengaluru'),
  budget,
});
export const profileInput = z.object({
  address: z.string().trim().min(3).max(200),
  city,
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet,
  allergens,
  budget,
});
export const signupInput = profileInput.extend({
  name: z.string().trim().min(1).max(60),
  email: z.email().max(200).transform((e) => e.toLowerCase()),
  password: z.string().min(8, 'password needs at least 8 characters').max(200),
});
type ProfileInput = z.output<typeof profileInput>;

/** Uses the shared location when it is really in that city, else the city centre. */
function deliveryPoint(p: Pick<ProfileInput, 'city' | 'lat' | 'lng'>) {
  const centre = CITIES[p.city];
  if (p.lat !== undefined && p.lng !== undefined) {
    const point = { lat: p.lat, lng: p.lng };
    if (distanceKm(point, centre) <= 40) return point;
  }
  return { lat: centre.lat, lng: centre.lng };
}

// ---------- tokens ----------
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export type TokenKind = 'session' | 'mcp' | 'agent';
const LIFETIME_MINUTES: Record<TokenKind, number> = { session: 14 * 24 * 60, mcp: 90 * 24 * 60, agent: 10 };

export async function issueToken(userId: string, kind: TokenKind, q?: Queryable): Promise<string> {
  const token = `twg_${kind}_${randomBytes(32).toString('base64url')}`;
  await (q ?? (await db())).query(
    `INSERT INTO twiggy.tokens (token_hash, user_id, kind, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
    [sha256(token), userId, kind, LIFETIME_MINUTES[kind]],
  );
  return token;
}

export async function userIdForToken(token: string, kinds: TokenKind[]): Promise<string | null> {
  const [row] = await (await db()).query(
    `SELECT user_id FROM twiggy.tokens WHERE token_hash = $1 AND expires_at > now() AND kind = ANY($2)`,
    [sha256(token), kinds],
  );
  return row?.user_id ?? null;
}

export async function revokeToken(token: string) {
  await (await db()).query('DELETE FROM twiggy.tokens WHERE token_hash = $1', [sha256(token)]);
}

// ---------- accounts ----------
async function insertUser(
  q: Queryable,
  u: { email: string; name: string; passwordHash: string | null; kind: 'member' | 'eval' },
  p: ProfileInput,
) {
  const point = deliveryPoint(p);
  const [row] = await q.query(
    `INSERT INTO twiggy.users (email, name, password_hash, kind) VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [u.email, u.name, u.passwordHash, u.kind],
  );
  if (!row) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists.', {}, 409);
  await q.query(
    `INSERT INTO twiggy.profiles (user_id, address, city, lat, lng, diet, allergens, budget)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [row.id, p.address, p.city, point.lat, point.lng, p.diet, p.allergens, p.budget],
  );
  return row.id as string;
}

export async function signUp(input: z.output<typeof signupInput>) {
  const passwordHash = await hashPassword(input.password);
  return (await db()).tx(async (q) => {
    const id = await insertUser(q, { email: input.email, name: input.name, passwordHash, kind: 'member' }, input);
    return issueToken(id, 'session', q);
  });
}

export async function logIn(emailRaw: string, password: string) {
  const d = await db();
  const email = emailRaw.trim().toLowerCase();
  const [{ n }] = await d.query(
    `SELECT count(*)::int AS n FROM twiggy.login_failures WHERE email = $1 AND at > now() - interval '15 minutes'`,
    [email],
  );
  if (n >= 10) throw new AppError('TOO_MANY_ATTEMPTS', 'Too many failed logins. Try again in 15 minutes.', {}, 429);
  const [user] = await d.query('SELECT id, password_hash FROM twiggy.users WHERE email = $1', [email]);
  if (!(await verifyPassword(password, user?.password_hash ?? null))) {
    await d.query('INSERT INTO twiggy.login_failures (email) VALUES ($1)', [email]);
    throw new AppError('BAD_CREDENTIALS', 'Email or password is wrong.', {}, 401);
  }
  return issueToken(user.id, 'session');
}

/** POST /api/eval/token: always a brand new user, so test runs never share a cart. */
export async function createEvalUser(p: z.output<typeof evalProfileInput>) {
  return (await db()).tx(async (q) => {
    const id = await insertUser(
      q,
      { email: `eval-${randomUUID()}@eval.invalid`, name: 'Eval user', passwordHash: null, kind: 'eval' },
      { ...p, address: `${CITIES[p.city].area}, ${p.city}` },
    );
    return issueToken(id, 'mcp', q);
  });
}

export async function getProfile(userId: string, q?: Queryable): Promise<Profile> {
  const [row] = await (q ?? (await db())).query(
    `SELECT p.*, u.name, u.email FROM twiggy.profiles p JOIN twiggy.users u ON u.id = p.user_id WHERE p.user_id = $1`,
    [userId],
  );
  if (!row) throw new AppError('NO_PROFILE', 'User not found.', {}, 404);
  return row as Profile;
}

export async function updateProfile(userId: string, p: ProfileInput) {
  const point = deliveryPoint(p);
  await (await db()).query(
    `UPDATE twiggy.profiles SET address=$2, city=$3, lat=$4, lng=$5, diet=$6, allergens=$7, budget=$8 WHERE user_id=$1`,
    [userId, p.address, p.city, point.lat, point.lng, p.diet, p.allergens, p.budget],
  );
  return getProfile(userId);
}

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((ok, fail) => scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? fail(e) : ok(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  // Hash even when the account does not exist, so response time does not reveal which emails do.
  const [salt, key] = (stored ?? `${'00'.repeat(16)}:${'00'.repeat(32)}`).split(':');
  const candidate = await derive(password, Buffer.from(salt, 'hex'));
  return timingSafeEqual(candidate, Buffer.from(key, 'hex')) && stored !== null;
}

import { mkdirSync } from 'node:fs';
import type { Pool } from 'pg';

export type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Database extends Queryable {
  /** Runs fn in a transaction. Throwing rolls it back. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Runs a multi-statement script. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** Production: Postgres over DATABASE_URL (Neon, through its pooler). The server certificate is always checked. */
async function openPostgres(url: string): Promise<Database> {
  const { default: pg } = await import('pg');
  const local = /@(localhost|127\.0\.0\.1)/.test(url);
  const ca = process.env.DATABASE_CA_CERT;
  const pool: Pool = new pg.Pool({
    connectionString: url.replace(/sslmode=(require|prefer|verify-ca)/, 'sslmode=verify-full'), // what pg does anyway, said explicitly
    max: 5,
    idleTimeoutMillis: 10_000,
    ssl: local ? undefined : ca ? { ca } : true,
  });
  pool.on('error', (e) => console.error('idle database connection failed', e.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows as any,
    exec: async (sql) => void (await pool.query(sql)),
    close: () => pool.end(),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: async (s, p) => (await client.query(s, p as any[])).rows as any });
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

/** Local development and tests: real Postgres compiled to WASM, so there is nothing to install. */
export async function openPglite(dir?: string): Promise<Database> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) mkdirSync(dir, { recursive: true });
  const lite = dir ? new PGlite(dir) : new PGlite();
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any,
    exec: async (sql) => void (await lite.exec(sql)),
    close: () => lite.close(),
    tx: (fn) => lite.transaction((t) => fn({ query: async (s, p) => (await t.query(s, p as any[])).rows as any })) as any,
  };
}

// Kept on globalThis so Next.js route bundles and hot reloads share one connection pool.
const holder = globalThis as unknown as { __twiggyDb?: Promise<Database> };

export function db(): Promise<Database> {
  holder.__twiggyDb ??= (async () => {
    const url = process.env.DATABASE_URL;
    if (url) return openPostgres(url);
    if (process.env.VERCEL) throw new Error('DATABASE_URL is not set');
    const { migrateAndSeed } = await import('./migrate');
    const lite = await openPglite(process.env.PGLITE_DIR ?? '.data/pglite');
    await migrateAndSeed(lite);
    return lite;
  })();
  return holder.__twiggyDb;
}

/** Tests inject their own in-memory database. */
export function useDatabase(d: Database) {
  holder.__twiggyDb = Promise.resolve(d);
}

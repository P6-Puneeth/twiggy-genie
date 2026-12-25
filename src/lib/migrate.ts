import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database, Queryable } from './db';
import { hashPassword } from './services/password';
import { CITIES } from './domain/geo';

const load = (file: string) => JSON.parse(readFileSync(join(process.cwd(), 'data', file), 'utf8'));

/** Bulk insert: sends all rows as one JSON parameter, so 3,000 dishes take one round trip. */
async function seedTable(q: Queryable, table: string, columns: string, rows: unknown[]) {
  await q.query(
    `INSERT INTO twiggy.${table} SELECT ${columns}
       FROM jsonb_populate_recordset(NULL::twiggy.${table}, $1::jsonb) ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(rows)],
  );
}

export const DEMO_PASSWORD = 'twiggy-demo';
export const DEMO_USERS = [
  { email: 'asha@twiggy.test', name: 'Asha', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 },
  { email: 'jignesh@twiggy.test', name: 'Jignesh', diet: 'jain', allergens: [], city: 'Mumbai', budget: 400 },
  { email: 'ravi@twiggy.test', name: 'Ravi', diet: 'nonveg', allergens: ['shellfish'], city: 'Hyderabad', budget: 800 },
];

/** Idempotent: safe to run on every deploy. */
export async function migrateAndSeed(db: Database) {
  await db.exec(readFileSync(join(process.cwd(), 'db/schema.sql'), 'utf8'));
  await db.tx(async (q) => {
    await seedTable(q, 'restaurants', '*', load('restaurants.json'));
    await seedTable(q, 'dishes', '*', load('dishes.json'));
    for (const u of DEMO_USERS) {
      const [row] = await q.query(
        `INSERT INTO twiggy.users (email, name, password_hash) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING RETURNING id`,
        [u.email, u.name, await hashPassword(DEMO_PASSWORD)],
      );
      if (!row) continue;
      const c = CITIES[u.city];
      await q.query(
        `INSERT INTO twiggy.profiles (user_id, address, city, lat, lng, diet, allergens, budget)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [row.id, `${c.area}, ${u.city}`, u.city, c.lat, c.lng, u.diet, u.allergens, u.budget],
      );
    }
  });
}

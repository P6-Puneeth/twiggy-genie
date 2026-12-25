import { db } from '../src/lib/db';
import { migrateAndSeed } from '../src/lib/migrate';

try { process.loadEnvFile('.env.local'); } catch { /* optional; hosted builds get real variables */ }
const d = await db();
await migrateAndSeed(d);
const [n] = await d.query('SELECT (SELECT count(*)::int FROM twiggy.restaurants) AS restaurants, (SELECT count(*)::int FROM twiggy.dishes) AS dishes');
console.log('Database ready:', n);
await d.close();

import { readFileSync } from 'node:fs';
import type { Db } from './db.ts';
import { SCHEMA } from './schema.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../../data/${f}`, import.meta.url), 'utf8'));

export async function migrateAndSeed(db: Db) {
  await db.exec(SCHEMA);
  const [{ n }] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM dishes');
  if (n > 0) return;
  const restaurants = JSON.stringify(load('restaurants.json'));
  const dishes = JSON.stringify(load('dishes.json'));
  await db.tx(async (q) => {
    await q.query(
      `INSERT INTO restaurants SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
         id text, name text, city text, cuisine text, description text, lat float8, lng float8,
         rating float8, open_hours text, is_open boolean, price_band int) ON CONFLICT DO NOTHING`,
      [restaurants],
    );
    await q.query(
      `INSERT INTO dishes SELECT x.id, x.restaurant_id, x.name, x.veg_type, x.jain_friendly, x.spice_level,
         ARRAY(SELECT jsonb_array_elements_text(x.allergens)), x.price, x.prep_minutes, x.rating
       FROM jsonb_to_recordset($1::jsonb) AS x(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean, spice_level int,
         allergens jsonb, price int, prep_minutes int, rating float8) ON CONFLICT DO NOTHING`,
      [dishes],
    );
  });
}

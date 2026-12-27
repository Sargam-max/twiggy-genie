import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Db } from '../db.ts';
import { DomainError } from './errors.ts';
import { ALLERGENS, DIETS, type User } from './types.ts';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const COLS = 'id, email, name, diet, allergens, budget, address, city, lat, lng';
const CITY_ALIASES: Record<string, string> = { bangalore: 'bengaluru', bombay: 'mumbai', madras: 'chennai', 'new delhi': 'delhi', poona: 'pune' };

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  diet: z.enum(DIETS),
  allergens: z.array(z.enum(ALLERGENS)).default([]),
  budget: z.coerce.number().int().min(50).max(100000).default(500),
  address: z.string().trim().max(300).default(''),
  city: z.string().trim().min(2).max(40),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export const signupSchema = profileSchema.extend({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8).max(200),
});

export async function listCities(db: Db) {
  return db.query<{ city: string; lat: number; lng: number }>(
    'SELECT city, avg(lat) AS lat, avg(lng) AS lng FROM restaurants GROUP BY city ORDER BY city',
  );
}

async function locate(db: Db, city: string, lat?: number, lng?: number) {
  const key = city.trim().toLowerCase();
  const wanted = CITY_ALIASES[key] ?? key;
  const cities = await listCities(db);
  const match = cities.find((c) => c.city.toLowerCase() === wanted);
  if (!match) throw new DomainError('CITY_NOT_SERVED', `Twiggy delivers in: ${cities.map((c) => c.city).join(', ')}.`);
  return { city: match.city, lat: lat ?? match.lat, lng: lng ?? match.lng };
}

async function insertUser(db: Db, p: z.output<typeof profileSchema>, email: string, passwordHash: string | null): Promise<User> {
  const loc = await locate(db, p.city, p.lat, p.lng);
  const [user] = await db.query<User>(
    `INSERT INTO users (id, email, password_hash, name, diet, allergens, budget, address, city, lat, lng)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${COLS}`,
    [randomUUID(), email, passwordHash, p.name, p.diet, p.allergens, p.budget, p.address || `Central ${loc.city}`, loc.city, loc.lat, loc.lng],
  );
  return user;
}

export async function signup(db: Db, input: z.output<typeof signupSchema>) {
  const salt = randomBytes(16);
  const hash = `${salt.toString('hex')}:${(await scryptAsync(input.password, salt, 32)).toString('hex')}`;
  const exists = await db.query('SELECT 1 FROM users WHERE email=$1', [input.email]);
  if (exists.length) throw new DomainError('EMAIL_TAKEN', 'An account with this email already exists.', 409);
  try {
    return await insertUser(db, input, input.email, hash);
  } catch (e: any) {
    if (e?.code === '23505') throw new DomainError('EMAIL_TAKEN', 'An account with this email already exists.', 409);
    throw e;
  }
}

export async function login(db: Db, email: string, password: string): Promise<User> {
  const [row] = await db.query<User & { password_hash: string | null }>(
    `SELECT ${COLS}, password_hash FROM users WHERE email=$1`, [email.trim().toLowerCase()],
  );
  const [salt, hash] = (row?.password_hash ?? `${'0'.repeat(32)}:${'0'.repeat(64)}`).split(':');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 32);
  if (!timingSafeEqual(actual, Buffer.from(hash, 'hex')) || !row) {
    throw new DomainError('BAD_CREDENTIALS', 'Wrong email or password.', 401);
  }
  const { password_hash: _, ...user } = row;
  return user;
}

/** Backs POST /api/eval/token: a fresh, password-less user with the given profile. */
export async function createEvalUser(db: Db, input: unknown) {
  const p = profileSchema.parse({ name: 'Eval User', ...(input as object) });
  return insertUser(db, p, `eval-${randomUUID()}@eval.invalid`, null);
}

export async function updateProfile(db: Db, user: User, patch: unknown): Promise<User> {
  const p = profileSchema.parse({ ...user, ...(patch as object) });
  const cityChanged = p.city !== user.city;
  const sent = patch as { lat?: number; lng?: number };
  const loc = await locate(db, p.city, cityChanged ? sent.lat : p.lat, cityChanged ? sent.lng : p.lng);
  const [updated] = await db.query<User>(
    `UPDATE users SET name=$2, diet=$3, allergens=$4, budget=$5, address=$6, city=$7, lat=$8, lng=$9
     WHERE id=$1 RETURNING ${COLS}`,
    [user.id, p.name, p.diet, p.allergens, p.budget, p.address, loc.city, loc.lat, loc.lng],
  );
  return updated;
}

export async function issueToken(db: Db, userId: string, days = 30): Promise<string> {
  const token = `tw_${randomBytes(32).toString('base64url')}`;
  await db.query(`INSERT INTO tokens VALUES ($1,$2, now() + make_interval(days => $3))`, [sha(token), userId, days]);
  return token;
}

export async function revokeToken(db: Db, token: string) {
  await db.query('DELETE FROM tokens WHERE token_hash=$1', [sha(token)]);
}

export async function userForToken(db: Db, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const [user] = await db.query<User>(
    `SELECT ${COLS.split(', ').map((c) => 'u.' + c).join(', ')} FROM tokens t JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=$1 AND t.expires_at > now()`,
    [sha(token)],
  );
  return user ?? null;
}

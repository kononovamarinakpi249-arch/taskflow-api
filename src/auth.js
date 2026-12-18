
import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  createHash
} from 'node:crypto';

import { promisify } from 'node:util';
import { Buffer } from 'node:buffer';
import { HttpError, body, json } from './http.js';

const derive = promisify(scrypt);

const SESSION_TIME = 28800;
const LOGIN_LIMIT = 5;
const LOGIN_WINDOW = 900;

const hashToken = token =>
  createHash('sha256').update(token).digest('hex');

const now = () => Math.floor(Date.now() / 1000);

async function key(password, salt) {
  return derive(password, Buffer.from(salt, 'hex'), 32, {
    N: 16384,
    r: 8,
    p: 5,
    maxmem: 64 * 1024 * 1024
  });
}

function credentials(data) {
  const email = typeof data.email === 'string'
    ? data.email.trim().toLowerCase()
    : '';

  const password = data.password;

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof password !== 'string' ||
    password.length < 12 ||
    password.length > 128
  ) {
    throw new HttpError(400, 'Invalid email or password');
  }

  return { email, password };
}

async function checkLoginLimit(db, request, email) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const bucketKey = hashToken(`${email}:${ip}`);
  const time = now();

  await db.prepare(
    'DELETE FROM login_attempts WHERE expires_at <= ?'
  ).bind(time).run();

  const row = await db.prepare(`
    INSERT INTO login_attempts
      (bucket_key, attempts, expires_at)
    VALUES (?, 1, ?)
    ON CONFLICT(bucket_key) DO UPDATE SET
      attempts = CASE
        WHEN expires_at <= ? THEN 1
        ELSE attempts + 1
      END,
      expires_at = CASE
        WHEN expires_at <= ? THEN excluded.expires_at
        ELSE expires_at
      END
    RETURNING attempts
  `).bind(
    bucketKey,
    time + LOGIN_WINDOW,
    time,
    time
  ).first();

  if (row.attempts > LOGIN_LIMIT) {
    throw new HttpError(
      429,
      'Too many login attempts. Try again later'
    );
  }

  return bucketKey;
}

async function startSession(db, user) {
  const token = randomBytes(32).toString('hex');

  await db.prepare(
    'DELETE FROM sessions WHERE expires_at <= ?'
  ).bind(now()).run();

  await db.prepare(`
    INSERT INTO sessions
      (token_hash, user_id, expires_at)
    VALUES (?, ?, ?)
  `).bind(
    hashToken(token),
    user.id,
    now() + SESSION_TIME
  ).run();

  return {
    token,
    user: {
      id: user.id,
      email: user.email
    }
  };
}

export async function currentUser(request, db) {
  const token = request.headers
    .get('Authorization')
    ?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];

  if (!token) {
    throw new HttpError(401, 'Unauthorized');
  }

  const tokenHash = hashToken(token);

  const user = await db.prepare(`
    SELECT u.id, u.email, s.expires_at
    FROM sessions s
    JOIN users u ON s.user_id = u.id
    WHERE s.token_hash = ?
  `).bind(tokenHash).first();

  if (!user) {
    throw new HttpError(401, 'Unauthorized');
  }

  if (user.expires_at <= now()) {
    await db.prepare(
      'DELETE FROM sessions WHERE token_hash = ?'
    ).bind(tokenHash).run();

    throw new HttpError(401, 'Session expired');
  }

  return {
    id: user.id,
    email: user.email,
    tokenHash
  };
}

export async function authRoute(request, db, path) {
  const method = request.method;

  if (
    path === '/api/auth/register' &&
    method === 'POST'
  ) {
    const { email, password } =
      credentials(await body(request));

    const salt = randomBytes(16).toString('hex');

    const passwordHash =
      (await key(password, salt)).toString('hex');

    const user = {
      id: crypto.randomUUID(),
      email
    };

    const result = await db.prepare(`
      INSERT INTO users
        (id, email, password_hash, salt)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(email) DO NOTHING
    `).bind(
      user.id,
      email,
      passwordHash,
      salt
    ).run();

    if (!result.meta.changes) {
      throw new HttpError(
        409,
        'Email already registered'
      );
    }

    return json(await startSession(db, user), 201);
  }

  if (
    path === '/api/auth/login' &&
    method === 'POST'
  ) {
    const { email, password } =
      credentials(await body(request));

    const bucketKey =
      await checkLoginLimit(db, request, email);

    const user = await db.prepare(
      'SELECT * FROM users WHERE email = ?'
    ).bind(email).first();

    const actual = await key(
      password,
      user?.salt ?? '00'.repeat(16)
    );

    const expected = Buffer.from(
      user?.password_hash ?? '00'.repeat(32),
      'hex'
    );

    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected) ||
      !user
    ) {
      throw new HttpError(401, 'Invalid credentials');
    }

    await db.prepare(
      'DELETE FROM login_attempts WHERE bucket_key = ?'
    ).bind(bucketKey).run();

    return json(await startSession(db, user));
  }

  if (
    path === '/api/auth/me' &&
    method === 'GET'
  ) {
    const { id, email } =
      await currentUser(request, db);

    return json({ id, email });
  }

  if (
    path === '/api/auth/logout' &&
    method === 'POST'
  ) {
    const { tokenHash } =
      await currentUser(request, db);

    await db.prepare(
      'DELETE FROM sessions WHERE token_hash = ?'
    ).bind(tokenHash).run();

    return json({ ok: true });
  }

  throw new HttpError(404, 'Not found');
}

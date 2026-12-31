/**
 * Running on Vercel (docs/vercel.md): several copies of the API share one count of failed sign-ins,
 * work left after the response is waited for, a paused copy gets fresh connections, and the
 * scheduled cleanup answers only to Vercel.
 */
import http, { type RequestListener } from 'node:http';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseStore } from '../src/lib/rateLimitStore.js';
import { runCleanup } from '../src/lib/cleanup.js';
import { createProject, createUser, PASSWORD, prisma, request, resetDb } from './helpers.js';

const waiting = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('@vercel/functions', () => ({ waitUntil: (task: Promise<unknown>) => void waiting.push(task) }));

type Client = typeof prisma;
const clients: Client[] = [];

/** One copy of the API as Vercel starts it: its own modules, memory and database connections. */
async function startCopy(env: Record<string, string> = {}): Promise<{ handler: RequestListener; db: Client }> {
  vi.resetModules();
  for (const [name, value] of Object.entries({ RATE_LIMIT_STORE: 'database', ...env })) vi.stubEnv(name, value);
  try {
    const db = (await import('../src/lib/prisma.js')).prisma;
    clients.push(db);
    const { default: handler } = await import('../src/vercel/app.js');
    return { handler, db };
  } finally {
    vi.unstubAllEnvs();
  }
}

const login = (handler: RequestListener, email: string, password: string) =>
  request(http.createServer(handler)).post('/api/auth/login').send({ email, password });

beforeEach(async () => {
  waiting.length = 0;
  await resetDb();
});
afterAll(async () => {
  await Promise.all(clients.map((client) => client.$disconnect()));
});

describe('Shared rate-limit count', () => {
  const store = (name = 'login', windowMs = 60_000) => {
    const made = new DatabaseStore(name);
    made.init({ windowMs } as Parameters<DatabaseStore['init']>[0]);
    return made;
  };

  it('counts attempts from two servers together, even when they arrive at once', async () => {
    const [a, b] = [store(), store()];
    const results = await Promise.all([a, b, a, b, a, b].map((s) => s.increment('1.2.3.4')));
    expect(results.map((r) => r.totalHits).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('keeps limiters and callers apart', async () => {
    await store('login').increment('1.2.3.4');
    expect((await store('comment').increment('1.2.3.4')).totalHits).toBe(1);
    expect((await store('login').increment('5.6.7.8')).totalHits).toBe(1);
  });

  it('starts again when the window is over, and not before', async () => {
    const limiter = store('login', 15 * 60_000);
    const first = await limiter.increment('x');
    const left = first.resetTime.getTime() - Date.now();
    expect(left).toBeGreaterThan(13 * 60_000);
    expect(left).toBeLessThan(17 * 60_000);
    const second = await limiter.increment('x');
    expect(second.totalHits).toBe(2);
    expect(second.resetTime).toEqual(first.resetTime);

    await prisma.rateLimit.updateMany({ data: { resetAt: new Date(Date.now() - 5 * 60_000) } });
    const next = await limiter.increment('x');
    expect(next.totalHits).toBe(1);
    expect(next.resetTime.getTime()).toBeGreaterThan(Date.now());
  });

  it('gives an attempt back, never below zero, and can clear a caller', async () => {
    const limiter = store();
    await limiter.increment('x');
    await limiter.decrement('x');
    await limiter.decrement('x');
    expect((await limiter.increment('x')).totalHits).toBe(1);
    await limiter.resetKey('x');
    expect(await prisma.rateLimit.count()).toBe(0);
  });

  it('stores no address or email', async () => {
    await store().increment('203.0.113.9|person@example.com');
    expect(JSON.stringify(await prisma.rateLimit.findMany())).not.toMatch(/203\.0|person|example/);
  });
});

describe('The API on Vercel', () => {
  it('blocks the sixth wrong password whichever copy gets it', async () => {
    const user = await createUser();
    const [a, b] = [(await startCopy()).handler, (await startCopy()).handler];
    for (const copy of [a, b, a, b, a]) expect((await login(copy, user.email, 'WrongHorse9!')).status).toBe(401);
    expect((await login(b, user.email, 'WrongHorse9!')).status).toBe(429);
    expect((await login(b, user.email, PASSWORD)).status).toBe(429);
  });

  it('waits until a successful sign-in is no longer counted', async () => {
    const user = await createUser();
    const { handler } = await startCopy();
    for (let i = 0; i < 7; i++) {
      expect((await login(handler, user.email, PASSWORD)).status).toBe(200);
      await Promise.all(waiting);
    }
    expect((await prisma.rateLimit.findMany()).map((row) => row.hits)).toEqual([0, 0]);
  });

  it('waits for a search to be remembered', async () => {
    const user = await createUser();
    const { handler } = await startCopy();
    const cookie = (await login(handler, user.email, PASSWORD)).headers['set-cookie'];
    const res = await request(http.createServer(handler)).get('/api/projects/search?q=robot').set('Cookie', cookie);
    expect(res.status).toBe(200);
    await Promise.all(waiting);
    expect(await prisma.searchLog.count({ where: { userId: user.id, term: 'robot' } })).toBe(1);
    await prisma.searchLog.deleteMany({ where: { userId: user.id } });
  });

  it('uses Express, not the helpers Vercel adds to each request and response', async () => {
    const owner = await createUser();
    const project = await createProject(owner.id, { status: 'PUBLISHED', tags: ['iot', 'health'] });
    const { handler } = await startCopy();
    const server = http.createServer((req, res) => {
      const trap = { configurable: true, get: () => { throw new Error('Vercel helper used'); } };
      for (const name of ['query', 'cookies', 'body']) Object.defineProperty(req, name, trap);
      for (const name of ['status', 'send', 'json', 'redirect']) Object.defineProperty(res, name, trap);
      handler(req, res);
    });
    const cookie = (await request(server).post('/api/auth/login').send({ email: owner.email, password: PASSWORD })).headers['set-cookie'];
    expect((await request(server).get('/api/auth/me').set('Cookie', cookie)).body.user.name).toBe(owner.name);
    const found = await request(server).get('/api/projects/search?tags=iot&tags=health').set('Cookie', cookie);
    expect(found.status).toBe(200);
    expect(JSON.stringify(found.body)).toContain(project.id);
  });

  it('answers the first request after a pause, when the pooler has closed its connection', async () => {
    const user = await createUser();
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set('connection_limit', '1');
    const { handler, db } = await startCopy({ DATABASE_URL: url.href });
    expect((await login(handler, user.email, PASSWORD)).status).toBe(200);
    await Promise.all(waiting);
    const [{ pid }] = await db.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
    await prisma.$queryRaw`SELECT pg_terminate_backend(${pid}::int)`;

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    try {
      expect((await login(handler, user.email, PASSWORD)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to start with a separate count per copy, or in production without encryption keys', async () => {
    await expect(startCopy({ RATE_LIMIT_STORE: 'memory' })).rejects.toThrow(/RATE_LIMIT_STORE/);
    await expect(
      startCopy({ NODE_ENV: 'production', APP_URL: 'https://app.example.test', TRUST_PROXY: '1', ENCRYPTION_KEYS: '' }),
    ).rejects.toThrow(/ENCRYPTION_KEYS/);
  });

  it('shares the count by default on Vercel, and nowhere else', async () => {
    const rateLimitStore = async (vercel: string) => {
      vi.resetModules();
      vi.stubEnv('VERCEL', vercel);
      vi.stubEnv('RATE_LIMIT_STORE', '');
      try {
        return (await import('../src/config.js')).config.rateLimitStore;
      } finally {
        vi.unstubAllEnvs();
      }
    };
    expect(await rateLimitStore('1')).toBe('database');
    expect(await rateLimitStore('')).toBe('memory');
  });
});

describe('Scheduled cleanup', () => {
  const SECRET = 'a-test-secret-of-some-length';

  async function call(secret: string, authorization?: string) {
    vi.resetModules();
    vi.stubEnv('RATE_LIMIT_STORE', 'database');
    vi.stubEnv('CRON_SECRET', secret);
    try {
      clients.push((await import('../src/lib/prisma.js')).prisma);
      const { default: handler } = await import('../src/vercel/cleanup.js');
      const req = request(http.createServer(handler)).get('/api/cleanup');
      return await (authorization === undefined ? req : req.set('Authorization', authorization));
    } finally {
      vi.unstubAllEnvs();
    }
  }

  const addCounts = () =>
    prisma.rateLimit.createMany({
      data: [
        { key: 'over', hits: 5, resetAt: new Date(Date.now() - 60_000) },
        { key: 'running', hits: 5, resetAt: new Date(Date.now() + 60_000) },
      ],
    });

  it('refuses a missing or wrong secret, and everyone when none is set', async () => {
    await addCounts();
    expect((await call(SECRET)).status).toBe(401);
    expect((await call(SECRET, 'Bearer wrong')).status).toBe(401);
    expect((await call('', 'Bearer ')).status).toBe(401);
    expect((await call('', 'Bearer undefined')).status).toBe(401);
    expect(await prisma.rateLimit.count()).toBe(2);
  });

  it('deletes finished counts and keeps running ones', async () => {
    await addCounts();
    const res = await call(SECRET, `Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect((await prisma.rateLimit.findMany()).map((row) => row.key)).toEqual(['running']);
  });

  it('leaves the table alone on an ordinary server, whose database may not have it', async () => {
    await addCounts();
    expect(await runCleanup()).toBe(true);
    expect(await prisma.rateLimit.count()).toBe(2);
  });
});

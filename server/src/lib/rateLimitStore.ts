import type { Options, Store } from 'express-rate-limit';
import { config } from '../config.js';
import { inBackground } from './background.js';
import { prisma } from './prisma.js';
import { hashToken } from './tokens.js';

/**
 * Counts attempts in the database, so every copy of the API shares one count. With the default
 * in-memory count, each copy on Vercel would allow the full number of sign-in guesses again.
 * If the database is down the request fails instead of passing uncounted.
 */
export class DatabaseStore implements Store {
  readonly localKeys = false;
  private windowMs = 60_000;

  /** `name` keeps limiters apart, since several of them count by the same address. */
  constructor(private readonly name: string) {}

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  /** Hashed, so the table holds no addresses or emails. */
  private key(key: string): string {
    return hashToken(`${this.name}|${key}`);
  }

  /** One statement on the database's clock, so attempts arriving together are all counted. */
  async increment(key: string) {
    const [row] = await prisma.$queryRaw<[{ hits: number; resetAt: Date }]>`
      INSERT INTO "RateLimit" AS r ("key", "hits", "resetAt")
      VALUES (${this.key(key)}, 1, (now() AT TIME ZONE 'UTC') + ${this.windowMs}::int * interval '1 millisecond')
      ON CONFLICT ("key") DO UPDATE SET
        "hits" = CASE WHEN r."resetAt" <= (now() AT TIME ZONE 'UTC') THEN 1 ELSE r."hits" + 1 END,
        "resetAt" = CASE WHEN r."resetAt" <= (now() AT TIME ZONE 'UTC') THEN excluded."resetAt" ELSE r."resetAt" END
      RETURNING "hits", "resetAt"`;
    return { totalHits: row.hits, resetTime: row.resetAt };
  }

  /** Gives back an attempt that should not count. It runs after the response, hence inBackground. */
  async decrement(key: string): Promise<void> {
    await inBackground(
      prisma.rateLimit
        .updateMany({ where: { key: this.key(key), hits: { gt: 0 } }, data: { hits: { decrement: 1 } } })
        .catch((error) => console.error(`Rate limit count not given back: ${(error as Error).message}`)),
    );
  }

  async resetKey(key: string): Promise<void> {
    await prisma.rateLimit.deleteMany({ where: { key: this.key(key) } });
  }
}

/** The store for one limiter. Undefined means express-rate-limit's own in-memory count. */
export const sharedStore = (name: string): Store | undefined =>
  config.rateLimitStore === 'database' ? new DatabaseStore(name) : undefined;

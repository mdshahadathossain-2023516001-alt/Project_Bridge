import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { createApp } from '../app.js';
import { config } from '../config.js';
import { backgroundDone } from '../lib/background.js';
import { assertEncryptionConfigured } from '../lib/crypto.js';
import { prisma } from '../lib/prisma.js';

/**
 * The API on Vercel (docs/vercel.md). Vercel runs copies of it on demand and pauses them between
 * requests, so what src/index.ts does with timers is done around each request instead.
 */

// The same refusals as src/index.ts: a badly configured deployment must fail, not look healthy.
if (!process.env.NODE_ENV) throw new Error('NODE_ENV is not set.');
if (config.isProd) assertEncryptionConfigured();
if (config.rateLimitStore !== 'database') {
  throw new Error('RATE_LIMIT_STORE must be "database" on Vercel, or each copy of the API would allow the full number of sign-in guesses.');
}

const app = createApp();

/** After this long without a request, the pooler may have closed the connections of a paused copy. */
const IDLE_MS = 30_000;
let open = 0;
let lastUsed = Date.now();
let reconnecting: Promise<void> | undefined;

/**
 * Drops connections left from before a pause, so the next query opens a new one. Without this the
 * first request after a quiet spell could fail or wait for the socket timeout.
 */
async function dropOldConnections(): Promise<void> {
  if (open === 0 && Date.now() - lastUsed > IDLE_MS) {
    reconnecting ??= prisma
      .$disconnect()
      .catch(() => undefined)
      .finally(() => (reconnecting = undefined));
  }
  await reconnecting;
}

/** Vercel adds its own versions of these to each request and response, which would hide Express's. */
function removeVercelHelpers(req: IncomingMessage, res: ServerResponse): void {
  for (const name of ['query', 'cookies', 'body']) delete (req as unknown as Record<string, unknown>)[name];
  for (const name of ['status', 'send', 'json', 'redirect']) delete (res as unknown as Record<string, unknown>)[name];
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  removeVercelHelpers(req, res);
  const old = dropOldConnections();
  open += 1;
  // Asked for before the response, because the copy may be paused as soon as the response is sent.
  waitUntil(
    new Promise<void>((resolve) => {
      res.once('close', () => {
        open -= 1;
        lastUsed = Date.now();
        // One turn later, so the limiters' own "finish" handlers have started their work.
        setImmediate(() => void backgroundDone().then(resolve));
      });
    }),
  );
  await old;
  app(req, res);
}

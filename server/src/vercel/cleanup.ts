import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { runCleanup } from '../lib/cleanup.js';
import { hashToken } from '../lib/tokens.js';

/** Hashed first, so the comparison takes the same time whatever was sent. */
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hashToken(a)), Buffer.from(hashToken(b)));

/**
 * The hourly cleanup on Vercel, called by the schedule in vercel.json. Vercel sends CRON_SECRET with
 * the call; everyone else, and every call while the secret is missing, is refused.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const secret = process.env.CRON_SECRET;
  const allowed = !!secret && same(req.headers.authorization ?? '', `Bearer ${secret}`);
  const status = !allowed ? 401 : (await runCleanup()) ? 200 : 500;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ ok: status === 200 }));
}

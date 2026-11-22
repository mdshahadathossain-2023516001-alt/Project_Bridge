/**
 * S6: one log line per request with method, path, status and time, and nothing personal.
 * Nothing here touches the database.
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { requestLog } from '../src/middleware/requestLog.js';

function appWithLog() {
  const lines: string[] = [];
  const app = express();
  app.use(requestLog((line) => lines.push(line)));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/projects/search', (_req, res) => res.json({ items: [] }));
  app.post('/api/auth/login', (_req, res) => res.status(401).json({}));
  return { app, lines };
}

describe('Request log', () => {
  it('writes method, path, status and time, without the query string or body', async () => {
    const { app, lines } = appWithLog();
    await request(app).get('/api/projects/search?q=my+secret+idea');
    await request(app).post('/api/auth/login').send({ email: 'someone@example.com', password: 'Hunter2!' });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\[req\] GET \/api\/projects\/search 200 \d+ms$/);
    expect(lines[1]).toMatch(/^\[req\] POST \/api\/auth\/login 401 \d+ms$/);
    expect(lines.join(' ')).not.toMatch(/secret|someone@example\.com|Hunter2/);
  });

  it('leaves out health checks', async () => {
    const { app, lines } = appWithLog();
    await request(app).get('/api/health');
    expect(lines).toEqual([]);
  });
});

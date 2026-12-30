import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { repointCovers, restoreDatabase } from '../src/backup/database.js';
import { backupImages, restoreImages, type ImageBucket } from '../src/backup/images.js';
import { pgSettings } from '../src/backup/postgres.js';
import { BackupStore } from '../src/backup/store.js';
import { prisma } from '../src/lib/prisma.js';
import { resetDb } from './helpers.js';

// NFR-R2. A stand-in for the Oracle bucket: lists in pages of two, and can misbehave on request.
const SECRET = 'SECRET-TOKEN';
const saved = new Map<string, Uint8Array<ArrayBuffer>>();
let failWith: number[] = [];
let damage = false;
let server: Server;
let url: string;
let store: BackupStore;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://x');
    const name = decodeURIComponent(pathname.split('/o/')[1]);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const status = failWith.shift();
    if (status) return void res.writeHead(status).end(`failed for ${req.url}`);
    if (req.method === 'PUT') {
      const body = new Uint8Array(Buffer.concat(chunks));
      saved.set(name, damage ? body.subarray(1) : body);
      return void res.end();
    }
    if (name) return void (saved.has(name) ? res.end(saved.get(name)) : res.writeHead(404).end());
    const names = [...saved.keys()].filter((n) => n.startsWith(searchParams.get('prefix')!) && n >= (searchParams.get('start') ?? '')).sort();
    const objects = names.slice(0, 2).map((n) => ({ name: n, size: saved.get(n)!.length, md5: createHash('md5').update(saved.get(n)!).digest('base64') }));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ objects, nextStartWith: names[2] ?? null }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/p/${SECRET}/n/ns/b/bucket/o/`;
  store = new BackupStore(url, 0);
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => {
  saved.clear();
  failWith = [];
  damage = false;
});

function bucket(name: string, files: Record<string, string>): ImageBucket & { files: Map<string, Buffer>; downloads: string[] } {
  const map = new Map<string, Buffer>(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]));
  const downloads: string[] = [];
  return {
    name,
    files: map,
    downloads,
    list: async () => [...map.keys()],
    download: async (path) => (downloads.push(path), map.get(path)!),
    upload: async (path, data) => void map.set(path, data),
  };
}

describe('NFR-R2 Backup storage', () => {
  it('keeps what it was given and lists every page', async () => {
    for (const n of ['a', 'b', 'c', 'd', 'e']) await store.put(`db/${n}`, Buffer.from(n));
    await store.put('images/x', Buffer.from('x'));
    const listed = await store.list('db/');
    expect(listed.map((o) => o.name)).toEqual(['db/a', 'db/b', 'db/c', 'db/d', 'db/e']);
    expect((await store.get(listed[4])).toString()).toBe('e');
  });

  it('fails when the stored copy differs from what was sent', async () => {
    damage = true;
    await expect(store.put('db/a', Buffer.from('hello'))).rejects.toThrow('did not keep db/a correctly');
  });

  it('refuses a backup that was damaged after it was saved', async () => {
    await store.put('db/a', Buffer.from('hello'));
    const [object] = await store.list('db/a');
    saved.set('db/a', Buffer.from('hellO'));
    await expect(store.get(object)).rejects.toThrow('damaged');
  });

  it('tries again after a temporary failure, but not after a refusal', async () => {
    failWith = [503, 503];
    await store.put('db/a', Buffer.from('a'));
    expect(saved.has('db/a')).toBe(true);
    failWith = [404, 503];
    await expect(store.list('db/')).rejects.toThrow('answered 404');
    expect(failWith).toEqual([503]);
  });

  it('never puts the secret address in an error', async () => {
    const errors: unknown[] = [];
    failWith = [500, 500, 500];
    await store.list('db/').catch((e) => errors.push(e));
    await new BackupStore(`http://127.0.0.1:1/p/${SECRET}/o/`, 0).list('db/').catch((e) => errors.push(e));
    try {
      new BackupStore(`https://example.com/p/${SECRET}`);
    } catch (e) {
      errors.push(e);
    }
    expect(errors).toHaveLength(3);
    for (const e of errors) expect(`${(e as Error).stack} ${JSON.stringify(e)} ${(e as Error).cause}`).not.toContain(SECRET);
  });

  it.each(['', 'http://objectstorage.example.com/p/x/o/', 'https://objectstorage.example.com/p/x/o/file'])('refuses the address "%s"', (bad) => {
    expect(() => new BackupStore(bad)).toThrow('BACKUP_PAR_URL');
  });
});

describe('NFR-R2 Database connection settings', () => {
  it('decodes the password, drops Prisma-only settings and insists on encryption', () => {
    const { schema, env } = pgSettings('postgresql://app.ref:p%40ss%2F1@db.example.com:5432/postgres?schema=public&connection_limit=3');
    expect(schema).toBe('public');
    expect(env).toMatchObject({ PGHOST: 'db.example.com', PGUSER: 'app.ref', PGPASSWORD: 'p@ss/1', PGDATABASE: 'postgres', PGSSLMODE: 'require' });
  });
});

describe('NFR-R2 Images', () => {
  it('copies only new images, and restores only missing ones', async () => {
    const live = bucket('covers', { 'projects/1/a.png': 'A', 'users/2/b.jpg': 'B' });
    expect(await backupImages(store, live)).toEqual({ total: 2, copied: 2 });
    live.files.set('projects/1/c.png', Buffer.from('C'));
    live.downloads.length = 0;
    expect(await backupImages(store, live)).toEqual({ total: 3, copied: 1 });
    expect(live.downloads).toEqual(['projects/1/c.png']);

    const fresh = bucket('covers', { 'projects/1/a.png': 'A' });
    expect(await restoreImages(store, fresh)).toEqual({ total: 3, copied: 2 });
    expect(fresh.files).toEqual(live.files);
  });

  it('keeps the two buckets apart', async () => {
    await backupImages(store, bucket('media', { 'x.png': 'private' }));
    const covers = bucket('covers', {});
    expect(await restoreImages(store, covers)).toEqual({ total: 0, copied: 0 });
  });
});

describe('NFR-R2 Restoring', () => {
  beforeEach(resetDb);

  it('refuses a database that already has tables', async () => {
    const user = await prisma.user.create({ data: { name: 'Kept', email: 'kept@example.com' } });
    await expect(restoreDatabase(store, process.env.DATABASE_URL!)).rejects.toThrow('already has');
    expect(await prisma.user.count({ where: { id: user.id } })).toBe(1);
  });

  it('points uploaded covers at the new Supabase project and leaves other addresses alone', async () => {
    const owner = await prisma.user.create({ data: { name: 'Owner', email: 'owner@example.com' } });
    const old = 'https://old.supabase.co/storage/v1/object/public/project-covers';
    const base = { ownerId: owner.id, summary: 's', tags: [] };
    const make = (title: string, thumbnailUrl: string | null) => prisma.project.create({ data: { ...base, title, thumbnailUrl } });
    const uploaded = await make('uploaded', `${old}/projects/1/cover.png`);
    const elsewhere = await make('elsewhere', 'https://images.example.com/pic.png');
    const none = await make('none', null);
    await prisma.userProfile.create({ data: { userId: owner.id, coverUrl: `${old}/users/1/cover.png`, photoUrl: `${old}/users/1/photo.png` } });

    expect(await repointCovers(process.env.DATABASE_URL!, 'https://new.supabase.co/', 'project-covers')).toBe(3);
    const now = async (id: string) => (await prisma.project.findUniqueOrThrow({ where: { id } })).thumbnailUrl;
    expect(await now(uploaded.id)).toBe('https://new.supabase.co/storage/v1/object/public/project-covers/projects/1/cover.png');
    expect(await now(elsewhere.id)).toBe('https://images.example.com/pic.png');
    expect(await now(none.id)).toBeNull();
    const profile = await prisma.userProfile.findFirstOrThrow();
    expect(profile.coverUrl).toBe('https://new.supabase.co/storage/v1/object/public/project-covers/users/1/cover.png');
    expect(profile.photoUrl).toBe('https://new.supabase.co/storage/v1/object/public/project-covers/users/1/photo.png');
  });
});

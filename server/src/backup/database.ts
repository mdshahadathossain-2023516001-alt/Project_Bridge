import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { pgSettings, runPg } from './postgres.js';
import type { BackupStore } from './store.js';

const PREFIX = 'db/';

/** A folder only this user can read, removed afterwards, because a dump holds emails and password hashes. */
async function withTempDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'projectbridge-'));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Dumps the app's schema, checks the dump is readable and holds the app's tables, and stores it. */
export async function backupDatabase(store: BackupStore, databaseUrl: string, now = new Date()): Promise<string> {
  const { schema, env } = pgSettings(databaseUrl);
  return withTempDir(async (dir) => {
    const file = join(dir, 'database.dump');
    await runPg('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--schema=${schema}`, `--file=${file}`], env);
    const contents = await runPg('pg_restore', ['--list', file]);
    for (const table of ['User', 'Project', '_prisma_migrations']) {
      if (!contents.includes(`TABLE DATA ${schema} ${table} `)) throw new Error(`The database dump has no ${table} table, so it was not saved.`);
    }
    const name = `${PREFIX}projectbridge-${now.toISOString().slice(0, 19).replace(/:/g, '')}Z.dump`;
    await store.put(name, await readFile(file));
    return name;
  });
}

/** The saved dumps, newest first. Their names sort by date. */
export async function listDumps(store: BackupStore) {
  const dumps = (await store.list(PREFIX)).filter((o) => o.name.endsWith('.dump'));
  return dumps.sort((a, b) => (a.name < b.name ? 1 : -1));
}

/** Restores the newest dump, or the named one, into an empty database. All of it is restored, or nothing. */
export async function restoreDatabase(store: BackupStore, targetUrl: string, wanted?: string): Promise<string> {
  const { schema, env } = pgSettings(targetUrl);
  const db = new PrismaClient({ datasourceUrl: targetUrl });
  try {
    const [{ tables }] = await db.$queryRaw<[{ tables: number }]>`
      SELECT COUNT(*)::int AS tables FROM pg_tables WHERE schemaname = ${schema}`;
    if (tables > 0) throw new Error(`The database to restore into already has ${tables} tables. Use a new, empty one.`);

    const dumps = await listDumps(store);
    const dump = wanted ? dumps.find((d) => d.name === wanted) : dumps[0];
    if (!dump) throw new Error(wanted ? `There is no backup called ${wanted}.` : 'There are no database backups.');

    await withTempDir(async (dir) => {
      const file = join(dir, 'database.dump');
      const list = join(dir, 'contents.txt');
      await writeFile(file, await store.get(dump), { mode: 0o600 });
      // A new database already has its schema. Creating it again, or setting its comment, which only the
      // schema's owner may do, would stop the restore.
      const aboutSchema = [` SCHEMA - ${schema} `, ` - SCHEMA ${schema} `];
      const contents = (await runPg('pg_restore', ['--list', file])).split('\n').filter((line) => !aboutSchema.some((s) => line.includes(s)));
      await writeFile(list, contents.join('\n'));
      await runPg(
        'pg_restore',
        ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', `--use-list=${list}`, `--dbname=${env.PGDATABASE}`, file],
        env,
      );
    });
    // A session ended since the backup, by a ban for example, must not come back to life.
    await db.session.deleteMany();
    return dump.name;
  } finally {
    await db.$disconnect();
  }
}

/** Cover images and profile pictures are saved with their full address, so they must point at the Supabase project now in use. */
export async function repointCovers(targetUrl: string, supabaseUrl: string, coverBucket: string): Promise<number> {
  const db = new PrismaClient({ datasourceUrl: targetUrl });
  const path = `/storage/v1/object/public/${coverBucket}/`;
  const base = supabaseUrl.replace(/\/$/, '');
  try {
    const projects = await db.$executeRaw`
      UPDATE "Project" SET "thumbnailUrl" = ${base} || substr("thumbnailUrl", strpos("thumbnailUrl", ${path}))
      WHERE strpos("thumbnailUrl", ${path}) > 0`;
    const profiles = await db.$executeRaw`
      UPDATE "UserProfile" SET "coverUrl" = ${base} || substr("coverUrl", strpos("coverUrl", ${path}))
      WHERE strpos("coverUrl", ${path}) > 0`;
    const photos = await db.$executeRaw`
      UPDATE "UserProfile" SET "photoUrl" = ${base} || substr("photoUrl", strpos("photoUrl", ${path}))
      WHERE strpos("photoUrl", ${path}) > 0`;
    return projects + profiles + photos;
  } finally {
    await db.$disconnect();
  }
}

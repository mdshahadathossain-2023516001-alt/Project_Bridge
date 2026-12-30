import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Connection settings for pg_dump and pg_restore. They go in the environment, because arguments are
 * visible to every user of the server, and because the tools refuse Prisma's extra URL parameters.
 */
export function pgSettings(databaseUrl: string): { schema: string; env: Record<string, string> } {
  const url = new URL(databaseUrl);
  return {
    schema: url.searchParams.get('schema') ?? 'public',
    env: {
      PGHOST: url.hostname,
      PGPORT: url.port || '5432',
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
      PGSSLMODE: LOCAL_HOSTS.includes(url.hostname) ? 'prefer' : 'require',
      PGCONNECT_TIMEOUT: '30',
    },
  };
}

/** Runs a PostgreSQL tool and returns what it printed. */
export async function runPg(tool: 'pg_dump' | 'pg_restore', args: string[], env: Record<string, string> = {}): Promise<string> {
  try {
    const { stdout } = await exec(tool, args, { env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    const { code, stderr } = err as { code?: string; stderr?: string };
    if (code === 'ENOENT') throw new Error(`${tool} is not installed. Install postgresql-client-17.`);
    throw new Error(`${tool} failed: ${stderr?.trim() || code}`);
  }
}

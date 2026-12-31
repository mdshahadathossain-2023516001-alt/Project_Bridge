// Brings the live database up to date before a production deployment on Vercel. If it fails, the
// build stops and the version already online stays. Preview builds never touch a database.
import { spawnSync } from 'node:child_process';

if (process.env.VERCEL_ENV !== 'production') {
  console.log('Not a production deployment: the database is left alone.');
  process.exit(0);
}
const result = spawnSync('npx', ['prisma', 'migrate', 'deploy'], { stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(result.status ?? 1);

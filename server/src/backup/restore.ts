// Restores a backup into a NEW, empty database and Supabase project. See docs/backups.md.
//   npm run backup:restore              the newest backup
//   npm run backup:restore -- --list    show the backups
//   npm run backup:restore -- db/projectbridge-<time>Z.dump
import { config } from '../config.js';
import { listDumps, repointCovers, restoreDatabase } from './database.js';
import { restoreImages, supabaseBuckets } from './images.js';
import { BackupStore } from './store.js';

// Separate names, so a restore can never be pointed at the live database by leaving a setting out.
const { RESTORE_DATABASE_URL: databaseUrl, RESTORE_SUPABASE_URL: supabaseUrl, RESTORE_SUPABASE_SERVICE_ROLE_KEY: serviceKey } = process.env;
const [wanted] = process.argv.slice(2);

async function main() {
  const store = new BackupStore(config.backup.parUrl);
  if (wanted === '--list') {
    for (const dump of await listDumps(store)) console.log(`${dump.name}  ${Math.ceil(dump.size / 1024)} kB`);
    return;
  }
  if (!databaseUrl) throw new Error('RESTORE_DATABASE_URL is not set. It must be a new, empty database.');

  const started = Date.now();
  console.log(`[restore] Database: restored ${await restoreDatabase(store, databaseUrl, wanted)}. Everyone has to sign in again.`);

  if (supabaseUrl && serviceKey) {
    const open = supabaseBuckets(supabaseUrl, serviceKey);
    for (const [name, isPublic] of [[config.media.bucket, false], [config.media.coverBucket, true]] as const) {
      const { total, copied } = await restoreImages(store, await open(name, { public: isPublic }));
      console.log(`[restore] Images in ${name}: ${copied} of ${total} copied`);
    }
    console.log(`[restore] Cover addresses updated: ${await repointCovers(databaseUrl, supabaseUrl, config.media.coverBucket)}`);
  } else {
    console.log('[restore] Images were NOT restored: RESTORE_SUPABASE_URL and RESTORE_SUPABASE_SERVICE_ROLE_KEY are not set.');
  }
  console.log(`[restore] Finished in ${Math.round((Date.now() - started) / 1000)} seconds.`);
}

main().then(
  () => process.exit(0),
  (err: Error) => {
    console.error(`[restore] FAILED: ${err.message}`);
    process.exit(1);
  },
);

// The nightly backup (NFR-R2), started by deploy/projectbridge-backup.timer or `npm run backup`. See docs/backups.md.
import { config } from '../config.js';
import { getMailer } from '../lib/mailer.js';
import { backupDatabase } from './database.js';
import { backupImages, supabaseBuckets } from './images.js';
import { BackupStore } from './store.js';

const failures: string[] = [];

/** One part failing must not stop the other from being saved. */
async function part(name: string, work: () => Promise<string>) {
  try {
    console.log(`[backup] ${name}: ${await work()}`);
  } catch (err) {
    failures.push(`${name}: ${(err as Error).message}`);
    console.error(`[backup] ${name} FAILED: ${(err as Error).message}`);
  }
}

const { parUrl, alertEmail } = config.backup;

await part('Database', async () => {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('DIRECT_URL is not set.');
  return `saved ${await backupDatabase(new BackupStore(parUrl), url)}`;
});

for (const name of [config.media.bucket, config.media.coverBucket]) {
  await part(`Images in ${name}`, async () => {
    if (!config.media.supabaseUrl || !config.media.supabaseServiceKey) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set.');
    const open = supabaseBuckets(config.media.supabaseUrl, config.media.supabaseServiceKey);
    const { total, copied } = await backupImages(new BackupStore(parUrl), await open(name));
    return `${total} images, ${copied} new`;
  });
}

if (failures.length) {
  // Nobody reads a server's log every day, so a failed backup is emailed.
  if (alertEmail && config.mail.host) {
    const text = `The nightly backup did not finish.\n\n${failures.join('\n')}\n\nSee docs/backups.md, "When a backup fails".`;
    const html = `<p>The nightly backup did not finish. See the plain-text version, or run <code>journalctl -u projectbridge-backup</code> on the server.</p>`;
    await getMailer().send({ to: alertEmail, subject: 'ProjectBridge backup FAILED', text, html });
  } else {
    console.error('[backup] No alert was emailed: BACKUP_ALERT_EMAIL or SMTP_HOST is not set.');
  }
  process.exit(1);
}
process.exit(0);

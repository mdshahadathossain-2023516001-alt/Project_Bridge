# Backups (NFR-R2)

Every night at 02:30 (Dhaka time) the Oracle server saves two things to a private Oracle Object Storage bucket:

- **The database**, as one `pg_dump` file under `db/`.
- **The images**, screenshots, covers and profile pictures, under `images/`. Only new ones are copied.

If either part fails, the other is still saved and the team is emailed. The server can add backups but cannot delete them.

**Not in the backup: `server/.env`.** Keep a copy of `ENCRYPTION_KEYS` in a password manager. Without it, restored messages, introductions and report reasons cannot be read.

Commands below are for Ubuntu LTS, with the project in `/srv/projectbridge` and running as the user `projectbridge`.

## Set up once

### 1. Make the bucket (Oracle Cloud console)

1. **Storage → Buckets → Create bucket.** Name it `projectbridge-backups`, choose the Standard tier, turn **object versioning on**, and leave it private. With versioning, an overwritten backup can still be recovered.
2. **Identity & Security → Policies**, in the root compartment. Add this, with your own region and compartment, so that Oracle may delete old backups:
   ```
   Allow service objectstorage-<region> to manage object-family in compartment <compartment>
   ```
3. In the bucket, add two **lifecycle rules**:
   - Delete **objects** whose name starts with `db/` after **30 days**. Always set the `db/` filter: without it, images still in use would be deleted too.
   - Delete **previous versions of objects** after **7 days**.
4. In the bucket, **Pre-authenticated requests → Create**:
   - Target: **Bucket**
   - Access type: **Permit object reads and writes**
   - **Enable object listing**: on
   - Expiration: one year from now. Put a reminder in the team calendar, because backups stop on that day.
5. Copy the address at once; Oracle shows it only once. It ends in `/o/`. **Treat it like a password:** anyone who has it can read every backup, including members' emails.

### 2. Install the PostgreSQL tools (on the server)

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
sudo apt install -y postgresql-client-17
```

The number must match the Supabase project's PostgreSQL version (Supabase: Project Settings → Infrastructure). `pg_dump` refuses a newer database than itself.

### 3. Add the settings

In `server/.env` on the server:

```
BACKUP_PAR_URL="https://objectstorage.<region>.oraclecloud.com/p/…/o/"
BACKUP_ALERT_EMAIL=<who should hear about a failed backup>
```

`DIRECT_URL`, the `SUPABASE_…` and the `SMTP_…` settings must be there already. Check that only the app's user can read the file:

```bash
sudo chown projectbridge: /srv/projectbridge/server/.env && sudo chmod 600 /srv/projectbridge/server/.env
```

### 4. Turn it on

```bash
sudo cp /srv/projectbridge/deploy/projectbridge-backup.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now projectbridge-backup.timer
```

### 5. Check it

Run one backup now and read what it says:

```bash
sudo systemctl start projectbridge-backup
journalctl -u projectbridge-backup -n 20 --no-pager
systemctl list-timers projectbridge-backup.timer
```

You should see a `saved db/projectbridge-….dump` line, a line for each image bucket, and tomorrow's run in the timer list. Then test the alert: change one letter in `BACKUP_PAR_URL`, start the backup again, check that the email arrives, and change it back.

## Practise a restore

Do this once before launch and record the time and the result. The SRS allows four hours.

1. Create a **new, empty** Supabase project. Never use the live one; the restore refuses a database that already has tables.
2. Add to `server/.env` on the server, using the new project's values and a session pooler address (port 5432):
   ```
   RESTORE_DATABASE_URL="postgresql://…:5432/postgres?schema=public"
   RESTORE_SUPABASE_URL=https://<new-project>.supabase.co
   RESTORE_SUPABASE_SERVICE_ROLE_KEY=
   ```
   The database user must be the one the app will use, because it will own the tables. In a new project only `postgres` exists.
3. Run it as the app's user:
   ```bash
   cd /srv/projectbridge/server
   sudo -u projectbridge npm run backup:restore -- --list    # see the backups
   sudo -u projectbridge npm run backup:restore              # restore the newest
   ```
   To restore an older one, put its name after `--`, for example `-- db/projectbridge-2027-01-05T203000Z.dump`. Times in names are UTC.
4. Compare the number of users and projects with the live site, and open an image.
5. Remove the three `RESTORE_…` lines, and delete the practice project: it holds real members' data.

Without the two `RESTORE_SUPABASE_…` settings only the database is restored, and the command says so. If a restore stops while copying images, use a fresh empty project and run it again.

## In a real emergency

1. Restore into a new Supabase project, as above.
2. In `server/.env`, set `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to the new project. Keep the same `ENCRYPTION_KEYS`.
3. Run `sudo systemctl restart projectbridge`, sign in, and open a project with images and a private message.
4. Everything since the last backup is lost, up to 24 hours. That includes bans, removed projects and password changes, so check recent Admin decisions. Everyone has to sign in again.

If the whole server is gone, set up a new one first and bring back `server/.env` from the password manager.

## When a backup fails

| Message | What to do |
|---|---|
| `Backup storage answered 404` or `401` | The Oracle address has expired or is mistyped. Make a new one (step 1.4). |
| `pg_dump is not installed`, or a server version mismatch | Install the client that matches the database (step 2). |
| `password authentication failed` | `DIRECT_URL` is out of date. |
| `Image bucket … cannot be opened` | Check the bucket names and `SUPABASE_SERVICE_ROLE_KEY`. |

Fix it, then run `sudo systemctl start projectbridge-backup`. No email comes if the server itself is off, so look at the bucket once a week.

## Good to know

- Oracle's free allowance is 20 GB (10 GB of Standard storage on a paid account) and 50,000 requests a month.
- An image a member deletes stays in the backup until someone deletes it from the bucket. Do that when a person asks for their data to be removed; database copies go by themselves after about five weeks.

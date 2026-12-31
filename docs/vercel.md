# Hosting on Vercel

Vercel builds the site from GitHub and runs it. The web pages are plain files; the API runs as a function. Vercel starts copies of the API when they are needed and pauses them between requests, so a few things work differently from `npm run dev` or an ordinary server:

| Ordinary server | On Vercel | Where |
|---|---|---|
| `server/src/index.ts` starts the API and its timers | `api/index.ts` passes each request to the same Express app | `server/src/vercel/app.ts` |
| Rate limits are counted in memory | Counted in the `RateLimit` table, so all copies share one count. Only the limit for visitors who are not signed in stays in memory, per copy | `server/src/lib/rateLimitStore.ts` |
| A ping every 3 minutes keeps database connections open | A copy that was idle for 30 seconds opens new ones | `server/src/vercel/app.ts` |
| Work after a response just runs | Must go through `inBackground()`, or Vercel may pause it half-way | `server/src/lib/background.ts` |
| Cleanup runs hourly on a timer | Vercel calls `/api/cleanup` hourly with `CRON_SECRET` | `server/src/vercel/cleanup.ts` |
| Any upload size the API allows | At most 4.5 MB in one request, so the editor sends screenshots one by one | `client/src/pages/ProjectEditor.tsx` |

`vercel.json` holds the build, the addresses, the hourly schedule and the region (Mumbai, `bom1`, next to a database in `ap-south-1`).

## Set it up

### 1. A new Supabase project

The live site must not use the team's shared database, which holds demo accounts with a published password. Create a project in **ap-south-1 (Mumbai)**, then under **Storage** make two buckets, both limited to 2 MB and `image/png, image/jpeg, image/webp`:

- `project-media`: **private** (screenshots)
- `project-covers`: **public** (cover images and profile pictures)

The tables are created by the first production deployment. **Never run `npm run seed` on this database.**

### 2. Settings in Vercel

Under **Project → Settings → Environment Variables**, for **Production only**. Mark the secret ones as Sensitive.

| Name | Value |
|---|---|
| `APP_URL` | The site's address, starting with `https://` and without a `/` at the end |
| `TRUST_PROXY` | `1` |
| `DATABASE_URL` | Secret. Supabase → Connect → **Transaction pooler** (port 6543), with `?pgbouncer=true&connection_limit=3` at the end |
| `DIRECT_URL` | Secret. Supabase → Connect → **Session pooler** (port 5432). Used only to update the tables during a deployment |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API. The key is secret |
| `ENCRYPTION_KEYS` | Secret. A **new** key: `1:` followed by the output of `openssl rand -base64 32`. Keep a copy somewhere safe: without it, private messages cannot be read again |
| `CRON_SECRET` | Secret. Another random value of at least 16 characters |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | `smtp.gmail.com`, `465`, `true` |
| `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | The Gmail address, its App Password (secret) and the sender name |
| `GOOGLE_CLIENT_ID` | Optional. Also add the site's address to the client's **Authorized JavaScript origins** in Google Cloud |

Do not set `NODE_ENV`: Vercel sets it when the site runs, and setting it yourself breaks the build.

`DATABASE_URL` uses the transaction pooler here, unlike everywhere else in this project. Each copy of the API keeps its connections while paused, and the session pooler has too few to go round.

### 3. Deploy, then make the first Admin

A push to `main` deploys. The build first runs `prisma migrate deploy` on the live database; if that fails, the build stops and the version already online stays. Previews of other branches build the pages but have no settings, so their API does not start.

1. Open `/api/health`: it must say `"database":"up"`.
2. Sign up on the site and open the link in the email.
3. On your own computer, put the live `DIRECT_URL` in the terminal for this one command, then close the terminal. In PowerShell, in `server/`:
   ```powershell
   $env:DATABASE_URL = Read-Host "Live DIRECT_URL"; npm run first-admin -- you@example.com
   ```

## Good to know

- **Backups do not run on Vercel.** `docs/backups.md` needs a server that is always on. Until backups run somewhere, a mistake or a lost database cannot be undone.
- The free plan is for personal, non-commercial sites.
- A bad deployment: **Deployments → the last good one → Promote to Production**. Migrations only add things, so older code keeps working.
- Errors: **Project → Logs**. A `401` on `/api/cleanup` means `CRON_SECRET` is missing.

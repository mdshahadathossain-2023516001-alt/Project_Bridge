# How we share work (team agreement)

ProjectBridge is built by four people who pull each other's work. This page is the agreement that lets anyone pull a teammate's work and carry on **without re-running the 40-minute test suite**: the person who pushes has already done it, and everyone trusts that.

## The agreement

**Whoever pushes vouches for the work.** By pushing, you are saying: "I ran the full checks below on exactly this code, and they passed." Your teammates rely on that, so they do not test it again after pulling. Everyone does the same for everyone else.

If something turns out broken after a pull, tell the person who pushed it. They fix it in their copy and push again, so the history shows whose change it was and the fix comes from the person who understands it.

## Before you push (the pusher's checklist)

1. **Start from the latest work:** `git pull` from the teammate whose work you build on, then `npm install`.
2. **Typecheck both halves:**
   ```bash
   cd server && npx tsc --noEmit && cd ../client && npx tsc --noEmit
   ```
3. **Run the full test suite and let it finish** (about 35–40 minutes against the Supabase test schema):
   ```bash
   npm test
   ```
   Every test must pass. Note the totals, for example "26 files, 1184 tests passed".
4. **Look at the screens you changed** in the browser (`npm run dev`), in light and dark mode, and at phone width if it is a page people use on phones.
5. **Database changes:** if you added a migration, ask the team lead before applying it to the shared database, apply it once with `npx prisma migrate deploy` (in `server/`), and tell the team in the same message as the push.
6. **Update the docs** your change affects: `docs/next-steps.md`, `docs/route-security.md` after adding a route, `CLAUDE.md` if a rule changed.
7. **Push, and tell the team** what you pushed and that the checks passed, for example:
   > Pushed `fix/db-stall` to my copy. Full suite: 26 files, 1184 tests passed. Migration `20261122120000_report_categories` already applied to the shared database. Link: …

If you could not finish a step (the suite was cut short, the database was down), say so in that message, so nobody relies on a check that did not happen.

## GitHub runs the checks too (step 10)

`.github/workflows/ci.yml` makes GitHub run the same checks on its own computers for **every push and pull request**: both typechecks, the client build, then the full test suite. The result shows next to each commit on GitHub: a green tick when everything passed, a red cross with the failing test when not. A teammate can see the tick before pulling instead of taking it on trust, and nobody re-tests after pulling.

- It runs in each repository that has the workflow file, once that repository has the secret below. Pushing to your own copy runs it there.
- **One-time setup per repository (the owner):** add the test schema's connection string as a secret named `TEST_DATABASE_URL` under **Settings → Secrets and variables → Actions**. From a terminal in the project folder, this copies it from your own `server/.env` without showing it:
  ```bash
  grep '^TEST_DATABASE_URL=' server/.env | cut -d= -f2- | tr -d '"' | gh secret set TEST_DATABASE_URL --repo <owner>/<repo>
  ```
  Without the secret, the typechecks and build still run and the test step is skipped with a warning.
- A run takes about 40 minutes, because the tests use the remote Supabase test schema. Only one run per repository goes at a time; a newer push waits for the running one.
- Private repositories on a free GitHub account include about 2000 Actions minutes a month, roughly 45 full runs; public repositories have no limit. Pushing several commits at once uses one run.
- Repositories that share one test schema can disturb each other's runs. Give each repository its own test schema (see "Personal schemas") when two of them run often.
- If GitHub shows a red cross, the person who pushed fixes it, as with any other problem after a pull.

## After you pull (the puller's checklist)

1. `git pull` from the link you were given.
2. `npm install` (new packages and the Prisma client are set up by this).
3. Restart `npm run dev`.

That is all. You do **not** run the full suite again, because the pusher already did. Run a single test file only if you are about to change that area, or if something looks broken.

## Keeping everyone's work separate until they pull

Nobody's work should change what a teammate is running until that teammate decides to pull. Git already gives us this for **code**; the **shared database** is the one place where a change reaches everyone at once, so it has its own rules.

**Code: isolated by git.**

- You work and push only in **your own copy**, on a branch named for the work (`fix/…`, `feat/…`). Pushing there changes nothing on anyone else's machine.
- A teammate sees your work only when they run `git pull` from your link. Until then they keep running their own version, untouched.
- Nobody pushes to another person's copy or branch. Combining work into `NiyamulGoni/Project_Bridge` `master` is done only by Niyamul, when he pulls.
- If two people changed the same lines, git stops at the pull and shows a conflict instead of overwriting anything. The person pulling resolves it, or asks the author.

**Database: shared by everyone at once, so every change must leave older code working.**

- A migration on the shared database is seen by everyone immediately, including teammates who have not pulled the code yet. So a migration may only **add**: new tables, new columns that are nullable or have a default, new indexes. Older code simply ignores them.
- Never **rename, drop or change the type** of a column or table in the same step that starts using the new shape. If something must go, first stop using it, wait until everyone has pulled that code, then remove it in a later migration.
- Both migrations from 21–22 Nov (`email_verification`, `report_categories`) follow this: Niyamul's current `master` keeps working against the updated database.
- Apply a migration to the shared database only with the team lead's OK, and announce it in the same message as the push.
- For risky experiments, use a **personal schema** instead of the shared one (below), so nothing you try can reach the team.

**Personal schemas (optional, recommended for experiments and full test runs).** One Supabase database can hold separate schemas. Pointing your own `server/.env` at your own schema gives you a private copy of the tables that nobody else uses:

- `DATABASE_URL=...?schema=dev_<yourname>&connection_limit=3` for your development data, then `npx prisma migrate deploy` and `npm run seed` in `server/` once to set it up.
- `TEST_DATABASE_URL=...?schema=projectbridge_test_<yourname>` for your test runs, so two people running the full suite at once no longer fail each other's runs. The test setup builds that schema by itself.

The app's database account (`projectbridge_app`) is not allowed to create schemas, so the **owner of the Supabase project** creates them once in the Supabase dashboard (**SQL Editor**), giving them to the app account so migrations and tests can build tables there:

```sql
CREATE SCHEMA dev_shezad AUTHORIZATION projectbridge_app;
CREATE SCHEMA projectbridge_test_shezad AUTHORIZATION projectbridge_app;
```

Use the same two lines with your own name. Then, in your own `server/.env`, change `schema=public` to `schema=dev_<yourname>` in **both** `DATABASE_URL` and `DIRECT_URL` (migrations use `DIRECT_URL`; leaving it on `public` would change the shared tables), and the test schema in `TEST_DATABASE_URL`. Keep the old lines as comments so you can switch back to the team data.

| Person | Schemas | Status |
|--------|---------|--------|
| Shezad | `dev_shezad`, `projectbridge_test_shezad` | Waiting for the Supabase owner to run the two lines above (22 Nov) |

## The shared database

- All four of us use **one** Supabase database. A migration applied once is there for everyone straight away; nobody re-applies it after pulling.
- Migration files live in git (`server/prisma/migrations/`), so a pull always brings them. `npx prisma migrate status` in `server/` shows whether anything is waiting.
- Tests use the separate `projectbridge_test` schema, never real data. Two people running the full suite at the same moment share that schema and can fail each other's runs, so say in the team chat when you start a full run.

## Secrets

`server/.env` is never committed, printed or pasted into chats. Get it privately from the team lead. Everyone must use the same `ENCRYPTION_KEYS`, or encrypted text reads as blank. The client needs no `.env`.

## Who can pull

Each of us shares work from our own GitHub copy, by sending the link to the teammates who need it. See "Access" below for who can see each copy.

### Access

Copies are **private**, shared only with the four of us:

- Shezad's copy: `https://github.com/mynameismrcheese007-cmd/Project_Bridge_Private` (latest work on `fix/db-stall`).
- To share your own copy the same way: create a private repository on GitHub, push your branch there, then **Settings → Collaborators → Add people** and invite the other three by their GitHub usernames.

GitHub has no "ask to pull, owner approves" button. Instead the owner invites each teammate once; they get an email and a GitHub notification, accept it, and from then on can pull at any time. Nobody else can see or pull a private copy. The owner can remove a collaborator in the same settings page.

**Inviting a teammate (owner):**

1. Open the repository on GitHub, then **Settings → Collaborators** (GitHub may ask for your password again).
2. Click **Add people** and type their GitHub **username, full name or email address**. The email works even if you do not remember the username, as long as it is the one their GitHub account uses.
3. Pick them from the list and click **Add to this repository**.

**Accepting (teammate):** open the email from GitHub, or the bell icon on github.com, or go straight to `https://github.com/<owner>/<repo>/invitations`, and click **Accept invitation**. Invitations expire after 7 days; the owner can send a new one.

Personal GitHub repositories have no read-only level, so a collaborator can also push to your copy. Under this agreement nobody pushes to someone else's copy; each person pushes only to their own.

| Copy | Teammate | Status |
|------|----------|--------|
| Shezad's `Project_Bridge_Private` | Rakibul (`rakeebul`) | Collaborator, can pull |
| | Niyamul (`NiyamulGoni`) | Invited again 5 Dec (the 21 Nov invite expired), waiting to accept |
| | Shahadat (`mdshahadathossain-2023516001-alt`) | Invited 5 Dec, waiting to accept |

Pull from a private copy the same way as before; GitHub asks you to sign in the first time (`gh auth login` makes that a one-time step):

```bash
git pull https://github.com/mynameismrcheese007-cmd/Project_Bridge_Private.git fix/db-stall
```

`NiyamulGoni/Project_Bridge` itself is still public, so anything merged there can be seen by anyone. Making it private is Niyamul's choice, in that repository's settings.

import { config } from '../config.js';
import { prisma } from './prisma.js';

const CLEANUP_MS = 60 * 60_000;

/**
 * Deletes rows nobody can use any more, so the tables stop growing without limit: sign-ins past
 * their expiry, guest sessions older than the guest cookie (every cookieless visitor, bots included,
 * creates one), expired email links, finished rate-limit counts and sign-ups whose link expired unused. A guest's card budget is never reset early, because only
 * sessions whose cookie has already expired are removed.
 */
export async function deleteStaleSessions(now = new Date()) {
  // The table is used only with the shared count, and an older database may not have it yet.
  if (config.rateLimitStore === 'database') await prisma.rateLimit.deleteMany({ where: { resetAt: { lte: now } } });
  const [sessions, guestSessions, emailTokens, pendingRegistrations] = await Promise.all([
    prisma.session.deleteMany({ where: { expiresAt: { lte: now } } }),
    prisma.guestSession.deleteMany({ where: { createdAt: { lte: new Date(now.getTime() - config.guestSessionTtlMs) } } }),
    prisma.emailToken.deleteMany({ where: { expiresAt: { lte: now } } }),
    prisma.pendingRegistration.deleteMany({ where: { expiresAt: { lte: now } } }),
  ]);
  return { sessions: sessions.count, guestSessions: guestSessions.count, emailTokens: emailTokens.count, pendingRegistrations: pendingRegistrations.count };
}

/**
 * Puts right any stored like or comment count that no longer matches the real rows, for example
 * after a teammate's older code added likes without updating the count. Touches only rows that are
 * off, and never updatedAt. Returns how many projects were corrected.
 */
export async function fixEngagementCounts(): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "Project" p
    SET "likeCount" = actual.likes, "commentCount" = actual.comments
    FROM (
      SELECT q."id",
        (SELECT COUNT(*) FROM "ProjectLike" l WHERE l."projectId" = q."id")::int AS likes,
        (SELECT COUNT(*) FROM "Comment" c WHERE c."projectId" = q."id")::int AS comments
      FROM "Project" q
    ) actual
    WHERE p."id" = actual."id" AND (p."likeCount" <> actual.likes OR p."commentCount" <> actual.comments)`;
}

/** Runs both jobs; one failing does not stop the other. Never throws; false when either failed. */
export async function runCleanup(): Promise<boolean> {
  const failed = (job: string) => (error: unknown) => {
    console.error(`${job} failed: ${(error as Error).message}`);
    return false;
  };
  const results = await Promise.all([
    deleteStaleSessions().then(() => true, failed('Session cleanup')),
    fixEngagementCounts().then(() => true, failed('Count check')),
  ]);
  return results.every(Boolean);
}

/** Runs the cleanup once at start-up and then every hour. Called by the API server, not tests. */
export function scheduleCleanup(): () => void {
  void runCleanup();
  const timer = setInterval(() => void runCleanup(), CLEANUP_MS);
  timer.unref();
  return () => clearInterval(timer);
}

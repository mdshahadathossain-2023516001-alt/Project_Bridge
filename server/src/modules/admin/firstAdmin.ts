import { audit } from '../../lib/audit.js';
import { prisma, TX_OPTIONS } from '../../lib/prisma.js';
import { notify } from '../notifications/service.js';

/** Any fixed number: runs that take the same lock wait for each other. */
const LOCK = 20270118;

/**
 * Makes an existing account the first Admin of a new database, because no route can create an Admin.
 * Only src/cli/firstAdmin.ts may call this: never put it behind a route. Once any Admin exists it
 * always refuses.
 */
export async function makeFirstAdmin(email: string): Promise<{ name: string }> {
  return prisma.$transaction(async (tx) => {
    // Two runs at once must not both find no Admin.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK})`;
    if (await tx.user.count({ where: { role: 'ADMIN' } })) throw new Error('This database already has an Admin, so nothing was changed.');

    const user = await tx.user.findUnique({ where: { email }, select: { id: true, name: true, role: true, status: true, emailVerifiedAt: true } });
    if (!user) throw new Error('No account uses that email. Sign up on the site, open the link in the email, then run this again.');
    if (!user.emailVerifiedAt) throw new Error('That account has not confirmed its email.');
    if (user.status !== 'ACTIVE') throw new Error(`That account is ${user.status.toLowerCase()}, so it cannot be made an Admin.`);

    const { count } = await tx.user.updateMany({ where: { id: user.id, role: user.role, status: 'ACTIVE' }, data: { role: 'ADMIN' } });
    if (count === 0) throw new Error('The account changed just now. Run this again.');
    await audit(
      { action: 'ROLE_CHANGED', actorId: null, targetType: 'User', targetId: user.id, reason: 'First Admin, set on the server', oldValue: user.role, newValue: 'ADMIN' },
      tx,
    );
    await notify({ recipientId: user.id, eventType: 'ROLE_CHANGED', message: 'You are now an Admin. You can review projects and handle reports.' }, tx);
    return { name: user.name };
  }, TX_OPTIONS);
}

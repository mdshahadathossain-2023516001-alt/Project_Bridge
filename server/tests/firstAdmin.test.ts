import { beforeEach, describe, expect, it } from 'vitest';
import { makeFirstAdmin } from '../src/modules/admin/firstAdmin.js';
import { createUser, prisma, registerAndVerify, resetDb, signedInAgent, PASSWORD } from './helpers.js';

const admins = () => prisma.user.count({ where: { role: 'ADMIN' } });

describe('The first Admin of a new database', () => {
  beforeEach(resetDb);

  it('makes a confirmed account the Admin, records it, and opens the Admin area at once', async () => {
    const { agent } = await signUp('lead@example.com');
    expect((await agent.get('/api/admin/audit')).status).toBe(403);

    expect(await makeFirstAdmin('lead@example.com')).toEqual({ name: 'Team Lead' });

    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'lead@example.com' } });
    expect(user.role).toBe('ADMIN');
    const log = await agent.get('/api/admin/audit?action=ROLE_CHANGED');
    expect(log.status).toBe(200);
    expect(log.body.items).toMatchObject([{ actor: null, targetName: 'Team Lead', oldValue: 'UPLOADER', newValue: 'ADMIN', reason: 'First Admin, set on the server' }]);
    expect(await prisma.notification.count({ where: { recipientId: user.id, eventType: 'ROLE_CHANGED' } })).toBe(1);
  });

  it('refuses once there is an Admin, even a second run for the same account', async () => {
    await createUser({ email: 'a@example.com' });
    await createUser({ email: 'b@example.com' });
    await makeFirstAdmin('a@example.com');
    await expect(makeFirstAdmin('b@example.com')).rejects.toThrow('already has an Admin');
    await expect(makeFirstAdmin('a@example.com')).rejects.toThrow('already has an Admin');
    expect(await admins()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'ROLE_CHANGED' } })).toBe(1);
  });

  it('makes only one Admin when two runs start together', async () => {
    await createUser({ email: 'a@example.com' });
    await createUser({ email: 'b@example.com' });
    const results = await Promise.allSettled([makeFirstAdmin('a@example.com'), makeFirstAdmin('b@example.com')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await admins()).toBe(1);
  });

  it('refuses an address with no account, and one whose sign-up link was never opened', async () => {
    await prisma.pendingRegistration.create({
      data: { email: 'waiting@example.com', name: 'Waiting', passwordHash: 'x', tokenHash: 'x', expiresAt: new Date(Date.now() + 1000 * 60), policyAcceptedAt: new Date() },
    });
    await expect(makeFirstAdmin('nobody@example.com')).rejects.toThrow('No account uses that email');
    await expect(makeFirstAdmin('waiting@example.com')).rejects.toThrow('No account uses that email');
    expect(await admins()).toBe(0);
  });

  it('refuses an unconfirmed account', async () => {
    const user = await createUser({ email: 'old@example.com' });
    await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: null } });
    await expect(makeFirstAdmin('old@example.com')).rejects.toThrow('has not confirmed');
    expect(await admins()).toBe(0);
  });

  it.each(['RESTRICTED', 'SUSPENDED', 'BANNED'])('refuses a %s account and changes nothing', async (status) => {
    await createUser({ email: 'blocked@example.com', status });
    await expect(makeFirstAdmin('blocked@example.com')).rejects.toThrow('cannot be made an Admin');
    expect(await admins()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'ROLE_CHANGED' } })).toBe(0);
  });
});

async function signUp(email: string) {
  await registerAndVerify({ name: 'Team Lead', email, password: PASSWORD });
  return { agent: await signedInAgent(email) };
}

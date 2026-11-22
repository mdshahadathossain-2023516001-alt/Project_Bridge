/**
 * S2 sign out other devices, S4 the Admin's waiting counts, and S5 the searchable audit log.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { PAGE_SIZE } from '../src/lib/paging.js';
import { app, COMPLETE_PROJECT, createProject, createUser, prisma, request, resetDb, signedInAgent } from './helpers.js';
import { expectCleanResponse } from './responseScan.js';

beforeEach(resetDb);

const agentFor = async (role = 'UPLOADER', status = 'ACTIVE') => {
  const user = await createUser({ role, status });
  return { user, agent: await signedInAgent(user.email) };
};

describe('S2 Sign out other devices', () => {
  it('ends every other session, keeps this one, and records it', async () => {
    const { user, agent } = await agentFor();
    const laptop = await signedInAgent(user.email);
    const phone = await signedInAgent(user.email);
    const someoneElse = await agentFor();

    const res = await agent.post('/api/auth/me/sign-out-others');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ signedOut: 2 });
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    expect((await laptop.get('/api/auth/me')).status).toBe(401);
    expect((await phone.get('/api/auth/me')).status).toBe(401);
    expect((await someoneElse.agent.get('/api/auth/me')).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'SIGNED_OUT_OTHER_DEVICES', targetId: user.id } })).toBe(1);
  });

  it('says so when no other device was signed in, and records nothing', async () => {
    const { user, agent } = await agentFor();
    expect((await agent.post('/api/auth/me/sign-out-others')).body).toEqual({ signedOut: 0 });
    expect(await prisma.auditLog.count({ where: { action: 'SIGNED_OUT_OTHER_DEVICES', targetId: user.id } })).toBe(0);
  });

  it('is allowed to a RESTRICTED account and refused to a Guest', async () => {
    const { agent } = await agentFor('UPLOADER', 'RESTRICTED');
    expect((await agent.post('/api/auth/me/sign-out-others')).status).toBe(200);
    expect((await request(app).post('/api/auth/me/sign-out-others')).status).toBe(401);
  });
});

describe('S4 Waiting counts', () => {
  it('counts exactly what each queue shows', async () => {
    const { agent: admin } = await agentFor('ADMIN');
    const owner = await createUser();
    const pro = await createUser({ role: 'PROFESSIONAL' });
    const live = await createProject(owner.id);
    await createProject(owner.id, { status: 'SUBMITTED', publishedAt: null, submittedAt: new Date() });
    await createProject(owner.id, { status: 'DRAFT', publishedAt: null });
    const { stage: _stage, ...content } = COMPLETE_PROJECT;
    await prisma.projectRevision.create({ data: { projectId: live.id, authorId: owner.id, ...content } });
    await prisma.report.createMany({
      data: [
        { reporterId: pro.id, targetType: 'PROJECT', targetId: live.id, reason: 'x', status: 'OPEN' },
        { reporterId: pro.id, targetType: 'PROJECT', targetId: live.id, reason: 'x', status: 'DISMISSED' },
      ],
    });
    const offer = { projectId: live.id, authorId: pro.id, title: 'Help wanted', skills: ['react'], type: 'FIXED', compensation: '100', currency: 'USD', applicationRoute: 'Message us.' };
    await prisma.paidOffer.createMany({ data: [offer, { ...offer, reviewStatus: 'APPROVED' }] });
    await prisma.roleRequest.create({ data: { userId: owner.id, reason: 'I mentor student teams.' } });

    const res = await admin.get('/api/admin/overview');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ submissions: 1, revisions: 1, reports: 1, offers: 1, roleRequests: 1 });

    expect((await admin.get('/api/admin/reviews')).body.submissions.items).toHaveLength(1);
    expect((await admin.get('/api/admin/reports')).body.items).toHaveLength(1);
    expect((await admin.get('/api/admin/offers')).body.items).toHaveLength(1);
  });

  it('is for Admins only', async () => {
    expect((await request(app).get('/api/admin/overview')).status).toBe(401);
    for (const role of ['UPLOADER', 'PROFESSIONAL']) expect((await (await agentFor(role)).agent.get('/api/admin/overview')).status).toBe(403);
    expect((await (await agentFor('ADMIN', 'RESTRICTED')).agent.get('/api/admin/overview')).status).toBe(403);
  });
});

describe('S5 Audit log', () => {
  async function history() {
    const { user: admin, agent } = await agentFor('ADMIN');
    const rakib = await prisma.user.create({ data: { name: 'Rakibul Hasan', email: 'rakib@example.com' } });
    const riyad = await prisma.user.create({ data: { name: 'Riyad Hossain', email: 'riyad@example.com' } });
    const at = (iso: string) => new Date(iso);
    await prisma.auditLog.createMany({
      data: [
        { action: 'ROLE_CHANGED', actorId: admin.id, targetType: 'User', targetId: rakib.id, reason: 'Verified employer.', oldValue: 'UPLOADER', newValue: 'PROFESSIONAL', createdAt: at('2026-12-01T10:00:00Z') },
        { action: 'REPORT_FILED', actorId: riyad.id, targetType: 'Report', targetId: 'report-1', createdAt: at('2026-12-03T10:00:00Z') },
        { action: 'LOGIN_FAILED', actorId: null, targetType: 'User', targetId: riyad.id, reason: 'wrong password', createdAt: at('2026-12-05T23:30:00Z') },
      ],
    });
    return { admin, agent, rakib, riyad };
  }

  it('lists everything newest first with names, the change and the reason, and no email', async () => {
    const { admin, agent, rakib, riyad } = await history();
    const res = await agent.get('/api/admin/audit');
    expect(res.status).toBe(200);
    const mine = res.body.items.filter((i: { action: string }) => ['ROLE_CHANGED', 'REPORT_FILED', 'LOGIN_FAILED'].includes(i.action));
    expect(mine.map((i: { action: string }) => i.action)).toEqual(['LOGIN_FAILED', 'REPORT_FILED', 'ROLE_CHANGED']);
    expect(mine[0]).toMatchObject({ actor: null, targetName: 'Riyad Hossain', reason: 'wrong password' });
    expect(mine[2]).toMatchObject({ actor: { id: admin.id, name: admin.name }, targetType: 'User', targetName: 'Rakibul Hasan', oldValue: 'UPLOADER', newValue: 'PROFESSIONAL', reason: 'Verified employer.' });
    expect(res.body.actions).toEqual(expect.arrayContaining(['LOGIN_FAILED', 'REPORT_FILED', 'ROLE_CHANGED']));
    expectCleanResponse(res.body, { values: [admin.email, rakib.email, riyad.email] });
  });

  it('filters by action, by person (who acted or whose account it was), and by whole days', async () => {
    const { agent } = await history();
    const actions = async (query: string) => (await agent.get(`/api/admin/audit?${query}`)).body.items.map((i: { action: string }) => i.action);

    expect(await actions('action=ROLE_CHANGED')).toEqual(['ROLE_CHANGED']);
    expect(await actions('person=riyad')).toEqual(['LOGIN_FAILED', 'REPORT_FILED']);
    expect(await actions('person=Rakibul')).toEqual(['ROLE_CHANGED']);
    expect(await actions('person=nobody-by-this-name')).toEqual([]);
    expect(await actions('from=2026-12-02&to=2026-12-05')).toEqual(['LOGIN_FAILED', 'REPORT_FILED']);
    expect(await actions('to=2026-12-01&person=Rakibul')).toEqual(['ROLE_CHANGED']);
  });

  it('refuses filters that make no sense', async () => {
    const { agent } = await history();
    for (const query of ['action=role changed', 'from=07-12-2026', 'from=2026-13-40', 'from=2026-12-05&to=2026-12-01', 'page=0']) {
      const res = await agent.get(`/api/admin/audit?${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('pages 20 at a time', async () => {
    const { agent } = await agentFor('ADMIN');
    await prisma.auditLog.createMany({ data: Array.from({ length: PAGE_SIZE + 1 }, () => ({ action: 'PAGED_AUDIT' })) });
    const first = await agent.get('/api/admin/audit?action=PAGED_AUDIT');
    expect(first.body).toMatchObject({ page: 1, hasMore: true });
    expect(first.body.items).toHaveLength(PAGE_SIZE);
    const second = await agent.get('/api/admin/audit?action=PAGED_AUDIT&page=2');
    expect(second.body).toMatchObject({ page: 2, hasMore: false });
    expect(second.body.items).toHaveLength(1);
  });

  it('is for Admins only, never a RESTRICTED one', async () => {
    expect((await request(app).get('/api/admin/audit')).status).toBe(401);
    for (const role of ['UPLOADER', 'PROFESSIONAL']) expect((await (await agentFor(role)).agent.get('/api/admin/audit')).status).toBe(403);
    expect((await (await agentFor('ADMIN', 'RESTRICTED')).agent.get('/api/admin/audit')).status).toBe(403);
  });
});

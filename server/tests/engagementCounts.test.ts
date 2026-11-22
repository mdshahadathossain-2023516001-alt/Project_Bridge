/**
 * Like and comment counts are stored on the project and kept in step with the real rows, so cards
 * and the "most liked and commented" order never recount.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fixEngagementCounts } from '../src/lib/cleanup.js';
import { createProject, createUser, prisma, resetDb, signedInAgent } from './helpers.js';

beforeEach(resetDb);

async function setup() {
  const owner = await createUser();
  const project = await createProject(owner.id);
  const pros = await Promise.all([createUser({ role: 'PROFESSIONAL' }), createUser({ role: 'PROFESSIONAL' })]);
  const agents = await Promise.all(pros.map((p) => signedInAgent(p.email)));
  return { owner, project, agents };
}

const stored = (id: string) => prisma.project.findUniqueOrThrow({ where: { id }, select: { likeCount: true, commentCount: true, updatedAt: true } });

describe('Stored like and comment counts', () => {
  it('follow likes, double likes, unlikes and double unlikes exactly', async () => {
    const { project, agents } = await setup();
    const url = `/api/projects/${project.id}/like`;
    expect((await agents[0].put(url)).body.likeCount).toBe(1);
    expect((await agents[0].put(url)).body.likeCount).toBe(1);
    expect((await agents[1].put(url)).body.likeCount).toBe(2);
    expect((await stored(project.id)).likeCount).toBe(2);
    expect((await agents[0].delete(url)).body.likeCount).toBe(1);
    expect((await agents[0].delete(url)).body.likeCount).toBe(1);
    expect((await stored(project.id)).likeCount).toBe(await prisma.projectLike.count({ where: { projectId: project.id } }));
  });

  it('follow comments being added and deleted', async () => {
    const { project, agents } = await setup();
    const base = `/api/projects/${project.id}/comments`;
    const first = await agents[0].post(base).send({ body: 'Great idea, how do you power the sensors?' });
    await agents[1].post(base).send({ body: 'Would love to see a demo.' });
    expect((await stored(project.id)).commentCount).toBe(2);
    expect((await agents[0].delete(`${base}/${first.body.comment.id}`)).status).toBe(200);
    expect((await stored(project.id)).commentCount).toBe(1);
  });

  it('do not change when the project was last updated', async () => {
    const { project, agents } = await setup();
    const before = (await stored(project.id)).updatedAt;
    await agents[0].put(`/api/projects/${project.id}/like`);
    await agents[0].post(`/api/projects/${project.id}/comments`).send({ body: 'Nice work on the dashboard.' });
    expect((await stored(project.id)).updatedAt).toEqual(before);
  });

  it('drive the "most liked and commented" order', async () => {
    const owner = await createUser();
    const quiet = await createProject(owner.id, { title: 'Quiet Project', publishedAt: new Date() });
    const busy = await createProject(owner.id, { title: 'Busy Project', publishedAt: new Date(Date.now() - 86_400_000) });
    const pro = await createUser({ role: 'PROFESSIONAL' });
    const agent = await signedInAgent(pro.email);
    await agent.put(`/api/projects/${busy.id}/like`);
    await agent.post(`/api/projects/${busy.id}/comments`).send({ body: 'This is the one to watch.' });

    const res = await agent.get('/api/projects/feed?sort=interaction');
    expect(res.body.items.map((p: { title: string }) => p.title)).toEqual(['Busy Project', 'Quiet Project']);
    expect(res.body.items[0]).toMatchObject({ likeCount: 1, commentCount: 1 });
    expect(quiet.id).not.toBe(busy.id);
  });

  it('are put right hourly when they drift, touching only the projects that are off', async () => {
    const { project, agents } = await setup();
    const other = await createProject((await createUser()).id);
    await agents[0].put(`/api/projects/${project.id}/like`);
    // Older code adds a like without updating the count, and a count goes wrong some other way.
    const pro = await createUser({ role: 'PROFESSIONAL' });
    await prisma.projectLike.create({ data: { projectId: project.id, userId: pro.id } });
    await prisma.project.update({ where: { id: other.id }, data: { commentCount: 7 } });
    const before = (await stored(project.id)).updatedAt;

    expect(await fixEngagementCounts()).toBe(2);
    expect(await stored(project.id)).toMatchObject({ likeCount: 2, commentCount: 0, updatedAt: before });
    expect((await stored(other.id)).commentCount).toBe(0);
    expect(await fixEngagementCounts()).toBe(0);
  });
});

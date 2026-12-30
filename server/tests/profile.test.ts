/** Account page extras: the user's own cover photo, profile picture and activity statistics. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app, coverStorage, createProject, createUser, PNG_BYTES, prisma, request, resetDb, signedInAgent } from './helpers.js';

type Agent = Awaited<ReturnType<typeof signedInAgent>>;

beforeEach(resetDb);

describe('GET /api/auth/me/profile', () => {
  it('needs a signed-in user', async () => {
    expect((await request(app).get('/api/auth/me/profile')).status).toBe(401);
  });

  it('counts the user’s own projects and interactions since the account was created', async () => {
    const owner = await createUser();
    const pro = await createUser({ role: 'PROFESSIONAL' });
    const live = await createProject(owner.id);
    await createProject(owner.id, { status: 'DRAFT', publishedAt: null });
    await createProject(owner.id, { status: 'SUBMITTED', publishedAt: null });
    await createProject(owner.id, { status: 'DELETED' });
    const theirs = await createProject(pro.id);
    await prisma.projectMember.create({ data: { projectId: theirs.id, userId: owner.id, invitedById: pro.id, status: 'ACCEPTED' } });
    await prisma.projectLike.create({ data: { projectId: live.id, userId: pro.id } });
    await prisma.comment.createMany({ data: [{ projectId: live.id, authorId: pro.id, body: 'Nice work.' }, { projectId: live.id, authorId: owner.id, body: 'Thanks!' }] });

    const res = await (await signedInAgent(owner.email)).get('/api/auth/me/profile');

    expect(res.status).toBe(200);
    expect(res.body.coverUrl).toBeNull();
    expect(new Date(res.body.memberSince).getTime()).toBe(owner.createdAt.getTime());
    expect(res.body.stats).toEqual({
      projects: { uploaded: 3, published: 1, inReview: 1, drafts: 1, hidden: 0, removed: 0, team: 1 },
      likesReceived: 1,
      commentsReceived: 1,
      likesGiven: 0,
      commentsWritten: 1,
      contactRequestsSent: 0,
      contactRequestsReceived: 0,
      messagesSent: 0,
      offersPosted: 0,
    });
  });

  it('a RESTRICTED account can still read its profile', async () => {
    const user = await createUser({ status: 'RESTRICTED' });
    expect((await (await signedInAgent(user.email)).get('/api/auth/me/profile')).status).toBe(200);
  });
});

/** Both pictures follow the same rules; each is read back where the client reads it. */
const IMAGES = [
  { kind: 'cover', key: 'coverUrl', audit: 'PROFILE_COVER', read: async (agent: Agent) => (await agent.get('/api/auth/me/profile')).body.coverUrl },
  { kind: 'photo', key: 'photoUrl', audit: 'PROFILE_PHOTO', read: async (agent: Agent) => (await agent.get('/api/auth/me')).body.user.photoUrl },
];

describe.each(IMAGES)('Profile picture: $kind', ({ kind, key, audit, read }) => {
  const url = `/api/auth/me/${kind}`;
  const upload = (agent: Agent, bytes = PNG_BYTES, type = 'image/png') =>
    agent.post(url).attach(kind, bytes, { filename: 'image.png', contentType: type });

  it('uploads, replaces and removes the user’s own picture', async () => {
    const user = await createUser();
    const agent = await signedInAgent(user.email);
    expect(await read(agent)).toBeNull();

    const first = await upload(agent);
    expect(first.status).toBe(200);
    expect(Object.keys(first.body)).toEqual([key]);
    expect(first.body[key]).toMatch(new RegExp(`^memory://users/${user.id}/${kind}-.+\\.png$`));
    expect(await read(agent)).toBe(first.body[key]);

    const second = await upload(agent);
    expect(second.body[key]).not.toBe(first.body[key]);
    expect([...coverStorage.objects.keys()]).toEqual([second.body[key].replace('memory://', '')]);

    expect((await agent.delete(url)).status).toBe(204);
    expect(coverStorage.objects.size).toBe(0);
    expect(await read(agent)).toBeNull();
    expect(await prisma.auditLog.count({ where: { targetId: user.id, action: { startsWith: audit } } })).toBe(3);
  });

  it('refuses a file that is not really an image', async () => {
    const agent = await signedInAgent((await createUser()).email);
    const res = await upload(agent, Buffer.from('not an image at all'));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_FILE');
    expect(coverStorage.objects.size).toBe(0);
  });

  it('refuses a declared type that is not an image', async () => {
    const agent = await signedInAgent((await createUser()).email);
    const res = await upload(agent, PNG_BYTES, 'application/pdf');
    expect(res.status).toBe(400);
    expect(coverStorage.objects.size).toBe(0);
  });

  it('refuses a file over 2 MB', async () => {
    const agent = await signedInAgent((await createUser()).email);
    const res = await upload(agent, Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024)]));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
    expect(coverStorage.objects.size).toBe(0);
  });

  it('refuses a request without a file', async () => {
    const agent = await signedInAgent((await createUser()).email);
    expect((await agent.post(url)).status).toBe(400);
  });

  it('a RESTRICTED account cannot change it', async () => {
    const agent = await signedInAgent((await createUser({ status: 'RESTRICTED' })).email);
    const res = await upload(agent);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_RESTRICTED');
    expect((await agent.delete(url)).status).toBe(403);
    expect(coverStorage.objects.size).toBe(0);
  });

  it('a Guest cannot upload or remove one', async () => {
    const res = await request(app).post(url).attach(kind, PNG_BYTES, { filename: 'c.png', contentType: 'image/png' });
    expect(res.status).toBe(401);
    expect((await request(app).delete(url)).status).toBe(401);
    expect(coverStorage.objects.size).toBe(0);
  });

  it('one user’s picture never touches another’s', async () => {
    const alice = await signedInAgent((await createUser()).email);
    const bob = await signedInAgent((await createUser()).email);
    const hers = (await upload(alice)).body[key];
    await bob.delete(url);
    expect(await read(alice)).toBe(hers);
    expect(await read(bob)).toBeNull();
  });
});

it('the cover photo and the profile picture are kept apart', async () => {
  const agent = await signedInAgent((await createUser()).email);
  const [cover, photo] = IMAGES;
  const { coverUrl } = (await agent.post('/api/auth/me/cover').attach('cover', PNG_BYTES, { filename: 'c.png', contentType: 'image/png' })).body;
  const { photoUrl } = (await agent.post('/api/auth/me/photo').attach('photo', PNG_BYTES, { filename: 'p.png', contentType: 'image/png' })).body;
  expect(coverStorage.objects.size).toBe(2);
  await agent.delete('/api/auth/me/cover');
  expect(await cover.read(agent)).toBeNull();
  expect(await photo.read(agent)).toBe(photoUrl);
  expect(coverUrl).not.toBe(photoUrl);
  expect([...coverStorage.objects.keys()]).toEqual([photoUrl.replace('memory://', '')]);
});

describe('A database that does not have the profile picture column yet', () => {
  beforeEach(async () => void (await prisma.$executeRawUnsafe('ALTER TABLE "UserProfile" DROP COLUMN "photoUrl"')));
  afterEach(async () => void (await prisma.$executeRawUnsafe('ALTER TABLE "UserProfile" ADD COLUMN "photoUrl" TEXT')));

  it('still signs in and changes covers, and says pictures are not available', async () => {
    const agent = await signedInAgent((await createUser()).email);
    const [cover, photo] = IMAGES;
    expect(await photo.read(agent)).toBeNull();

    const set = await agent.post('/api/auth/me/cover').attach('cover', PNG_BYTES, { filename: 'c.png', contentType: 'image/png' });
    expect(set.status).toBe(200);
    expect(await cover.read(agent)).toBe(set.body.coverUrl);
    expect((await agent.delete('/api/auth/me/cover')).status).toBe(204);

    const refused = await agent.post('/api/auth/me/photo').attach('photo', PNG_BYTES, { filename: 'p.png', contentType: 'image/png' });
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('PROFILE_UNAVAILABLE');
    expect((await agent.delete('/api/auth/me/photo')).status).toBe(204);
    expect(coverStorage.objects.size).toBe(0);
  });
});

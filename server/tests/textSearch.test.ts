/**
 * FR06: search looks inside descriptions, but only the text each viewer may see, so a match never
 * reveals what a hidden part of a project says.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { searchWords } from '../src/modules/discovery/textSearch.js';
import { app, createProject, createUser, request, resetDb, signedInAgent } from './helpers.js';

beforeEach(resetDb);

const FILLER = 'x'.repeat(600);

async function seed() {
  const owner = await createUser();
  await createProject(owner.id, {
    title: 'Water Monitor',
    tags: ['agriculture'],
    summary: 'Sensors for rural irrigation pumps.',
    problem: 'Farmers lose crops when a borewell runs dry overnight.',
    overview: `Uses LoRa radios to reach the village. ${FILLER} Later stages add a solarpanel tracker.`,
  });
  await createProject(owner.id, { title: 'Clinic Queue', tags: ['health'], summary: 'Shorter waits at village clinics.', problem: 'Patients wait for hours.', overview: 'An SMS queue for small clinics.' });
}

const titles = (res: { body: { items: Array<{ title: string }> } }) => res.body.items.map((i) => i.title).sort();
const agentFor = async (role: string) => signedInAgent((await createUser({ role })).email);

describe('Searching descriptions', () => {
  it('a Professional finds words in the summary, problem and whole overview', async () => {
    await seed();
    const pro = await agentFor('PROFESSIONAL');
    expect(titles(await pro.get('/api/projects/search?q=irrigation'))).toEqual(['Water Monitor']);
    expect(titles(await pro.get('/api/projects/search?q=borewell'))).toEqual(['Water Monitor']);
    expect(titles(await pro.get('/api/projects/search?q=solarpanel'))).toEqual(['Water Monitor']);
    expect(titles(await pro.get('/api/projects/search?q=village'))).toEqual(['Clinic Queue', 'Water Monitor']);
  });

  it('an Uploader finds the start of the overview, but not the problem or text beyond 500 characters', async () => {
    await seed();
    const uploader = await agentFor('UPLOADER');
    expect(titles(await uploader.get('/api/projects/search?q=lora'))).toEqual(['Water Monitor']);
    expect(titles(await uploader.get('/api/projects/search?q=borewell'))).toEqual([]);
    expect(titles(await uploader.get('/api/projects/search?q=solarpanel'))).toEqual([]);
  });

  it('a Guest finds the title, tags and start of the summary, but nothing in the overview', async () => {
    await seed();
    const guest = request.agent(app);
    expect(titles(await guest.get('/api/projects/search?q=irrigation'))).toEqual(['Water Monitor']);
    expect(titles(await guest.get('/api/projects/search?q=agriculture'))).toEqual(['Water Monitor']);
    expect(titles(await guest.get('/api/projects/search?q=lora'))).toEqual([]);
    expect(titles(await guest.get('/api/projects/search?q=borewell'))).toEqual([]);
  });

  it('needs every word, in any field and any order', async () => {
    await seed();
    const pro = await agentFor('PROFESSIONAL');
    expect(titles(await pro.get('/api/projects/search?q=village%20clinics'))).toEqual(['Clinic Queue']);
    expect(titles(await pro.get('/api/projects/search?q=farmers%20sms'))).toEqual([]);
  });

  it('treats % and _ as ordinary characters', async () => {
    await seed();
    const pro = await agentFor('PROFESSIONAL');
    expect(titles(await pro.get('/api/projects/search?q=%25'))).toEqual([]);
    expect(titles(await pro.get('/api/projects/search?q=_'))).toEqual([]);
  });

  it('still combines with the tag filter', async () => {
    await seed();
    const pro = await agentFor('PROFESSIONAL');
    expect(titles(await pro.get('/api/projects/search?q=village&tags=health'))).toEqual(['Clinic Queue']);
  });

  it('splits a search into at most eight distinct lower-case words', () => {
    expect(searchWords('  Bus  bus TRACKER ')).toEqual(['bus', 'tracker']);
    expect(searchWords('a b c d e f g h i j')).toHaveLength(8);
    expect(searchWords('   ')).toEqual([]);
  });
});

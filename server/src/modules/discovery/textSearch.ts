import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { FIELDS_BY_TIER, type ViewerTier } from './visibility.js';

/** At most this many words count; the search box is 100 characters anyway. */
const MAX_WORDS = 8;

/** The words of a search, each matched as typed text: % and _ lose their LIKE meaning. */
export function searchWords(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
}

const pattern = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** A field as far as this tier sees it: the whole text, the first `limit` characters, or nothing. */
function visible(column: Prisma.Sql, limit: number | null): Prisma.Sql | null {
  if (limit === 0) return null;
  // Cards cut longer text to limit - 1 characters and an ellipsis, so search no further than that.
  return limit === null ? column : Prisma.sql`LEFT(${column}, ${limit - 1}::int)`;
}

/**
 * FR06: ids of published projects where every word appears in the title, a tag, or the description
 * text this tier can see (NFR-S2). A Guest finds only words in the title, tags and the start of the
 * summary, an Uploader also the start of the overview, a Professional the whole summary, problem
 * and overview. Matching text the viewer cannot see would reveal what the hidden part says.
 */
export async function matchingProjectIds(q: string, tier: ViewerTier): Promise<string[]> {
  const words = searchWords(q);
  if (words.length === 0) return [];
  const rules = FIELDS_BY_TIER[tier];
  const fields = [
    Prisma.sql`p."title"`,
    visible(Prisma.sql`p."summary"`, rules.summaryLimit),
    rules.problem ? Prisma.sql`p."problem"` : null,
    visible(Prisma.sql`p."overview"`, rules.overviewLimit),
  ].filter((f): f is Prisma.Sql => f !== null);

  const eachWord = words.map((word) => {
    const like = pattern(word);
    const inText = fields.map((f) => Prisma.sql`${f} ILIKE ${like}`);
    const inTags = Prisma.sql`EXISTS (SELECT 1 FROM unnest(p."tags") t WHERE t ILIKE ${like})`;
    return Prisma.sql`(${Prisma.join([...inText, inTags], ' OR ')})`;
  });

  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT p."id" FROM "Project" p
    WHERE p."status" = 'PUBLISHED' AND ${Prisma.join(eachWord, ' AND ')}`;
  return rows.map((r) => r.id);
}

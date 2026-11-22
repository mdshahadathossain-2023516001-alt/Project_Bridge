import { prisma } from '../../lib/prisma.js';

/**
 * How many items wait in each Admin queue, for the badges at the top of the Admin page. The
 * filters match the queues themselves, so a badge never counts something its list does not show.
 */
export async function waitingCounts() {
  const [submissions, revisions, reports, offers, roleRequests] = await Promise.all([
    prisma.project.count({ where: { status: 'SUBMITTED' } }),
    prisma.projectRevision.count({ where: { status: 'PENDING', project: { status: { in: ['PUBLISHED', 'HIDDEN'] } } } }),
    prisma.report.count({ where: { status: 'OPEN' } }),
    prisma.paidOffer.count({ where: { reviewStatus: 'PENDING' } }),
    prisma.roleRequest.count({ where: { status: 'PENDING' } }),
  ]);
  return { submissions, revisions, reports, offers, roleRequests };
}

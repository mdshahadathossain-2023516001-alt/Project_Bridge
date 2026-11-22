import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { pageNumber, pageWindow, toPage } from '../../lib/paging.js';
import { prisma } from '../../lib/prisma.js';

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-07.')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'Use a real date.')
  .optional();

export const auditListQuery = z
  .object({
    action: z.string().trim().regex(/^[A-Z_]{1,60}$/).optional(),
    /** A name; matches who did it, or whose account it was done to. */
    person: z.string().trim().max(100).optional(),
    from: day,
    to: day,
    page: pageNumber,
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, 'The start date must be on or before the end date.');

const ONE_DAY = 24 * 60 * 60 * 1000;

/**
 * S5: the whole audit log for Admins, newest first, filtered by action, person and dates (whole
 * days, UTC). Names only: an Admin sees who acted, never an email address. Rows written by the
 * system have no actor.
 */
export async function listAudit({ action, person, from, to, page }: z.infer<typeof auditListQuery>) {
  const where: Prisma.AuditLogWhereInput = {};
  if (action) where.action = action;
  if (from || to) {
    where.createdAt = {
      ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}),
      ...(to ? { lt: new Date(Date.parse(`${to}T00:00:00Z`) + ONE_DAY) } : {}),
    };
  }

  const [actionRows, people] = await Promise.all([
    prisma.auditLog.groupBy({ by: ['action'], orderBy: { action: 'asc' } }),
    person ? prisma.user.findMany({ where: { name: { contains: person, mode: 'insensitive' } }, select: { id: true }, take: 100 }) : null,
  ]);
  const actions = actionRows.map((r) => r.action);
  if (people) {
    const ids = people.map((p) => p.id);
    if (ids.length === 0) return { actions, page, items: [], hasMore: false };
    where.OR = [{ actorId: { in: ids } }, { targetType: 'User', targetId: { in: ids } }];
  }

  const rows = await prisma.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageWindow(page) });
  const userIds = [...new Set(rows.flatMap((r) => [r.actorId, r.targetType === 'User' ? r.targetId : null]).filter((id): id is string => Boolean(id)))];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const who = (id: string | null) => (id ? { id, name: names.get(id) ?? 'Deleted account' } : null);

  return {
    actions,
    ...toPage(rows, page, (r) => ({
      id: r.id,
      action: r.action,
      actor: who(r.actorId),
      targetType: r.targetType,
      targetId: r.targetId,
      targetName: r.targetType === 'User' ? (who(r.targetId)?.name ?? null) : null,
      reason: r.reason,
      oldValue: r.oldValue,
      newValue: r.newValue,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

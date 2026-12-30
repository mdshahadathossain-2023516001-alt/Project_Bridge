import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../../domain.js';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { getCoverStorage } from '../../lib/storage.js';
import { imageExtension } from '../projects/media.js';

interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
}

/** The two pictures a user can have. Both live in the public cover bucket, as project covers do. */
const IMAGES = {
  cover: { column: 'coverUrl', label: 'cover photo', action: 'PROFILE_COVER' },
  photo: { column: 'photoUrl', label: 'profile picture', action: 'PROFILE_PHOTO' },
} as const;
export type ProfileImage = keyof typeof IMAGES;

/** P2021 and P2022: the table, or one column of it, is not in this database yet (its migration has not been applied). */
function isNotMigrated(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && (err.code === 'P2021' || err.code === 'P2022');
}

/** Storage path of an image uploaded here; null for none. */
function storedPath(userId: string, url: string | null | undefined): string | null {
  const start = url?.indexOf(`users/${userId}/`) ?? -1;
  return start >= 0 ? url!.slice(start) : null;
}

/** Reads only its own column, so a picture whose column is missing never breaks the other one. */
async function readUrl(userId: string, image: ProfileImage): Promise<string | null> {
  const { column } = IMAGES[image];
  const profile: { coverUrl?: string | null; photoUrl?: string | null } | null = await prisma.userProfile.findUnique({
    where: { userId },
    select: { [column]: true },
  });
  return profile?.[column] ?? null;
}

/** Public address of the user's picture. Without its column the rest of the account still works; there is simply no picture. */
export async function imageUrl(userId: string, image: ProfileImage): Promise<string | null> {
  try {
    return await readUrl(userId, image);
  } catch (err) {
    if (isNotMigrated(err)) return null;
    throw err;
  }
}

/**
 * The signed-in user's own profile: cover photo and activity since the account was created.
 * Only counts, so nothing about other people is exposed.
 */
export async function myProfile(user: AuthUser) {
  const owned = { ownerId: user.id, status: { not: 'DELETED' } };
  const [account, coverUrl, byStatus, teamProjects, likesReceived, commentsReceived, likesGiven, commentsWritten, requestsSent, requestsReceived, messagesSent, offersPosted] =
    await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { createdAt: true } }),
      imageUrl(user.id, 'cover'),
      prisma.project.groupBy({ by: ['status'], where: owned, _count: { _all: true } }),
      prisma.projectMember.count({ where: { userId: user.id, status: 'ACCEPTED', project: { status: { not: 'DELETED' } } } }),
      prisma.projectLike.count({ where: { project: owned, userId: { not: user.id } } }),
      prisma.comment.count({ where: { project: owned, authorId: { not: user.id } } }),
      prisma.projectLike.count({ where: { userId: user.id } }),
      prisma.comment.count({ where: { authorId: user.id } }),
      prisma.contactRequest.count({ where: { senderId: user.id } }),
      prisma.contactRequest.count({ where: { recipientId: user.id } }),
      prisma.message.count({ where: { senderId: user.id } }),
      prisma.paidOffer.count({ where: { authorId: user.id } }),
    ]);

  const countOf = (...statuses: string[]) =>
    byStatus.filter((g) => statuses.includes(g.status)).reduce((sum, g) => sum + g._count._all, 0);

  return {
    coverUrl,
    memberSince: account.createdAt.toISOString(),
    stats: {
      projects: {
        uploaded: countOf('DRAFT', 'SUBMITTED', 'CHANGES_REQUESTED', 'PUBLISHED', 'HIDDEN', 'REMOVED'),
        published: countOf('PUBLISHED'),
        inReview: countOf('SUBMITTED'),
        drafts: countOf('DRAFT', 'CHANGES_REQUESTED'),
        hidden: countOf('HIDDEN'),
        removed: countOf('REMOVED'),
        team: teamProjects,
      },
      likesReceived,
      commentsReceived,
      likesGiven,
      commentsWritten,
      contactRequestsSent: requestsSent,
      contactRequestsReceived: requestsReceived,
      messagesSent,
      offersPosted,
    },
  };
}

/** Sets or replaces one of the user's own pictures and returns its address. */
export async function setProfileImage(user: AuthUser, image: ProfileImage, file: UploadedFile | undefined): Promise<string> {
  const { column, label, action } = IMAGES[image];
  if (!file) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose an image.');
  const ext = imageExtension(file.mimetype, file.buffer);
  if (!ext) throw new HttpError(400, 'INVALID_FILE', `The ${label} must be a PNG, JPEG or WebP image.`);

  // Checked before uploading, so a database without the column leaves no orphan file behind.
  const previous = await readUrl(user.id, image).catch((err) => {
    if (isNotMigrated(err)) throw new HttpError(503, 'PROFILE_UNAVAILABLE', `Adding a ${label} is not available yet. Please try again later.`);
    throw err;
  });

  const storage = getCoverStorage();
  const path = `users/${user.id}/${image}-${randomUUID()}.${ext}`;
  await storage.upload(path, file.buffer, file.mimetype);
  const url = storage.publicUrl(path);
  try {
    await prisma.userProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id, [column]: url },
      update: { [column]: url },
      select: { userId: true },
    });
  } catch (err) {
    await storage.remove([path]).catch(() => undefined);
    throw err;
  }
  const old = storedPath(user.id, previous);
  if (old) await storage.remove([old]).catch((err) => console.error(`[storage] Could not remove old ${label}: ${(err as Error).message}`));
  await audit({ action: `${action}_SET`, actorId: user.id, targetType: 'User', targetId: user.id });
  return url;
}

export async function removeProfileImage(user: AuthUser, image: ProfileImage): Promise<void> {
  const { column, label, action } = IMAGES[image];
  // Null too when the column is missing: nothing can have been stored.
  const previous = await imageUrl(user.id, image);
  if (!previous) return;
  await prisma.userProfile.update({ where: { userId: user.id }, data: { [column]: null }, select: { userId: true } });
  const old = storedPath(user.id, previous);
  if (old) await getCoverStorage().remove([old]).catch((err) => console.error(`[storage] Could not remove ${label}: ${(err as Error).message}`));
  await audit({ action: `${action}_REMOVED`, actorId: user.id, targetType: 'User', targetId: user.id });
}

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "commentCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "likeCount" INTEGER NOT NULL DEFAULT 0;


-- Start from the real numbers; from now on the app keeps them in step.
UPDATE "Project" p SET
  "likeCount" = (SELECT COUNT(*) FROM "ProjectLike" l WHERE l."projectId" = p."id"),
  "commentCount" = (SELECT COUNT(*) FROM "Comment" c WHERE c."projectId" = p."id");

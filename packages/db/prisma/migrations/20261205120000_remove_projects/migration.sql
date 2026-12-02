ALTER TABLE "environments" ADD COLUMN "organization_id" TEXT;

UPDATE "environments" e
SET "organization_id" = p."organization_id"
FROM "projects" p
WHERE p."id" = e."project_id";

CREATE TEMPORARY TABLE "_kept_environments" AS
SELECT DISTINCT ON (e."organization_id", e."kind") e."organization_id", e."kind", e."id"
FROM "environments" e
JOIN "projects" p ON p."id" = e."project_id"
ORDER BY e."organization_id", e."kind", p."is_default" DESC, (p."deleted_at" IS NULL) DESC, p."created_at", e."id";

UPDATE "agents" t SET "environment_id" = k."id"
FROM "environments" e
JOIN "_kept_environments" k ON k."organization_id" = e."organization_id" AND k."kind" = e."kind"
WHERE t."environment_id" = e."id" AND e."id" <> k."id";

UPDATE "api_listings" t SET "environment_id" = k."id"
FROM "environments" e
JOIN "_kept_environments" k ON k."organization_id" = e."organization_id" AND k."kind" = e."kind"
WHERE t."environment_id" = e."id" AND e."id" <> k."id";

UPDATE "api_keys" t SET "environment_id" = k."id"
FROM "environments" e
JOIN "_kept_environments" k ON k."organization_id" = e."organization_id" AND k."kind" = e."kind"
WHERE t."environment_id" = e."id" AND e."id" <> k."id";

UPDATE "webhooks" t SET "environment_id" = k."id"
FROM "environments" e
JOIN "_kept_environments" k ON k."organization_id" = e."organization_id" AND k."kind" = e."kind"
WHERE t."environment_id" = e."id" AND e."id" <> k."id";

DELETE FROM "environments"
WHERE "id" NOT IN (SELECT "id" FROM "_kept_environments");

DROP TABLE "_kept_environments";

UPDATE "custom_roles"
SET "permissions" = array_remove("permissions", 'projects.create')
WHERE 'projects.create' = ANY("permissions");

-- DropForeignKey
ALTER TABLE "agents" DROP CONSTRAINT "agents_project_id_fkey";

-- DropForeignKey
ALTER TABLE "projects" DROP CONSTRAINT "projects_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "projects" DROP CONSTRAINT "projects_created_by_id_fkey";

-- DropForeignKey
ALTER TABLE "environments" DROP CONSTRAINT "environments_project_id_fkey";

-- DropForeignKey
ALTER TABLE "project_memberships" DROP CONSTRAINT "project_memberships_project_id_fkey";

-- DropForeignKey
ALTER TABLE "project_memberships" DROP CONSTRAINT "project_memberships_user_id_fkey";

-- DropForeignKey
ALTER TABLE "service_accounts" DROP CONSTRAINT "service_accounts_project_id_fkey";

-- DropForeignKey
ALTER TABLE "spending_policies" DROP CONSTRAINT "spending_policies_project_id_fkey";

-- DropForeignKey
ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_project_id_fkey";

-- DropForeignKey
ALTER TABLE "api_listings" DROP CONSTRAINT "api_listings_project_id_fkey";

-- DropForeignKey
ALTER TABLE "payments" DROP CONSTRAINT "payments_project_id_fkey";

-- DropForeignKey
ALTER TABLE "customers" DROP CONSTRAINT "customers_project_id_fkey";

-- DropForeignKey
ALTER TABLE "webhooks" DROP CONSTRAINT "webhooks_project_id_fkey";

-- DropIndex
DROP INDEX "agents_project_id_environment_id_idx";

-- DropIndex
DROP INDEX "environments_project_id_kind_key";

-- DropIndex
DROP INDEX "service_accounts_project_id_created_at_idx";

-- DropIndex
DROP INDEX "spending_policies_project_id_idx";

-- DropIndex
DROP INDEX "audit_logs_organization_id_project_id_created_at_idx";

-- DropIndex
DROP INDEX "api_keys_project_id_environment_id_idx";

-- DropIndex
DROP INDEX "api_listings_project_id_environment_id_idx";

-- DropIndex
DROP INDEX "payments_project_id_created_at_idx";

-- DropIndex
DROP INDEX "customers_project_id_created_at_idx";

-- DropIndex
DROP INDEX "webhooks_project_id_environment_id_idx";

-- AlterTable
ALTER TABLE "agents" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "environments" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "service_accounts" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "spending_policies" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "financial_alerts" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "custom_roles" DROP COLUMN "project_role";

-- AlterTable
ALTER TABLE "audit_logs" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "api_keys" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "api_listings" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "payments" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "customers" DROP COLUMN "project_id";

-- AlterTable
ALTER TABLE "webhooks" DROP COLUMN "project_id";

-- DropTable
DROP TABLE "projects";

-- DropTable
DROP TABLE "project_memberships";

-- DropEnum
DROP TYPE "ProjectRole";

INSERT INTO "environments" ("id", "organization_id", "kind")
SELECT gen_random_uuid()::text, o."id", k."kind"
FROM "organizations" o
CROSS JOIN (VALUES ('SANDBOX'::"EnvironmentKind"), ('PRODUCTION'::"EnvironmentKind")) AS k("kind")
WHERE NOT EXISTS (
  SELECT 1 FROM "environments" e
  WHERE e."organization_id" = o."id" AND e."kind" = k."kind"
);

ALTER TABLE "environments" ALTER COLUMN "organization_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "agents_organization_id_environment_id_idx" ON "agents"("organization_id", "environment_id");

-- CreateIndex
CREATE UNIQUE INDEX "environments_organization_id_kind_key" ON "environments"("organization_id", "kind");

-- CreateIndex
CREATE INDEX "service_accounts_organization_id_created_at_idx" ON "service_accounts"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "api_keys_organization_id_environment_id_idx" ON "api_keys"("organization_id", "environment_id");

-- CreateIndex
CREATE INDEX "api_listings_organization_id_environment_id_idx" ON "api_listings"("organization_id", "environment_id");

-- CreateIndex
CREATE INDEX "webhooks_organization_id_environment_id_idx" ON "webhooks"("organization_id", "environment_id");

-- AddForeignKey
ALTER TABLE "environments" ADD CONSTRAINT "environments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;


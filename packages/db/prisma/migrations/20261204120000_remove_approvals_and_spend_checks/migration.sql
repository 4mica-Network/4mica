DELETE FROM "financial_alerts" WHERE "kind" <> 'BUDGET_THRESHOLD';

DELETE FROM "financial_alerts"
 WHERE "policy_id" IN (
   SELECT "id" FROM "spending_policies" WHERE "scope" IN ('PROJECT', 'API_KEY')
 );

DELETE FROM "spending_policies" WHERE "scope" IN ('PROJECT', 'API_KEY');

DELETE FROM "spend_usage_counters" WHERE "scope" NOT IN ('ORGANIZATION', 'PAYER');

UPDATE "api_keys"
   SET "scopes" = array_remove(array_remove("scopes", 'SPEND_AUTHORIZE'), 'APPROVALS_WRITE')
 WHERE "scopes" && ARRAY['SPEND_AUTHORIZE', 'APPROVALS_WRITE']::"ApiKeyScope"[];

UPDATE "custom_roles"
   SET "permissions" = array_remove("permissions", 'approvals.decide')
 WHERE 'approvals.decide' = ANY ("permissions");

-- AlterEnum
BEGIN;
CREATE TYPE "SpendingPolicyScope_new" AS ENUM ('ORGANIZATION', 'AGENT');
ALTER TABLE "spending_policies" ALTER COLUMN "scope" TYPE "SpendingPolicyScope_new" USING ("scope"::text::"SpendingPolicyScope_new");
ALTER TYPE "SpendingPolicyScope" RENAME TO "SpendingPolicyScope_old";
ALTER TYPE "SpendingPolicyScope_new" RENAME TO "SpendingPolicyScope";
DROP TYPE "SpendingPolicyScope_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "FinancialAlertKind_new" AS ENUM ('BUDGET_THRESHOLD');
ALTER TABLE "financial_alerts" ALTER COLUMN "kind" TYPE "FinancialAlertKind_new" USING ("kind"::text::"FinancialAlertKind_new");
ALTER TYPE "FinancialAlertKind" RENAME TO "FinancialAlertKind_old";
ALTER TYPE "FinancialAlertKind_new" RENAME TO "FinancialAlertKind";
DROP TYPE "FinancialAlertKind_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "ApiKeyScope_new" AS ENUM ('PAYMENTS_WRITE', 'CUSTOMERS_READ', 'RESOURCE_READ');
ALTER TABLE "api_keys" ALTER COLUMN "scopes" DROP DEFAULT;
ALTER TABLE "api_keys" ALTER COLUMN "scopes" TYPE "ApiKeyScope_new"[] USING ("scopes"::text::"ApiKeyScope_new"[]);
ALTER TYPE "ApiKeyScope" RENAME TO "ApiKeyScope_old";
ALTER TYPE "ApiKeyScope_new" RENAME TO "ApiKeyScope";
DROP TYPE "ApiKeyScope_old";
ALTER TABLE "api_keys" ALTER COLUMN "scopes" SET DEFAULT ARRAY[]::"ApiKeyScope"[];
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "SpendUsageScope_new" AS ENUM ('ORGANIZATION', 'PAYER');
ALTER TABLE "spend_usage_counters" ALTER COLUMN "scope" TYPE "SpendUsageScope_new" USING ("scope"::text::"SpendUsageScope_new");
ALTER TYPE "SpendUsageScope" RENAME TO "SpendUsageScope_old";
ALTER TYPE "SpendUsageScope_new" RENAME TO "SpendUsageScope";
DROP TYPE "SpendUsageScope_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "spending_policies" DROP CONSTRAINT "spending_policies_api_key_id_fkey";

-- DropForeignKey
ALTER TABLE "spend_authorizations" DROP CONSTRAINT "spend_authorizations_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "spend_authorizations" DROP CONSTRAINT "spend_authorizations_project_id_fkey";

-- DropForeignKey
ALTER TABLE "spend_authorizations" DROP CONSTRAINT "spend_authorizations_api_key_id_fkey";

-- DropForeignKey
ALTER TABLE "spend_authorizations" DROP CONSTRAINT "spend_authorizations_service_account_id_fkey";

-- DropForeignKey
ALTER TABLE "spend_authorizations" DROP CONSTRAINT "spend_authorizations_agent_id_fkey";

-- DropForeignKey
ALTER TABLE "spend_authorizations" DROP CONSTRAINT "spend_authorizations_policy_id_fkey";

-- DropForeignKey
ALTER TABLE "spend_authorizations" DROP CONSTRAINT "spend_authorizations_approval_request_id_fkey";

-- DropForeignKey
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_project_id_fkey";

-- DropForeignKey
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_requested_by_id_fkey";

-- DropForeignKey
ALTER TABLE "approval_decisions" DROP CONSTRAINT "approval_decisions_approval_request_id_fkey";

-- DropForeignKey
ALTER TABLE "approval_decisions" DROP CONSTRAINT "approval_decisions_user_id_fkey";

-- DropIndex
DROP INDEX "spending_policies_api_key_id_idx";

-- AlterTable
ALTER TABLE "spending_policies" DROP COLUMN "allowed_recipients",
DROP COLUMN "api_key_id",
DROP COLUMN "approval_threshold",
DROP COLUMN "approvals_required",
DROP COLUMN "frozen_at",
DROP COLUMN "mode",
DROP COLUMN "per_payment_limit";

-- AlterTable
ALTER TABLE "spend_usage_counters" DROP COLUMN "reserved";

-- AlterTable
ALTER TABLE "governance_settings" DROP COLUMN "approval_ttl_hours",
DROP COLUMN "approvals_required",
DROP COLUMN "governed_actions";

-- AlterTable
ALTER TABLE "customers" DROP COLUMN "approval_threshold";

-- DropTable
DROP TABLE "spend_authorizations";

-- DropTable
DROP TABLE "approval_requests";

-- DropTable
DROP TABLE "approval_decisions";

-- DropEnum
DROP TYPE "SpendingPolicyMode";

-- DropEnum
DROP TYPE "SpendAuthorizationStatus";

-- DropEnum
DROP TYPE "ApprovalKind";

-- DropEnum
DROP TYPE "ApprovalStatus";

-- DropEnum
DROP TYPE "ApprovalVote";


-- DropFunction
DROP FUNCTION IF EXISTS "spend_authorizations_settlement_immutable"();

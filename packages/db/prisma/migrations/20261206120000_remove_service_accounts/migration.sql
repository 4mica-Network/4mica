UPDATE "api_keys"
SET "revoked_at" = CURRENT_TIMESTAMP
WHERE "revoked_at" IS NULL
  AND "service_account_id" IN (
    SELECT "id" FROM "service_accounts"
    WHERE "suspended_at" IS NOT NULL OR "deleted_at" IS NOT NULL
  );

ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_service_account_id_fkey";

DROP INDEX "api_keys_service_account_id_idx";

ALTER TABLE "api_keys" DROP COLUMN "service_account_id";

DROP TABLE "service_accounts";

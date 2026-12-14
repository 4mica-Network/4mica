ALTER TABLE "spend_authorizations" ADD COLUMN "committed_at" TIMESTAMP(3);

UPDATE "spend_authorizations" SET "committed_at" = "created_at";

ALTER TABLE "spend_authorizations"
  ALTER COLUMN "committed_at" SET NOT NULL,
  ALTER COLUMN "committed_at" SET DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "spend_authorizations_committed_usage_idx" ON "spend_authorizations"("organization_id", "network", "asset_address", "committed_at");

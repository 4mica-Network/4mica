-- CreateEnum
CREATE TYPE "Environment" AS ENUM ('SANDBOX', 'PRODUCTION');

-- DropIndex
DROP INDEX "agents_owner_id_visibility_idx";

-- DropIndex
DROP INDEX "agents_wallet_address_network_key";

-- DropIndex
DROP INDEX "agents_owner_id_slug_key";

-- DropIndex
DROP INDEX "api_keys_owner_id_idx";

-- DropIndex
DROP INDEX "api_listings_owner_id_visibility_idx";

-- DropIndex
DROP INDEX "api_listings_owner_id_slug_key";

-- DropIndex
DROP INDEX "payments_owner_id_created_at_idx";

-- DropIndex
DROP INDEX "customers_owner_id_created_at_idx";

-- DropIndex
DROP INDEX "customers_owner_id_status_idx";

-- DropIndex
DROP INDEX "customer_coupons_owner_id_code_key";

-- DropIndex
DROP INDEX "customer_payment_identities_owner_id_network_address_key";

-- DropIndex
DROP INDEX "customer_payment_identities_owner_id_type_value_key";

-- DropIndex
DROP INDEX "webhooks_owner_id_idx";

-- DropIndex
DROP INDEX "wallets_owner_id_created_at_idx";

-- DropIndex
DROP INDEX "wallets_owner_id_address_network_key";

-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "api_keys" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "api_listings" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "customer_coupons" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "customer_payment_identities" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "webhooks" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE "wallets" ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION';

-- CreateIndex
CREATE INDEX "agents_owner_id_environment_visibility_idx" ON "agents"("owner_id", "environment", "visibility");

-- CreateIndex
CREATE INDEX "agents_environment_visibility_idx" ON "agents"("environment", "visibility");

-- CreateIndex
CREATE UNIQUE INDEX "agents_environment_wallet_address_network_key" ON "agents"("environment", "wallet_address", "network");

-- CreateIndex
CREATE UNIQUE INDEX "agents_owner_id_environment_slug_key" ON "agents"("owner_id", "environment", "slug");

-- CreateIndex
CREATE INDEX "api_keys_owner_id_environment_idx" ON "api_keys"("owner_id", "environment");

-- CreateIndex
CREATE INDEX "api_listings_owner_id_environment_visibility_idx" ON "api_listings"("owner_id", "environment", "visibility");

-- CreateIndex
CREATE INDEX "api_listings_environment_visibility_idx" ON "api_listings"("environment", "visibility");

-- CreateIndex
CREATE UNIQUE INDEX "api_listings_owner_id_environment_slug_key" ON "api_listings"("owner_id", "environment", "slug");

-- CreateIndex
CREATE INDEX "payments_owner_id_environment_created_at_idx" ON "payments"("owner_id", "environment", "created_at" DESC);

-- CreateIndex
CREATE INDEX "customers_owner_id_environment_created_at_idx" ON "customers"("owner_id", "environment", "created_at" DESC);

-- CreateIndex
CREATE INDEX "customers_owner_id_environment_status_idx" ON "customers"("owner_id", "environment", "status");

-- CreateIndex
CREATE UNIQUE INDEX "customer_coupons_owner_id_environment_code_key" ON "customer_coupons"("owner_id", "environment", "code");

-- CreateIndex
CREATE UNIQUE INDEX "customer_payment_identities_owner_id_environment_network_ad_key" ON "customer_payment_identities"("owner_id", "environment", "network", "address");

-- CreateIndex
CREATE UNIQUE INDEX "customer_payment_identities_owner_id_environment_type_value_key" ON "customer_payment_identities"("owner_id", "environment", "type", "value");

-- CreateIndex
CREATE INDEX "webhooks_owner_id_environment_idx" ON "webhooks"("owner_id", "environment");

-- CreateIndex
CREATE INDEX "wallets_owner_id_environment_created_at_idx" ON "wallets"("owner_id", "environment", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "wallets_owner_id_environment_address_network_key" ON "wallets"("owner_id", "environment", "address", "network");


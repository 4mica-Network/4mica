-- AlterTable
ALTER TABLE "agents" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "api_keys" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "api_listings" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "payments" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "customers" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "customer_coupons" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "customer_payment_identities" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "webhooks" ALTER COLUMN "environment" DROP DEFAULT;

-- AlterTable
ALTER TABLE "wallets" ALTER COLUMN "environment" DROP DEFAULT;


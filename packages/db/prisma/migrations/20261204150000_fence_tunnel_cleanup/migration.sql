-- AlterTable
ALTER TABLE "tunnels" ADD COLUMN     "cleanup_abandoned_at" TIMESTAMP(3),
ADD COLUMN     "cleanup_claim" VARCHAR(64),
ADD COLUMN     "provisioned_at" TIMESTAMP(3);

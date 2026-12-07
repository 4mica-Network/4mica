-- CreateEnum
CREATE TYPE "TunnelStatus" AS ENUM ('PENDING', 'ACTIVE', 'CLOSING', 'CLOSED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "TunnelField" AS ENUM ('ENDPOINT', 'X402_ENDPOINT');

-- CreateTable
CREATE TABLE "tunnels" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "cli_session_id" TEXT,
    "environment" "Environment" NOT NULL,
    "agent_id" TEXT,
    "listing_id" TEXT,
    "field" "TunnelField" NOT NULL,
    "status" "TunnelStatus" NOT NULL DEFAULT 'PENDING',
    "domain" VARCHAR(253) NOT NULL,
    "tunnel_url" VARCHAR(2048) NOT NULL,
    "previous_value" VARCHAR(2048),
    "probe_token_hash" TEXT NOT NULL,
    "provider_credential_id" VARCHAR(128),
    "provider_domain_id" VARCHAR(128),
    "lease_expires_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "activated_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "close_reason" VARCHAR(64),
    "cleanup_attempts" INTEGER NOT NULL DEFAULT 0,
    "next_cleanup_at" TIMESTAMP(3),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tunnels_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tunnels_domain_key" ON "tunnels"("domain");

-- CreateIndex
CREATE INDEX "tunnels_owner_id_status_idx" ON "tunnels"("owner_id", "status");

-- CreateIndex
CREATE INDEX "tunnels_status_lease_expires_at_idx" ON "tunnels"("status", "lease_expires_at");

-- CreateIndex
CREATE INDEX "tunnels_status_next_cleanup_at_idx" ON "tunnels"("status", "next_cleanup_at");

-- CreateIndex
CREATE INDEX "tunnels_cli_session_id_idx" ON "tunnels"("cli_session_id");

-- CreateIndex
CREATE INDEX "tunnels_agent_id_idx" ON "tunnels"("agent_id");

-- CreateIndex
CREATE INDEX "tunnels_listing_id_idx" ON "tunnels"("listing_id");

-- AddForeignKey
ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_cli_session_id_fkey" FOREIGN KEY ("cli_session_id") REFERENCES "cli_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "api_listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;


ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_sandbox_only" CHECK ("environment" = 'SANDBOX');
ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_one_target" CHECK (num_nonnulls("agent_id", "listing_id") <= 1);

CREATE UNIQUE INDEX "tunnels_live_agent_field_key" ON "tunnels"("agent_id", "field") WHERE "status" IN ('PENDING', 'ACTIVE', 'CLOSING');
CREATE UNIQUE INDEX "tunnels_live_listing_field_key" ON "tunnels"("listing_id", "field") WHERE "status" IN ('PENDING', 'ACTIVE', 'CLOSING');

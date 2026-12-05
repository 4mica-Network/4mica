DROP INDEX "tunnels_live_agent_field_key";
DROP INDEX "tunnels_live_listing_field_key";

CREATE UNIQUE INDEX "tunnels_live_agent_field_key" ON "tunnels"("agent_id", "field") WHERE "status" IN ('PENDING', 'ACTIVE');
CREATE UNIQUE INDEX "tunnels_live_listing_field_key" ON "tunnels"("listing_id", "field") WHERE "status" IN ('PENDING', 'ACTIVE');

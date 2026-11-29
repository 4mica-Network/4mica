CREATE TYPE "SpendUsageScope" AS ENUM ('ORGANIZATION', 'PROJECT', 'AGENT', 'API_KEY', 'PAYER');

CREATE TYPE "SpendUsagePeriod" AS ENUM ('DAY', 'MONTH');

CREATE TABLE "spend_usage_counters" (
    "organization_id" TEXT NOT NULL,
    "scope" "SpendUsageScope" NOT NULL,
    "scope_id" VARCHAR(64) NOT NULL,
    "network" "PaymentNetwork" NOT NULL,
    "asset_key" VARCHAR(42) NOT NULL,
    "period" "SpendUsagePeriod" NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(38,18) NOT NULL DEFAULT 0,
    "reserved" DECIMAL(38,18) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spend_usage_counters_pkey" PRIMARY KEY ("organization_id","scope","scope_id","network","asset_key","period","period_start")
);

CREATE TABLE "spend_usage_payments" (
    "organization_id" TEXT NOT NULL,
    "network" "PaymentNetwork" NOT NULL,
    "asset_key" VARCHAR(42) NOT NULL,
    "payer_address" VARCHAR(42) NOT NULL,
    "req_id" VARCHAR(66) NOT NULL,
    "payment_id" TEXT NOT NULL,
    "amount" DECIMAL(38,18) NOT NULL,
    "counted_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spend_usage_payments_pkey" PRIMARY KEY ("organization_id","network","asset_key","payer_address","req_id")
);

CREATE INDEX "spend_usage_payments_payment_id_idx" ON "spend_usage_payments"("payment_id");

CREATE INDEX "spend_usage_payments_organization_id_network_asset_key_coun_idx" ON "spend_usage_payments"("organization_id", "network", "asset_key", "counted_at");

CREATE INDEX "payments_payer_address_req_id_idx" ON "payments"("payer_address", "req_id");

CREATE INDEX "spend_authorizations_live_expiry_idx" ON "spend_authorizations"("organization_id", "network", "asset_address", "status", "expires_at");

ALTER TABLE "spend_usage_counters" ADD CONSTRAINT "spend_usage_counters_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "spend_usage_payments" ADD CONSTRAINT "spend_usage_payments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "spend_usage_payments"
       ("organization_id", "network", "asset_key", "payer_address", "req_id",
        "payment_id", "amount", "counted_at")
SELECT DISTINCT ON (w.organization_id, p.network, COALESCE(p.asset_address, 'native'), p.payer_address, p.req_id)
       w.organization_id, p.network, COALESCE(p.asset_address, 'native'),
       p.payer_address, p.req_id, p.id, p.amount, p.created_at
  FROM payments p
  JOIN (SELECT DISTINCT organization_id, address, network FROM wallets) w
    ON w.address = p.payer_address AND w.network = p.network
 WHERE p.status <> 'FAILED'
   AND NOT EXISTS (
         SELECT 1 FROM spend_authorizations a
          WHERE a.organization_id = w.organization_id
            AND a.status IN ('RESERVED', 'PENDING_APPROVAL', 'CONSUMED')
            AND a.req_id = p.req_id
            AND a.network = p.network
            AND a.asset_address IS NOT DISTINCT FROM p.asset_address
            AND a.payer_address = p.payer_address
            AND (a.payment_id IS NOT NULL
                 OR (a.recipient_address = p.recipient_address
                     AND p.amount <= COALESCE(a.authorized_amount, a.amount))))
 ORDER BY w.organization_id, p.network, COALESCE(p.asset_address, 'native'),
          p.payer_address, p.req_id, p.created_at, p.id;

INSERT INTO "spend_usage_counters"
       ("organization_id", "scope", "scope_id", "network", "asset_key",
        "period", "period_start", "amount", "reserved", "updated_at")
SELECT u.organization_id, u.scope::"SpendUsageScope", u.scope_id, u.network, u.asset_key,
       per.period::"SpendUsagePeriod", per.start, SUM(u.amount), SUM(u.reserved), now()
  FROM (
        SELECT a.organization_id, s.scope, s.scope_id, a.network,
               COALESCE(a.asset_address, 'native') AS asset_key, a.amount,
               CASE WHEN a.status = 'CONSUMED' THEN 0 ELSE a.amount END AS reserved,
               a.committed_at AS at
          FROM spend_authorizations a
         CROSS JOIN LATERAL (VALUES ('ORGANIZATION', a.organization_id),
                                    ('PROJECT', a.project_id),
                                    ('AGENT', a.agent_id),
                                    ('API_KEY', COALESCE(a.issued_by_key_id, a.api_key_id))) AS s(scope, scope_id)
         WHERE a.status IN ('RESERVED', 'PENDING_APPROVAL', 'CONSUMED')
           AND s.scope_id IS NOT NULL
        UNION ALL
        SELECT e.organization_id, s.scope, s.scope_id, e.network, e.asset_key,
               e.amount, 0, e.counted_at
          FROM spend_usage_payments e
         CROSS JOIN LATERAL (VALUES ('ORGANIZATION', e.organization_id),
                                    ('PAYER', e.payer_address)) AS s(scope, scope_id)
       ) u
 CROSS JOIN LATERAL (VALUES ('DAY', date_trunc('day', u.at)),
                            ('MONTH', date_trunc('month', u.at))) AS per(period, start)
 GROUP BY 1, 2, 3, 4, 5, 6, 7;

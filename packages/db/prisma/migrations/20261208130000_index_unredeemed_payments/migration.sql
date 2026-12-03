-- The reconciliation sweep retries benefit redemption for settled payments
-- whose coupon or credit was never redeemed; keep that lookup off a full scan.
CREATE INDEX "payments_unredeemed_idx" ON "payments" ("updated_at")
 WHERE "status" = 'SETTLED'
   AND "redeemed_at" IS NULL
   AND ("coupon_code" IS NOT NULL OR "credit_applied" IS NOT NULL);

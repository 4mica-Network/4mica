-- POST /v1/payments now stores reqId as minimal lowercase hex ("0x1"), the
-- number the guarantee binds. Rewrite earlier spellings ("0x01", zero-padded)
-- so a repeat report still finds its row. Where one organization already
-- holds several spellings of one reqId, only the oldest is rewritten; the
-- rest stay as they are for review rather than violating the unique key.
CREATE FUNCTION pg_temp.canonical_req_id(value TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$
  SELECT '0x' || COALESCE(NULLIF(ltrim(lower(substr(value, 3)), '0'), ''), '0')
$$;

WITH ranked AS (
  SELECT p."id",
         pg_temp.canonical_req_id(p."req_id") AS canonical,
         row_number() OVER (
           PARTITION BY p."organization_id", pg_temp.canonical_req_id(p."req_id")
           ORDER BY (p."req_id" = pg_temp.canonical_req_id(p."req_id")) DESC,
                    p."created_at", p."id"
         ) AS rank
    FROM "payments" p
)
UPDATE "payments" p
   SET "req_id" = r.canonical
  FROM ranked r
 WHERE p."id" = r."id"
   AND r.rank = 1
   AND p."req_id" <> r.canonical;

WITH ranked AS (
  SELECT u."organization_id", u."network", u."asset_key", u."payer_address", u."req_id",
         pg_temp.canonical_req_id(u."req_id") AS canonical,
         row_number() OVER (
           PARTITION BY u."organization_id", u."network", u."asset_key",
                        u."payer_address", pg_temp.canonical_req_id(u."req_id")
           ORDER BY (u."req_id" = pg_temp.canonical_req_id(u."req_id")) DESC,
                    u."counted_at", u."payment_id"
         ) AS rank
    FROM "spend_usage_payments" u
)
UPDATE "spend_usage_payments" u
   SET "req_id" = r.canonical
  FROM ranked r
 WHERE u."organization_id" = r."organization_id"
   AND u."network" = r."network"
   AND u."asset_key" = r."asset_key"
   AND u."payer_address" = r."payer_address"
   AND u."req_id" = r."req_id"
   AND r.rank = 1
   AND u."req_id" <> r.canonical;

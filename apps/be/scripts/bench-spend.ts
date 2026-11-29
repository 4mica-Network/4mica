import { performance } from "node:perf_hooks";

const url = process.env.INTEGRATION_DATABASE_URL;
if (!url) {
  console.error("Set INTEGRATION_DATABASE_URL to a scratch database.");
  process.exit(1);
}
process.env.DATABASE_URL = url;
process.env.LOG_LEVEL ??= "error";
process.env.CLERK_PUBLISHABLE_KEY ??=
  "pk_test_dGVzdC5jbGVyay5hY2NvdW50cy5kZXYk";
process.env.CLERK_SECRET_KEY ??=
  "sk_test_000000000000000000000000000000000000000000";
process.env.PUBLIC_API_URL ??= "http://api.test";
process.env.APP_URL ??= "http://app.test";
process.env.UNSUBSCRIBE_SECRET ??= "bench-unsubscribe-secret-at-least-32-chars";

const { Prisma, prisma } = await import("@4mica/db");
const { authorizeSpend } = await import("@controllers/spend/decide");
const { unitsForMonth, verifyUnit } = await import(
  "@jobs/spend-usage/repository"
);

const sizes = (process.env.BENCH_SIZES ?? "1000,10000,100000")
  .split(",")
  .map(Number);
const calls = Number(process.env.BENCH_CALLS ?? 200);

const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const PAYER = `0x${Date.now().toString(16).padStart(40, "1")}`;
const RECIPIENT = "0x6c5cc69e4c4863dbc3439ab2673806ea7715ebd5";

const percentile = (sorted: number[], p: number): number =>
  sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ] ?? Number.NaN;

const seed = async (size: number) => {
  const org = await prisma.organization.create({
    data: { name: `bench-${size}` },
  });
  const seller = await prisma.organization.create({
    data: { name: `bench-seller-${size}` },
  });
  const project = await prisma.project.create({
    data: { organizationId: org.id, slug: "default", name: "Default" },
  });
  const environment = await prisma.environment.create({
    data: { projectId: project.id, kind: "SANDBOX" },
  });
  await prisma.wallet.create({
    data: {
      organizationId: org.id,
      label: "payer",
      address: PAYER,
      network: "BASE_SEPOLIA",
      role: "PAYER",
      verifiedAt: new Date(),
      verifiedChainId: 84532,
    },
  });
  await prisma.spendingPolicy.create({
    data: {
      organizationId: org.id,
      name: "Caps",
      scope: "ORGANIZATION",
      mode: "ENFORCE",
      network: "BASE_SEPOLIA",
      assetAddress: USDC,
      dailyLimit: "1000000000",
      monthlyLimit: "1000000000",
    },
  });
  const key = await prisma.apiKey.create({
    data: {
      organizationId: org.id,
      projectId: project.id,
      environmentId: environment.id,
      name: "bench",
      prefix: "4mica_sk_test",
      last4: "0000",
      hashedKey: `bench-${org.id}`,
      scopes: ["SPEND_AUTHORIZE"],
    },
  });

  const now = new Date();
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const span = Math.max(1, now.getTime() - monthStart.getTime() - 60_000);

  await prisma.$executeRaw`
    INSERT INTO spend_authorizations
      (id, organization_id, project_id, environment, api_key_id, network,
       asset_address, payer_address, recipient_address, amount, req_id,
       status, expires_at, consumed_at, created_at, updated_at)
    SELECT gen_random_uuid()::text, ${org.id}, ${project.id}, 'SANDBOX',
           ${key.id}, 'BASE_SEPOLIA', ${USDC}, ${PAYER}, ${RECIPIENT}, 1,
           'bench-' || ${org.id} || '-' || i, 'CONSUMED',
           t + interval '10 minutes', t, t, t
      FROM generate_series(1, ${size}::int) AS i,
           LATERAL (SELECT ${monthStart}::timestamp
                          + (i::float8 / ${size}::float8) * (${span}::float8 * interval '1 millisecond') AS t) AS ts
  `;
  await prisma.$executeRaw`
    INSERT INTO payments
      (id, organization_id, payer_address, recipient_address, network,
       asset_address, amount, req_id, status, created_at, updated_at)
    SELECT gen_random_uuid()::text, ${seller.id}, ${PAYER}, ${RECIPIENT},
           'BASE_SEPOLIA', ${USDC}, 1,
           CASE WHEN i % 100 = 0 THEN 'rogue-' ELSE 'bench-' END || ${org.id} || '-' || i,
           'SETTLED', t, t
      FROM generate_series(1, ${size}::int) AS i,
           LATERAL (SELECT ${monthStart}::timestamp
                          + (i::float8 / ${size}::float8) * (${span}::float8 * interval '1 millisecond') AS t) AS ts
  `;
  await prisma.$executeRawUnsafe("ANALYZE spend_authorizations");
  await prisma.$executeRawUnsafe("ANALYZE payments");
  return { org, seller, project, key, monthStart };
};

const explain = async (label: string, query: ReturnType<typeof Prisma.sql>) => {
  const rows = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>(
    Prisma.sql`EXPLAIN (ANALYZE, BUFFERS) ${query}`,
  );
  console.log(`  EXPLAIN ${label}`);
  for (const row of rows) {
    console.log(`    ${row["QUERY PLAN"]}`);
  }
};

const report = async (size: number) => {
  const started = performance.now();
  const { org, seller, project, key, monthStart } = await seed(size);
  console.log(
    `size=${size} seeded in ${((performance.now() - started) / 1000).toFixed(1)}s`,
  );
  const rebuildStarted = performance.now();
  let drifted = 0;
  for (const unit of await unitsForMonth(monthStart, org.id)) {
    const result = await verifyUnit(unit, { repair: true });
    drifted += result.counters.length;
  }
  console.log(
    `  rebuilt ${drifted} counters from the ledger in ${((performance.now() - rebuildStarted) / 1000).toFixed(1)}s`,
  );

  const timings: number[] = [];
  for (let index = 0; index < calls; index++) {
    const t0 = performance.now();
    const outcome = await authorizeSpend({
      orgId: org.id,
      projectId: project.id,
      environment: "SANDBOX",
      apiKeyId: key.id,
      apiKeyPrefix: key.prefix,
      serviceAccountId: null,
      agentId: null,
      agentName: null,
      network: "BASE_SEPOLIA",
      assetAddress: USDC,
      amount: "1",
      payerAddress: PAYER,
      recipientAddress: RECIPIENT,
      reqId: null,
    });
    timings.push(performance.now() - t0);
    if (outcome.kind !== "ok" || outcome.row.status !== "RESERVED") {
      throw new Error(`unexpected outcome ${JSON.stringify(outcome)}`);
    }
  }
  timings.sort((a, b) => a - b);
  console.log(
    `  authorize x${calls}: p50=${percentile(timings, 50).toFixed(1)}ms p95=${percentile(timings, 95).toFixed(1)}ms p99=${percentile(timings, 99).toFixed(1)}ms max=${(timings.at(-1) ?? 0).toFixed(1)}ms`,
  );

  const now = new Date();
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  await explain(
    "counter read",
    Prisma.sql`SELECT scope, scope_id, period, period_start, amount, reserved
       FROM spend_usage_counters
      WHERE organization_id = ${org.id} AND network = 'BASE_SEPOLIA'
        AND asset_key = ${USDC} AND period_start IN (${dayStart}, ${monthStart})
        AND scope = 'ORGANIZATION' AND scope_id = ${org.id}`,
  );
  await explain(
    "expired reservations",
    Prisma.sql`SELECT id FROM spend_authorizations
      WHERE organization_id = ${org.id} AND network = 'BASE_SEPOLIA'
        AND asset_address = ${USDC}
        AND status IN ('RESERVED', 'PENDING_APPROVAL') AND expires_at <= ${now}`,
  );

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('fourmica.audit_retention', 'on', true)`;
      await tx.auditLog.deleteMany({
        where: { organizationId: { in: [org.id, seller.id] } },
      });
      await tx.payment.deleteMany({ where: { organizationId: seller.id } });
      await tx.organization.deleteMany({
        where: { id: { in: [org.id, seller.id] } },
      });
    },
    { timeout: 600_000 },
  );
};

for (const size of sizes) {
  await report(size);
}
await prisma.$disconnect();

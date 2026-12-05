import { randomUUID } from "node:crypto";
import { type Environment, prisma } from "@4mica/db";
import { clearUserCache } from "@auth/user-store";
import { getAgent } from "@controllers/agents/repository";
import { getApiListing } from "@controllers/api-listings/repository";
import {
  creditBalance,
  findCouponByCode,
  getCustomer,
  grantCredit,
  listCoupons,
  listCreditEntries,
  ownsCustomer,
  redeemPaymentBenefits,
  resolveCustomerForPayer,
} from "@controllers/customers/repository";
import {
  getPayment,
  ownsRecipientWallet,
} from "@controllers/payments/repository";
import { getWallet } from "@controllers/wallets/repository";
import { routes } from "@routes/index";
import { generateApiKey } from "@utils/secrets";
import type { FastifyInstance } from "fastify";
import { getAddress } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { initApp } from "@/server";

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({
    authenticateRequest: vi.fn(async (request: Request) => {
      const header = request.headers.get("authorization") ?? "";
      const userId = header.replace(/^Bearer\s+/i, "");
      return userId.startsWith("user_")
        ? {
            isAuthenticated: true,
            status: "signed-in",
            reason: null,
            toAuth: () => ({
              tokenType: "session_token",
              userId,
              sessionId: `sess_${userId}`,
              sessionClaims: { sub: userId, sid: `sess_${userId}` },
            }),
          }
        : {
            isAuthenticated: false,
            status: "signed-out",
            reason: "session-token-missing",
            toAuth: () => ({ tokenType: null, userId: null }),
          };
    }),
    users: { getUser: vi.fn(async () => ({ emailAddresses: [] })) },
  })),
}));

vi.mock("@services/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@services/core")>()),
  getCoreClient: vi.fn(async () => null),
}));

vi.mock("@services/playground", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@services/playground")>()),
  revalidatePlayground: vi.fn(async () => {}),
}));

const PAYER = "0x3d8e1f5a7c9b2d4e6a8c0f2b4d6e8a1c3f5b7d09";
const PRODUCTION_ONLY = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const ENVIRONMENTS: Environment[] = ["SANDBOX", "PRODUCTION"];
const HEADER: Record<Environment, string> = {
  SANDBOX: "sandbox",
  PRODUCTION: "production",
};

const ownerIds: string[] = [];

const seedEnvironment = async (
  ownerId: string,
  environment: Environment,
  seller: string,
) => {
  const scope = { ownerId, environment };
  const wallet = await prisma.wallet.create({
    data: {
      ...scope,
      label: "Treasury",
      address: seller,
      network: "BASE_SEPOLIA",
      verifiedAt: new Date(),
      verifiedChainId: 84532,
    },
  });
  const agent = await prisma.agent.create({
    data: {
      ...scope,
      slug: "atlas",
      name: `Atlas ${environment}`,
      network: "BASE_SEPOLIA",
      walletId: wallet.id,
      payToAddress: seller,
    },
  });
  const listing = await prisma.apiListing.create({
    data: {
      ...scope,
      slug: "weather",
      name: `Weather ${environment}`,
      network: "BASE_SEPOLIA",
      walletId: wallet.id,
      payToAddress: seller,
    },
  });
  const customer = await prisma.customer.create({
    data: { ...scope, name: `Acme ${environment}` },
  });
  const identity = await prisma.customerPaymentIdentity.create({
    data: {
      ...scope,
      customerId: customer.id,
      type: "WALLET",
      network: "BASE_SEPOLIA",
      address: PAYER,
    },
  });
  const coupon = await prisma.customerCoupon.create({
    data: {
      ...scope,
      customerId: customer.id,
      code: "WELCOME",
      kind: "FIXED",
      value: "1",
      usageLimit: 5,
    },
  });
  await prisma.customerCreditEntry.create({
    data: { ownerId, customerId: customer.id, kind: "PREPAID", amount: "10" },
  });
  const payment = await prisma.payment.create({
    data: {
      ...scope,
      listingId: listing.id,
      agentId: agent.id,
      payerAddress: PAYER,
      recipientAddress: seller,
      network: "BASE_SEPOLIA",
      amount: "2",
      status: "SETTLED",
      settledAt: new Date(),
      reqId: environment === "SANDBOX" ? "0xa1" : "0xb1",
    },
  });
  const secret = generateApiKey();
  const apiKey = await prisma.apiKey.create({
    data: {
      ...scope,
      name: `Key ${environment}`,
      prefix: secret.prefix,
      last4: secret.last4,
      hashedKey: secret.hash,
    },
  });
  const webhook = await prisma.webhook.create({
    data: {
      ...scope,
      url: `https://hooks.example.com/${environment.toLowerCase()}`,
      events: ["payment.settled"],
      secretHash: randomUUID(),
      secretPrefix: "whsec_",
    },
  });
  return {
    scope,
    wallet,
    agent,
    listing,
    customer,
    identity,
    coupon,
    payment,
    apiKey,
    token: secret.plaintext,
    webhook,
  };
};

type Seeded = Awaited<ReturnType<typeof seedEnvironment>>;

const makeOwner = async () => {
  const clerkUserId = `user_${randomUUID()}`;
  const seller = privateKeyToAddress(generatePrivateKey()).toLowerCase();
  const user = await prisma.user.create({ data: { clerkUserId } });
  ownerIds.push(user.id);
  const sandbox = await seedEnvironment(user.id, "SANDBOX", seller);
  const production = await seedEnvironment(user.id, "PRODUCTION", seller);
  const env: Record<Environment, Seeded> = {
    SANDBOX: sandbox,
    PRODUCTION: production,
  };
  return { user, clerkUserId, seller, sandbox, production, env };
};

type Owner = Awaited<ReturnType<typeof makeOwner>>;

let app: FastifyInstance;

const session = (
  owner: Owner,
  environment: Environment | null,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: unknown,
) =>
  app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${owner.clerkUserId}`,
      ...(environment ? { "x-environment": HEADER[environment] } : {}),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

const withKey = (
  token: string,
  url: string,
  payload: unknown,
  environment?: Environment,
) =>
  app.inject({
    method: "POST",
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(environment ? { "x-environment": HEADER[environment] } : {}),
    },
    payload: payload as object,
  });

const report = (owner: Owner, over: Record<string, unknown> = {}) => ({
  reqId: `0x${randomUUID().replaceAll("-", "")}`,
  payerAddress: getAddress(PAYER),
  recipientAddress: getAddress(owner.seller),
  network: "BASE_SEPOLIA",
  amount: "4",
  status: "SETTLED",
  ...over,
});

const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

beforeAll(async () => {
  app = await initApp(routes);
});

beforeEach(() => {
  clearUserCache();
});

afterAll(async () => {
  await app.close();
  await prisma.agent.deleteMany({ where: { ownerId: { in: ownerIds } } });
  await prisma.user.deleteMany({ where: { id: { in: ownerIds } } });
  await prisma.$disconnect();
});

describe("agents over HTTP with a Clerk session", () => {
  it("lists only same-environment agents and hides the production twin from a sandbox session", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const list = await session(owner, environment, "GET", "/me/agents");
      expect(list.statusCode).toBe(200);
      expect(ids(list.json().items)).toEqual([owner.env[environment].agent.id]);
    }

    const prodId = owner.production.agent.id;
    expect(
      (await session(owner, "SANDBOX", "GET", `/me/agents/${prodId}`))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await session(
          owner,
          null,
          "GET",
          `/me/agents/${owner.sandbox.agent.id}`,
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await session(owner, "SANDBOX", "PATCH", `/me/agents/${prodId}`, {
          name: "Hijacked",
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await session(owner, "SANDBOX", "DELETE", `/me/agents/${prodId}`))
        .statusCode,
    ).toBe(404);

    const batch = await session(
      owner,
      "SANDBOX",
      "POST",
      "/me/agents/batch-delete",
      { ids: [prodId, owner.sandbox.agent.id] },
    );
    expect(batch.statusCode).toBe(200);
    expect(batch.json()).toMatchObject({
      deleted: [owner.sandbox.agent.id],
      notFound: [prodId],
    });

    const prod = await prisma.agent.findUniqueOrThrow({
      where: { id: prodId },
    });
    expect(prod).toMatchObject({ name: "Atlas PRODUCTION", deletedAt: null });
  });

  it("updates the sandbox agent without touching the production agent with the same slug", async () => {
    const owner = await makeOwner();
    const patched = await session(
      owner,
      "SANDBOX",
      "PATCH",
      `/me/agents/${owner.sandbox.agent.id}`,
      { name: "Atlas renamed" },
    );
    expect(patched.statusCode).toBe(200);

    const rows = await prisma.agent.findMany({
      where: { ownerId: owner.user.id, slug: "atlas" },
      orderBy: { environment: "asc" },
    });
    expect(rows.map((row) => [row.environment, row.name])).toEqual([
      ["SANDBOX", "Atlas renamed"],
      ["PRODUCTION", "Atlas PRODUCTION"],
    ]);
  });
});

describe("API listings over HTTP with a Clerk session", () => {
  it("lists only same-environment listings and refuses cross-environment read, update and delete", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const list = await session(owner, environment, "GET", "/me/api-listings");
      expect(list.statusCode).toBe(200);
      expect(ids(list.json().items)).toEqual([
        owner.env[environment].listing.id,
      ]);
    }

    const prodId = owner.production.listing.id;
    for (const [method, url, payload] of [
      ["GET", `/me/api-listings/${prodId}`, undefined],
      ["PATCH", `/me/api-listings/${prodId}`, { name: "Hijacked" }],
      ["DELETE", `/me/api-listings/${prodId}`, undefined],
    ] as const) {
      expect(
        (await session(owner, "SANDBOX", method, url, payload)).statusCode,
      ).toBe(404);
    }

    const batch = await session(
      owner,
      "SANDBOX",
      "POST",
      "/me/api-listings/batch-delete",
      { ids: [prodId] },
    );
    expect(batch.json()).toMatchObject({ deleted: [], notFound: [prodId] });

    const prod = await prisma.apiListing.findUniqueOrThrow({
      where: { id: prodId },
    });
    expect(prod).toMatchObject({ name: "Weather PRODUCTION", deletedAt: null });
  });
});

describe("wallets over HTTP with a Clerk session", () => {
  it("keeps the same address and network apart per environment", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const list = await session(owner, environment, "GET", "/me/wallets");
      expect(list.statusCode).toBe(200);
      expect(ids(list.json().items)).toEqual([
        owner.env[environment].wallet.id,
      ]);
    }

    const prodId = owner.production.wallet.id;
    for (const [method, url, payload] of [
      ["GET", `/me/wallets/${prodId}`, undefined],
      ["PATCH", `/me/wallets/${prodId}`, { label: "Hijacked" }],
      ["DELETE", `/me/wallets/${prodId}`, undefined],
    ] as const) {
      expect(
        (await session(owner, "SANDBOX", method, url, payload)).statusCode,
      ).toBe(404);
    }
    const batch = await session(
      owner,
      "SANDBOX",
      "POST",
      "/me/wallets/batch-delete",
      { ids: [prodId] },
    );
    expect(batch.json()).toMatchObject({ deleted: [], notFound: [prodId] });
    expect(
      (await prisma.wallet.findUniqueOrThrow({ where: { id: prodId } })).label,
    ).toBe("Treasury");
  });

  it("deleting the sandbox wallet leaves the production wallet and its agent and listing wired", async () => {
    const owner = await makeOwner();
    const removed = await session(
      owner,
      "SANDBOX",
      "DELETE",
      `/me/wallets/${owner.sandbox.wallet.id}`,
    );
    expect(removed.statusCode).toBe(204);

    expect(
      await prisma.wallet.findUnique({
        where: { id: owner.production.wallet.id },
      }),
    ).not.toBeNull();
    const agent = await prisma.agent.findUniqueOrThrow({
      where: { id: owner.production.agent.id },
    });
    const listing = await prisma.apiListing.findUniqueOrThrow({
      where: { id: owner.production.listing.id },
    });
    expect(agent).toMatchObject({
      walletId: owner.production.wallet.id,
      payToAddress: owner.seller,
    });
    expect(listing).toMatchObject({
      walletId: owner.production.wallet.id,
      payToAddress: owner.seller,
    });
    const sandboxAgent = await prisma.agent.findUniqueOrThrow({
      where: { id: owner.sandbox.agent.id },
    });
    expect(sandboxAgent.payToAddress).toBeNull();
  });
});

describe("customers, credit and coupons over HTTP with a Clerk session", () => {
  it("lists only same-environment customers and refuses every cross-environment customer route", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const list = await session(owner, environment, "GET", "/me/customers");
      expect(list.statusCode).toBe(200);
      expect(ids(list.json().items)).toEqual([
        owner.env[environment].customer.id,
      ]);
    }

    const prodId = owner.production.customer.id;
    const prodCoupon = owner.production.coupon.id;
    for (const [method, url, payload] of [
      ["GET", `/me/customers/${prodId}`, undefined],
      ["PATCH", `/me/customers/${prodId}`, { name: "Hijacked" }],
      ["DELETE", `/me/customers/${prodId}`, undefined],
      ["GET", `/me/customers/${prodId}/credit`, undefined],
      [
        "POST",
        `/me/customers/${prodId}/credit`,
        { kind: "PROMOTIONAL", amount: "100" },
      ],
      ["DELETE", `/me/customers/${prodId}/credit`, undefined],
      ["GET", `/me/customers/${prodId}/coupons`, undefined],
      [
        "POST",
        `/me/customers/${prodId}/coupons`,
        { kind: "FIXED", code: "SNEAKY", value: "1" },
      ],
      [
        "PATCH",
        `/me/customers/${prodId}/coupons/${prodCoupon}`,
        { revoked: true },
      ],
      [
        "PATCH",
        `/me/customers/${owner.sandbox.customer.id}/coupons/${prodCoupon}`,
        { revoked: true },
      ],
      ["DELETE", `/me/customers/${prodId}/coupons/${prodCoupon}`, undefined],
      [
        "DELETE",
        `/me/customers/${owner.sandbox.customer.id}/coupons/${prodCoupon}`,
        undefined,
      ],
      [
        "DELETE",
        `/me/customers/${prodId}/identities/${owner.production.identity.id}`,
        undefined,
      ],
    ] as const) {
      const answer = await session(owner, "SANDBOX", method, url, payload);
      expect([method, url, answer.statusCode]).toEqual([method, url, 404]);
    }

    const prod = await prisma.customer.findUniqueOrThrow({
      where: { id: prodId },
      include: { coupons: true, creditEntries: true, identities: true },
    });
    expect(prod).toMatchObject({ name: "Acme PRODUCTION", deletedAt: null });
    expect(prod.coupons).toHaveLength(1);
    expect(prod.coupons[0]).toMatchObject({
      revokedAt: null,
      timesRedeemed: 0,
    });
    expect(prod.creditEntries.map((entry) => entry.amount.toString())).toEqual([
      "10",
    ]);
    expect(prod.identities).toHaveLength(1);
  });

  it("allows the same coupon code in both environments and revoking one leaves the other", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const created = await session(
        owner,
        environment,
        "POST",
        `/me/customers/${owner.env[environment].customer.id}/coupons`,
        { kind: "PERCENT", code: "spring", value: "10" },
      );
      expect(created.statusCode).toBe(201);
    }

    const sandboxCoupons = await session(
      owner,
      "SANDBOX",
      "GET",
      `/me/customers/${owner.sandbox.customer.id}/coupons`,
    );
    const spring = sandboxCoupons
      .json()
      .items.find((row: { code: string }) => row.code === "SPRING");
    const revoked = await session(
      owner,
      "SANDBOX",
      "PATCH",
      `/me/customers/${owner.sandbox.customer.id}/coupons/${spring.id}`,
      { revoked: true },
    );
    expect(revoked.statusCode).toBe(200);

    const rows = await prisma.customerCoupon.findMany({
      where: { ownerId: owner.user.id, code: "SPRING" },
      orderBy: { environment: "asc" },
    });
    expect(
      rows.map((row) => [row.environment, row.revokedAt !== null]),
    ).toEqual([
      ["SANDBOX", true],
      ["PRODUCTION", false],
    ]);
  });

  it("grants sandbox credit without changing the production customer's balance", async () => {
    const owner = await makeOwner();
    const granted = await session(
      owner,
      "SANDBOX",
      "POST",
      `/me/customers/${owner.sandbox.customer.id}/credit`,
      { kind: "PROMOTIONAL", amount: "25" },
    );
    expect(granted.statusCode).toBe(201);

    const zeroed = await session(
      owner,
      "SANDBOX",
      "DELETE",
      `/me/customers/${owner.sandbox.customer.id}/credit`,
    );
    expect(zeroed.statusCode).toBe(200);

    const prodCredit = await session(
      owner,
      "PRODUCTION",
      "GET",
      `/me/customers/${owner.production.customer.id}/credit`,
    );
    expect(prodCredit.statusCode).toBe(200);
    expect(prodCredit.json()).toMatchObject({ balance: { total: "10" } });
  });
});

describe("API keys and webhooks over HTTP with a Clerk session", () => {
  it("lists only same-environment account keys and webhooks and refuses cross-environment writes", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const keys = await session(owner, environment, "GET", "/me/api-keys");
      expect(ids(keys.json())).toEqual([owner.env[environment].apiKey.id]);
      const hooks = await session(owner, environment, "GET", "/me/webhooks");
      expect(ids(hooks.json())).toEqual([owner.env[environment].webhook.id]);
    }

    const key = owner.production.apiKey.id;
    const hook = owner.production.webhook.id;
    for (const [method, url, payload] of [
      ["PATCH", `/me/api-keys/${key}`, { name: "Hijacked" }],
      ["POST", `/me/api-keys/${key}/revoke`, undefined],
      ["DELETE", `/me/api-keys/${key}`, undefined],
      ["PATCH", `/me/webhooks/${hook}`, { status: "DISABLED" }],
      ["POST", `/me/webhooks/${hook}/rotate-secret`, undefined],
      ["DELETE", `/me/webhooks/${hook}`, undefined],
    ] as const) {
      const answer = await session(owner, "SANDBOX", method, url, payload);
      expect([method, url, answer.statusCode]).toEqual([method, url, 404]);
    }

    expect(
      await prisma.apiKey.findUniqueOrThrow({ where: { id: key } }),
    ).toMatchObject({ name: "Key PRODUCTION", revokedAt: null });
    expect(
      await prisma.webhook.findUniqueOrThrow({ where: { id: hook } }),
    ).toMatchObject({
      status: "ENABLED",
      secretHash: owner.production.webhook.secretHash,
    });
  });

  it("creates a key in the session's environment and the key then carries that environment", async () => {
    const owner = await makeOwner();
    const created = await session(owner, "SANDBOX", "POST", "/me/api-keys", {
      name: "Fresh",
    });
    expect(created.statusCode).toBe(201);
    const row = await prisma.apiKey.findUniqueOrThrow({
      where: { id: created.json().apiKey.id },
    });
    expect(row.environment).toBe("SANDBOX");

    const mismatch = await withKey(
      created.json().plaintext,
      "/v1/payments",
      report(owner),
      "PRODUCTION",
    );
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json().error).toBe("environment_mismatch");
  });
});

describe("resource keys over HTTP", () => {
  it("refuses a sandbox session minting a key for a production listing, and a production resource key reads only its own listing", async () => {
    const owner = await makeOwner();
    const prodListing = owner.production.listing.id;

    const cross = await session(
      owner,
      "SANDBOX",
      "POST",
      `/me/api-listings/${prodListing}/keys`,
      { name: "Sneaky" },
    );
    expect(cross.statusCode).toBe(404);
    expect(
      await prisma.apiKey.count({ where: { listingId: prodListing } }),
    ).toBe(0);

    const minted = await session(
      owner,
      "PRODUCTION",
      "POST",
      `/me/api-listings/${prodListing}/keys`,
      { name: "Reader" },
    );
    expect(minted.statusCode).toBe(201);
    const token = minted.json().plaintext;

    const resource = await app.inject({
      method: "GET",
      url: "/v1/resource",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(resource.statusCode).toBe(200);
    expect(resource.json().listing.id).toBe(prodListing);

    const mismatch = await app.inject({
      method: "GET",
      url: "/v1/resource",
      headers: { authorization: `Bearer ${token}`, "x-environment": "sandbox" },
    });
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json().error).toBe("environment_mismatch");
  });
});

describe("payments over HTTP", () => {
  it("lists, summarises and fetches only same-environment payments for a Clerk session", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const list = await session(owner, environment, "GET", "/me/payments");
      expect(list.statusCode).toBe(200);
      expect(ids(list.json().items)).toEqual([
        owner.env[environment].payment.id,
      ]);
      const summary = await session(
        owner,
        environment,
        "GET",
        "/me/payments/summary",
      );
      expect(summary.json().received.count).toBe(1);
    }

    expect(
      (
        await session(
          owner,
          "SANDBOX",
          "GET",
          `/me/payments/${owner.production.payment.id}`,
        )
      ).statusCode,
    ).toBe(404);
  });

  it("refuses a sandbox API key sent with a production header and records nothing", async () => {
    const owner = await makeOwner();
    const body = report(owner);
    const answer = await withKey(
      owner.sandbox.token,
      "/v1/payments",
      body,
      "PRODUCTION",
    );
    expect(answer.statusCode).toBe(403);
    expect(answer.json().error).toBe("environment_mismatch");
    expect(
      await prisma.payment.count({
        where: { ownerId: owner.user.id, reqId: body.reqId },
      }),
    ).toBe(0);
  });

  it("attaches a sandbox API key's report to the sandbox listing and agent even though production has the same slugs", async () => {
    const owner = await makeOwner();
    const answer = await withKey(
      owner.sandbox.token,
      "/v1/payments",
      report(owner, { listingSlug: "weather", agentSlug: "atlas" }),
      "SANDBOX",
    );
    expect(answer.statusCode).toBe(201);
    const row = await prisma.payment.findUniqueOrThrow({
      where: { id: answer.json().id },
    });
    expect(row).toMatchObject({
      environment: "SANDBOX",
      listingId: owner.sandbox.listing.id,
      agentId: owner.sandbox.agent.id,
    });
  });

  it("refuses a sandbox API key reporting into a wallet only production owns", async () => {
    const owner = await makeOwner();
    await prisma.wallet.create({
      data: {
        ownerId: owner.user.id,
        environment: "PRODUCTION",
        label: "Prod only",
        address: PRODUCTION_ONLY,
        network: "BASE_SEPOLIA",
        verifiedAt: new Date(),
        verifiedChainId: 84532,
      },
    });
    const body = report(owner, {
      recipientAddress: getAddress(PRODUCTION_ONLY),
    });
    const answer = await withKey(owner.sandbox.token, "/v1/payments", body);
    expect(answer.statusCode).toBe(400);
    expect(answer.json().issues[0].path).toBe("recipientAddress");
    expect(
      await prisma.payment.count({
        where: { ownerId: owner.user.id, reqId: body.reqId },
      }),
    ).toBe(0);
  });

  it("refuses a sandbox API key reporting a payment on a production network", async () => {
    const owner = await makeOwner();
    const answer = await withKey(
      owner.sandbox.token,
      "/v1/payments",
      report(owner, { network: "BASE" }),
    );
    expect(answer.statusCode).toBe(400);
    expect(answer.json().error).toBe("network_not_in_environment");
  });

  it("refuses a sandbox API key reusing a production reqId and leaves the production payment alone", async () => {
    const owner = await makeOwner();
    const before = owner.production.payment;
    const answer = await withKey(
      owner.sandbox.token,
      "/v1/payments",
      report(owner, { reqId: before.reqId, amount: "2", txHash: "0xdead" }),
    );
    expect(answer.statusCode).toBe(409);
    expect(answer.json().issues[0].path).toBe("environment");
    const after = await prisma.payment.findUniqueOrThrow({
      where: { id: before.id },
    });
    expect(after).toMatchObject({
      environment: "PRODUCTION",
      txHash: null,
      updatedAt: before.updatedAt,
    });
  });

  it("redeems a sandbox coupon and draws sandbox credit without touching the production customer", async () => {
    const owner = await makeOwner();
    const answer = await withKey(
      owner.sandbox.token,
      "/v1/payments",
      report(owner, { couponCode: "welcome", creditApplied: "3" }),
    );
    expect(answer.statusCode).toBe(201);

    const coupons = await prisma.customerCoupon.findMany({
      where: { ownerId: owner.user.id, code: "WELCOME" },
      orderBy: { environment: "asc" },
    });
    expect(coupons.map((row) => [row.environment, row.timesRedeemed])).toEqual([
      ["SANDBOX", 1],
      ["PRODUCTION", 0],
    ]);
    expect(
      (await creditBalance(owner.sandbox.scope, owner.sandbox.customer.id))
        .total,
    ).toBe("7");
    expect(
      (
        await creditBalance(
          owner.production.scope,
          owner.production.customer.id,
        )
      ).total,
    ).toBe("10");
  });

  it("resolves the payer to the API key's own environment customer", async () => {
    const owner = await makeOwner();

    for (const environment of ENVIRONMENTS) {
      const answer = await withKey(
        owner.env[environment].token,
        "/v1/customers/resolve",
        {
          payerAddress: getAddress(PAYER),
          network: "BASE_SEPOLIA",
          amount: "4",
          couponCode: "WELCOME",
        },
      );
      expect(answer.statusCode).toBe(200);
      expect(answer.json().customerId).toBe(owner.env[environment].customer.id);
    }

    await prisma.customerCoupon.update({
      where: { id: owner.production.coupon.id },
      data: { revokedAt: new Date() },
    });
    const sandbox = await withKey(
      owner.sandbox.token,
      "/v1/customers/resolve",
      {
        payerAddress: getAddress(PAYER),
        network: "BASE_SEPOLIA",
        amount: "4",
        couponCode: "WELCOME",
      },
    );
    expect(sandbox.json()).toMatchObject({
      couponApplied: "1",
      couponSkippedReason: null,
    });
  });
});

describe("repositories called directly with an environment scope", () => {
  it("never return the production row to a sandbox scope", async () => {
    const owner = await makeOwner();
    const { scope } = owner.sandbox;
    const prod = owner.production;

    expect(await getAgent(scope, prod.agent.id)).toBeNull();
    expect(await getApiListing(scope, prod.listing.id)).toBeNull();
    expect(await getWallet(scope, prod.wallet.id)).toBeNull();
    expect(await getCustomer(scope, prod.customer.id)).toBeNull();
    expect(await ownsCustomer(scope, prod.customer.id)).toBe(false);
    expect(await getPayment(scope, prod.payment.id)).toBeNull();
    expect(await listCoupons(scope, prod.customer.id)).toEqual([]);
    expect(
      await findCouponByCode(scope, prod.customer.id, "WELCOME"),
    ).toBeNull();
    expect(
      (await resolveCustomerForPayer(scope, "BASE_SEPOLIA", PAYER))?.customer
        .id,
    ).toBe(owner.sandbox.customer.id);
    expect(
      await ownsRecipientWallet(
        { ownerId: owner.user.id, environment: "SANDBOX" },
        PRODUCTION_ONLY,
        "BASE_SEPOLIA",
      ),
    ).toBe(false);
  });

  it("will not redeem a production payment under a sandbox scope", async () => {
    const owner = await makeOwner();
    const payment = await prisma.payment.create({
      data: {
        ...owner.production.scope,
        payerAddress: PAYER,
        recipientAddress: owner.seller,
        network: "BASE_SEPOLIA",
        amount: "4",
        status: "SETTLED",
        settledAt: new Date(),
        reqId: "0xc1",
        couponCode: "WELCOME",
        creditApplied: "3",
      },
    });

    expect(await redeemPaymentBenefits(owner.sandbox.scope, payment.id)).toBe(
      null,
    );
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }))
        .redeemedAt,
    ).toBeNull();
    expect(
      (
        await prisma.customerCoupon.findUniqueOrThrow({
          where: { id: owner.production.coupon.id },
        })
      ).timesRedeemed,
    ).toBe(0);
    expect(
      (
        await creditBalance(
          owner.production.scope,
          owner.production.customer.id,
        )
      ).total,
    ).toBe("10");
  });

  it("never reads or writes the production customer's credit under a sandbox scope", async () => {
    const owner = await makeOwner();
    const production = owner.production.customer.id;

    expect((await creditBalance(owner.sandbox.scope, production)).total).toBe(
      "0",
    );
    expect(await listCreditEntries(owner.sandbox.scope, production)).toEqual(
      [],
    );
    expect(
      await grantCredit(owner.sandbox.scope, production, {
        kind: "PROMOTIONAL",
        amount: "5",
      }),
    ).toBeNull();

    expect(
      (await creditBalance(owner.production.scope, production)).total,
    ).toBe("10");
  });
});

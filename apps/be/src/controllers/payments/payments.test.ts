import { prisma } from "@4mica/db";
import {
  Guarantee,
  GuaranteeReceipt,
  guaranteeRegistryDomain,
  verifyGuaranteeReceipt,
} from "@4mica/sdk";
import { clearUserCache } from "@auth/user-store";
import { paymentRoutes } from "@routes/payments";
import { toUnits } from "@utils/guarantee";
import { hashSecret } from "@utils/secrets";
import { zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initApp } from "@/server";
import {
  actAs,
  ORG_ID,
  OTHER_ORG_ID,
  SANDBOX_ENV_ID,
} from "@/test-support/tenancy";

const {
  authenticateRequest,
  getUser,
  findUnique,
  upsert,
  payment,
  wallet,
  apiKey,
  apiListing,
  agent,
  redeemPaymentBenefits,
  countReportedPayment,
  getCoreClient,
  verifyGuarantee,
  getSupportedTokens,
  tenancy,
} = vi.hoisted(() => ({
  tenancy: {
    membership: { findFirst: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() },
    environment: { findUnique: vi.fn() },
  },
  getSupportedTokens: vi.fn(),
  redeemPaymentBenefits: vi.fn(),
  countReportedPayment: vi.fn(),
  getCoreClient: vi.fn(),
  verifyGuarantee: vi.fn(),
  authenticateRequest: vi.fn(),
  getUser: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
  payment: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  wallet: { findMany: vi.fn(), findFirst: vi.fn() },
  apiKey: { findUnique: vi.fn(), update: vi.fn() },
  apiListing: { findFirst: vi.fn() },
  agent: { findFirst: vi.fn() },
}));

vi.mock("@controllers/customers/repository", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  redeemPaymentBenefits,
}));

vi.mock("@controllers/spend/count", () => ({ countReportedPayment }));

vi.mock("@services/core", () => ({
  getCoreClient,
  closeCoreClient: vi.fn(async () => {}),
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({ authenticateRequest, users: { getUser } })),
}));

vi.mock("@4mica/db", () => ({
  Prisma: {
    join: (values: unknown[]) => ({ values }),
    sql: (strings: TemplateStringsArray) => ({ strings }),
    raw: (text: string) => ({ text }),
  },
  prisma: {
    ...tenancy,
    payment,
    wallet,
    apiKey,
    apiListing,
    agent,
    user: { findUnique, upsert, update: vi.fn() },
    business: { findUnique: vi.fn(), upsert: vi.fn() },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (arg: unknown) =>
      typeof arg === "function"
        ? (arg as (tx: unknown) => unknown)({ payment, wallet })
        : Promise.all(arg as Promise<unknown>[]),
    ),
  },
  disconnect: vi.fn(async () => {}),
}));

const USER_ID = "019fce62-0000-7000-8000-000000000000";
const OWNER_ID = "019fce62-0000-7000-8000-00000000aaaa";
const PAYMENT_ID = "019fce62-5555-7000-8000-000000000000";

const MY_ADDRESS = "0x6c5cc69e4c4863dbc3439ab2673806ea7715ebd5";
const OTHER_ADDRESS = "0x3d8e1f5a7c9b2d4e6a8c0f2b4d6e8a1c3f5b7d09";
const CHECKSUMMED = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

const API_KEY = "4mica_sk_abcdefghijklmnop";

const AUTH_USER = {
  id: USER_ID,
  clerkUserId: "user_123",
  email: "ada@example.com",
  name: "Ada Lovelace",
  avatarUrl: null,
  banned: false,
  locked: false,
  deletedAt: null,
};

const signedIn = () => ({
  isAuthenticated: true,
  status: "signed-in",
  reason: null,
  toAuth: () => ({
    tokenType: "session_token",
    userId: "user_123",
    sessionId: "sess_123",
    sessionClaims: { sub: "user_123", sid: "sess_123" },
  }),
});

const signedOut = () => ({
  isAuthenticated: false,
  status: "signed-out",
  reason: "session-token-missing",
  toAuth: () => ({ tokenType: null, userId: null }),
});

const AUTH = { authorization: "Bearer good" };
const KEY_AUTH = { authorization: `Bearer ${API_KEY}` };

const storedKey = (over: Record<string, unknown> = {}) => ({
  id: "key_1",
  organizationId: OWNER_ID,
  environmentId: SANDBOX_ENV_ID,
  environment: { kind: "SANDBOX" },
  scopes: ["PAYMENTS_WRITE", "CUSTOMERS_READ", "RESOURCE_READ"],
  listingId: null,
  agentId: null,
  revokedAt: null,
  expiresAt: null,
  organization: { deletedAt: null },
  listing: null,
  agent: null,
  ...over,
});

const storedPayment = (over: Record<string, unknown> = {}) => ({
  id: PAYMENT_ID,
  listingId: null,
  agentId: null,
  payerAddress: OTHER_ADDRESS,
  recipientAddress: MY_ADDRESS,
  network: "BASE_SEPOLIA",
  assetAddress: null,
  amount: { toFixed: () => "0.010000000000000000" },
  status: "SETTLED",
  failureReason: null,
  reqId: "0xabc",
  guaranteeSignature: null,
  txHash: null,
  resource: null,
  description: null,
  couponCode: null,
  creditApplied: null,
  redeemedAt: null,
  settledAt: new Date("2026-09-21T00:00:00.000Z"),
  createdAt: new Date(),
  updatedAt: new Date(),
  listing: null,
  agent: null,
  ...over,
});

const existingPayment = (over: Record<string, unknown> = {}) => ({
  id: PAYMENT_ID,
  status: "SETTLED",
  settledAt: new Date("2026-09-21T00:00:00.000Z"),
  payerAddress: OTHER_ADDRESS,
  recipientAddress: MY_ADDRESS,
  network: "BASE_SEPOLIA",
  assetAddress: null,
  amount: { toFixed: () => "0.010000000000000000" },
  listingId: null,
  agentId: null,
  failureReason: null,
  guaranteeClaims: null,
  guaranteeSignature: null,
  txHash: null,
  resource: null,
  description: null,
  ...over,
});

const validReport = (over: Record<string, unknown> = {}) => ({
  reqId: "0xabc123",
  payerAddress: "0x3D8E1f5a7c9B2D4E6a8C0F2B4D6E8A1c3F5B7D09",
  recipientAddress: "0x6c5CC69E4C4863DbC3439Ab2673806ea7715eBD5",
  network: "BASE_SEPOLIA",
  amount: "0.01",
  ...over,
});

const TOKENS = [{ symbol: "USDC", address: CHECKSUMMED, decimals: 6 }];

const signedReport = (
  over: Record<string, unknown> = {},
): Record<string, unknown> => {
  const report: Record<string, unknown> = validReport(over);
  if ("guaranteeClaims" in over || typeof report.amount !== "string") {
    return report;
  }
  const asset = (report.assetAddress as string | undefined) ?? zeroAddress;
  const decimals = asset === zeroAddress ? 18 : 6;
  return {
    ...report,
    guaranteeClaims: new Guarantee({
      cycleId: 7n,
      reqId: BigInt(report.reqId as string),
      client: report.payerAddress as string,
      recipient: report.recipientAddress as string,
      asset,
      amount: toUnits(report.amount, decimals) ?? 0n,
      timestamp: 1_760_000_000,
    }).receiptBytes(),
    guaranteeSignature: `0x${"00".repeat(65)}`,
  };
};

const app = () => initApp([{ plugin: paymentRoutes }]);

describe("payment routes", () => {
  beforeEach(() => {
    for (const m of [authenticateRequest, getUser, findUnique, upsert]) {
      m.mockReset();
    }
    for (const group of [payment, wallet, apiKey, apiListing, agent]) {
      for (const fn of Object.values(group)) {
        fn.mockReset();
      }
    }
    clearUserCache();
    actAs(tenancy);

    authenticateRequest.mockResolvedValue(signedIn());
    upsert.mockResolvedValue(AUTH_USER);

    wallet.findMany.mockResolvedValue([
      { address: MY_ADDRESS, network: "BASE_SEPOLIA" },
    ]);
    wallet.findFirst.mockResolvedValue({ status: "ACTIVE", role: "BOTH" });
    payment.findMany.mockResolvedValue([storedPayment()]);
    payment.findFirst.mockResolvedValue(storedPayment());
    payment.count.mockResolvedValue(1);
    payment.groupBy.mockResolvedValue([]);
    payment.create.mockResolvedValue(storedPayment());
    payment.updateMany.mockResolvedValue({ count: 1 });
    payment.findUnique.mockResolvedValue(null);

    apiKey.findUnique.mockResolvedValue(storedKey());
    apiKey.update.mockResolvedValue({});

    redeemPaymentBenefits.mockReset();
    redeemPaymentBenefits.mockResolvedValue(null);
    countReportedPayment.mockReset();
    countReportedPayment.mockResolvedValue(undefined);

    getCoreClient.mockReset();
    getCoreClient.mockResolvedValue({
      payment: { verifyGuarantee },
      rpc: { getSupportedTokens },
      publicParams: { chainId: 84532 },
    });
    verifyGuarantee.mockReset();
    verifyGuarantee.mockImplementation(async (receipt: GuaranteeReceipt) =>
      receipt.guarantee(),
    );
    getSupportedTokens.mockReset();
    getSupportedTokens.mockResolvedValue({ chainId: 84532, tokens: TOKENS });
  });

  describe("session-authenticated reads", () => {
    it("requires authentication", async () => {
      authenticateRequest.mockResolvedValue(signedOut());
      const instance = await app();

      for (const url of [
        "/me/payments",
        "/me/payments/summary",
        `/me/payments/${PAYMENT_ID}`,
      ]) {
        const res = await instance.inject({ method: "GET", url });
        expect(res.statusCode, url).toBe(401);
      }

      await instance.close();
    });

    it("404s and reads nothing for an organization the caller is not in", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: { ...AUTH, "x-org-id": OTHER_ORG_ID },
      });

      expect(res.statusCode).toBe(404);
      expect(wallet.findMany).not.toHaveBeenCalled();
      expect(payment.findMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it("lets a member read the organization's payments", async () => {
      actAs(tenancy, "VIEWER");
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(wallet.findMany.mock.calls[0][0].where).toEqual({
        organizationId: ORG_ID,
        network: { in: ["BASE_SEPOLIA", "ETHEREUM_SEPOLIA"] },
      });

      await instance.close();
    });

    it("scopes the list to addresses the caller has proved they control", async () => {
      const instance = await app();

      await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: AUTH,
      });

      expect(wallet.findMany.mock.calls[0][0].where).toEqual({
        organizationId: ORG_ID,
        network: { in: ["BASE_SEPOLIA", "ETHEREUM_SEPOLIA"] },
      });
      const where = payment.findMany.mock.calls[0][0].where;
      expect(where.OR).toEqual([
        { payerAddress: MY_ADDRESS, network: "BASE_SEPOLIA" },
        { recipientAddress: MY_ADDRESS, network: "BASE_SEPOLIA" },
      ]);

      await instance.close();
    });

    it("filters to the active environment's networks", async () => {
      const instance = await app();

      await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: { ...AUTH, "x-environment": "production" },
      });
      expect(wallet.findMany.mock.calls[0][0].where.network).toEqual({
        in: ["BASE"],
      });
      expect(payment.findMany.mock.calls[0][0].where.network).toEqual({
        in: ["BASE"],
      });

      const outside = await instance.inject({
        method: "GET",
        url: "/me/payments?network=BASE",
        headers: AUTH,
      });
      expect(outside.json()).toMatchObject({ items: [], total: 0 });
      expect(payment.findMany).toHaveBeenCalledTimes(1);

      await instance.inject({
        method: "GET",
        url: "/me/payments/summary",
        headers: AUTH,
      });
      expect(payment.count.mock.calls.at(-1)?.[0].where.network).toEqual({
        in: ["BASE_SEPOLIA", "ETHEREUM_SEPOLIA"],
      });

      await instance.inject({
        method: "GET",
        url: `/me/payments/${PAYMENT_ID}`,
        headers: { ...AUTH, "x-environment": "production" },
      });
      expect(payment.findFirst.mock.calls[0][0].where.network).toEqual({
        in: ["BASE"],
      });

      await instance.close();
    });

    it("404s on an unknown environment", async () => {
      const instance = await app();

      for (const url of [
        "/me/payments",
        "/me/payments/summary",
        "/me/payments/stats",
        `/me/payments/${PAYMENT_ID}`,
      ]) {
        const res = await instance.inject({
          method: "GET",
          url,
          headers: { ...AUTH, "x-environment": "staging" },
        });
        expect(res.statusCode, url).toBe(404);
      }
      expect(wallet.findMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it("narrows the list to one of the caller's wallets", async () => {
      wallet.findMany.mockResolvedValue([
        { address: MY_ADDRESS, network: "BASE_SEPOLIA" },
        { address: OTHER_ADDRESS, network: "BASE_SEPOLIA" },
      ]);
      const instance = await app();

      await instance.inject({
        method: "GET",
        url: `/me/payments?wallet=${MY_ADDRESS}`,
        headers: AUTH,
      });

      expect(payment.findMany.mock.calls[0][0].where.OR).toEqual([
        { payerAddress: MY_ADDRESS, network: "BASE_SEPOLIA" },
        { recipientAddress: MY_ADDRESS, network: "BASE_SEPOLIA" },
      ]);

      await instance.close();
    });

    it("returns nothing for a wallet the caller does not own", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: `/me/payments?wallet=${OTHER_ADDRESS}`,
        headers: AUTH,
      });

      expect(res.json()).toMatchObject({ items: [], total: 0 });
      expect(payment.findMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it("flags rows that carry a core guarantee", async () => {
      payment.findMany.mockResolvedValue([
        storedPayment({ guaranteeSignature: "0xbeef" }),
        storedPayment({ id: "019fce62-6666-7000-8000-000000000000" }),
      ]);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: AUTH,
      });

      expect(
        res.json().items.map((row: { onCore: boolean }) => row.onCore),
      ).toEqual([true, false]);

      await instance.close();
    });

    it("returns nothing at all when the caller has no wallets", async () => {
      wallet.findMany.mockResolvedValue([]);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: AUTH,
      });

      expect(res.json()).toEqual({ items: [], total: 0, page: 1, limit: 20 });
      expect(payment.findMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it("narrows to one direction on request", async () => {
      const instance = await app();

      await instance.inject({
        method: "GET",
        url: "/me/payments?direction=sent",
        headers: AUTH,
      });
      expect(payment.findMany.mock.calls[0][0].where.OR).toEqual([
        { payerAddress: MY_ADDRESS, network: "BASE_SEPOLIA" },
      ]);

      payment.findMany.mockClear();
      await instance.inject({
        method: "GET",
        url: "/me/payments?direction=received",
        headers: AUTH,
      });
      expect(payment.findMany.mock.calls[0][0].where.OR).toEqual([
        { recipientAddress: MY_ADDRESS, network: "BASE_SEPOLIA" },
      ]);

      await instance.close();
    });

    it("labels each row with its direction for this caller", async () => {
      payment.findMany.mockResolvedValue([
        storedPayment({
          payerAddress: OTHER_ADDRESS,
          recipientAddress: MY_ADDRESS,
        }),
        storedPayment({
          id: "other",
          payerAddress: MY_ADDRESS,
          recipientAddress: OTHER_ADDRESS,
        }),
      ]);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: AUTH,
      });

      expect(
        res.json().items.map((p: { direction: string }) => p.direction),
      ).toEqual(["received", "sent"]);

      await instance.close();
    });

    it("serialises the amount as a string, not a mangled Decimal", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: AUTH,
      });

      expect(res.json().items[0].amount).toBe("0.010000000000000000");

      await instance.close();
    });

    it("never exposes the guarantee blobs", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments",
        headers: AUTH,
      });

      expect(payment.findMany.mock.calls[0][0].select).not.toHaveProperty(
        "guaranteeClaims",
      );
      expect(res.body).not.toContain("guaranteeClaims");
      expect(res.body).not.toContain("guaranteeSignature");

      await instance.close();
    });

    it("escapes LIKE wildcards in the search", async () => {
      const instance = await app();

      await instance.inject({
        method: "GET",
        url: "/me/payments?q=%25",
        headers: AUTH,
      });

      const or = payment.findMany.mock.calls[0][0].where.AND[0].OR;
      expect(or[0].payerAddress.contains).toBe("\\%");

      await instance.close();
    });

    it("rejects an unreachable page", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments?page=100000&limit=100",
        headers: AUTH,
      });

      expect(res.statusCode).toBe(400);

      await instance.close();
    });

    it("404s a payment that involves none of the caller's addresses", async () => {
      payment.findFirst.mockResolvedValue(null);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: `/me/payments/${PAYMENT_ID}`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(404);

      await instance.close();
    });

    it("routes /stats to the stats handler, not the :id one", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments/stats",
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toHaveProperty("months");
      expect(res.json()).toHaveProperty("received");
      expect(payment.findFirst).not.toHaveBeenCalled();

      await instance.close();
    });

    it("returns contiguous months, including empty ones", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments/stats?months=3",
        headers: AUTH,
      });

      const body = res.json();
      expect(body.months).toHaveLength(3);
      expect(body.received).toHaveLength(3);
      expect(body.sent).toHaveLength(3);
      expect(body.months).toEqual([...body.months].sort());

      await instance.close();
    });

    it("ranks the listings that earned and the agents that spent", async () => {
      vi.mocked(prisma.$queryRaw)
        .mockResolvedValueOnce([] as never)
        .mockResolvedValueOnce([] as never)
        .mockResolvedValueOnce([
          {
            id: "lst_1",
            name: "Weather",
            slug: "weather",
            count: 4n,
            assets: 1n,
            amount: "0.4",
            network: "BASE_SEPOLIA",
            asset_address: null,
          },
        ] as never)
        .mockResolvedValueOnce([
          {
            id: "agt_1",
            name: "Scout",
            slug: "scout",
            count: 2,
            assets: 2,
            amount: "102",
            network: "BASE_SEPOLIA",
            asset_address: CHECKSUMMED,
          },
        ] as never);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments/stats",
        headers: AUTH,
      });

      expect(res.json().topListings).toEqual([
        {
          id: "lst_1",
          name: "Weather",
          slug: "weather",
          settledCount: 4,
          amount: "0.4",
          network: "BASE_SEPOLIA",
          assetAddress: null,
        },
      ]);
      expect(res.json().topAgents).toEqual([
        {
          id: "agt_1",
          name: "Scout",
          slug: "scout",
          settledCount: 2,
          amount: null,
          network: null,
          assetAddress: null,
        },
      ]);

      await instance.close();
    });

    it("splits the summary by direction", async () => {
      payment.count.mockResolvedValue(3);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/payments/summary",
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toHaveProperty("sent");
      expect(res.json()).toHaveProperty("received");

      await instance.close();
    });
  });

  describe("API-key reporting", () => {
    it("rejects a missing or malformed key", async () => {
      const instance = await app();

      for (const headers of [
        undefined,
        { authorization: "nonsense" },
        { authorization: "Bearer " },
      ]) {
        const res = await instance.inject({
          method: "POST",
          url: "/v1/payments",
          headers,
          payload: signedReport(),
        });
        expect(res.statusCode).toBe(401);
      }

      await instance.close();
    });

    it("looks the key up by hash, never by plaintext", async () => {
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      const where = apiKey.findUnique.mock.calls[0][0].where;
      expect(where.hashedKey).toBe(hashSecret(API_KEY));
      expect(JSON.stringify(where)).not.toContain(API_KEY);

      await instance.close();
    });

    it("rejects a revoked or expired key, or one whose organization is gone", async () => {
      const instance = await app();

      for (const key of [
        storedKey({ revokedAt: new Date() }),
        storedKey({ expiresAt: new Date(Date.now() - 1000) }),
        storedKey({ organization: { deletedAt: new Date() } }),
        null,
      ]) {
        apiKey.findUnique.mockResolvedValue(key);
        const res = await instance.inject({
          method: "POST",
          url: "/v1/payments",
          headers: KEY_AUTH,
          payload: signedReport(),
        });
        expect(res.statusCode).toBe(401);
      }

      await instance.close();
    });

    it("files the payment against the key's organization, not a body field", async () => {
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({
          organizationId: "019fce62-dead-7000-8000-000000000000",
        }),
      });
      expect(
        payment.findUnique.mock.calls[0][0].where.organizationId_reqId
          .organizationId,
      ).toBe(OWNER_ID);
      expect(payment.create.mock.calls[0][0].data.organizationId).toBe(
        OWNER_ID,
      );

      await instance.close();
    });

    it("records the reporting key and counts the payment toward spend", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(201);
      expect(payment.create.mock.calls[0][0].data.apiKeyId).toBe("key_1");
      expect(countReportedPayment.mock.calls[0][0]).toMatchObject({
        id: PAYMENT_ID,
        network: "BASE_SEPOLIA",
        payerAddress: validReport().payerAddress.toLowerCase(),
      });

      await instance.close();
    });

    it("still answers when reconciliation fails", async () => {
      countReportedPayment.mockRejectedValue(new Error("db down"));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(201);

      await instance.close();
    });

    it("stores one spelling of a reqId however it is padded", async () => {
      const instance = await app();

      for (const reqId of ["0x00abc123", `0x${"0".repeat(58)}abc123`]) {
        await instance.inject({
          method: "POST",
          url: "/v1/payments",
          headers: KEY_AUTH,
          payload: signedReport({ reqId }),
        });
      }

      expect(
        payment.findUnique.mock.calls.map(
          (call) => call[0].where.organizationId_reqId.reqId,
        ),
      ).toEqual(["0xabc123", "0xabc123"]);
      expect(payment.create.mock.calls[0][0].data.reqId).toBe("0xabc123");

      await instance.close();
    });

    it("lower-cases the addresses it stores", async () => {
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ assetAddress: CHECKSUMMED }),
      });

      const written = payment.create.mock.calls[0][0].data;
      expect(written.payerAddress).toBe(OTHER_ADDRESS);
      expect(written.recipientAddress).toBe(MY_ADDRESS);
      expect(written.assetAddress).toBe(CHECKSUMMED.toLowerCase());

      await instance.close();
    });

    it("is idempotent on reqId: 201 the first time, 200 after", async () => {
      const instance = await app();

      const first = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });
      expect(first.statusCode).toBe(201);

      const { guaranteeClaims, guaranteeSignature } = signedReport();
      payment.findUnique
        .mockResolvedValueOnce(
          existingPayment({ guaranteeClaims, guaranteeSignature }),
        )
        .mockResolvedValueOnce(storedPayment());
      const second = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });
      expect(second.statusCode).toBe(200);

      expect(payment.create).toHaveBeenCalledTimes(1);
      expect(payment.updateMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it("refuses a replay that changes the amount of a reported payment", async () => {
      payment.findUnique.mockResolvedValueOnce(existingPayment());
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ amount: "1000" }),
      });

      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        error: "payment_conflict",
        issues: [{ path: "amount" }],
      });
      expect(payment.updateMany).not.toHaveBeenCalled();
      expect(payment.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("treats 0.01 and 0.010000 as the same amount", async () => {
      payment.findUnique
        .mockResolvedValueOnce(existingPayment())
        .mockResolvedValueOnce(storedPayment());
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ amount: "0.010000" }),
      });

      expect(res.statusCode).toBe(200);

      await instance.close();
    });

    it("records the coupon and credit the paywall applied", async () => {
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ couponCode: "welcome10", creditApplied: "4" }),
      });

      expect(payment.create.mock.calls[0][0].data).toMatchObject({
        couponCode: "WELCOME10",
        creditApplied: "4",
      });

      await instance.close();
    });

    it("rejects a malformed coupon code or credit amount", async () => {
      const instance = await app();

      for (const over of [
        { couponCode: "no spaces" },
        { creditApplied: "0" },
      ]) {
        const res = await instance.inject({
          method: "POST",
          url: "/v1/payments",
          headers: KEY_AUTH,
          payload: signedReport(over),
        });
        expect(res.statusCode, JSON.stringify(over)).toBe(400);
      }

      await instance.close();
    });

    it("redeems once the settled payment carries a coupon or credit", async () => {
      payment.create.mockResolvedValue(
        storedPayment({ couponCode: "WELCOME10" }),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ couponCode: "WELCOME10" }),
      });

      expect(res.statusCode).toBe(201);
      expect(redeemPaymentBenefits).toHaveBeenCalledWith(OWNER_ID, PAYMENT_ID);
      expect(res.json()).not.toHaveProperty("couponCode");

      await instance.close();
    });

    it("skips redemption while the payment is pending or already redeemed", async () => {
      const instance = await app();

      for (const over of [
        { status: "PENDING", couponCode: "WELCOME10" },
        { couponCode: "WELCOME10", redeemedAt: new Date() },
        {},
      ]) {
        payment.create.mockResolvedValueOnce(storedPayment(over));
        await instance.inject({
          method: "POST",
          url: "/v1/payments",
          headers: KEY_AUTH,
          payload: signedReport({ reqId: "0xabc124" }),
        });
      }

      expect(redeemPaymentBenefits).not.toHaveBeenCalled();

      await instance.close();
    });

    it("still records the payment when redemption fails", async () => {
      payment.create.mockResolvedValue(
        storedPayment({ creditApplied: { toFixed: () => "4" } }),
      );
      redeemPaymentBenefits.mockRejectedValue(new Error("serialization"));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ creditApplied: "4" }),
      });

      expect(res.statusCode).toBe(201);
      expect(redeemPaymentBenefits).toHaveBeenCalled();

      await instance.close();
    });

    it("matches a tiny stored amount that Decimal would print as 1e-8", async () => {
      const tiny = { toFixed: () => "0.00000001", toString: () => "1e-8" };
      payment.findUnique
        .mockResolvedValueOnce(existingPayment({ amount: tiny }))
        .mockResolvedValueOnce(storedPayment({ amount: tiny }));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ amount: "0.00000001" }),
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().amount).toBe("0.00000001");

      await instance.close();
    });

    it("refuses to move a final payment back to pending", async () => {
      payment.findUnique.mockResolvedValueOnce(existingPayment());
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ status: "PENDING" }),
      });

      expect(res.statusCode).toBe(409);
      expect(res.json().issues).toEqual([
        expect.objectContaining({ path: "status" }),
      ]);
      expect(payment.updateMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it("settles a pending payment, guarded on the status it read", async () => {
      payment.findUnique
        .mockResolvedValueOnce(
          existingPayment({ status: "PENDING", settledAt: null }),
        )
        .mockResolvedValueOnce(storedPayment());
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ status: "SETTLED", txHash: "0xfeed" }),
      });

      expect(res.statusCode).toBe(200);
      const [call] = payment.updateMany.mock.calls;
      expect(call[0].where).toEqual({ id: PAYMENT_ID, status: "PENDING" });
      expect(call[0].data).toMatchObject({
        status: "SETTLED",
        txHash: "0xfeed",
        reconciliationState: "PENDING",
        reconcileAttempts: 0,
        reconcileError: null,
      });
      expect(call[0].data.settledAt).toBeInstanceOf(Date);
      expect(call[0].data.reconcileAfter).toBeInstanceOf(Date);

      await instance.close();
    });

    it("only fills gaps on a final payment, never overwrites", async () => {
      payment.findUnique
        .mockResolvedValueOnce(
          existingPayment({
            description: "original",
            guaranteeClaims: signedReport().guaranteeClaims,
            guaranteeSignature: signedReport().guaranteeSignature,
          }),
        )
        .mockResolvedValueOnce(storedPayment());
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ txHash: "0xfeed", description: "rewritten" }),
      });

      expect(res.statusCode).toBe(200);
      expect(payment.updateMany.mock.calls[0][0].data).toEqual({
        txHash: "0xfeed",
      });

      await instance.close();
    });

    it("re-reads instead of failing when a concurrent first report wins", async () => {
      payment.create.mockRejectedValueOnce(
        Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
      );
      payment.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(existingPayment())
        .mockResolvedValueOnce(storedPayment());
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(200);
      expect(payment.create).toHaveBeenCalledTimes(1);

      await instance.close();
    });

    it("rejects a resource that is not an http(s) URL", async () => {
      const instance = await app();

      for (const resource of [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
      ]) {
        const res = await instance.inject({
          method: "POST",
          url: "/v1/payments",
          headers: KEY_AUTH,
          payload: signedReport({ resource }),
        });
        expect(res.statusCode).toBe(400);
      }
      expect(payment.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("keeps the amount an exact decimal string", async () => {
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ amount: "0.000000000000000001" }),
      });

      expect(payment.create.mock.calls[0][0].data.amount).toBe(
        "0.000000000000000001",
      );

      await instance.close();
    });

    it("rejects an amount sent as a JSON number", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ amount: 0.01 }),
      });

      expect(res.statusCode).toBe(400);

      await instance.close();
    });

    it("refuses a payment from an address to itself", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({
          recipientAddress: signedReport().payerAddress,
        }),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0].path).toBe("recipientAddress");

      await instance.close();
    });

    it("requires a reason when the status is FAILED", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ status: "FAILED" }),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0].path).toBe("failureReason");

      await instance.close();
    });

    it("only stamps settledAt for a settled payment", async () => {
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ status: "PENDING" }),
      });
      expect(payment.create.mock.calls[0][0].data.settledAt).toBeNull();

      payment.create.mockClear();
      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ status: "SETTLED" }),
      });
      expect(payment.create.mock.calls[0][0].data.settledAt).toBeInstanceOf(
        Date,
      );

      await instance.close();
    });

    it("refuses a recipient that is not one of the key owner's wallets", async () => {
      wallet.findFirst.mockResolvedValue(null);
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0].path).toBe("recipientAddress");
      expect(wallet.findFirst.mock.calls[0][0].where).toEqual({
        organizationId: OWNER_ID,
        address: MY_ADDRESS,
        network: "BASE_SEPOLIA",
      });
      expect(payment.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it.each([
      ["paused", { status: "PAUSED", role: "BOTH" }],
      ["retired", { status: "RETIRED", role: "RECIPIENT" }],
      ["payer-only", { status: "ACTIVE", role: "PAYER" }],
    ])("refuses a new payment into a %s wallet", async (_, recipient) => {
      wallet.findFirst.mockResolvedValue(recipient);
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0]).toEqual({
        path: "recipientAddress",
        message: "is not an active wallet that receives payments",
      });
      expect(payment.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("still settles a payment accepted before its wallet was paused", async () => {
      wallet.findFirst.mockResolvedValue({ status: "PAUSED", role: "BOTH" });
      const { guaranteeClaims, guaranteeSignature } = signedReport();
      payment.findUnique
        .mockResolvedValueOnce({ id: PAYMENT_ID })
        .mockResolvedValueOnce(
          existingPayment({
            status: "PENDING",
            guaranteeClaims,
            guaranteeSignature,
          }),
        )
        .mockResolvedValueOnce(storedPayment());
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(200);
      expect(payment.findUnique.mock.calls[0][0].where).toEqual({
        organizationId_reqId: { organizationId: OWNER_ID, reqId: "0xabc123" },
      });
      expect(payment.updateMany.mock.calls[0][0].data).toMatchObject({
        status: "SETTLED",
      });

      await instance.close();
    });

    it("refuses a listing slug that is not the key owner's", async () => {
      apiListing.findFirst.mockResolvedValue(null);
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ listingSlug: "someone-elses" }),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0].path).toBe("listingSlug");

      await instance.close();
    });

    it("attributes a payment to the key owner's listing", async () => {
      apiListing.findFirst.mockResolvedValue({ id: "listing_1" });
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ listingSlug: "credit-limits" }),
      });

      expect(apiListing.findFirst.mock.calls[0][0].where).toMatchObject({
        organizationId: OWNER_ID,
        environmentId: SANDBOX_ENV_ID,
        slug: "credit-limits",
        deletedAt: null,
      });
      expect(payment.create.mock.calls[0][0].data.listingId).toBe("listing_1");

      await instance.close();
    });

    it("pins a listing key's payment to that listing", async () => {
      apiKey.findUnique.mockResolvedValue(
        storedKey({ listingId: "listing_1" }),
      );
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(apiListing.findFirst).not.toHaveBeenCalled();
      expect(payment.create.mock.calls[0][0].data.listingId).toBe("listing_1");

      await instance.close();
    });

    it("refuses a listing key reporting against another listing", async () => {
      apiKey.findUnique.mockResolvedValue(
        storedKey({ listingId: "listing_1" }),
      );
      apiListing.findFirst.mockResolvedValue({ id: "listing_2" });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ listingSlug: "other-listing" }),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0]).toEqual({
        path: "listingSlug",
        message: "does not match this key",
      });
      expect(payment.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("pins an agent key's payment to that agent", async () => {
      apiKey.findUnique.mockResolvedValue(storedKey({ agentId: "agent_1" }));
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(agent.findFirst).not.toHaveBeenCalled();
      expect(payment.create.mock.calls[0][0].data.agentId).toBe("agent_1");

      await instance.close();
    });

    it("records that the key was used", async () => {
      const instance = await app();

      await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(apiKey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "key_1" } }),
      );

      await instance.close();
    });

    it("records the payment under the key's organization", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(201);
      expect(payment.create.mock.calls[0][0].data).toMatchObject({
        organizationId: OWNER_ID,
      });

      await instance.close();
    });

    it("refuses a payment on a network outside the key's environment", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport({ network: "BASE" }),
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe("environment_mismatch");
      expect(payment.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("refuses a key without the PAYMENTS_WRITE scope", async () => {
      apiKey.findUnique.mockResolvedValue(
        storedKey({ scopes: ["CUSTOMERS_READ"] }),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({
        error: "insufficient_scope",
        scope: "PAYMENTS_WRITE",
      });
      expect(payment.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("does not accept a session token in place of an API key", async () => {
      apiKey.findUnique.mockResolvedValue(null);
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: AUTH,
        payload: signedReport(),
      });

      expect(res.statusCode).toBe(401);

      await instance.close();
    });
  });

  describe("4mica core verification", () => {
    // A real operator key: the mocked core client verifies receipts with the
    // SDK's own ECDSA check, so these tests sign and forge genuine receipts.
    const OPERATOR = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const IMPOSTOR = privateKeyToAccount(`0x${"22".repeat(32)}`);
    const REGISTRY = guaranteeRegistryDomain(
      84532,
      "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    );

    type GuaranteeFields = Partial<ConstructorParameters<typeof Guarantee>[0]>;

    const coreGuarantee = (over: GuaranteeFields = {}) =>
      new Guarantee({
        cycleId: 7n,
        reqId: 0xabc123n,
        client: "0x3D8E1f5a7c9B2D4E6a8C0F2B4D6E8A1c3F5B7D09",
        recipient: "0x6c5CC69E4C4863DbC3439Ab2673806ea7715eBD5",
        asset: zeroAddress,
        amount: 10_000n,
        timestamp: 1_760_000_000,
        ...over,
      });

    const signedReceipt = async (
      over: GuaranteeFields = {},
      signer = OPERATOR,
    ) => {
      const guarantee = coreGuarantee(over);
      return {
        guaranteeClaims: guarantee.receiptBytes(),
        guaranteeSignature: await signer.sign({
          hash: guarantee.signingDigest(REGISTRY),
        }),
      };
    };

    const report = async (payload: Record<string, unknown>) => {
      const instance = await app();
      const res = await instance.inject({
        method: "POST",
        url: "/v1/payments",
        headers: KEY_AUTH,
        payload: validReport({ amount: "10000", ...payload }),
      });
      await instance.close();
      return res;
    };

    beforeEach(() => {
      getCoreClient.mockResolvedValue({
        payment: { verifyGuarantee },
        rpc: { getSupportedTokens },
        publicParams: { chainId: 84532 },
      });
      verifyGuarantee.mockImplementation((receipt: GuaranteeReceipt) =>
        verifyGuaranteeReceipt(receipt, REGISTRY, OPERATOR.address),
      );
      getSupportedTokens.mockResolvedValue({
        chainId: 84532,
        tokens: [{ symbol: "USDC", address: CHECKSUMMED, decimals: 6 }],
      });
    });

    it("records a payment whose receipt verifies and matches", async () => {
      const receipt = await signedReceipt();

      const res = await report(receipt);

      expect(res.statusCode).toBe(201);
      expect(verifyGuarantee).toHaveBeenCalledWith(
        new GuaranteeReceipt(
          receipt.guaranteeClaims,
          receipt.guaranteeSignature,
        ),
      );
      expect(payment.create.mock.calls[0][0].data).toMatchObject(receipt);
    });

    it("accepts the receipt in core's unprefixed hex and stores it prefixed", async () => {
      const receipt = await signedReceipt();

      const res = await report({
        guaranteeClaims: receipt.guaranteeClaims.slice(2),
        guaranteeSignature: receipt.guaranteeSignature.slice(2),
      });

      expect(res.statusCode).toBe(201);
      expect(verifyGuarantee).toHaveBeenCalledWith(
        new GuaranteeReceipt(
          receipt.guaranteeClaims,
          receipt.guaranteeSignature,
        ),
      );
      expect(payment.create.mock.calls[0][0].data).toMatchObject(receipt);
    });

    it("requires the receipt once core is configured", async () => {
      const res = await report({});

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0].path).toBe("guaranteeClaims");
      expect(payment.create).not.toHaveBeenCalled();
    });

    it("requires the operator signature alongside the receipt", async () => {
      const { guaranteeClaims } = await signedReceipt();

      const res = await report({ guaranteeClaims });

      expect(res.statusCode).toBe(400);
      expect(res.json().issues[0].path).toBe("guaranteeSignature");
      expect(payment.create).not.toHaveBeenCalled();
    });

    it.each([
      [
        "signed by a key that is not core's operator",
        () => signedReceipt({}, IMPOSTOR),
      ],
      [
        "whose guarantee was altered after signing",
        async () => ({
          ...(await signedReceipt()),
          guaranteeClaims: coreGuarantee({ amount: 1n }).receiptBytes(),
        }),
      ],
      [
        "that does not decode as a guarantee",
        async () => ({
          ...(await signedReceipt()),
          guaranteeClaims: "0xc1a1",
        }),
      ],
      [
        "whose signature is not 65 bytes",
        async () => ({
          ...(await signedReceipt()),
          guaranteeSignature: "0x5157",
        }),
      ],
    ])("rejects a receipt %s", async (_, receipt) => {
      const res = await report(await receipt());

      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({
        error: "invalid_guarantee",
        issues: [{ path: "guaranteeSignature" }],
      });
      expect(payment.create).not.toHaveBeenCalled();
    });

    it.each<[string, GuaranteeFields]>([
      ["amount", { amount: 99n }],
      ["payerAddress", { client: MY_ADDRESS }],
      ["recipientAddress", { recipient: OTHER_ADDRESS }],
      ["reqId", { reqId: 1n }],
      ["assetAddress", { asset: CHECKSUMMED }],
    ])("rejects a report whose %s disagrees with the guarantee", async (field, over) => {
      const res = await report(await signedReceipt(over));

      expect(res.statusCode).toBe(422);
      expect(res.json().issues[0].path).toBe(field);
      expect(payment.create).not.toHaveBeenCalled();
    });

    it("accepts a whole amount written with trailing zero decimals", async () => {
      const res = await report({
        ...(await signedReceipt()),
        amount: "10000.000",
      });

      expect(res.statusCode).toBe(201);
    });

    it("accepts the amount in display units of the native asset", async () => {
      const res = await report({
        ...(await signedReceipt({ amount: 10_000_000_000_000_000n })),
        amount: "0.01",
      });

      expect(res.statusCode).toBe(201);
    });

    it("stores the guaranteed amount in display units when it was reported in base units", async () => {
      const res = await report({
        ...(await signedReceipt({ amount: 10_000_000_000_000_000n })),
        amount: "10000000000000000",
      });

      expect(res.statusCode).toBe(201);
      expect(payment.create.mock.calls[0][0].data.amount).toBe("0.01");
    });

    it("reads an ERC-20's decimals from core to check a display amount", async () => {
      const res = await report({
        ...(await signedReceipt({ asset: CHECKSUMMED, amount: 1_500_000n })),
        assetAddress: CHECKSUMMED,
        amount: "1.5",
      });

      expect(res.statusCode).toBe(201);
      expect(getSupportedTokens).toHaveBeenCalledTimes(1);
    });

    it("answers 503 when core cannot be reached", async () => {
      getCoreClient.mockRejectedValue(new Error("ECONNREFUSED"));

      const res = await report(await signedReceipt());

      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe("core_unavailable");
    });

    it("refuses a receipt core signed on another chain than the reported network", async () => {
      const res = await report({
        ...(await signedReceipt()),
        network: "ETHEREUM_SEPOLIA",
      });

      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({
        error: "invalid_guarantee",
        issues: [{ path: "network" }],
      });
      expect(verifyGuarantee).not.toHaveBeenCalled();
      expect(getSupportedTokens).not.toHaveBeenCalled();
      expect(payment.create).not.toHaveBeenCalled();
    });

    it("refuses a production report verified by a testnet core", async () => {
      apiKey.findUnique.mockResolvedValue(
        storedKey({
          environment: { kind: "PRODUCTION" },
          environmentId: "019fce62-0000-7000-8000-0000000000e2",
        }),
      );

      const res = await report({ ...(await signedReceipt()), network: "BASE" });

      expect(res.statusCode).toBe(422);
      expect(res.json().issues[0].path).toBe("network");
      expect(payment.create).not.toHaveBeenCalled();
    });

    it("refuses a sandbox key reporting a production network before asking core", async () => {
      const res = await report({ ...(await signedReceipt()), network: "BASE" });

      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe("environment_mismatch");
      expect(getCoreClient).not.toHaveBeenCalled();
    });

    it("reads token decimals only from the core of the reported network", async () => {
      getCoreClient.mockResolvedValue({
        payment: { verifyGuarantee },
        rpc: { getSupportedTokens },
        publicParams: { chainId: 11155111 },
      });

      const res = await report({
        ...(await signedReceipt({ asset: CHECKSUMMED, amount: 1_500_000n })),
        assetAddress: CHECKSUMMED,
        amount: "1.5",
      });

      expect(res.statusCode).toBe(422);
      expect(res.json().issues[0].path).toBe("network");
      expect(getSupportedTokens).not.toHaveBeenCalled();
    });

    it("refuses a non-failed payment with 503 when core is not configured", async () => {
      getCoreClient.mockResolvedValue(null);

      for (const status of ["SETTLED", "PENDING"]) {
        const res = await report({ ...(await signedReceipt()), status });

        expect(res.statusCode).toBe(503);
        expect(res.json().error).toBe("core_unavailable");
      }
      expect(payment.create).not.toHaveBeenCalled();
      expect(payment.updateMany).not.toHaveBeenCalled();
      expect(countReportedPayment).not.toHaveBeenCalled();
      expect(redeemPaymentBenefits).not.toHaveBeenCalled();
    });

    it("still records a failed payment when core is not configured", async () => {
      getCoreClient.mockResolvedValue(null);

      const res = await report({ status: "FAILED", failureReason: "declined" });

      expect(res.statusCode).toBe(201);
      expect(payment.create).toHaveBeenCalledTimes(1);
    });

    it("answers 503 instead of hanging when core does not answer", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        getSupportedTokens.mockReturnValue(new Promise(() => {}));
        const receipt = await signedReceipt({
          asset: CHECKSUMMED,
          amount: 1_500_000n,
        });

        const pending = report({
          ...receipt,
          assetAddress: CHECKSUMMED,
          amount: "1.5",
        });
        let settled: Awaited<typeof pending> | undefined;
        void pending.then((res) => {
          settled = res;
        });
        for (let step = 0; step < 20 && !settled; step += 1) {
          await vi.advanceTimersByTimeAsync(1_000);
        }
        const res = await pending;

        expect(res.statusCode).toBe(503);
        expect(payment.create).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("stores a failed payment's base-unit amount in display units when it carries a receipt", async () => {
      const res = await report({
        ...(await signedReceipt({ amount: 10_000_000_000_000_000n })),
        amount: "10000000000000000",
        status: "FAILED",
        failureReason: "declined",
      });

      expect(res.statusCode).toBe(201);
      expect(payment.create.mock.calls[0][0].data.amount).toBe("0.01");
    });

    it("fails a pending payment reported in display units with the same amount in base units", async () => {
      payment.findUnique
        .mockResolvedValueOnce(existingPayment({ status: "PENDING" }))
        .mockResolvedValueOnce(storedPayment({ status: "FAILED" }));

      const res = await report({
        amount: "10000000000000000",
        status: "FAILED",
        failureReason: "declined",
      });

      expect(res.statusCode).toBe(200);
      expect(payment.updateMany.mock.calls[0][0].data).toMatchObject({
        status: "FAILED",
      });
      expect(payment.updateMany.mock.calls[0][0].data).not.toHaveProperty(
        "amount",
      );
    });

    it("rewrites a row stored in base units once a verified report names it", async () => {
      payment.findUnique
        .mockResolvedValueOnce(
          existingPayment({
            status: "PENDING",
            amount: { toFixed: () => "10000000000000000" },
          }),
        )
        .mockResolvedValueOnce(storedPayment());

      const res = await report({
        ...(await signedReceipt({ amount: 10_000_000_000_000_000n })),
        amount: "0.01",
      });

      expect(res.statusCode).toBe(200);
      expect(payment.updateMany.mock.calls[0][0].data).toMatchObject({
        amount: "0.01",
        status: "SETTLED",
      });
    });

    it("re-queues reconciliation when a verified report corrects a settled row's amount", async () => {
      payment.findUnique
        .mockResolvedValueOnce(
          existingPayment({ amount: { toFixed: () => "10000000000000000" } }),
        )
        .mockResolvedValueOnce(storedPayment());

      const res = await report({
        ...(await signedReceipt({ amount: 10_000_000_000_000_000n })),
        amount: "0.01",
      });

      expect(res.statusCode).toBe(200);
      const data = payment.updateMany.mock.calls[0][0].data;
      expect(data).toMatchObject({
        amount: "0.01",
        reconciliationState: "PENDING",
        reconcileAttempts: 0,
        reconcileError: null,
      });
      expect(data).not.toHaveProperty("status");
      expect(data.reconcileAfter).toBeInstanceOf(Date);
    });

    it("leaves reconciliation alone when a report only fills in details", async () => {
      const receipt = await signedReceipt();
      payment.findUnique
        .mockResolvedValueOnce(
          existingPayment({
            ...receipt,
            amount: { toFixed: () => "0.00000000000001" },
          }),
        )
        .mockResolvedValueOnce(storedPayment());

      const res = await report({ ...receipt, txHash: "0xfeed" });

      expect(res.statusCode).toBe(200);
      expect(payment.updateMany.mock.calls[0][0].data).toEqual({
        txHash: "0xfeed",
      });
    });

    it("still refuses a different amount once units are accounted for", async () => {
      payment.findUnique.mockResolvedValueOnce(
        existingPayment({ status: "PENDING" }),
      );

      const res = await report({
        amount: "20000000000000000",
        status: "FAILED",
        failureReason: "declined",
      });

      expect(res.statusCode).toBe(409);
      expect(res.json().issues[0].path).toBe("amount");
    });

    it("does not ask for a receipt on a failed payment", async () => {
      const res = await report({ status: "FAILED", failureReason: "declined" });

      expect(res.statusCode).toBe(201);
      expect(verifyGuarantee).not.toHaveBeenCalled();
    });
  });
});

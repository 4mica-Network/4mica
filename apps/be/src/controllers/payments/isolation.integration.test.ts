import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.INTEGRATION_DATABASE_URL;

type Db = typeof import("@4mica/db");
type Payments = typeof import("./repository");

describe.skipIf(!url)(
  "cross-network payment isolation on real Postgres",
  () => {
    let db: Db["prisma"];
    let payments: Payments;
    const orgs: string[] = [];
    const shared = `0x${randomBytes(20).toString("hex")}`;
    const stranger = `0x${randomBytes(20).toString("hex")}`;
    let orgA: string;
    let orgB: string;
    const ids: Record<string, string> = {};

    const listQuery = {
      page: 1,
      limit: 50,
      direction: "all",
      sort: "-createdAt",
    } as const;

    beforeAll(async () => {
      if (!url) {
        return;
      }
      process.env.DATABASE_URL = url;
      db = (await import("@4mica/db")).prisma;
      payments = await import("./repository");

      const org = async (network: "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA") => {
        const created = await db.organization.create({ data: { name: "it" } });
        orgs.push(created.id);
        await db.wallet.create({
          data: {
            organizationId: created.id,
            label: "shared",
            address: shared,
            network,
            verifiedAt: new Date(),
            verifiedChainId: 1,
          },
        });
        return created.id;
      };
      orgA = await org("BASE_SEPOLIA");
      orgB = await org("ETHEREUM_SEPOLIA");

      const pay = async (
        key: string,
        orgId: string,
        network: "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA",
        payer: string,
        recipient: string,
      ) => {
        const row = await db.payment.create({
          data: {
            organizationId: orgId,
            reqId: `0x${randomBytes(8).toString("hex")}`,
            payerAddress: payer,
            recipientAddress: recipient,
            network,
            amount: "1",
            status: "SETTLED",
            settledAt: new Date(),
          },
        });
        ids[key] = row.id;
      };
      await pay("aBaseIn", orgA, "BASE_SEPOLIA", stranger, shared);
      await pay("bEthIn", orgB, "ETHEREUM_SEPOLIA", stranger, shared);
      await pay("bEthOut", orgB, "ETHEREUM_SEPOLIA", shared, stranger);
    });

    afterAll(async () => {
      if (!db) {
        return;
      }
      await db.payment.deleteMany({ where: { organizationId: { in: orgs } } });
      await db.apiListing.deleteMany({
        where: { organizationId: { in: orgs } },
      });
      await db.environment.deleteMany({
        where: { organizationId: { in: orgs } },
      });
      await db.wallet.deleteMany({ where: { organizationId: { in: orgs } } });
      await db.organization.deleteMany({ where: { id: { in: orgs } } });
      await db.$disconnect();
    });

    it("lists only the payments on the networks each org registered the address on", async () => {
      const a = await payments.listPayments(orgA, "SANDBOX", listQuery);
      const b = await payments.listPayments(orgB, "SANDBOX", listQuery);

      expect(a.items.map((p) => p.id)).toEqual([ids.aBaseIn]);
      expect(a.total).toBe(1);
      expect(new Set(b.items.map((p) => p.id))).toEqual(
        new Set([ids.bEthIn, ids.bEthOut]),
      );
    });

    it("labels direction from the wallet on that network", async () => {
      const b = await payments.listPayments(orgB, "SANDBOX", listQuery);
      const direction = Object.fromEntries(
        b.items.map((p) => [p.id, p.direction]),
      );

      expect(direction[ids.bEthIn]).toBe("received");
      expect(direction[ids.bEthOut]).toBe("sent");
    });

    it("hides another network's payment from the detail view", async () => {
      expect(await payments.getPayment(orgA, "SANDBOX", ids.bEthIn)).toBeNull();
      expect((await payments.getPayment(orgB, "SANDBOX", ids.bEthIn))?.id).toBe(
        ids.bEthIn,
      );
    });

    it("summarises only the org's own network", async () => {
      const a = await payments.paymentSummary(orgA, "SANDBOX");

      expect(a.received.count).toBe(1);
      expect(a.sent.count).toBe(0);
      expect(a.received.volume).toEqual([
        { assetAddress: null, network: "BASE_SEPOLIA", amount: "1" },
      ]);
    });

    it("keeps monthly statistics to the org's own network", async () => {
      const a = await payments.paymentStats(orgA, "SANDBOX", 1);
      const b = await payments.paymentStats(orgB, "SANDBOX", 1);

      expect(a.received[0]).toMatchObject({ settledCount: 1 });
      expect(a.sent[0]).toMatchObject({ settledCount: 0 });
      expect(b.received[0]).toMatchObject({ settledCount: 1 });
      expect(b.sent[0]).toMatchObject({ settledCount: 1 });
    });

    it("ranks by count and never adds amounts of different assets", async () => {
      const env = await db.environment.create({
        data: { organizationId: orgA, kind: "SANDBOX" },
      });
      const foreignEnv = await db.environment.create({
        data: { organizationId: orgB, kind: "SANDBOX" },
      });
      const listing = (organizationId: string, environmentId: string) =>
        db.apiListing.create({
          data: {
            organizationId,
            environmentId,
            slug: `l-${randomBytes(4).toString("hex")}`,
            name: "listing",
          },
        });
      const mixed = await listing(orgA, env.id);
      const single = await listing(orgA, env.id);
      const foreign = await listing(orgB, foreignEnv.id);
      const usdc = `0x${randomBytes(20).toString("hex")}`;
      const earn = (listingId: string, amount: string, asset: string | null) =>
        db.payment.create({
          data: {
            organizationId: orgA,
            listingId,
            reqId: `0x${randomBytes(8).toString("hex")}`,
            payerAddress: stranger,
            recipientAddress: shared,
            network: "BASE_SEPOLIA",
            assetAddress: asset,
            amount,
            status: "SETTLED",
          },
        });
      await earn(mixed.id, "100", usdc);
      await earn(mixed.id, "2", null);
      await earn(mixed.id, "3", null);
      await earn(single.id, "100", usdc);
      await earn(foreign.id, "1", null);

      const { topListings } = await payments.paymentStats(orgA, "SANDBOX", 1);

      expect(topListings).toEqual([
        expect.objectContaining({
          id: mixed.id,
          settledCount: 3,
          amount: null,
          network: null,
          assetAddress: null,
        }),
        expect.objectContaining({
          id: single.id,
          settledCount: 1,
          amount: "100",
          network: "BASE_SEPOLIA",
          assetAddress: usdc,
        }),
      ]);
    });

    it("honours an explicit network filter", async () => {
      const a = await payments.listPayments(orgA, "SANDBOX", {
        ...listQuery,
        network: "ETHEREUM_SEPOLIA",
      });

      expect(a.items).toEqual([]);
    });

    it("keeps sandbox payments out of production", async () => {
      const a = await payments.listPayments(orgA, "PRODUCTION", listQuery);

      expect(a.items).toEqual([]);
      expect(await payments.getPayment(orgA, "PRODUCTION", ids.aBaseIn)).toBe(
        null,
      );
    });
  },
);

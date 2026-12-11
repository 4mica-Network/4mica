import { describe, expect, it } from "vitest";
import { Asset } from "@/client/model";
import {
  GracePeriodNotElapsedError,
  NoWithdrawalRequestedError,
} from "@/errors";
import {
  cancelWithdrawal,
  finalizeWithdrawal,
  pendingWithdrawals,
  requestWithdrawal,
} from "@/facade/withdraw";
import {
  fakeClient,
  fakeGateway,
  fakeSession,
  SELLER,
  TX_HASH,
  USDC,
  USDT,
  USER,
} from "./helpers/facade";

const nowSecs = () => BigInt(Math.floor(Date.now() / 1000));
const HOUR = 3600n;

interface Request {
  asset: string;
  amount: bigint;
  requestedSecsAgo: bigint;
  gracePeriod?: bigint;
}

function treasury(requests: Request[]) {
  const stored = new Map(
    requests.map((r) => [
      r.asset.toLowerCase(),
      {
        timestamp: r.amount === 0n ? 0n : nowSecs() - r.requestedSecsAgo,
        amount: r.amount,
        gracePeriod: r.amount === 0n ? 0n : (r.gracePeriod ?? HOUR),
      },
    ]),
  );
  return fakeGateway({
    getUserAssets: async () =>
      requests.map((r) => ({
        asset: r.asset,
        collateral: r.amount,
        withdrawalRequestAmount: r.amount,
        withdrawalRequestTimestamp: stored.get(r.asset.toLowerCase())
          ?.timestamp,
      })),
    withdrawalRequest: async (asset: string) =>
      stored.get(asset.toLowerCase()) ?? {
        timestamp: 0n,
        amount: 0n,
        gracePeriod: 0n,
      },
    withdrawalGracePeriod: async () => 60n,
  });
}

describe("FourMica withdrawals", () => {
  it("requests in base units of the named asset", async () => {
    const fake = fakeClient();
    const result = await requestWithdrawal(fakeSession(fake), "2 USDC");
    expect(fake.client.withdraw.request).toHaveBeenCalledWith(
      Asset.erc20(USDC),
      2_000_000n,
    );
    expect(result).toMatchObject({
      txHash: TX_HASH,
      asset: { symbol: "USDC" },
      network: "eip155:84532",
    });
  });

  it("names the recipient when asked to pay someone else", async () => {
    const fake = fakeClient();
    const result = await requestWithdrawal(fakeSession(fake), "2 USDC", SELLER);
    expect(fake.client.withdraw.requestTo).toHaveBeenCalledWith(
      Asset.erc20(USDC),
      2_000_000n,
      SELLER,
    );
    expect(fake.client.withdraw.request).not.toHaveBeenCalled();
    expect(result.recipient).toBe(SELLER);
  });

  it("reports no recipient for a withdrawal to the wallet itself", async () => {
    const result = await requestWithdrawal(fakeSession(), "2 USDC");
    expect("recipient" in result).toBe(false);
  });

  it("withdraws native ETH by symbol", async () => {
    const fake = fakeClient();
    await requestWithdrawal(fakeSession(fake), "0.5 ETH");
    expect(fake.client.withdraw.request).toHaveBeenCalledWith(
      Asset.native(),
      5n * 10n ** 17n,
    );
  });

  it("cancels by asset", async () => {
    const fake = fakeClient();
    await cancelWithdrawal(fakeSession(fake), "usdc");
    expect(fake.client.withdraw.cancel).toHaveBeenCalledWith(Asset.erc20(USDC));
  });

  it("lists pending requests with when they become ready", async () => {
    const unlisted = "0x3333333333333333333333333333333333333333";
    const fake = fakeClient({
      gateway: treasury([
        { asset: USDC, amount: 2_000_000n, requestedSecsAgo: 2n * HOUR },
        { asset: unlisted, amount: 42n, requestedSecsAgo: 60n },
        { asset: USDT, amount: 0n, requestedSecsAgo: 0n },
      ]),
    });
    const [usdc, other, ...rest] = await pendingWithdrawals(fakeSession(fake));
    expect(rest).toEqual([]);
    expect(usdc).toMatchObject({
      asset: { symbol: "USDC" },
      amount: "2",
      amountRaw: 2_000_000n,
      ready: true,
    });
    expect(usdc.readyAt.getTime() - usdc.requestedAt.getTime()).toBe(3_600_000);
    expect(usdc.recipient).toBe(USER);
    expect(other).toMatchObject({
      asset: { symbol: unlisted, decimals: 0 },
      amount: "42",
      ready: false,
    });
  });

  it("says where a pending request pays when it named a recipient", async () => {
    const gateway = treasury([
      { asset: USDC, amount: 2_000_000n, requestedSecsAgo: 60n },
    ]);
    gateway.withdrawalRecipient.mockResolvedValue(SELLER);
    const [usdc] = await pendingWithdrawals(
      fakeSession(fakeClient({ gateway })),
    );
    expect(gateway.withdrawalRecipient).toHaveBeenCalledWith(USDC);
    expect(usdc.recipient).toBe(SELLER);
  });

  it("waits out the grace period stored with the request, not the current one", async () => {
    const fake = fakeClient({
      gateway: treasury([
        {
          asset: USDC,
          amount: 2_000_000n,
          requestedSecsAgo: 2n * HOUR,
          gracePeriod: 24n * HOUR,
        },
      ]),
    });
    const [usdc] = await pendingWithdrawals(fakeSession(fake));
    expect(usdc.ready).toBe(false);
    expect(usdc.readyAt.getTime() - usdc.requestedAt.getTime()).toBe(
      86_400_000,
    );
    await expect(finalizeWithdrawal(fakeSession(fake), "USDC")).rejects.toThrow(
      GracePeriodNotElapsedError,
    );
    expect(fake.client.withdraw.finalize).not.toHaveBeenCalled();
  });

  it("says when an early finalize will be possible instead of reverting", async () => {
    const fake = fakeClient({
      gateway: treasury([
        { asset: USDC, amount: 2_000_000n, requestedSecsAgo: 60n },
      ]),
    });
    await expect(finalizeWithdrawal(fakeSession(fake), "USDC")).rejects.toThrow(
      GracePeriodNotElapsedError,
    );
    await expect(finalizeWithdrawal(fakeSession(fake), "USDC")).rejects.toThrow(
      /can be finalized from \d{4}-/,
    );
    expect(fake.client.withdraw.finalize).not.toHaveBeenCalled();
  });

  it("refuses to finalize when nothing was requested", async () => {
    await expect(finalizeWithdrawal(fakeSession(), "USDC")).rejects.toThrow(
      NoWithdrawalRequestedError,
    );
  });

  it("finalizes once the grace period has ended", async () => {
    const fake = fakeClient({
      gateway: treasury([
        { asset: USDC, amount: 2_000_000n, requestedSecsAgo: 2n * HOUR },
      ]),
    });
    await finalizeWithdrawal(fakeSession(fake), "USDC");
    expect(fake.client.withdraw.finalize).toHaveBeenCalledWith(
      Asset.erc20(USDC),
    );
  });
});

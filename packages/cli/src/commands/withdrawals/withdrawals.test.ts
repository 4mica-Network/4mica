import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "../../test/run.js";
import { pinJson } from "../../test/shape.js";
import WithdrawalsCancel from "./cancel.js";
import WithdrawalsFinalize from "./finalize.js";
import Withdrawals from "./index.js";
import WithdrawalsRequest from "./request.js";

const USDC = { symbol: "USDC", address: "0xToken", decimals: 6 };
const sent = {
  txHash: "0xsent",
  route: "gasless",
  asset: USDC,
  network: "eip155:84532",
  explorerUrl: "https://sepolia.basescan.org/tx/0xsent",
};
const WALLET = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A";
const OTHER = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const deposited = vi.fn();
const client = {
  address: WALLET,
  withdraw: vi.fn(),
  finalizeWithdrawal: vi.fn(),
  cancelWithdrawal: vi.fn(),
  withdrawals: vi.fn(),
  balance: vi.fn(),
  lowLevel: async () => ({
    ctx: {
      contractAddress: "0xCore",
      gateway: async () => ({ getUserAssets: deposited }),
    },
  }),
};

vi.mock("../../core/session.js", () => ({
  withSession: (_settings: unknown, use: (c: typeof client) => unknown) =>
    use(client),
}));

beforeEach(() => {
  client.balance.mockResolvedValue({
    asset: USDC,
    total: "10",
    available: "10",
    locked: "0",
    raw: { available: 10_000_000n },
  });
  deposited.mockResolvedValue([{ asset: "0xTOKEN", collateral: 10_000_000n }]);
  client.withdraw.mockResolvedValue(sent);
  client.finalizeWithdrawal.mockResolvedValue(sent);
  client.cancelWithdrawal.mockResolvedValue(sent);
  client.withdrawals.mockResolvedValue([
    {
      asset: USDC,
      amount: "2",
      amountRaw: 2_000_000n,
      requestedAt: new Date("2026-01-01T00:00:00Z"),
      readyAt: new Date("2026-01-23T00:00:00Z"),
      ready: true,
      recipient: WALLET,
      network: "eip155:84532",
    },
  ]);
});
afterEach(() => vi.clearAllMocks());

describe("withdrawals", () => {
  it("lists what is pending and when it is ready", async () => {
    const { stdout } = await runCommand(Withdrawals, []);
    expect(stdout).toContain("USDC   2");
    expect(stdout).toContain("2026-01-23T00:00:00.000Z  ready");
    expect(stdout).not.toContain("PAID-TO");
  });

  it("shows who a pending withdrawal pays when it is not the wallet", async () => {
    const [mine] = await client.withdrawals();
    client.withdrawals.mockResolvedValue([
      { ...mine, recipient: OTHER },
      { ...mine, asset: { ...USDC, symbol: "USDT" } },
    ]);
    const { stdout } = await runCommand(Withdrawals, []);
    expect(stdout).toMatch(/STATE\s+PAID-TO/);
    expect(stdout).toContain(`ready  ${OTHER}`);
    expect(stdout).toContain("ready  this wallet");

    const finalize = await runCommand(WithdrawalsFinalize, [
      "-a",
      "USDC",
      "-n",
      "--json",
    ]);
    expect(finalize.json).toMatchObject({
      details: { paidTo: `${OTHER} (not this wallet)` },
    });
    const own = await runCommand(WithdrawalsFinalize, [
      "-a",
      "USDT",
      "-n",
      "--json",
    ]);
    expect(own.json).not.toHaveProperty("details.paidTo");
  });

  it("requests a withdrawal paid to another address", async () => {
    client.withdraw.mockResolvedValue({ ...sent, recipient: OTHER });
    const argv = ["5", "--asset", "USDC", "--to", OTHER];

    const dryRun = await runCommand(WithdrawalsRequest, [
      ...argv,
      "-n",
      "--json",
    ]);
    expect(dryRun.json).toMatchObject({
      action: `request a withdrawal of 5 USDC to ${OTHER}`,
      details: { paidTo: `${OTHER} (not this wallet; set with the request)` },
    });
    expect(client.withdraw).not.toHaveBeenCalled();

    const { stdout, stderr } = await runCommand(WithdrawalsRequest, [
      ...argv,
      "--yes",
    ]);
    expect(client.withdraw).toHaveBeenCalledWith(
      { amount: "5", asset: "USDC" },
      { to: OTHER },
    );
    expect(stderr).toContain(`paid to: ${OTHER}`);
    expect(stdout).toContain(`paid to: ${OTHER}`);
  });

  it("treats --to the wallet itself as an ordinary request", async () => {
    await runCommand(WithdrawalsRequest, [
      "5",
      "-a",
      "USDC",
      "--to",
      WALLET.toLowerCase(),
      "--yes",
      "--json",
    ]);
    expect(client.withdraw).toHaveBeenCalledWith({
      amount: "5",
      asset: "USDC",
    });
  });

  it.each([
    ["0xnope", "is not an address"],
    [`0x${"0".repeat(40)}`, "zero address"],
  ])("refuses --to %s before connecting", async (to, why) => {
    const { error } = await runCommand(WithdrawalsRequest, [
      "5",
      "-a",
      "USDC",
      "--to",
      to,
      "--yes",
    ]);
    expect(error).toMatchObject({ code: "BAD_ADDRESS" });
    expect(String((error as Error).message)).toContain(why);
    expect(client.withdraw).not.toHaveBeenCalled();
  });

  it.each([
    [WithdrawalsRequest, ["5", "--asset", "USDC"]],
    [WithdrawalsFinalize, ["--asset", "USDC"]],
    [WithdrawalsCancel, ["--asset", "USDC"]],
  ])("sends nothing without --yes where it cannot ask", async (command, argv) => {
    const { error } = await runCommand(command, argv);
    expect(error).toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    expect(client.withdraw).not.toHaveBeenCalled();
    expect(client.finalizeWithdrawal).not.toHaveBeenCalled();
    expect(client.cancelWithdrawal).not.toHaveBeenCalled();
  });

  it("requests the amount it was given", async () => {
    const { json } = await runCommand(WithdrawalsRequest, [
      "5",
      "--asset",
      "USDC",
      "--yes",
      "--json",
    ]);
    expect(client.withdraw).toHaveBeenCalledWith({
      amount: "5",
      asset: "USDC",
    });
    expect(json).toMatchObject({ txHash: "0xsent" });
    pinJson("withdrawals request", json);
  });

  it("requests up to the whole deposit, saying when it takes locked collateral", async () => {
    client.balance.mockResolvedValue({
      asset: USDC,
      total: "10",
      available: "7",
      locked: "3",
      raw: { available: 7_000_000n },
    });
    const dryRun = (amount: string) =>
      runCommand(WithdrawalsRequest, [amount, "-a", "USDC", "-n", "--json"]);

    expect((await dryRun("5")).json).toMatchObject({ ready: true });
    expect((await dryRun("5")).json).not.toHaveProperty("details.note");
    expect((await dryRun("all")).json).toMatchObject({
      action: "request a withdrawal of 10 USDC",
      details: {
        deposited: "10 USDC",
        note:
          "3 USDC of it is locked and pays for unsettled payments first. " +
          "Until the withdrawal is finalized or cancelled, this wallet cannot pay from its deposit.",
      },
      ready: true,
    });
    expect((await dryRun("11")).json).toMatchObject({
      problems: ["only 10 USDC is deposited; this needs 11"],
    });

    await runCommand(WithdrawalsRequest, ["all USDC", "--yes", "--json"]);
    expect(client.withdraw).toHaveBeenCalledWith({
      amount: "10",
      asset: "USDC",
    });
  });

  it("refuses all when nothing is deposited", async () => {
    deposited.mockResolvedValue([]);
    const { error } = await runCommand(WithdrawalsRequest, [
      "all",
      "-a",
      "USDC",
      "--yes",
    ]);
    expect(error).toMatchObject({ code: "NOT_READY" });
    expect(client.withdraw).not.toHaveBeenCalled();
  });

  it("refuses an asset given both in all and --asset", async () => {
    const { error } = await runCommand(WithdrawalsRequest, [
      "all USDC",
      "-a",
      "USDC",
    ]);
    expect(error).toMatchObject({ code: "ASSET_GIVEN_TWICE" });
  });

  it("finalizes and cancels by asset", async () => {
    const finalized = await runCommand(WithdrawalsFinalize, [
      "-a",
      "USDC",
      "--yes",
      "--json",
    ]);
    expect(client.finalizeWithdrawal).toHaveBeenCalledWith("USDC");
    pinJson("withdrawals finalize", finalized.json);
    const cancelled = await runCommand(WithdrawalsCancel, [
      "-a",
      "USDC",
      "--yes",
      "--json",
    ]);
    expect(client.cancelWithdrawal).toHaveBeenCalledWith("USDC");
    pinJson("withdrawals cancel", cancelled.json);
  });

  it("lists what is pending", async () => {
    const { json } = await runCommand(Withdrawals, ["--json"]);
    expect(json).toMatchObject([{ amount: "2", ready: true }]);
    pinJson("withdrawals", json);
  });

  it("does not finalize a withdrawal before its grace period ends", async () => {
    client.withdrawals.mockResolvedValue([
      {
        asset: USDC,
        amount: "2",
        requestedAt: new Date("2026-01-01T00:00:00Z"),
        readyAt: new Date("2026-01-23T00:00:00Z"),
        ready: false,
        recipient: WALLET,
      },
    ]);
    const { error } = await runCommand(WithdrawalsFinalize, [
      "-a",
      "USDC",
      "--yes",
    ]);
    expect(error).toMatchObject({ code: "NOT_READY" });
    expect(client.finalizeWithdrawal).not.toHaveBeenCalled();
  });

  it.each([
    [WithdrawalsRequest, ["5", "--asset", "USDC"]],
    [WithdrawalsFinalize, ["--asset", "USDC"]],
    [WithdrawalsCancel, ["--asset", "USDC"]],
  ])("sends nothing on a dry run, even with --yes", async (command, argv) => {
    const { json } = await runCommand(command, [
      ...argv,
      "--dry-run",
      "--yes",
      "--json",
    ]);
    expect(json).toMatchObject({ dryRun: true });
    expect(client.withdraw).not.toHaveBeenCalled();
    expect(client.finalizeWithdrawal).not.toHaveBeenCalled();
    expect(client.cancelWithdrawal).not.toHaveBeenCalled();
  });

  it("needs an asset to finalize", async () => {
    const { error } = await runCommand(WithdrawalsFinalize, ["--yes"]);
    expect(error).toMatchObject({ code: "NO_ASSET" });
  });
});

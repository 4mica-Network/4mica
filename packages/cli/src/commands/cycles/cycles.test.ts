import { normalizeBytes32Hex } from "@4mica/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runtime } from "../../core/runtime.js";
import { runCommand } from "../../test/run.js";
import { pinJson } from "../../test/shape.js";
import CyclesCheckpoint from "./checkpoint.js";
import CyclesClaim from "./claim.js";
import CyclesPay from "./pay.js";
import CyclesPositions from "./positions.js";

const USDC = { symbol: "USDC", address: "0xToken", decimals: 6 };
const CYCLE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1767225600";
const CYCLE_ID =
  "0x6f6646f5e1962f22c7b79ff31f622a4cd7f6f96115d8988f132545f35217bba8";
const OTHER = "0x00000000000000000000000000000000000000aa";
const terms = {
  cycleIdText: "0xtoken:100",
  assetAddress: "0xToken",
  contractAddress: "0xClearingHouse",
  participant: "0xWallet",
  amount: 2_500_000n,
};
const receipt = { txHash: "0xpaid", route: "gasless", account: "0xWallet" };

const own = { approve: vi.fn(), send: vi.fn() };
const builder = {
  action: vi.fn(),
  send: vi.fn(),
  selfFunded: vi.fn(() => own),
  creditor: vi.fn(),
};
const settlement = {
  pay: vi.fn(() => builder),
  claim: vi.fn(() => builder),
  isGaslessAvailable: vi.fn(),
};
/** What the wallet holds; each test starts from one that can do anything. */
const wallet = { usdc: 0n, eth: 0n, allowance: 0n };
const allowance = vi.fn(async (_token: string, _spender: string) => {
  return wallet.allowance;
});
const payment = {
  checkpointBatch: vi.fn(),
  checkpointBatchForCycle: vi.fn(),
  checkpointCycle: vi.fn(),
};
const client = {
  address: "0xWallet",
  positions: vi.fn(),
  lowLevel: async () => ({
    settlement,
    payment,
    tokens: { supported: async () => ({ tokens: [USDC] }) },
    ctx: {
      gateway: async () => ({
        nativeBalance: async () => wallet.eth,
        erc20Balance: async () => wallet.usdc,
        erc20Allowance: allowance,
      }),
    },
  }),
};

vi.mock("../../core/session.js", () => ({
  withSession: (_settings: unknown, use: (c: typeof client) => unknown) =>
    use(client),
}));

beforeEach(() => {
  process.exitCode = undefined;
  Object.assign(wallet, { usdc: 10_000_000n, eth: 10n ** 18n, allowance: 0n });
  settlement.isGaslessAvailable.mockReturnValue(true);
  builder.action.mockResolvedValue(terms);
  builder.send.mockResolvedValue(receipt);
  builder.creditor.mockReturnValue(builder);
  own.send.mockResolvedValue({ ...receipt, route: "self-funded" });
});
afterEach(() => {
  process.exitCode = undefined;
  vi.clearAllMocks();
});

const dryRun = async (
  command: Parameters<typeof runCommand>[0],
  argv: string[] = [],
) =>
  (await runCommand(command, [CYCLE, "--dry-run", "--json", ...argv])).json as {
    ready: boolean;
    problems: string[];
    details: Record<string, string>;
  };

describe("cycles pay", () => {
  it("shows core's amount on a dry run and sends nothing", async () => {
    const { json } = await runCommand(CyclesPay, [
      CYCLE,
      "--dry-run",
      "--json",
    ]);
    expect(settlement.pay).toHaveBeenCalledWith(CYCLE);
    pinJson("cycles pay", json, "dry run");
    expect(json).toMatchObject({
      dryRun: true,
      action: "pay 2.5 USDC for cycle 0xtoken:100",
      amount: "2.5",
      asset: "USDC",
      amountRaw: "2500000",
      participant: "0xWallet",
      ready: true,
      problems: [],
      details: { walletHolds: "10 USDC", contract: "0xClearingHouse" },
    });
    expect(builder.send).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  describe("--dry-run says no, and exits 1, when", () => {
    it("the wallet does not hold what it owes", async () => {
      wallet.usdc = 0n;
      const preview = await dryRun(CyclesPay);
      expect(preview.ready).toBe(false);
      expect(preview.problems).toEqual([
        "the wallet holds 0 USDC; this needs 2.5 USDC",
      ]);
      expect(process.exitCode).toBe(1);
      const { stdout } = await runCommand(CyclesPay, [CYCLE, "--dry-run"]);
      expect(stdout).toContain("ready: no");
      expect(stdout).not.toContain("ready: yes");
    });

    it("the wallet pays for the transaction and has no gas", async () => {
      wallet.eth = 0n;
      // Sponsored: gas is not this wallet's to find.
      expect((await dryRun(CyclesPay)).ready).toBe(true);
      wallet.allowance = terms.amount;
      for (const argv of [["--gas", "self"], []]) {
        settlement.isGaslessAvailable.mockReturnValue(argv.length > 0);
        expect((await dryRun(CyclesPay, argv)).problems).toEqual([
          "the wallet pays for this transaction and holds no ETH",
        ]);
        expect(process.exitCode).toBe(1);
      }
    });

    it("nothing sponsors it and the token is not approved", async () => {
      settlement.isGaslessAvailable.mockReturnValue(false);
      expect((await dryRun(CyclesPay)).problems).toEqual([
        "the wallet has not approved the token for this payment; --gas self approves it first",
      ]);
      expect(allowance).toHaveBeenCalledWith("0xToken", "0xClearingHouse");
      // `--gas self` approves before it pays, so that is not in its way.
      process.exitCode = undefined;
      expect((await dryRun(CyclesPay, ["--gas", "self"])).ready).toBe(true);
      expect(process.exitCode).toBeUndefined();
    });

    it("a native debit would take the wallet's last wei", async () => {
      builder.action.mockResolvedValue({
        ...terms,
        assetAddress: "0x0000000000000000000000000000000000000000",
        amount: wallet.eth,
      });
      expect((await dryRun(CyclesPay)).problems).toEqual([
        "paying all of it leaves no ETH for gas",
      ]);
    });
  });

  it("will not pay without --yes where it cannot ask", async () => {
    const { error } = await runCommand(CyclesPay, [CYCLE]);
    expect(error).toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    expect(builder.send).not.toHaveBeenCalled();
  });

  it.each([
    ["c1"],
    ["abc"],
    ["0xtoken"],
    ["12:34"],
    ["0x833589fcd6edb6e08f4c7c32d4f71b54bda0291:1767225600"],
    ["0x833589fcd6edb6e08f4c7c32d4f71b54bda029133:1767225600"],
    ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:01767225600"],
    ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:9223372036854775808"],
  ])("refuses %j as a cycle id before connecting", async (cycle) => {
    const { error } = await runCommand(CyclesPay, [cycle, "--yes"]);
    expect(error).toMatchObject({ code: "BAD_CYCLE_ID", oclif: { exit: 2 } });
    expect(settlement.pay).not.toHaveBeenCalled();
  });

  it("does not ask for, or send, a payment that would fail", async () => {
    wallet.usdc = 0n;
    const { error } = await runCommand(CyclesPay, [CYCLE, "--yes"]);
    expect(error).toMatchObject({ code: "NOT_READY" });
    expect(builder.send).not.toHaveBeenCalled();
  });

  it("pays, and reports the transaction", async () => {
    const { json } = await runCommand(CyclesPay, [CYCLE, "--yes", "--json"]);
    expect(builder.send).toHaveBeenCalledOnce();
    pinJson("cycles pay", json);
    expect(json).toMatchObject({
      txHash: "0xpaid",
      cycle: "0xtoken:100",
      amount: "2.5",
      asset: "USDC",
    });
  });

  it("is quiet when -q is grouped with another short flag", async () => {
    await runCommand(CyclesPay, [CYCLE, "-qy", "--json"]);
    expect(builder.send).toHaveBeenCalledOnce();
    expect(runtime.quiet).toBe(true);
    // And not left quiet for the next command in the same process.
    await runCommand(CyclesPay, [CYCLE, "-y", "--json"]);
    expect(runtime.quiet).toBe(false);
    for (const argv of [["-q"], ["--quiet"], ["-yq"]]) {
      await runCommand(CyclesPay, [CYCLE, "--yes", "--json", ...argv]);
      expect(runtime.quiet).toBe(true);
    }
  });

  it("approves a token before paying from the wallet itself", async () => {
    await runCommand(CyclesPay, [CYCLE, "--gas", "self", "--yes", "--json"]);
    expect(own.approve).toHaveBeenCalledOnce();
    expect(own.send).toHaveBeenCalledOnce();
    expect(own.approve.mock.invocationCallOrder[0]).toBeLessThan(
      own.send.mock.invocationCallOrder[0],
    );
    expect(builder.send).not.toHaveBeenCalled();
  });

  it("skips the approval for a native debit, which rides with the transaction", async () => {
    builder.action.mockResolvedValue({
      ...terms,
      assetAddress: "0x0000000000000000000000000000000000000000",
    });
    await runCommand(CyclesPay, [CYCLE, "--gas", "self", "--yes", "--json"]);
    expect(own.approve).not.toHaveBeenCalled();
    expect(own.send).toHaveBeenCalledOnce();
  });
});

describe("cycles claim", () => {
  it("is ready on a dry run when the claim is sponsored", async () => {
    wallet.eth = 0n;
    const preview = await dryRun(CyclesClaim);
    expect(preview).toMatchObject({
      dryRun: true,
      action: "claim 2.5 USDC for cycle 0xtoken:100",
      amount: "2.5",
      asset: "USDC",
      ready: true,
    });
    expect(builder.send).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it("is not ready when the wallet has to send it and has no gas", async () => {
    wallet.eth = 0n;
    for (const argv of [["--gas", "self"], []]) {
      settlement.isGaslessAvailable.mockReturnValue(argv.length > 0);
      const preview = await dryRun(CyclesClaim, argv);
      expect(preview.ready).toBe(false);
      expect(preview.problems).toEqual([
        "the wallet pays for this transaction and holds no ETH",
      ]);
      expect(process.exitCode).toBe(1);
    }
    expect(builder.send).not.toHaveBeenCalled();
  });

  it("claims for another address when asked", async () => {
    const { json } = await runCommand(CyclesClaim, [
      CYCLE,
      "--creditor",
      OTHER,
      "--yes",
      "--json",
    ]);
    pinJson("cycles claim", json);
    expect(settlement.claim).toHaveBeenCalledWith(CYCLE);
    expect(builder.creditor).toHaveBeenCalledWith(OTHER);
    expect(builder.send).toHaveBeenCalledOnce();
  });

  it("refuses a creditor that is not an address, before connecting", async () => {
    const { error } = await runCommand(CyclesClaim, [
      CYCLE,
      "--creditor",
      "nothex",
      "--yes",
    ]);
    expect(error).toMatchObject({ code: "BAD_ADDRESS", oclif: { exit: 2 } });
    expect(error?.message).toBe(
      '--creditor: the address "nothex" is not an address',
    );
    expect(settlement.claim).not.toHaveBeenCalled();
  });
});

describe("cycles checkpoint", () => {
  const authorization = (amount: bigint) => ({ payload: { amount } });
  const batch = {
    cycleId: `0x${"ab".repeat(32)}`,
    cycleIdText: "0xtoken:100",
    authorizations: [authorization(1_000_000n), authorization(500_000n)],
  };
  beforeEach(() => {
    payment.checkpointBatch.mockResolvedValue(batch);
    payment.checkpointBatchForCycle.mockImplementation(
      async (_asset: string, cycleId: string) => {
        normalizeBytes32Hex(cycleId);
        return batch;
      },
    );
    payment.checkpointCycle.mockResolvedValue({
      cycleIdText: "0xtoken:100",
      covered: 2,
      cumulativeGross: 1_500_000n,
    });
  });

  it("shows what it would sign on a dry run, and signs nothing", async () => {
    const { json } = await runCommand(CyclesCheckpoint, [
      "-a",
      "USDC",
      "--dry-run",
      "--json",
    ]);
    expect(json).toMatchObject({
      dryRun: true,
      action: "sign a checkpoint over 2 payments in cycle 0xtoken:100",
      details: { payments: "2", baseUnits: "1500000" },
    });
    pinJson("cycles checkpoint", json, "dry run");
    expect(payment.checkpointCycle).not.toHaveBeenCalled();
  });

  it("asks first: without --yes where it cannot ask, it signs nothing", async () => {
    const { error } = await runCommand(CyclesCheckpoint, ["-a", "USDC"]);
    expect(error).toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    expect(payment.checkpointCycle).not.toHaveBeenCalled();
  });

  it("signs the cycle it showed", async () => {
    const { json } = await runCommand(CyclesCheckpoint, [
      "-a",
      "USDC",
      "--yes",
      "--json",
    ]);
    expect(payment.checkpointCycle).toHaveBeenCalledWith(
      "0xToken",
      batch.cycleId,
    );
    expect(json).toMatchObject({
      asset: "USDC",
      cycle: "0xtoken:100",
      covered: 2,
      cumulativeGross: "1500000",
    });
    pinJson("cycles checkpoint", json);
  });

  it("has nothing to sign when no payment is new", async () => {
    payment.checkpointBatch.mockResolvedValue({ ...batch, authorizations: [] });
    const { json } = await runCommand(CyclesCheckpoint, [
      "-a",
      "USDC",
      "--yes",
      "--json",
    ]);
    expect(json).toMatchObject({ covered: 0 });
    expect(payment.checkpointCycle).not.toHaveBeenCalled();
  });

  it.each([
    ["its text id", CYCLE],
    ["its on-chain id", CYCLE_ID.toUpperCase().replace("0X", "0x")],
  ])("reads a closed cycle named by %s, by its on-chain id", async (_, id) => {
    const { json } = await runCommand(CyclesCheckpoint, [
      "-a",
      "USDC",
      "--cycle",
      id,
      "--dry-run",
      "--json",
    ]);
    expect(payment.checkpointBatchForCycle).toHaveBeenCalledWith(
      "0xToken",
      CYCLE_ID,
    );
    expect(json).toMatchObject({ dryRun: true, details: { payments: "2" } });
  });

  it.each([
    ["nope"],
    ["0x833589fcd6edb6e08f4c7c32d4f71b54bda0291:1767225600"],
    ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:01767225600"],
    ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:9223372036854775808"],
  ])("refuses --cycle %j, which is not a cycle id", async (cycle) => {
    const { error } = await runCommand(CyclesCheckpoint, [
      "-a",
      "USDC",
      "--cycle",
      cycle,
    ]);
    expect(error).toMatchObject({ code: "BAD_CYCLE_ID" });
    expect(payment.checkpointBatchForCycle).not.toHaveBeenCalled();
  });
});

describe("cycles positions", () => {
  const position = (role: "debtor" | "creditor", commitConfirmed: boolean) => ({
    cycle: CYCLE,
    cycleId: CYCLE_ID,
    asset: USDC,
    role,
    amount: "2.5",
    grossOutgoing: "4",
    grossIncoming: "1.5",
    raw: {
      amount: 2_500_000n,
      grossOutgoing: 4_000_000n,
      grossIncoming: 1_500_000n,
    },
    payBy: new Date("2026-01-02T08:15:00Z"),
    finalAt: new Date("2026-01-02T10:15:00Z"),
    commitConfirmed,
    network: "eip155:84532",
  });

  it("lists each closed cycle to settle, by the id pay and claim take", async () => {
    client.positions.mockResolvedValue([
      position("debtor", true),
      position("creditor", false),
    ]);
    const { stdout } = await runCommand(CyclesPositions, []);
    const [, debit, credit] = stdout.split("\n");
    expect(debit).toMatch(
      new RegExp(
        `^USDC\\s+debtor\\s+2\\.5\\s+${CYCLE}\\s+2026-01-02T08:15:00\\.000Z\\s+2026-01-02T10:15:00\\.000Z$`,
      ),
    );
    expect(credit).toContain("(estimate)");
    const { json } = await runCommand(CyclesPositions, ["--json"]);
    expect(json).toMatchObject([
      { cycle: CYCLE, cycleId: CYCLE_ID, role: "debtor", amount: "2.5" },
      { role: "creditor", commitConfirmed: false },
    ]);
    pinJson("cycles positions", json);
    await runCommand(CyclesPay, [(json as { cycle: string }[])[0].cycle, "-n"]);
    expect(settlement.pay).toHaveBeenCalledWith(CYCLE);
  });

  it("says so when there is nothing to settle", async () => {
    client.positions.mockResolvedValue([]);
    const { stderr, json } = await runCommand(CyclesPositions, ["--json"]);
    expect(json).toEqual([]);
    expect(stderr).toContain("nothing to pay or claim");
  });
});

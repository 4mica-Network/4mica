import {
  type Abi,
  encodeAbiParameters,
  encodeErrorResult,
  type Hex,
  parseAbi,
  toFunctionSelector,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearingHouseAbi } from "@/abi/clearinghouse";
import { treasuryAbi } from "@/abi/treasury";
import { ContractGateway } from "@/contract";
import {
  ClaimConversionShortfallError,
  ClaimExceedsFundedLiquidityError,
  ClaimedCreditExceedsCommittedError,
  ContractError,
  CycleUnderfundedError,
  EscrowUnderflowError,
  EthReconciliationLossError,
  InvalidSignatureError,
  NativeAssetUnsupportedError,
  ReconciliationLossError,
  ResolvedDebitExceedsCommittedError,
  UserShareUnderflowError,
  WithdrawalAlreadyRequestedError,
} from "@/errors";

const CHAIN_ID = 1337;
const TREASURY = "0x00000000000000000000000000000000C04E4a1c" as Hex;
const CLEARING_HOUSE = "0x00000000000000000000000000000000c1ea4196";
const TOKEN = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const SIGNER = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const CYCLE = `0x${"aa".repeat(32)}` as Hex;
const PROOF = [`0x${"dd".repeat(32)}`] as Hex[];

type Reply = { result: unknown } | { error: Record<string, unknown> };

function node(overrides: Record<string, (params: unknown[]) => Reply>) {
  const calls: { method: string; params: unknown[] }[] = [];
  const handlers: Record<string, (params: unknown[]) => Reply> = {
    eth_chainId: () => ({ result: `0x${CHAIN_ID.toString(16)}` }),
    eth_getTransactionCount: () => ({ result: "0x0" }),
    eth_estimateGas: () => ({ result: "0x186a0" }),
    eth_blockNumber: () => ({ result: "0x1" }),
    eth_getBlockByNumber: () => ({
      result: { number: "0x1", baseFeePerGas: "0x3b9aca00" },
    }),
    eth_maxPriorityFeePerGas: () => ({ result: "0x3b9aca00" }),
    ...overrides,
  };
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
      params: unknown[];
    };
    calls.push({ method, params });
    const reply = (handlers[method] ?? (() => ({ result: null })))(params);
    return Response.json({ jsonrpc: "2.0", id, ...reply });
  });
  return calls;
}

const gateway = () =>
  ContractGateway.create("https://rpc.example", SIGNER, TREASURY, CHAIN_ID);

const reverting =
  (abi: Abi, errorName: string, args: unknown[] = []) =>
  () => ({
    error: {
      code: 3,
      message: "execution reverted",
      data: encodeErrorResult({ abi, errorName, args }),
    },
  });

// Dropped from the vendored ABIs, still raised by contracts deployed before.
const legacyAbi = parseAbi([
  "error ClaimExceedsFundedLiquidity(uint256 available, uint256 requested)",
  "error UserShareUnderflow(address asset, address user, uint256 deduction, uint256 balance)",
]);

const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (e: unknown) => e,
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a clearing claim that reverts", () => {
  const claim = async () =>
    caught(
      (await gateway()).claimNetCreditFor(
        CLEARING_HOUSE,
        SIGNER.address,
        CYCLE,
        2_500_000n,
        PROOF,
      ),
    );

  it("is CycleUnderfundedError while the cycle is not fully funded", async () => {
    node({
      eth_call: reverting(clearingHouseAbi, "CycleUnderfunded", [
        1_000_000n,
        2_500_000n,
      ]),
    });
    const error = await claim();
    expect(error).toBeInstanceOf(CycleUnderfundedError);
    expect(error).toMatchObject({
      available: 1_000_000n,
      required: 2_500_000n,
    });
  });

  it.each([
    [
      "ClaimedCreditExceedsCommitted",
      [7n, 5n],
      ClaimedCreditExceedsCommittedError,
      { attempted: 7n, total: 5n },
    ],
    [
      "ClaimConversionShortfall",
      [7n, 6n],
      ClaimConversionShortfallError,
      { requested: 7n, got: 6n },
    ],
  ] as const)("is typed for %s", async (name, args, type, fields) => {
    node({ eth_call: reverting(clearingHouseAbi, name, [...args]) });
    const error = await claim();
    expect(error).toBeInstanceOf(type);
    expect(error).toMatchObject(fields);
  });

  it("is still typed for an error only an older ClearingHouse raises", async () => {
    node({
      eth_call: reverting(legacyAbi, "ClaimExceedsFundedLiquidity", [
        1_000_000n,
        2_500_000n,
      ]),
    });
    const error = await claim();
    expect(error).toBeInstanceOf(ClaimExceedsFundedLiquidityError);
    expect(error).toMatchObject({
      available: 1_000_000n,
      requested: 2_500_000n,
    });
  });

  it("is typed for a Treasury error raised while paying it out", async () => {
    node({
      eth_call: reverting(treasuryAbi, "EscrowUnderflow", [
        CLEARING_HOUSE,
        TOKEN,
        2_500_000n,
        1_000_000n,
      ]),
    });
    expect(await claim()).toBeInstanceOf(EscrowUnderflowError);
  });
});

describe("a clearing payment that reverts", () => {
  const pay = async () =>
    caught((await gateway()).payNetDebit(CLEARING_HOUSE, CYCLE, 7n, PROOF, 0n));

  it.each([
    [
      "ResolvedDebitExceedsCommitted",
      [9n, 8n],
      ResolvedDebitExceedsCommittedError,
      { attempted: 9n, total: 8n },
    ],
    ["NativeAssetUnsupported", [], NativeAssetUnsupportedError, {}],
  ] as const)("is typed for %s", async (name, args, type, fields) => {
    node({ eth_call: reverting(clearingHouseAbi, name, [...args]) });
    const error = await pay();
    expect(error).toBeInstanceOf(type);
    expect(error).toMatchObject(fields);
  });
});

describe("a treasury write that reverts", () => {
  it.each([
    ["InvalidSignature", [], InvalidSignatureError, {}],
    [
      "ReconciliationLoss",
      [TOKEN, 10n, 9n],
      ReconciliationLossError,
      { asset: TOKEN, tracked: 10n, observed: 9n },
    ],
    [
      "EthReconciliationLoss",
      [10n, 9n],
      EthReconciliationLossError,
      { tracked: 10n, observed: 9n },
    ],
  ] as const)("is typed for %s", async (name, args, type, fields) => {
    node({ eth_estimateGas: reverting(treasuryAbi, name, [...args]) });
    const error = await caught((await gateway()).finalizeWithdrawal(TOKEN));
    expect(error).toBeInstanceOf(type);
    expect(error).toMatchObject(fields);
  });

  it("is still typed for an error only an older Treasury raises", async () => {
    node({
      eth_estimateGas: reverting(legacyAbi, "UserShareUnderflow", [
        TOKEN,
        SIGNER.address,
        5n,
        4n,
      ]),
    });
    const error = await caught((await gateway()).finalizeWithdrawal(TOKEN));
    expect(error).toBeInstanceOf(UserShareUnderflowError);
    expect(error).toMatchObject({
      asset: TOKEN,
      user: SIGNER.address,
      deduction: 5n,
      balance: 4n,
    });
  });

  it("says a withdrawal is already pending instead of requesting a second", async () => {
    node({
      eth_estimateGas: reverting(treasuryAbi, "WithdrawalAlreadyRequested"),
    });
    const error = await caught((await gateway()).requestWithdrawal(1n, TOKEN));
    expect(error).toBeInstanceOf(WithdrawalAlreadyRequestedError);
  });
});

describe("requestWithdrawalTo", () => {
  const RECIPIENT = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
  const estimated = (calls: { method: string; params: unknown[] }[]) =>
    (
      calls.find((c) => c.method === "eth_estimateGas")?.params[0] as {
        data: string;
      }
    ).data;

  it("names the asset, the amount and the recipient, in that order", async () => {
    // The revert stops the send after the calldata is built.
    const calls = node({
      eth_estimateGas: reverting(treasuryAbi, "AmountZero"),
    });
    await caught(
      (await gateway()).requestWithdrawalTo(2_000_000n, RECIPIENT, TOKEN),
    );
    expect(estimated(calls)).toBe(
      toFunctionSelector("requestWithdrawalTo(address,uint256,address)") +
        encodeAbiParameters(
          [{ type: "address" }, { type: "uint256" }, { type: "address" }],
          [TOKEN, 2_000_000n, RECIPIENT],
        ).slice(2),
    );
  });

  it("passes the zero address for ETH: there is no ETH-only overload", async () => {
    const calls = node({
      eth_estimateGas: reverting(treasuryAbi, "AmountZero"),
    });
    await caught((await gateway()).requestWithdrawalTo(5n, RECIPIENT));
    expect(estimated(calls).slice(10, 74)).toBe("0".repeat(64));
  });
});

describe("withdrawalRecipient", () => {
  const RECIPIENT = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
  const answering = (address: string) => () => ({
    result: encodeAbiParameters([{ type: "address" }], [address as Hex]),
  });

  it("reads who the signer's pending request pays", async () => {
    const calls = node({ eth_call: answering(RECIPIENT) });
    expect(await (await gateway()).withdrawalRecipient(TOKEN)).toBe(RECIPIENT);
    const { data } = calls.find((c) => c.method === "eth_call")?.params[0] as {
      data: string;
    };
    expect(data.slice(0, 10)).toBe(
      toFunctionSelector("withdrawalRecipient(address,address)"),
    );
    expect(data.toLowerCase()).toContain(SIGNER.address.slice(2).toLowerCase());
  });

  it("is the signer when no request is pending", async () => {
    node({ eth_call: answering(`0x${"00".repeat(20)}`) });
    expect(await (await gateway()).withdrawalRecipient(TOKEN)).toBe(
      SIGNER.address,
    );
  });

  it("is the signer on a Treasury that predates the view", async () => {
    node({
      eth_call: () => ({
        error: { code: 3, message: "execution reverted", data: "0x" },
      }),
    });
    expect(await (await gateway()).withdrawalRecipient(TOKEN)).toBe(
      SIGNER.address,
    );
  });

  it("is the signer on a Treasury whose fallback refuses the unknown call", async () => {
    node({
      eth_call: () => ({
        error: { code: 3, message: "execution reverted", data: "0x12345678" },
      }),
    });
    expect(await (await gateway()).withdrawalRecipient(TOKEN)).toBe(
      SIGNER.address,
    );
  });

  it("does not guess when the node could not be asked", async () => {
    node({
      eth_call: () => ({ error: { code: -32603, message: "upstream down" } }),
    });
    expect(
      await caught((await gateway()).withdrawalRecipient(TOKEN)),
    ).toBeInstanceOf(ContractError);
  });
});

describe("withdrawalRequest", () => {
  it("reads the signer's stored request, with the grace period it was made under", async () => {
    const calls = node({
      eth_call: () => ({
        result: encodeAbiParameters(
          [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
          [1_767_225_600n, 2_000_000n, 86_400n],
        ),
      }),
    });
    const request = await (await gateway()).withdrawalRequest(TOKEN);
    expect(request).toEqual({
      timestamp: 1_767_225_600n,
      amount: 2_000_000n,
      gracePeriod: 86_400n,
    });
    const call = calls.find((c) => c.method === "eth_call");
    const { data, to } = call?.params[0] as { data: string; to: string };
    expect(to.toLowerCase()).toBe(TREASURY.toLowerCase());
    expect(data.slice(0, 10)).toBe(
      toFunctionSelector("withdrawalRequests(address,address)"),
    );
    expect(data.toLowerCase()).toContain(SIGNER.address.slice(2).toLowerCase());
    expect(data.toLowerCase()).toContain(TOKEN.slice(2).toLowerCase());
  });
});

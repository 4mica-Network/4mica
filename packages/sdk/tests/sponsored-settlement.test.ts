/**
 * Facilitator-sponsored settlement flows against a mocked facilitator,
 * mirroring `sdk-rust/tests/sponsored_settlement.rs` and the Python suite.
 */

import { describe, expect, it, vi } from "vitest";
import { TokenRoute } from "@/client/model";
import { SettlementClient } from "@/client/settlement";
import type { ContractGateway } from "@/contract";
import {
  Erc20AllowanceRequiredError,
  FacilitatorRejectedError,
  InvalidParamsError,
  Permit2AllowanceRequiredError,
} from "@/errors";
import { ClearingSettlementActionResponse } from "@/models";
import type { RpcProxy } from "@/rpc";
import {
  type FacilitatorHandler,
  makeCtx,
  TEST_ADDRESS,
  TOKEN_ADDRESS,
} from "./helpers/ctx";

const CLEARING_HOUSE = "0x0000000000000000000000000000000000000009";
const CYCLE_ID = `0x${"aa".repeat(32)}`;
const NATIVE = "0x0000000000000000000000000000000000000000";
const TX_HASH = `0x${"ef".repeat(32)}`;

const success = (extra: Record<string, unknown> = {}) => ({
  json: { success: true, transaction: TX_HASH, ...extra },
});

const rejection = (
  code: string,
  details?: Record<string, unknown>,
  message = code.replaceAll("_", " "),
) => ({
  json: {
    success: false,
    errorReason: code,
    errorMessage: message,
    extra: { retryable: false, ...(details ? { details } : {}) },
  },
});

const payAction = (asset: string = TOKEN_ADDRESS) =>
  ClearingSettlementActionResponse.fromRpc({
    contract_address: CLEARING_HOUSE,
    function_name: "payNetDebit",
    action: "pay_net_debit",
    cycle_id: CYCLE_ID,
    cycle_id_text: "c",
    asset_address: asset,
    participant: TEST_ADDRESS,
    amount: "5000",
    payable_value: asset === NATIVE ? "5000" : "0",
    proof: [],
  });

const claimAction = () =>
  ClearingSettlementActionResponse.fromRpc({
    contract_address: CLEARING_HOUSE,
    function_name: "claimNetCreditFor",
    action: "claim_net_credit",
    cycle_id: CYCLE_ID,
    cycle_id_text: "c",
    asset_address: TOKEN_ADDRESS,
    participant: TEST_ADDRESS,
    amount: "5000",
    payable_value: "0",
    proof: [],
  });

function settlementClient(options: {
  handler: FacilitatorHandler;
  asset?: string;
  gateway?: Partial<ContractGateway>;
  tokenDomain?: string | null;
}): SettlementClient {
  const rpc = {
    getClearingPayNetDebitAction: async () => payAction(options.asset),
    getClearingClaimNetCreditAction: async () => claimAction(),
  } as unknown as RpcProxy;
  return new SettlementClient(
    makeCtx({
      handler: options.handler,
      gateway: options.gateway,
      tokenDomain: options.tokenDomain,
      rpc,
    }),
  );
}

const mined = async () => ({ transactionHash: "0xtx", status: "success" });

describe("sponsored settlement — pay", () => {
  it("eip3009 pay pins the nonce to the cycle id and posts the wire shape", async () => {
    const seen: { path?: string; body?: Record<string, unknown> } = {};
    const settlement = settlementClient({
      handler: (path, body) => {
        seen.path = path;
        seen.body = body;
        return success();
      },
    });

    const receipt = await settlement.pay(CYCLE_ID).eip3009().send();

    expect(seen.path).toBe("/clearing/pay");
    expect(seen.body?.cycleId).toBe(CYCLE_ID);
    expect(seen.body?.assetTransferMethod).toBe("eip3009");
    const authorization = seen.body?.authorization as Record<string, unknown>;
    // The nonce IS the cycle id — payNetDebitWithAuthorization requires it.
    expect(authorization.nonce).toBe(CYCLE_ID);
    expect(receipt.route).toBe(TokenRoute.Eip3009);
    expect(receipt.account).toBe(TEST_ADDRESS);
  });

  it("gasless pay falls from eip3009 to permit2 on a simulation revert", async () => {
    const methods: string[] = [];
    const settlement = settlementClient({
      handler: (_path, body) => {
        methods.push(String(body.assetTransferMethod));
        if (body.assetTransferMethod === "eip3009") {
          return rejection("simulation_reverted");
        }
        return success();
      },
    });

    const receipt = await settlement.pay(CYCLE_ID).gasless().send();

    expect(methods).toEqual(["eip3009", "permit2"]);
    expect(receipt.route).toBe(TokenRoute.Permit2);
    // The permit2 nonce is uint256(cycleId).
  });

  it("gasless pay refuses a native-asset cycle", async () => {
    const settlement = settlementClient({
      handler: () => success(),
      asset: NATIVE,
    });
    await expect(settlement.pay(CYCLE_ID).gasless().send()).rejects.toThrow(
      InvalidParamsError,
    );
  });

  it("auto pay self-funds a native cycle without asking the facilitator", async () => {
    const posts: string[] = [];
    const gateway: Partial<ContractGateway> = {
      erc20Allowance: (async () => 0n) as never,
      payNetDebit: (async () => ({
        transactionHash: "0xtx",
        status: "success",
      })) as never,
    };
    const settlement = settlementClient({
      handler: (path) => {
        posts.push(path);
        return success();
      },
      asset: NATIVE,
      gateway,
    });

    const receipt = await settlement.pay(CYCLE_ID).send();

    expect(posts).toEqual([]);
    expect(receipt.route).toBe(TokenRoute.SelfFunded);
  });

  it("auto pay falls back to self-funded when nobody sponsors", async () => {
    const gateway: Partial<ContractGateway> = {
      erc20Allowance: (async () => 1_000_000n) as never,
      payNetDebit: (async () => ({
        transactionHash: "0xtx",
        status: "success",
      })) as never,
    };
    const settlement = settlementClient({
      handler: () => rejection("no_relayer_available"),
      gateway,
    });

    const receipt = await settlement.pay(CYCLE_ID).send();
    expect(receipt.route).toBe(TokenRoute.SelfFunded);
  });

  it("auto pay does not retry a rejection that names the payment", async () => {
    const settlement = settlementClient({
      handler: () => rejection("insufficient_funds"),
    });
    const failure = await settlement
      .pay(CYCLE_ID)
      .send()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.code).toBe("insufficient_funds");
  });

  it("auto pay does not resend a payment already in flight", async () => {
    const settlement = settlementClient({
      handler: () => rejection("duplicate_in_flight"),
    });
    const failure = await settlement
      .pay(CYCLE_ID)
      .send()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.code).toBe("duplicate_in_flight");
  });

  it("verify hits the verify route only", async () => {
    const paths: string[] = [];
    const settlement = settlementClient({
      handler: (path) => {
        paths.push(path);
        return { json: { isValid: true } };
      },
    });
    const authorization = await settlement.pay(CYCLE_ID).eip3009().sign();
    await settlement
      .pay(CYCLE_ID)
      .eip3009()
      .authorization(authorization)
      .verify();
    expect(paths).toEqual(["/clearing/pay/verify"]);
  });

  it("sponsored permit2 pay signs the missing approval and retries", async () => {
    const bodies: Record<string, unknown>[] = [];
    const settlement = settlementClient({
      handler: (_path, body) => {
        bodies.push(body);
        if (!("eip2612Permit" in body)) {
          return rejection("permit2_allowance_required", { eip2612Nonce: "3" });
        }
        return success();
      },
    });

    const receipt = await settlement
      .pay(CYCLE_ID)
      .permit2()
      .sponsorApproval()
      .send();

    expect(receipt.route).toBe(TokenRoute.SponsoredPermit2);
    expect(bodies.map((body) => body.assetTransferMethod)).toEqual([
      "permit2",
      "permit2",
    ]);
    for (const body of bodies) {
      const authorization = body.permit2Authorization as Record<
        string,
        unknown
      >;
      // The Permit2 nonce is uint256(cycleId).
      expect(BigInt(String(authorization.nonce))).toBe(BigInt(CYCLE_ID));
    }
    const permit = bodies[1]?.eip2612Permit as Record<string, unknown>;
    expect(Object.keys(permit).sort()).toEqual([
      "deadline",
      "r",
      "s",
      "v",
      "value",
    ]);
  });

  it("auto pay falls back to self-funded when the allowance cannot be sponsored", async () => {
    const methods: string[] = [];
    const erc20Allowance = vi.fn(async () => 1_000_000n);
    const payNetDebit = vi.fn(mined);
    const settlement = settlementClient({
      handler: (_path, body) => {
        methods.push(String(body.assetTransferMethod));
        return body.assetTransferMethod === "eip3009"
          ? rejection("simulation_reverted")
          : rejection("permit2_allowance_required");
      },
      gateway: {
        erc20Allowance: erc20Allowance as never,
        payNetDebit: payNetDebit as never,
      },
    });

    const receipt = await settlement.pay(CYCLE_ID).send();

    expect(methods).toEqual(["eip3009", "permit2"]);
    expect(receipt.route).toBe(TokenRoute.SelfFunded);
    expect(erc20Allowance).toHaveBeenCalledWith(TOKEN_ADDRESS, CLEARING_HOUSE);
    expect(payNetDebit).toHaveBeenCalledTimes(1);
  });

  it("a pay fallback without an ERC-20 allowance is refused, not broadcast", async () => {
    const payNetDebit = vi.fn(mined);
    const settlement = settlementClient({
      handler: (_path, body) =>
        body.assetTransferMethod === "eip3009"
          ? rejection("simulation_reverted")
          : rejection("permit2_allowance_required"),
      gateway: {
        erc20Allowance: (async () => 0n) as never,
        payNetDebit: payNetDebit as never,
      },
    });

    const failure = await settlement
      .pay(CYCLE_ID)
      .send()
      .catch((err) => err);

    expect(failure).toBeInstanceOf(Erc20AllowanceRequiredError);
    expect(failure.needed).toBe(5000n);
    expect(failure.spender).toBe(CLEARING_HOUSE);
    expect(payNetDebit).not.toHaveBeenCalled();
  });

  it("a missing allowance without a token domain falls back to self-funding", async () => {
    const methods: string[] = [];
    const payNetDebit = vi.fn(mined);
    const settlement = settlementClient({
      handler: (_path, body) => {
        methods.push(String(body.assetTransferMethod));
        return rejection("permit2_allowance_required", { eip2612Nonce: "3" });
      },
      gateway: {
        erc20Allowance: (async () => 1_000_000n) as never,
        payNetDebit: payNetDebit as never,
      },
      tokenDomain: null,
    });

    const receipt = await settlement.pay(CYCLE_ID).send();

    // Neither the EIP-3009 digest nor the EIP-2612 permit can be built
    // without the token's domain: one Permit2 attempt, then the debtor's
    // own transaction.
    expect(methods).toEqual(["permit2"]);
    expect(receipt.route).toBe(TokenRoute.SelfFunded);
    expect(payNetDebit).toHaveBeenCalledTimes(1);
  });

  it("sponsored permit2 pay gives up when the token has no permit", async () => {
    const bodies: Record<string, unknown>[] = [];
    const settlement = settlementClient({
      handler: (_path, body) => {
        bodies.push(body);
        if (!("eip2612Permit" in body)) {
          return rejection(
            "permit2_allowance_required",
            { eip2612Nonce: "3" },
            "approve permit2 first",
          );
        }
        return success();
      },
      tokenDomain: null,
    });

    const failure = await settlement
      .pay(CYCLE_ID)
      .permit2()
      .sponsorApproval()
      .send()
      .catch((err) => err);

    expect(failure).toBeInstanceOf(Permit2AllowanceRequiredError);
    expect(failure.eip2612Nonce).toBeUndefined();
    // Re-thrown without the nonce, and without re-wrapping the message.
    expect(failure.message).toBe(
      "permit2 requires a prior approve(PERMIT2, ...): approve permit2 first",
    );
    expect(bodies).toHaveLength(1);
  });
});

describe("sponsored settlement — claim", () => {
  it("gasless claim posts only the cycle and creditor", async () => {
    const seen: { path?: string; body?: Record<string, unknown> } = {};
    const settlement = settlementClient({
      handler: (path, body) => {
        seen.path = path;
        seen.body = body;
        return success();
      },
    });

    const receipt = await settlement.claim(CYCLE_ID).gasless().send();

    expect(seen.path).toBe("/clearing/claim");
    expect(seen.body).toEqual({ cycleId: CYCLE_ID, creditor: TEST_ADDRESS });
    expect(receipt.account).toBe(TEST_ADDRESS);
  });

  it("gasless claim refuses a mismatched creditor echo", async () => {
    const other = "0x1111111111111111111111111111111111111111";
    const settlement = settlementClient({
      handler: () => success({ creditor: other }),
    });
    await expect(settlement.claim(CYCLE_ID).gasless().send()).rejects.toThrow(
      /echoed creditor/,
    );
  });

  it("auto claim falls back to self-funded when nobody sponsors", async () => {
    const gateway: Partial<ContractGateway> = {
      claimNetCreditFor: (async () => ({
        transactionHash: "0xtx",
        status: "success",
      })) as never,
    };
    const settlement = settlementClient({
      handler: () => rejection("no_relayer_available"),
      gateway,
    });

    const receipt = await settlement.claim(CYCLE_ID).send();
    expect(receipt.account).toBe(TEST_ADDRESS);
  });

  it("auto claim does not retry a rejection that names the claim", async () => {
    const settlement = settlementClient({
      handler: () => rejection("clearing_action_unavailable"),
    });
    const failure = await settlement
      .claim(CYCLE_ID)
      .send()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.code).toBe("clearing_action_unavailable");
  });

  it("auto claim does not resend a claim already in flight", async () => {
    const settlement = settlementClient({
      handler: () => rejection("duplicate_in_flight"),
    });
    const failure = await settlement
      .claim(CYCLE_ID)
      .send()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.code).toBe("duplicate_in_flight");
  });
});

/**
 * Gasless withdrawal flows against a mocked facilitator, mirroring
 * `sdk-rust/tests/gasless_withdraw.rs` and the Python suite.
 */

import { describe, expect, it } from "vitest";
import { Route } from "@/client/model";
import { WithdrawClient } from "@/client/withdraw";
import type { ContractGateway } from "@/contract";
import {
  FacilitatorRejectedError,
  InvalidParamsError,
  OutcomeUnknownError,
} from "@/errors";
import {
  type FacilitatorHandler,
  makeCtx,
  TEST_ADDRESS,
  TOKEN_ADDRESS,
} from "./helpers/ctx";

const AMOUNT = 1000n;
const RECIPIENT = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const TX_HASH = `0x${"cd".repeat(32)}`;

const success = (extra: Record<string, unknown> = {}) => ({
  json: { success: true, transaction: TX_HASH, ...extra },
});

const rejection = (code: string) => ({
  json: {
    success: false,
    errorReason: code,
    errorMessage: code.replaceAll("_", " "),
    extra: { retryable: false },
  },
});

const withdrawClient = (
  handler: FacilitatorHandler,
  gateway?: Partial<ContractGateway>,
) => new WithdrawClient(makeCtx({ handler, gateway }));

describe("gasless withdrawals", () => {
  it("request posts the signed authorization", async () => {
    const seen: { path?: string; body?: Record<string, unknown> } = {};
    const client = withdrawClient((path, body) => {
      seen.path = path;
      seen.body = body;
      return success();
    });

    const receipt = await client
      .request(TOKEN_ADDRESS, AMOUNT)
      .gasless()
      .send();

    expect(seen.path).toBe("/withdraw");
    expect(seen.body?.action).toBe("request");
    const authorization = seen.body?.authorization as Record<string, unknown>;
    expect(authorization.user).toBe(TEST_ADDRESS);
    expect(String(authorization.asset).toLowerCase()).toBe(
      TOKEN_ADDRESS.toLowerCase(),
    );
    expect(authorization.amount).toBe(`0x${AMOUNT.toString(16)}`);
    expect(typeof authorization.signature).toBe("string");

    expect(receipt.route).toBe(Route.Gasless);
    expect(receipt.account).toBe(TEST_ADDRESS);
  });

  it("cancel carries no amount", async () => {
    const seen: { body?: Record<string, unknown> } = {};
    const client = withdrawClient((_path, body) => {
      seen.body = body;
      return success();
    });

    await client.cancel(TOKEN_ADDRESS).gasless().send();

    expect(seen.body?.action).toBe("cancel");
    const authorization = seen.body?.authorization as Record<string, unknown>;
    expect(authorization.amount).toBeUndefined();
  });

  it("finalize takes no signature", async () => {
    const seen: { body?: Record<string, unknown> } = {};
    const client = withdrawClient((_path, body) => {
      seen.body = body;
      return success();
    });

    await client.finalize(TOKEN_ADDRESS).gasless().send();

    expect(seen.body).toEqual({
      action: "finalize",
      user: TEST_ADDRESS,
      asset: TOKEN_ADDRESS,
    });
  });

  it("falls back to self-funded when nobody sponsors", async () => {
    const calls: string[] = [];
    const gateway: Partial<ContractGateway> = {
      requestWithdrawal: (async () => {
        calls.push("requestWithdrawal");
        return { transactionHash: "0xtx", status: "success" };
      }) as never,
    };
    const client = withdrawClient(
      () => rejection("no_relayer_available"),
      gateway,
    );

    const receipt = await client.request(TOKEN_ADDRESS, AMOUNT).send();

    expect(receipt.route).toBe(Route.SelfFunded);
    expect(calls).toEqual(["requestWithdrawal"]);
  });

  it("does not retry a rejection that names the request", async () => {
    const client = withdrawClient(() => rejection("nonce_already_used"));
    const failure = await client
      .request(TOKEN_ADDRESS, AMOUNT)
      .send()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.code).toBe("nonce_already_used");
  });

  it.each([
    "settlement_pending",
    "invalid_transaction_state",
    "duplicate_in_flight",
  ])("does not resend a request the facilitator submitted (%s)", async (code) => {
    const calls: string[] = [];
    const gateway: Partial<ContractGateway> = {
      requestWithdrawal: (async () => {
        calls.push("requestWithdrawal");
        return { transactionHash: "0xtx", status: "success" };
      }) as never,
    };
    const client = withdrawClient(() => rejection(code), gateway);
    const failure = await client
      .request(TOKEN_ADDRESS, AMOUNT)
      .send()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.code).toBe(code);
    expect(calls).toEqual([]);
  });

  it.each([
    [TX_HASH, TX_HASH],
    ["", undefined],
  ])("carries the transaction of a rejection (%j)", async (sent, carried) => {
    const client = withdrawClient(() => ({
      json: { ...rejection("settlement_pending").json, transaction: sent },
    }));
    const failure = await client
      .request(TOKEN_ADDRESS, AMOUNT)
      .send()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.transaction).toBe(carried);
  });

  it("does not retry an unknown outcome", async () => {
    const client = withdrawClient(() => ({ status: 500, text: "boom" }));
    await expect(client.request(TOKEN_ADDRESS, AMOUNT).send()).rejects.toThrow(
      OutcomeUnknownError,
    );
  });

  it("refuses an attached authorization that disagrees with the builder", async () => {
    const client = withdrawClient(() => success());
    const authorization = await client
      .request(TOKEN_ADDRESS, AMOUNT)
      .gasless()
      .sign();
    await expect(
      client
        .request(TOKEN_ADDRESS, AMOUNT * 2n)
        .gasless()
        .authorization(authorization)
        .send(),
    ).rejects.toThrow(InvalidParamsError);
  });

  it("a request to a recipient posts its own action and signed recipient", async () => {
    const seen: { path?: string; body?: Record<string, unknown> } = {};
    const client = withdrawClient((path, body) => {
      seen.path = path;
      seen.body = body;
      return success({ recipient: RECIPIENT.toLowerCase() });
    });

    const receipt = await client
      .requestTo(TOKEN_ADDRESS, AMOUNT, RECIPIENT)
      .gasless()
      .send();

    expect(seen.path).toBe("/withdraw");
    expect(seen.body?.action).toBe("requestTo");
    const authorization = seen.body?.authorization as Record<string, unknown>;
    expect(authorization.user).toBe(TEST_ADDRESS);
    expect(authorization.recipient).toBe(RECIPIENT);
    expect(authorization.amount).toBe(`0x${AMOUNT.toString(16)}`);
    expect(receipt).toMatchObject({
      route: Route.Gasless,
      account: TEST_ADDRESS,
      recipient: RECIPIENT,
    });
  });

  it("refuses a facilitator that echoes another recipient", async () => {
    const client = withdrawClient(() =>
      success({ recipient: "0x00000000000000000000000000000000000000Be" }),
    );
    await expect(
      client.requestTo(TOKEN_ADDRESS, AMOUNT, RECIPIENT).gasless().send(),
    ).rejects.toThrow(OutcomeUnknownError);
  });

  it("refuses a zero or malformed recipient before signing anything", () => {
    const client = withdrawClient(() => success());
    expect(() =>
      client.requestTo(
        TOKEN_ADDRESS,
        AMOUNT,
        "0x0000000000000000000000000000000000000000",
      ),
    ).toThrow(/use request\(\) to be paid at your own address/);
    expect(() => client.requestTo(TOKEN_ADDRESS, AMOUNT, "0xnope")).toThrow(
      InvalidParamsError,
    );
  });

  it("a request to a recipient falls back to the wallet's own transaction", async () => {
    const calls: unknown[][] = [];
    const gateway: Partial<ContractGateway> = {
      requestWithdrawalTo: (async (...args: unknown[]) => {
        calls.push(args);
        return { transactionHash: "0xtx", status: "success" };
      }) as never,
    };
    // A facilitator that predates the action refuses its body outright.
    const client = withdrawClient(
      () => ({ status: 422, text: "unknown variant `requestTo`" }),
      gateway,
    );

    const receipt = await client
      .requestTo(TOKEN_ADDRESS, AMOUNT, RECIPIENT)
      .send();

    expect(receipt).toMatchObject({
      route: Route.SelfFunded,
      recipient: RECIPIENT,
    });
    expect(calls).toEqual([[AMOUNT, RECIPIENT, TOKEN_ADDRESS, undefined]]);
  });

  it("refuses an attached authorization that pays someone else", async () => {
    const client = withdrawClient(() => success());
    const authorization = await client
      .requestTo(TOKEN_ADDRESS, AMOUNT, RECIPIENT)
      .gasless()
      .sign();
    await expect(
      client
        .requestTo(
          TOKEN_ADDRESS,
          AMOUNT,
          "0x00000000000000000000000000000000000000Be",
        )
        .gasless()
        .authorization(authorization)
        .send(),
    ).rejects.toThrow(InvalidParamsError);
  });

  it("verifies a request to a recipient on the verify route only", async () => {
    const seen: { paths: string[]; body?: Record<string, unknown> } = {
      paths: [],
    };
    const client = withdrawClient((path, body) => {
      seen.paths.push(path);
      seen.body = body;
      return { json: { isValid: true } };
    });
    const builder = client.requestTo(TOKEN_ADDRESS, AMOUNT, RECIPIENT);
    const authorization = await builder.gasless().sign();
    await builder.gasless().authorization(authorization).verify();
    expect(seen.paths).toEqual(["/withdraw/verify"]);
    expect(seen.body?.action).toBe("requestTo");
  });

  it("request verify hits the verify route only", async () => {
    const paths: string[] = [];
    const client = withdrawClient((path) => {
      paths.push(path);
      return { json: { isValid: true } };
    });
    const authorization = await client
      .request(TOKEN_ADDRESS, AMOUNT)
      .gasless()
      .sign();
    await client
      .request(TOKEN_ADDRESS, AMOUNT)
      .gasless()
      .authorization(authorization)
      .verify();
    expect(paths).toEqual(["/withdraw/verify"]);
  });

  it("cancel verify hits the verify route only", async () => {
    const seen: { paths: string[]; body?: Record<string, unknown> } = {
      paths: [],
    };
    const client = withdrawClient((path, body) => {
      seen.paths.push(path);
      seen.body = body;
      return { json: { isValid: true } };
    });
    const authorization = await client.cancel(TOKEN_ADDRESS).gasless().sign();
    await client
      .cancel(TOKEN_ADDRESS)
      .gasless()
      .authorization(authorization)
      .verify();
    expect(seen.paths).toEqual(["/withdraw/verify"]);
    expect(seen.body?.action).toBe("cancel");
    const auth = seen.body?.authorization as Record<string, unknown>;
    expect(auth.user).toBe(TEST_ADDRESS);
    expect(auth.amount).toBeUndefined();
  });

  it("finalize verify hits the verify route only", async () => {
    const seen: { paths: string[]; body?: Record<string, unknown> } = {
      paths: [],
    };
    const client = withdrawClient((path, body) => {
      seen.paths.push(path);
      seen.body = body;
      return { json: { isValid: true } };
    });
    await client.finalize(TOKEN_ADDRESS).gasless().verify();
    expect(seen.paths).toEqual(["/withdraw/verify"]);
    expect(seen.body).toEqual({
      action: "finalize",
      user: TEST_ADDRESS,
      asset: TOKEN_ADDRESS,
    });
  });

  it("finalize verify surfaces a refusal by the clock", async () => {
    const client = withdrawClient(() => ({
      json: {
        isValid: false,
        invalidReason: "simulation_reverted",
        invalidMessage: "grace period not elapsed",
        extra: { retryable: false },
      },
    }));
    const failure = await client
      .finalize(TOKEN_ADDRESS)
      .gasless()
      .verify()
      .catch((err) => err);
    expect(failure).toBeInstanceOf(FacilitatorRejectedError);
    expect(failure.code).toBe("simulation_reverted");
    expect(failure.message).toMatch(/grace period not elapsed/);
  });
});

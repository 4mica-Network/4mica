import { describe, expect, it, vi } from "vitest";
import { MppError } from "@/errors";
import {
  type FetchContext,
  type PayingContext,
  payingFetch,
  payingMcpCall,
  SpendLimiter,
} from "@/facade/fetch";
import type { PaymentRecord } from "@/facade/models";
import { mppProtocol } from "@/facade/protocols/mpp";
import type { PaymentProtocol } from "@/facade/protocols/types";
import { x402Protocol } from "@/facade/protocols/x402";
import type { McpToolCall } from "@/facade/transports/mcp";
import {
  base64UrlToUtf8,
  challengeFromObject,
  creditReqId,
  type MppChallenge,
  MppFlow,
  parseChallenges,
  utf8ToBase64Url,
} from "@/mpp";
import { utf8ToBase64 } from "@/x402/base64";
import { fakeClient, fakeSession, SELLER, USDC, USER } from "./helpers/facade";

const URL_ = "https://api.example.com/data";
const REALM = "api.example.com";
const FUTURE = "2999-01-01T00:00:00.000Z";

const chargeRequest = (overrides: Record<string, unknown> = {}) => ({
  amount: "10000",
  currency: USDC,
  methodDetails: { chainId: 84532 },
  recipient: SELLER,
  ...overrides,
});

const encode = (value: unknown) => utf8ToBase64Url(JSON.stringify(value));

function wwwAuthenticate(
  options: {
    id?: string;
    method?: string;
    intent?: string;
    request?: Record<string, unknown>;
    expires?: string;
    extra?: string;
  } = {},
): string {
  return [
    `Payment id="${options.id ?? "challenge-1"}"`,
    `realm="${REALM}"`,
    `method="${options.method ?? "clearing"}"`,
    `intent="${options.intent ?? "charge"}"`,
    `request="${encode(options.request ?? chargeRequest())}"`,
    `expires="${options.expires ?? FUTURE}"`,
    ...(options.extra ? [options.extra] : []),
  ].join(", ");
}

const challenge402 = (header: string, problem?: unknown) =>
  new Response(problem ? JSON.stringify(problem) : null, {
    status: 402,
    headers: { "WWW-Authenticate": header },
  });

const paid = (reference = "0xcycle:0x1") =>
  new Response("ok", {
    headers: {
      "Payment-Receipt": encode({
        method: "clearing",
        reference,
        status: "success",
        timestamp: "2026-01-01T00:00:00.000Z",
      }),
    },
  });

const credentialIn = (request: Request, header = "Authorization") => {
  const value = request.headers.get(header) ?? "";
  expect(value.startsWith("Payment ")).toBe(true);
  return JSON.parse(base64UrlToUtf8(value.slice("Payment ".length)));
};

function context(
  fetchFn: typeof fetch,
  options: {
    protocols?: PaymentProtocol[];
    fake?: ReturnType<typeof fakeClient>;
  } = {},
) {
  const fake = options.fake ?? fakeClient();
  const session = fakeSession(fake);
  const records: PaymentRecord[] = [];
  const ctx: FetchContext = {
    fetchFn,
    protocols: options.protocols ?? [mppProtocol],
    sessionFor: (caip2) => (caip2 === session.caip2 ? session : undefined),
    limiter: new SpendLimiter(),
    record: (_answer, payment) => records.push(payment),
  };
  return { ctx, records, fake };
}

function seller(answer: (request: Request, call: number) => Response) {
  const calls: Request[] = [];
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    calls.push(request);
    return answer(request, calls.length);
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

describe("WWW-Authenticate parsing", () => {
  it("reads every Payment challenge and skips other schemes", () => {
    const header = [
      'Bearer realm="api"',
      wwwAuthenticate({ id: "a", method: "tempo" }),
      "Negotiate abc==",
      wwwAuthenticate({ id: "b", extra: 'opaque="b3BhcXVl"' }),
    ].join(", ");
    const challenges = parseChallenges(header);
    expect(challenges.map((c) => [c.id, c.method])).toEqual([
      ["a", "tempo"],
      ["b", "clearing"],
    ]);
    expect(challenges[1]).toMatchObject({
      realm: REALM,
      intent: "charge",
      expires: FUTURE,
      request: chargeRequest(),
    });
    expect(challenges[1]?.echo).toEqual({
      id: "b",
      realm: REALM,
      method: "clearing",
      intent: "charge",
      request: encode(chargeRequest()),
      expires: FUTURE,
      opaque: "b3BhcXVl",
    });
  });

  it("unescapes quoted values and keeps commas inside them", () => {
    const [challenge] = parseChallenges(
      wwwAuthenticate({ extra: 'description="a \\"quoted\\", value"' }),
    );
    expect(challenge?.echo.description).toBe('a "quoted", value');
  });

  it("drops challenges it cannot read", () => {
    expect(parseChallenges('Payment id="x", realm="r"')).toEqual([]);
    expect(
      parseChallenges(
        'Payment id="x", realm="r", method="clearing", intent="charge", request="not json"',
      ),
    ).toEqual([]);
    expect(parseChallenges(wwwAuthenticate({ extra: 'id="again"' }))).toEqual(
      [],
    );
    expect(parseChallenges("Bearer token")).toEqual([]);
  });
});

describe("creditReqId", () => {
  const base = { id: "challenge-1", realm: REALM };

  it("is fixed by the challenge's id and realm", () => {
    expect(creditReqId(base)).toBe(creditReqId({ ...base }));
    expect(creditReqId(base)).not.toBe(
      creditReqId({ ...base, id: "challenge-2" }),
    );
    expect(creditReqId(base)).not.toBe(
      creditReqId({ ...base, realm: "other.example.com" }),
    );
    expect(creditReqId({ id: "a", realm: "b" })).not.toBe(
      creditReqId({ id: "b", realm: "a" }),
    );
  });

  it("matches the pinned vector", () => {
    expect(`0x${creditReqId(base).toString(16)}`).toBe(
      "0xa5a982572952d7afac92f900d4243d188d2d75b98af08a99a5c3a177074a4134",
    );
  });
});

describe("MppFlow.signCharge", () => {
  const [challenge] = parseChallenges(wwwAuthenticate()) as [MppChallenge];

  it("signs a payment bound to the challenge", async () => {
    const { asClient } = fakeClient();
    const signed = await MppFlow.fromClient(asClient).signCharge(challenge);

    expect(signed.reqId).toBe(creditReqId(challenge));
    expect(signed.credential).toEqual({
      challenge: challenge.echo,
      payload: {
        payment: expect.objectContaining({
          user_address: USER,
          recipient_address: SELLER,
          asset_address: USDC,
          amount: "0x2710",
          req_id: `0x${signed.reqId.toString(16)}`,
        }),
        signature: `0x${"11".repeat(65)}`,
      },
      source: `did:pkh:eip155:84532:${USER}`,
    });
    expect(
      JSON.parse(base64UrlToUtf8(signed.header.slice("Payment ".length))),
    ).toEqual(signed.credential);
  });

  it("carries the validation the seller asks for", async () => {
    const subject = `0x${"22".repeat(32)}`;
    const [gated] = parseChallenges(
      wwwAuthenticate({
        request: chargeRequest({
          methodDetails: {
            chainId: 84532,
            validation: { validator: "wachai", subject },
          },
        }),
      }),
    ) as [MppChallenge];
    const signed = await MppFlow.fromClient(fakeClient().asClient).signCharge(
      gated,
    );
    expect(signed.credential.payload.payment.validation).toMatchObject({
      validator: "wachai",
      subject,
    });
  });

  it("refuses expired, foreign and malformed challenges", async () => {
    const flow = MppFlow.fromClient(fakeClient().asClient);
    const sign = (header: string) =>
      flow.signCharge(parseChallenges(header)[0] as MppChallenge);
    await expect(
      sign(wwwAuthenticate({ expires: "2020-01-01T00:00:00Z" })),
    ).rejects.toThrow(/expired/);
    await expect(sign(wwwAuthenticate({ method: "tempo" }))).rejects.toThrow(
      MppError,
    );
    await expect(
      sign(wwwAuthenticate({ request: chargeRequest({ methodDetails: {} }) })),
    ).rejects.toThrow(/chainId/);
    await expect(
      sign(wwwAuthenticate({ request: chargeRequest({ amount: "1.5" }) })),
    ).rejects.toThrow(MppError);
  });
});

describe("MPP over HTTP", () => {
  it("pays a clearing/charge challenge and records it", async () => {
    const { calls, fetchFn } = seller((request) =>
      request.headers.has("Authorization")
        ? paid()
        : challenge402(wwwAuthenticate()),
    );
    const { ctx, records } = context(fetchFn);

    const response = await payingFetch(ctx, URL_);

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    const credential = credentialIn(calls[1] as Request);
    expect(credential.challenge).toMatchObject({
      id: "challenge-1",
      request: encode(chargeRequest()),
    });
    expect(credential.payload.payment.recipient_address).toBe(SELLER);
    expect(records).toEqual([
      expect.objectContaining({
        protocol: "mpp",
        network: "eip155:84532",
        amountRaw: 10_000n,
        payTo: SELLER,
      }),
    ]);
  });

  it("still pays a seller that names the method credit", async () => {
    const { calls, fetchFn } = seller((request) =>
      request.headers.has("Authorization")
        ? paid()
        : challenge402(wwwAuthenticate({ method: "credit" })),
    );
    const { ctx, records } = context(fetchFn);

    const response = await payingFetch(ctx, URL_);

    expect(response.status).toBe(200);
    expect(credentialIn(calls[1] as Request).challenge.method).toBe("credit");
    expect(records).toHaveLength(1);
  });

  it("uses the header the challenge names", async () => {
    const { calls, fetchFn } = seller((request) =>
      request.headers.has("Payment-Authorization")
        ? paid()
        : challenge402(
            wwwAuthenticate({ extra: 'header="Payment-Authorization"' }),
          ),
    );
    const { ctx } = context(fetchFn);
    await payingFetch(ctx, URL_, {
      headers: { Authorization: "Bearer app-token" },
    });
    const sent = calls[1] as Request;
    expect(sent.headers.get("Authorization")).toBe("Bearer app-token");
    expect(credentialIn(sent, "Payment-Authorization").challenge.header).toBe(
      "Payment-Authorization",
    );
  });

  it("leaves other methods, expired challenges and plain 402s unpaid", async () => {
    for (const header of [
      wwwAuthenticate({ method: "tempo" }),
      wwwAuthenticate({ intent: "session" }),
      wwwAuthenticate({ expires: "2020-01-01T00:00:00Z" }),
      wwwAuthenticate({
        request: chargeRequest({ methodDetails: { chainId: 1 } }),
      }),
    ]) {
      const { calls, fetchFn } = seller(() => challenge402(header));
      const response = await payingFetch(context(fetchFn).ctx, URL_);
      expect(response.status).toBe(402);
      expect(calls).toHaveLength(1);
    }
  });

  it("checkpoints and pays the same challenge again when core asks", async () => {
    const problem = {
      type: "https://paymentauth.org/problems/verification-failed",
      status: 402,
      details: {
        errorReason: "invalid_4mica_credit_checkpoint_required",
        extra: { retryable: true },
      },
    };
    const { calls, fetchFn } = seller((request, call) => {
      if (!request.headers.has("Authorization")) {
        return challenge402(wwwAuthenticate());
      }
      return call === 2 ? challenge402(wwwAuthenticate(), problem) : paid();
    });
    const { ctx, records, fake } = context(fetchFn);

    const response = await payingFetch(ctx, URL_);

    expect(response.status).toBe(200);
    expect(fake.client.payment.checkpointActiveCycle).toHaveBeenCalledWith(
      USDC,
    );
    const [first, second] = [calls[1], calls[2]].map((request) =>
      credentialIn(request as Request),
    );
    expect(second.challenge.id).toBe(first.challenge.id);
    expect(second.payload.payment.req_id).toBe(first.payload.payment.req_id);
    expect(records).toHaveLength(1);
  });

  it("hands back a refusal it cannot fix and frees the amount", async () => {
    const problem = {
      details: { errorReason: "invalid_4mica_credit_insufficient_funds" },
    };
    const { calls, fetchFn } = seller((request) =>
      challenge402(
        wwwAuthenticate(),
        request.headers.has("Authorization") ? problem : undefined,
      ),
    );
    const { ctx, records } = context(fetchFn);
    const limiter = new SpendLimiter({ total: "0.01 USDC" });
    ctx.limiter = limiter;

    expect((await payingFetch(ctx, URL_)).status).toBe(402);
    expect((await payingFetch(ctx, URL_)).status).toBe(402);
    expect(calls).toHaveLength(4);
    expect(records).toEqual([]);
  });

  it("pays x402 first when a seller offers both", async () => {
    const both = () =>
      new Response("{}", {
        status: 402,
        headers: {
          "WWW-Authenticate": wwwAuthenticate(),
          "PAYMENT-REQUIRED": utf8ToBase64(
            JSON.stringify({
              x402Version: 2,
              resource: { url: URL_ },
              accepts: [
                {
                  scheme: "4mica-credit",
                  network: "eip155:84532",
                  asset: USDC,
                  amount: "10000",
                  payTo: SELLER,
                },
              ],
            }),
          ),
        },
      });
    const answer = (request: Request) =>
      request.headers.has("PAYMENT-SIGNATURE") ||
      request.headers.has("Authorization")
        ? new Response("ok")
        : both();

    const x402First = seller(answer);
    await payingFetch(
      context(x402First.fetchFn, { protocols: [x402Protocol, mppProtocol] })
        .ctx,
      URL_,
    );
    expect(x402First.calls[1]?.headers.has("PAYMENT-SIGNATURE")).toBe(true);

    const mppFirst = seller(answer);
    await payingFetch(
      context(mppFirst.fetchFn, { protocols: [mppProtocol, x402Protocol] }).ctx,
      URL_,
    );
    expect(mppFirst.calls[1]?.headers.has("Authorization")).toBe(true);
  });
});

describe("MPP over MCP", () => {
  const call: McpToolCall = { name: "scrape", arguments: { url: "x" } };
  const challenge = {
    id: "challenge-1",
    realm: REALM,
    method: "clearing",
    intent: "charge",
    request: chargeRequest(),
    expires: FUTURE,
    meta: { nonce: "n" },
  };
  const paymentError = (code: number, data: unknown) =>
    Object.assign(new Error("Payment Required"), { code, data });

  function tool(answer: (params: McpToolCall, call: number) => unknown) {
    const calls: McpToolCall[] = [];
    return {
      calls,
      callTool: vi.fn(async (params: McpToolCall) => {
        calls.push(params);
        const result = answer(params, calls.length);
        if (result instanceof Error) throw result;
        return result;
      }),
    };
  }

  function mcpContext() {
    const { ctx, records, fake } = context(fetch);
    return { ctx: ctx as PayingContext, records, fake };
  }

  it("reads a challenge object as it is and echoes it whole", () => {
    expect(challengeFromObject(challenge)?.echo).toBe(challenge);
    expect(challengeFromObject({ ...challenge, request: "x" })).toBeUndefined();
  });

  it("pays a tool that asks with a payment-required error", async () => {
    const mcp = tool((params) =>
      params._meta?.["org.paymentauth/credential"]
        ? {
            content: [{ type: "text", text: "done" }],
            _meta: {
              "org.paymentauth/receipt": {
                method: "clearing",
                reference: "0xcycle:0x1",
                status: "success",
                timestamp: "2026-01-01T00:00:00.000Z",
                challengeId: "challenge-1",
              },
            },
          }
        : paymentError(-32042, { httpStatus: 402, challenges: [challenge] }),
    );
    const { ctx, records } = mcpContext();

    const result = await payingMcpCall(ctx, mcp, call);

    expect(result.content).toEqual([{ type: "text", text: "done" }]);
    expect(mcp.calls[1]?._meta?.["org.paymentauth/credential"]).toMatchObject({
      challenge,
      payload: { payment: { recipient_address: SELLER } },
      source: `did:pkh:eip155:84532:${USER}`,
    });
    expect(records).toEqual([expect.objectContaining({ protocol: "mpp" })]);
  });

  it("recovers from a verification failure the payer can fix", async () => {
    const refused = paymentError(-32043, {
      httpStatus: 402,
      challenges: [challenge],
      problem: {
        details: { errorReason: "invalid_4mica_credit_cycle_mismatch" },
      },
    });
    const mcp = tool((params, n) => {
      if (!params._meta?.["org.paymentauth/credential"]) {
        return paymentError(-32042, { challenges: [challenge] });
      }
      return n === 2 ? refused : { content: [] };
    });
    const { ctx, fake } = mcpContext();

    await payingMcpCall(ctx, mcp, call);

    expect(mcp.calls).toHaveLength(3);
    expect(fake.client.payment.activeCycle).toHaveBeenCalledWith(USDC);
  });

  it("reads the reason from the text when the server flattens the error", async () => {
    const flattened = (reason: string) => ({
      content: [
        {
          type: "text",
          text: `MCP error -32043: Payment verification failed: ${reason}.`,
        },
      ],
      isError: true,
    });
    const mcp = tool((params, n) => {
      if (!params._meta?.["org.paymentauth/credential"]) {
        return paymentError(-32042, { challenges: [challenge] });
      }
      return n === 2
        ? flattened("invalid_4mica_credit_checkpoint_required")
        : { content: [] };
    });
    const { ctx, fake } = mcpContext();

    const result = await payingMcpCall(ctx, mcp, call);

    expect(result.isError).toBeUndefined();
    expect(mcp.calls).toHaveLength(3);
    expect(fake.client.payment.checkpointActiveCycle).toHaveBeenCalled();

    const final = tool((params) =>
      params._meta?.["org.paymentauth/credential"]
        ? flattened("invalid_4mica_credit_insufficient_funds")
        : paymentError(-32042, { challenges: [challenge] }),
    );
    const refused = mcpContext();
    expect((await payingMcpCall(refused.ctx, final, call)).isError).toBe(true);
    expect(final.calls).toHaveLength(2);
    expect(refused.records).toEqual([]);
  });

  it("leaves a tool's own error result alone", async () => {
    const mcp = tool(() => ({
      content: [{ type: "text", text: "upstream timed out" }],
      isError: true,
    }));
    const result = await payingMcpCall(mcpContext().ctx, mcp, call);
    expect(result.isError).toBe(true);
    expect(mcp.calls).toHaveLength(1);
  });

  it("throws a refusal it cannot fix", async () => {
    const refused = paymentError(-32043, {
      challenges: [challenge],
      problem: {
        details: { errorReason: "invalid_4mica_credit_insufficient_funds" },
      },
    });
    const mcp = tool((params) =>
      params._meta?.["org.paymentauth/credential"]
        ? refused
        : paymentError(-32042, { challenges: [challenge] }),
    );
    await expect(payingMcpCall(mcpContext().ctx, mcp, call)).rejects.toBe(
      refused,
    );
    expect(mcp.calls).toHaveLength(2);
  });
});

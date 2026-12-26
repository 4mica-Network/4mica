import { describe, expect, it } from "vitest";
import { paymentRequestIn } from "./mcp.js";
import { parseMppCredential } from "./net.js";
import { offersIn } from "./paying.js";

const request = {
  amount: "10000",
  currency: "0xToken",
  methodDetails: { chainId: 84532 },
  recipient: "0xSeller",
};
const challenge = (overrides: Record<string, unknown> = {}) => ({
  id: "c",
  realm: "seller.example",
  method: "clearing",
  intent: "charge",
  request,
  ...overrides,
});
const offer = {
  network: "eip155:84532",
  asset: "0xToken",
  amountRaw: "10000",
  payTo: "0xSeller",
};

describe("MPP offers", () => {
  it("lists clearing/charge challenges and skips the rest", () => {
    expect(
      offersIn({
        challenges: [
          challenge({ method: "tempo" }),
          challenge({ intent: "session" }),
          challenge({ request: "not decoded" }),
          challenge(),
        ],
      }),
    ).toEqual([offer]);
  });

  it("still lists a challenge that names the method credit", () => {
    expect(offersIn({ challenges: [challenge({ method: "credit" })] })).toEqual(
      [offer],
    );
  });

  it("finds the request in a payment error, a refusal and a tool result", () => {
    const data = { httpStatus: 402, challenges: [challenge()] };
    for (const code of [-32042, -32043]) {
      const asked = paymentRequestIn(
        Object.assign(new Error("pay"), { code, data }),
      );
      expect(offersIn(asked)).toEqual([offer]);
    }
    expect(
      offersIn(
        paymentRequestIn({
          content: [],
          _meta: { "org.paymentauth/payment-required": data },
        }),
      ),
    ).toEqual([offer]);
    expect(
      paymentRequestIn(
        Object.assign(new Error("other"), { code: -32602, data }),
      ),
    ).toBeUndefined();
  });

  it("reads what a credential pays from the challenge it answers", () => {
    expect(
      parseMppCredential({ challenge: challenge(), payload: {} }, "mcp://x"),
    ).toEqual({ url: "mcp://x", ...offer });
    expect(parseMppCredential({ challenge: { request: "%%" } }, "u")).toEqual({
      url: "u",
      network: undefined,
      asset: undefined,
      amountRaw: undefined,
      payTo: undefined,
    });
  });
});

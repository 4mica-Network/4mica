import { describe, expect, it } from "vitest";
import {
  emptyDraft,
  type PolicyDraft,
  toPolicyInput,
  validatePolicy,
} from "./form";

const t = (key: string) => key;
const draft = (over: Partial<PolicyDraft> = {}): PolicyDraft => ({
  ...emptyDraft(),
  name: "Research",
  ...over,
});

describe("spending policy form", () => {
  it("requires a token and at least one limit", () => {
    expect(validatePolicy(draft(), t)).toEqual({
      token: "finance.policy.errors.tokenRequired",
      limits: "finance.policy.errors.limitRequired",
    });
    for (const field of ["dailyLimit", "monthlyLimit"] as const) {
      expect(validatePolicy(draft({ [field]: "5" }), t)).toEqual({
        token: "finance.policy.errors.tokenRequired",
      });
      expect(
        validatePolicy(draft({ [field]: "5", token: "BASE_SEPOLIA:" }), t),
      ).toEqual({});
    }
  });

  it("needs an agent when the policy is for one agent", () => {
    expect(validatePolicy(draft({ scope: "AGENT" }), t)).toHaveProperty(
      "agentId",
    );
  });

  it("rejects bad amounts and thresholds", () => {
    const errors = validatePolicy(
      draft({
        token: "BASE_SEPOLIA:",
        dailyLimit: "-1",
        monthlyLimit: "0",
        alertThresholds: "10, 20, 30, 40, 50, 60",
      }),
      t,
    );
    expect(Object.keys(errors).sort()).toEqual([
      "alertThresholds",
      "dailyLimit",
      "monthlyLimit",
    ]);
  });

  it("builds the request with the token split into network and asset", () => {
    const input = toPolicyInput(
      draft({
        scope: "AGENT",
        agentId: "agt_1",
        token: "BASE_SEPOLIA:0x036cbd53842c5426634e7929541ec2318f3dcf7e",
        dailyLimit: "10",
        alertThresholds: "100, 50",
      }),
    );
    expect(input).toMatchObject({
      scope: "AGENT",
      agentId: "agt_1",
      network: "BASE_SEPOLIA",
      assetAddress: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
      dailyLimit: "10",
      monthlyLimit: null,
      alertThresholds: [50, 100],
    });
    expect(input).not.toHaveProperty("mode");
    expect(input).not.toHaveProperty("projectId");
    expect(input).not.toHaveProperty("apiKeyId");
  });
});

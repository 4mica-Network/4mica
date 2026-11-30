import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GRANTED, type MockPlatform, mockPlatform } from "../test/platform.js";
import { pollForToken } from "./device-flow.js";
import { resolvePlatform } from "./platform.js";

let platform: MockPlatform;
beforeEach(async () => {
  platform = await mockPlatform();
});
afterEach(async () => {
  await platform.close();
});

describe("polling for the token", () => {
  const pollUntil = (deadline: number) =>
    pollForToken(
      resolvePlatform({ FOURMICA_API_URL: platform.url }),
      { device_code: "device-code-1", interval: 1 },
      deadline,
      () => {},
    );

  it("stops at the deadline set when the code was issued, even mid-request", async () => {
    platform.polls.push("hang", "expired_token");
    const started = Date.now();

    await expect(pollUntil(started + 2500)).rejects.toMatchObject({
      code: "LOGIN_EXPIRED",
    });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("says a session may exist when the request cut off at the deadline used the code", async () => {
    platform.polls.push("hang", "invalid_grant");

    await expect(pollUntil(Date.now() + 2500)).rejects.toMatchObject({
      code: "LOGIN_RESPONSE_LOST",
    });
  });

  it("takes the token if the platform hands it over after the deadline", async () => {
    platform.polls.push("hang");

    await expect(pollUntil(Date.now() + 2500)).resolves.toBe(GRANTED);
  });

  it("says the code expired when the last answer was lost but nothing was redeemed", async () => {
    platform.polls.push("authorization_pending", "drop", "expired_token");

    await expect(pollUntil(Date.now() + 2500)).rejects.toMatchObject({
      code: "LOGIN_EXPIRED",
    });
  });
});

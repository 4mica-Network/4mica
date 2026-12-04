import { describe, expect, it } from "vitest";
import {
  cycleIdFromText,
  ensureHexPrefix,
  isCycleIdText,
  normalizeAddress,
  normalizePrivateKey,
  parseU256,
  serializeU256,
  ValidationError,
  validateUrl,
} from "@/utils";

describe("utils", () => {
  it("validateUrl rejects bad input", () => {
    expect(() => validateUrl("not-a-url")).toThrow(ValidationError);
  });

  it("normalizePrivateKey strips prefix and lowercases", () => {
    const key = normalizePrivateKey("0xABCDEF" + "0".repeat(58));
    expect(key).toBe("0xabcdef" + "0".repeat(58));
  });

  it("parseU256 accepts hex strings and serializes back", () => {
    const value = parseU256("0x10");
    expect(value).toBe(16n);
    expect(serializeU256(value)).toBe("0x10");
  });

  it("normalizeAddress round trips checksum", () => {
    const addr = "0x0000000000000000000000000000000000000001";
    expect(normalizeAddress(addr)).toBe(
      "0x0000000000000000000000000000000000000001",
    );
  });

  it("parseU256 rejects negatives", () => {
    expect(() => parseU256(-1)).toThrow(ValidationError);
  });

  it("parseU256 rejects NaN", () => {
    expect(() => parseU256(NaN)).toThrow(ValidationError);
  });

  it("parseU256 rejects Infinity", () => {
    expect(() => parseU256(Infinity)).toThrow(ValidationError);
  });

  it("parseU256 rejects non-numeric string", () => {
    expect(() => parseU256("not_a_number")).toThrow();
  });

  it("parseU256 accepts decimal string", () => {
    expect(parseU256("255")).toBe(255n);
  });

  it("normalizePrivateKey rejects too-short key", () => {
    expect(() => normalizePrivateKey("0xABCDEF")).toThrow(ValidationError);
  });

  it("ensureHexPrefix adds prefix when missing", () => {
    expect(ensureHexPrefix("deadbeef")).toBe("0xdeadbeef");
    expect(ensureHexPrefix("0xdeadbeef")).toBe("0xdeadbeef");
  });
});

describe("cycleIdFromText", () => {
  it("is core's keccak256 of the text id", () => {
    expect(
      cycleIdFromText("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266:1777248000"),
    ).toBe(
      "0x4bbf1b98de1cbc047a0c2a7781a0a193c3702dc39d0188f5d3fb0b4c05a46d9e",
    );
  });

  it.each([
    [
      "a checksummed asset",
      "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266:1777248000",
    ],
    ["a short asset", "0xf39fd6e51aad88f6f4ce6ab8827279cfffb9226:1777248000"],
    ["a long asset", "0xf39fd6e51aad88f6f4ce6ab8827279cfffb922660:1777248000"],
    [
      "a leading zero",
      "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266:01777248000",
    ],
    ["a negative start", "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266:-1"],
    [
      "a start past i64",
      "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266:9223372036854775808",
    ],
    ["no start", "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266:"],
    ["no asset", "base-sepolia:2026-04-30T00"],
  ])("refuses %s, which names no cycle core writes", (_, text) => {
    expect(isCycleIdText(text)).toBe(false);
    expect(() => cycleIdFromText(text)).toThrow(ValidationError);
  });

  it("takes the largest start core can write", () => {
    expect(
      isCycleIdText(
        "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266:9223372036854775807",
      ),
    ).toBe(true);
  });
});

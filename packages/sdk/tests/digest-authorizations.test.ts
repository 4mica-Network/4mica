/**
 * Authorization digest parity. The type strings are pinned exactly as in
 * `sdk-rust/src/digest.rs`, and the two domain-separator reconstructions are
 * pinned against values read from the deployed contracts (Base Sepolia USDC
 * and the canonical Permit2) — the same expectations the Rust and Python
 * suites carry.
 */

import { hashTypedData, recoverAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  CANCEL_WITHDRAWAL_TYPE,
  coreDomainSeparator,
  digestForCancelWithdrawal,
  digestForPermit2Transfer,
  digestForReceiveAuthorization,
  digestForRequestWithdrawal,
  digestForRequestWithdrawalTo,
  EIP2612_PERMIT_TYPE,
  ERC3009_TYPE,
  eip712DomainSeparator,
  PERMIT2_TRANSFER_TYPE,
  permit2DomainSeparator,
  REQUEST_WITHDRAWAL_TO_TYPE,
  REQUEST_WITHDRAWAL_TYPE,
} from "@/digest";
import { account, TEST_ADDRESS } from "./helpers/ctx";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const DOMAIN = `0x${"00112233445566778899aabbccddeeff".repeat(2)}`;
const NONCE = `0x${"de".repeat(32)}`;

describe("authorization type strings", () => {
  it("are pinned", () => {
    expect(ERC3009_TYPE).toBe(
      "ReceiveWithAuthorization(address from,address to,uint256 value," +
        "uint256 validAfter,uint256 validBefore,bytes32 nonce)",
    );
    expect(PERMIT2_TRANSFER_TYPE).toBe(
      "PermitTransferFrom(TokenPermissions permitted,address spender," +
        "uint256 nonce,uint256 deadline)" +
        "TokenPermissions(address token,uint256 amount)",
    );
    expect(EIP2612_PERMIT_TYPE).toBe(
      "Permit(address owner,address spender,uint256 value,uint256 nonce," +
        "uint256 deadline)",
    );
    expect(REQUEST_WITHDRAWAL_TYPE).toBe(
      "RequestWithdrawal(address user,address asset,uint256 amount," +
        "uint256 validAfter,uint256 validBefore,bytes32 nonce)",
    );
    expect(REQUEST_WITHDRAWAL_TO_TYPE).toBe(
      "RequestWithdrawalTo(address user,address asset,uint256 amount," +
        "address recipient,uint256 validAfter,uint256 validBefore,bytes32 nonce)",
    );
    expect(CANCEL_WITHDRAWAL_TYPE).toBe(
      "CancelWithdrawal(address user,address asset,uint256 validAfter," +
        "uint256 validBefore,bytes32 nonce)",
    );
  });
});

describe("domain separators", () => {
  it("reconstructs Base Sepolia USDC's own DOMAIN_SEPARATOR()", () => {
    // The whole risk of reconstruction is metadata disagreeing with the
    // token, so the expectation comes from the token, not from re-running
    // the formula.
    expect(eip712DomainSeparator("USDC", "2", 84532, USDC)).toBe(
      "0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818",
    );
  });

  it("is sensitive to the name", () => {
    // Base *mainnet* USDC calls itself "USD Coin"; using the wrong one is a
    // silent failure — a well-formed separator nothing verifies against.
    expect(eip712DomainSeparator("USDC", "2", 84532, USDC)).not.toBe(
      eip712DomainSeparator("USD Coin", "2", 84532, USDC),
    );
  });

  it("derives Permit2's domain to match the deployed contract", () => {
    expect(permit2DomainSeparator(84532)).toBe(
      "0x010f27a92fb9a32622f44f001dc4d15706a85b33499cfc2ce9033113ab26592c",
    );
    expect(permit2DomainSeparator(84532)).not.toBe(permit2DomainSeparator(1));
  });

  it("makes the Core4Mica domain deployment-specific", () => {
    const contract = "0x00000000000000000000000000000000C04E4a1c";
    expect(coreDomainSeparator(84532, contract)).toBe(
      eip712DomainSeparator("Core4Mica", "1", 84532, contract),
    );
    expect(coreDomainSeparator(84532, contract)).not.toBe(
      coreDomainSeparator(1, contract),
    );
    // Core signs requests under its own operator domain; reusing that name
    // would produce a well-formed separator Core4Mica rejects.
    expect(coreDomainSeparator(84532, contract)).not.toBe(
      eip712DomainSeparator("4mica", "1", 84532, contract),
    );
  });
});

describe("authorization digests", () => {
  it("receive-authorization signatures recover to the signer", async () => {
    const digest = digestForReceiveAuthorization(
      DOMAIN,
      account.address,
      "0x00000000000000000000000000000000000000Be",
      1_000_000n,
      0,
      2_000_000_000,
      NONCE,
    );
    const signature = await account.sign({ hash: digest });
    await expect(recoverAddress({ hash: digest, signature })).resolves.toBe(
      TEST_ADDRESS,
    );
  });

  it("permit2-transfer signatures recover to the signer", async () => {
    const digest = digestForPermit2Transfer(
      DOMAIN,
      USDC,
      1_000_000n,
      "0x00000000000000000000000000000000000000Be",
      42n,
      2_000_000_000,
    );
    const signature = await account.sign({ hash: digest });
    await expect(recoverAddress({ hash: digest, signature })).resolves.toBe(
      TEST_ADDRESS,
    );
  });

  it("request and cancel digests differ for the same inputs", () => {
    // The two withdrawal actions share a nonce namespace on-chain, so their
    // digests must differ even when every shared field agrees — otherwise
    // one signature would authorize both.
    const request = digestForRequestWithdrawal(
      DOMAIN,
      account.address,
      USDC,
      0n,
      0,
      2_000_000_000,
      NONCE,
    );
    const cancel = digestForCancelWithdrawal(
      DOMAIN,
      account.address,
      USDC,
      0,
      2_000_000_000,
      NONCE,
    );
    expect(request).not.toBe(cancel);
  });

  it("a request naming a recipient hashes as viem hashes the typed data", () => {
    // Pinned so the Rust and Python suites can carry the same vector.
    const treasury = "0x00000000000000000000000000000000C04E4a1c";
    const message = {
      user: "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A",
      asset: USDC,
      amount: 1_000_000n,
      recipient: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
      validAfter: 0n,
      validBefore: 2_000_000_000n,
      nonce: NONCE,
    } as const;
    const digest = digestForRequestWithdrawalTo(
      coreDomainSeparator(84532, treasury),
      message.user,
      message.asset,
      message.amount,
      message.recipient,
      0,
      2_000_000_000,
      NONCE,
    );
    expect(digest).toBe(
      hashTypedData({
        domain: {
          name: "Core4Mica",
          version: "1",
          chainId: 84532,
          verifyingContract: treasury,
        },
        types: {
          RequestWithdrawalTo: [
            { name: "user", type: "address" },
            { name: "asset", type: "address" },
            { name: "amount", type: "uint256" },
            { name: "recipient", type: "address" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "RequestWithdrawalTo",
        message,
      }),
    );
    expect(digest).toBe(
      "0x2eccf67f2fa32f923dba1898ab683375bb24619dcf1c885aebb6a5896544db63",
    );
  });

  it("matches the vector the Rust and Python SDKs pin", () => {
    expect(
      digestForRequestWithdrawalTo(
        coreDomainSeparator(
          84532,
          "0x00000000000000000000000000000000000000c0",
        ),
        "0x00000000000000000000000000000000000000a1",
        "0x000000000000000000000000000000000000da0c",
        1000n,
        "0x00000000000000000000000000000000000000b2",
        0,
        2_000_000_000,
        "0xdead00000000000000000000000000000000000000000000000000000000beef",
      ),
    ).toBe(
      "0x1717ed84b0287b81c90cacfa424d1110165efd561df2c7c9c42ea432b96f8f4b",
    );
  });

  it("the recipient is part of what is signed", () => {
    const to = (recipient: string) =>
      digestForRequestWithdrawalTo(
        DOMAIN,
        account.address,
        USDC,
        1n,
        recipient,
        0,
        2_000_000_000,
        NONCE,
      );
    expect(to("0x00000000000000000000000000000000000000Be")).not.toBe(
      to("0x00000000000000000000000000000000000000Bf"),
    );
    // Nor can a plain request be replayed as one that names the signer.
    expect(to(account.address)).not.toBe(
      digestForRequestWithdrawal(
        DOMAIN,
        account.address,
        USDC,
        1n,
        0,
        2_000_000_000,
        NONCE,
      ),
    );
  });
});

from eth_account import Account
from eth_account.messages import encode_typed_data
from eth_utils import keccak

from fourmica_sdk.digest import (
    CANCEL_WITHDRAWAL_TYPE,
    EIP2612_PERMIT_TYPE,
    ERC3009_TYPE,
    PERMIT2_TRANSFER_TYPE,
    REQUEST_WITHDRAWAL_TO_TYPE,
    REQUEST_WITHDRAWAL_TYPE,
    core_domain_separator,
    digest_for_cancel_withdrawal,
    digest_for_permit2_transfer,
    digest_for_receive_authorization,
    digest_for_request_withdrawal,
    digest_for_request_withdrawal_to,
    eip712_domain_separator,
    permit2_domain_separator,
)

USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"
KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
ACCOUNT = Account.from_key(KEY)
DOMAIN = bytes.fromhex("00112233445566778899aabbccddeeff" * 2)
NONCE = "0x" + "de" * 32


def test_type_strings_are_pinned():
    assert ERC3009_TYPE == (
        "ReceiveWithAuthorization(address from,address to,uint256 value,"
        "uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    )
    assert PERMIT2_TRANSFER_TYPE == (
        "PermitTransferFrom(TokenPermissions permitted,address spender,"
        "uint256 nonce,uint256 deadline)"
        "TokenPermissions(address token,uint256 amount)"
    )
    assert EIP2612_PERMIT_TYPE == (
        "Permit(address owner,address spender,uint256 value,uint256 nonce,"
        "uint256 deadline)"
    )
    assert REQUEST_WITHDRAWAL_TYPE == (
        "RequestWithdrawal(address user,address asset,uint256 amount,"
        "uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    )
    assert REQUEST_WITHDRAWAL_TO_TYPE == (
        "RequestWithdrawalTo(address user,address asset,uint256 amount,"
        "address recipient,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    )
    assert CANCEL_WITHDRAWAL_TYPE == (
        "CancelWithdrawal(address user,address asset,uint256 validAfter,"
        "uint256 validBefore,bytes32 nonce)"
    )


def test_reconstructed_domain_separator_matches_real_usdc():
    separator = eip712_domain_separator("USDC", "2", 84532, USDC)
    assert separator.hex() == (
        "71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818"
    )


def test_reconstructed_domain_separator_is_sensitive_to_the_name():
    assert eip712_domain_separator("USDC", "2", 84532, USDC) != (
        eip712_domain_separator("USD Coin", "2", 84532, USDC)
    )


def test_derived_permit2_domain_matches_the_deployed_contract():
    assert permit2_domain_separator(84532).hex() == (
        "010f27a92fb9a32622f44f001dc4d15706a85b33499cfc2ce9033113ab26592c"
    )
    assert permit2_domain_separator(84532) != permit2_domain_separator(1)


def test_core_domain_separator_is_deployment_specific():
    contract = "0x00000000000000000000000000000000C04E4a1c"
    assert core_domain_separator(84532, contract) == eip712_domain_separator(
        "Core4Mica", "1", 84532, contract
    )
    assert core_domain_separator(84532, contract) != core_domain_separator(1, contract)
    assert core_domain_separator(84532, contract) != eip712_domain_separator(
        "4mica", "1", 84532, contract
    )


def test_receive_authorization_signature_recovers_to_signer():
    digest = digest_for_receive_authorization(
        DOMAIN,
        ACCOUNT.address,
        "0x00000000000000000000000000000000000000Be",
        1_000_000,
        0,
        2_000_000_000,
        NONCE,
    )
    signed = ACCOUNT.unsafe_sign_hash(digest)
    assert Account._recover_hash(digest, signature=signed.signature) == ACCOUNT.address


def test_permit2_transfer_signature_recovers_to_signer():
    digest = digest_for_permit2_transfer(
        DOMAIN,
        USDC,
        1_000_000,
        "0x00000000000000000000000000000000000000Be",
        42,
        2_000_000_000,
    )
    signed = ACCOUNT.unsafe_sign_hash(digest)
    assert Account._recover_hash(digest, signature=signed.signature) == ACCOUNT.address


def test_request_and_cancel_digests_differ_for_the_same_inputs():
    request = digest_for_request_withdrawal(
        DOMAIN, ACCOUNT.address, USDC, 0, 0, 2_000_000_000, NONCE
    )
    cancel = digest_for_cancel_withdrawal(
        DOMAIN, ACCOUNT.address, USDC, 0, 2_000_000_000, NONCE
    )
    assert request != cancel


TREASURY = "0x00000000000000000000000000000000000000c0"
REQUEST_TO = {
    "user": "0x00000000000000000000000000000000000000a1",
    "asset": "0x000000000000000000000000000000000000da0c",
    "amount": 1000,
    "recipient": "0x00000000000000000000000000000000000000b2",
    "validAfter": 0,
    "validBefore": 2_000_000_000,
    "nonce": "0xdead00000000000000000000000000000000000000000000000000000000beef",
}


def request_to_digest(**changed) -> bytes:
    message = {**REQUEST_TO, **changed}
    return digest_for_request_withdrawal_to(
        core_domain_separator(84532, TREASURY), *message.values()
    )


def test_the_request_to_digest_is_the_eip712_hash_of_its_typed_data():
    """The same vector is pinned in the TypeScript and Rust SDKs."""
    typed = encode_typed_data(
        full_message={
            "types": {
                "EIP712Domain": [
                    {"name": "name", "type": "string"},
                    {"name": "version", "type": "string"},
                    {"name": "chainId", "type": "uint256"},
                    {"name": "verifyingContract", "type": "address"},
                ],
                "RequestWithdrawalTo": [
                    {"name": "user", "type": "address"},
                    {"name": "asset", "type": "address"},
                    {"name": "amount", "type": "uint256"},
                    {"name": "recipient", "type": "address"},
                    {"name": "validAfter", "type": "uint256"},
                    {"name": "validBefore", "type": "uint256"},
                    {"name": "nonce", "type": "bytes32"},
                ],
            },
            "primaryType": "RequestWithdrawalTo",
            "domain": {
                "name": "Core4Mica",
                "version": "1",
                "chainId": 84532,
                "verifyingContract": TREASURY,
            },
            "message": {
                **REQUEST_TO,
                "nonce": bytes.fromhex(REQUEST_TO["nonce"].removeprefix("0x")),
            },
        }
    )
    digest = request_to_digest()
    assert digest == keccak(b"\x19" + typed.version + typed.header + typed.body)
    assert digest.hex() == (
        "1717ed84b0287b81c90cacfa424d1110165efd561df2c7c9c42ea432b96f8f4b"
    )


def test_the_request_to_digest_binds_the_recipient():
    other = "0x00000000000000000000000000000000000000b3"
    assert request_to_digest(recipient=other) != request_to_digest()


def test_a_request_to_the_zero_address_is_not_a_plain_request():
    zero = "0x0000000000000000000000000000000000000000"
    plain = {k: v for k, v in REQUEST_TO.items() if k != "recipient"}
    assert request_to_digest(recipient=zero) != digest_for_request_withdrawal(
        core_domain_separator(84532, TREASURY), *plain.values()
    )

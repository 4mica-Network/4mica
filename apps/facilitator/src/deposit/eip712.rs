use alloy::primitives::{Address, B256, Signature, U256, normalize_v};
use alloy::sol;
use alloy::sol_types::SolStruct;
use sdk_4mica::contract::PERMIT2_ADDRESS;

use super::DepositError;

sol! {
    struct ReceiveWithAuthorization {
        address from;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
    }

    struct TokenPermissions {
        address token;
        uint256 amount;
    }

    struct Permit {
        address owner;
        address spender;
        uint256 value;
        uint256 nonce;
        uint256 deadline;
    }

    struct PermitTransferFrom {
        TokenPermissions permitted;
        address spender;
        uint256 nonce;
        uint256 deadline;
    }
}

pub(crate) fn receive_authorization_digest(
    domain_separator: B256,
    from: Address,
    to: Address,
    value: U256,
    valid_after: U256,
    valid_before: U256,
    nonce: B256,
) -> B256 {
    let message = ReceiveWithAuthorization {
        from,
        to,
        value,
        validAfter: valid_after,
        validBefore: valid_before,
        nonce,
    };
    eip712_digest(domain_separator, message.eip712_hash_struct())
}

pub(super) fn eip712_digest(domain_separator: B256, struct_hash: B256) -> B256 {
    let mut buf = [0u8; 66];
    buf[0] = 0x19;
    buf[1] = 0x01;
    buf[2..34].copy_from_slice(domain_separator.as_slice());
    buf[34..66].copy_from_slice(struct_hash.as_slice());
    alloy::primitives::keccak256(buf)
}

pub(super) fn require_signer(
    digest: &B256,
    r: B256,
    s: B256,
    v: u8,
    declared: Address,
) -> Result<(), DepositError> {
    let recovered = recover_signer(digest, r, s, v)?;
    if recovered != declared {
        return Err(DepositError::SignatureMismatch {
            recovered,
            declared,
        });
    }
    Ok(())
}

pub(crate) fn permit2_domain_separator(chain_id: u64) -> B256 {
    let type_hash = alloy::primitives::keccak256(
        b"EIP712Domain(string name,uint256 chainId,address verifyingContract)".as_slice(),
    );
    let mut encoded = Vec::with_capacity(32 * 4);
    encoded.extend_from_slice(type_hash.as_slice());
    encoded.extend_from_slice(alloy::primitives::keccak256(b"Permit2".as_slice()).as_slice());
    encoded.extend_from_slice(&U256::from(chain_id).to_be_bytes::<32>());
    encoded.extend_from_slice(PERMIT2_ADDRESS.into_word().as_slice());
    alloy::primitives::keccak256(encoded)
}

pub(crate) fn permit_transfer_from_digest(
    domain_separator: B256,
    token: Address,
    amount: U256,
    spender: Address,
    nonce: U256,
    deadline: U256,
) -> B256 {
    let message = PermitTransferFrom {
        permitted: TokenPermissions { token, amount },
        spender,
        nonce,
        deadline,
    };
    eip712_digest(domain_separator, message.eip712_hash_struct())
}

pub(crate) fn recover_signer(
    digest: &B256,
    r: B256,
    s: B256,
    v: u8,
) -> Result<Address, DepositError> {
    let parity = normalize_v(v as u64).ok_or_else(|| {
        DepositError::MalformedSignature(format!("invalid signature v: {v}, expected 27/28"))
    })?;

    Signature::from_scalars_and_parity(r, s, parity)
        .recover_address_from_prehash(digest)
        .map_err(|err| DepositError::MalformedSignature(format!("unrecoverable signature: {err}")))
}

pub(super) fn permit_digest(
    domain_separator: B256,
    owner: Address,
    spender: Address,
    value: U256,
    nonce: U256,
    deadline: U256,
) -> B256 {
    let message = Permit {
        owner,
        spender,
        value,
        nonce,
        deadline,
    };
    eip712_digest(domain_separator, message.eip712_hash_struct())
}

pub(crate) fn require_signer_from_bytes(
    digest: &B256,
    signature: &[u8],
    declared: Address,
) -> Result<(), DepositError> {
    let signature = Signature::try_from(signature).map_err(|err| {
        DepositError::MalformedSignature(format!("invalid permit2 signature: {err}"))
    })?;
    let recovered = signature
        .recover_address_from_prehash(digest)
        .map_err(|err| {
            DepositError::MalformedSignature(format!("unrecoverable signature: {err}"))
        })?;
    if recovered != declared {
        return Err(DepositError::SignatureMismatch {
            recovered,
            declared,
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error_code::{ErrorCode, Refusal};
    use alloy::primitives::{address, b256};
    use alloy::signers::SignerSync;
    use alloy::signers::local::PrivateKeySigner;
    use sdk_4mica::contract::Core4Mica::ReceiveAuthorization;

    const CONTRACT: Address = address!("00000000000000000000000000000000c04e4a1c");
    const DOMAIN: B256 = b256!("1111111111111111111111111111111111111111111111111111111111111111");

    fn auth(from: Address) -> ReceiveAuthorization {
        ReceiveAuthorization {
            from,
            validAfter: U256::ZERO,
            validBefore: U256::from(2_000_000_000u64),
            nonce: B256::repeat_byte(0x42),
            v: 27,
            r: B256::ZERO,
            s: B256::ZERO,
        }
    }

    #[test]
    fn eip2612_digest_matches_an_independently_computed_hash() {
        use alloy::primitives::keccak256;

        let owner = address!("00000000000000000000000000000000000000a1");
        let value = U256::from(1_000u64);
        let nonce = U256::from(3u64);
        let deadline = U256::from(2_000_000_000u64);

        let type_hash = keccak256(
            b"Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
                .as_slice(),
        );
        let word = |a: Address| {
            let mut w = [0u8; 32];
            w[12..].copy_from_slice(a.as_slice());
            w
        };
        let mut encoded = Vec::with_capacity(32 * 6);
        encoded.extend_from_slice(type_hash.as_slice());
        encoded.extend_from_slice(&word(owner));
        encoded.extend_from_slice(&word(PERMIT2_ADDRESS));
        encoded.extend_from_slice(&value.to_be_bytes::<32>());
        encoded.extend_from_slice(&nonce.to_be_bytes::<32>());
        encoded.extend_from_slice(&deadline.to_be_bytes::<32>());

        let expected = eip712_digest(DOMAIN, keccak256(encoded));
        let actual = eip712_digest(
            DOMAIN,
            Permit {
                owner,
                spender: PERMIT2_ADDRESS,
                value,
                nonce,
                deadline,
            }
            .eip712_hash_struct(),
        );
        assert_eq!(actual, expected);
    }

    #[test]
    fn permit2_domain_matches_an_independently_computed_separator() {
        use alloy::primitives::keccak256;

        let chain_id = 1337u64;
        let type_hash = keccak256(
            b"EIP712Domain(string name,uint256 chainId,address verifyingContract)".as_slice(),
        );
        let mut encoded = Vec::with_capacity(32 * 4);
        encoded.extend_from_slice(type_hash.as_slice());
        encoded.extend_from_slice(keccak256(b"Permit2".as_slice()).as_slice());
        encoded.extend_from_slice(&U256::from(chain_id).to_be_bytes::<32>());
        let mut word = [0u8; 32];
        word[12..].copy_from_slice(PERMIT2_ADDRESS.as_slice());
        encoded.extend_from_slice(&word);

        assert_eq!(permit2_domain_separator(chain_id), keccak256(encoded));
    }

    #[test]
    fn digest_matches_an_independently_computed_eip3009_hash() {
        use alloy::primitives::keccak256;

        let from = address!("00000000000000000000000000000000000000a1");
        let value = U256::from(1_000_000u64);
        let valid_after = U256::ZERO;
        let valid_before = U256::from(2_000_000_000u64);
        let nonce = B256::repeat_byte(0x42);

        let type_hash = keccak256(
            b"ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
                .as_slice(),
        );
        let word = |a: Address| {
            let mut w = [0u8; 32];
            w[12..].copy_from_slice(a.as_slice());
            w
        };
        let mut encoded = Vec::with_capacity(32 * 7);
        encoded.extend_from_slice(type_hash.as_slice());
        encoded.extend_from_slice(&word(from));
        encoded.extend_from_slice(&word(CONTRACT));
        encoded.extend_from_slice(&value.to_be_bytes::<32>());
        encoded.extend_from_slice(&valid_after.to_be_bytes::<32>());
        encoded.extend_from_slice(&valid_before.to_be_bytes::<32>());
        encoded.extend_from_slice(nonce.as_slice());

        let mut buf = Vec::with_capacity(66);
        buf.push(0x19);
        buf.push(0x01);
        buf.extend_from_slice(DOMAIN.as_slice());
        buf.extend_from_slice(keccak256(encoded).as_slice());
        let expected = keccak256(buf);

        let actual = receive_authorization_digest(
            DOMAIN,
            from,
            CONTRACT,
            value,
            valid_after,
            valid_before,
            nonce,
        );
        assert_eq!(actual, expected);
    }

    #[test]
    fn recover_signer_round_trips_a_real_signature() {
        let signer = PrivateKeySigner::random();
        let from = signer.address();
        let value = U256::from(1_000_000u64);
        let valid_before = U256::from(2_000_000_000u64);
        let nonce = B256::repeat_byte(0x42);

        let digest = receive_authorization_digest(
            DOMAIN,
            from,
            CONTRACT,
            value,
            U256::ZERO,
            valid_before,
            nonce,
        );
        let sig = signer.sign_hash_sync(&digest).expect("sign");

        let authorization = ReceiveAuthorization {
            from,
            validAfter: U256::ZERO,
            validBefore: valid_before,
            nonce,
            v: 27 + sig.v() as u8,
            r: sig.r().into(),
            s: sig.s().into(),
        };

        let recovered = recover_signer(&digest, authorization.r, authorization.s, authorization.v)
            .expect("recover");
        assert_eq!(recovered, from);
    }

    #[test]
    fn recover_signer_rejects_an_invalid_v() {
        let mut authorization = auth(Address::ZERO);
        authorization.v = 42;
        let err = recover_signer(
            &B256::ZERO,
            authorization.r,
            authorization.s,
            authorization.v,
        )
        .expect_err("expected v rejection");
        assert_eq!(err.code(), ErrorCode::InvalidSignature);
    }
}

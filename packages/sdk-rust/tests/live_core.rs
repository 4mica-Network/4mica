use std::str::FromStr;

use alloy::primitives::B256;
use alloy::signers::local::PrivateKeySigner;
use sdk_4mica::error::WithdrawError;
use sdk_4mica::{Address, Asset, Client, ClientBuilder, Route, U256};

const DEFAULT_CORE_URL: &str = "http://localhost:3000";

async fn live_client() -> anyhow::Result<Option<Client<PrivateKeySigner>>> {
    if std::env::var("SDK_LOCAL_E2E").as_deref() != Ok("1") {
        eprintln!("skipping: set SDK_LOCAL_E2E=1 with a core on {DEFAULT_CORE_URL}");
        return Ok(None);
    }
    let url = std::env::var("E2E_CORE_URL").unwrap_or_else(|_| DEFAULT_CORE_URL.to_string());
    let client = ClientBuilder::default()
        .rpc_url(url)
        .signer(PrivateKeySigner::random())
        .connect()
        .await?;
    Ok(Some(client))
}

/// A client for a wallet that holds funds on the stack's chain, from `E2E_PAYER_KEY`.
async fn funded_client() -> anyhow::Result<Option<Client<PrivateKeySigner>>> {
    if std::env::var("SDK_LOCAL_E2E").as_deref() != Ok("1") {
        eprintln!("skipping: set SDK_LOCAL_E2E=1 with a core on {DEFAULT_CORE_URL}");
        return Ok(None);
    }
    let Ok(key) = std::env::var("E2E_PAYER_KEY") else {
        eprintln!("skipping: set E2E_PAYER_KEY to a wallet with native funds on the chain");
        return Ok(None);
    };
    let url = std::env::var("E2E_CORE_URL").unwrap_or_else(|_| DEFAULT_CORE_URL.to_string());
    let client = ClientBuilder::default()
        .rpc_url(url)
        .signer(key.parse::<PrivateKeySigner>()?)
        .connect()
        .await?;
    Ok(Some(client))
}

async fn settled_asset(client: &Client<PrivateKeySigner>) -> anyhow::Result<Asset> {
    let tokens = client.tokens.supported().await?;
    let token = tokens
        .tokens
        .first()
        .ok_or_else(|| anyhow::anyhow!("core lists no supported token"))?;
    Ok(Asset::Erc20(Address::from_str(&token.address)?))
}

#[tokio::test]
async fn a_fresh_wallet_reads_its_settlement_state() -> anyhow::Result<()> {
    let Some(client) = live_client().await? else {
        return Ok(());
    };
    client.login().await?;

    let positions = client.settlement.positions().await?;
    assert!(positions.is_empty(), "{positions:?}");

    let asset = settled_asset(&client).await?;
    let cycle = client.payment.active_cycle(asset).await?;
    let cycle_id = B256::from_str(&cycle.cycle_id)?;

    let issued = client.payment.list_issued(cycle_id, Some(10), None).await?;
    assert_eq!(B256::from_str(&issued.cycle_id)?, cycle_id);
    assert_eq!(issued.cycle_id_text, cycle.cycle_id_text);
    assert!(issued.guarantees.is_empty(), "{issued:?}");
    assert_eq!(issued.next_cursor, None);

    let received = client
        .payment
        .list_received(cycle_id, Some(10), None)
        .await?;
    assert_eq!(B256::from_str(&received.cycle_id)?, cycle_id);
    assert!(received.guarantees.is_empty(), "{received:?}");

    Ok(())
}

/// A withdrawal request that names its payout recipient, against a real Treasury: the SDK's
/// own transaction calls `requestWithdrawalTo`, and the recipient is read back off the chain.
#[tokio::test]
async fn a_withdrawal_request_names_its_recipient_on_chain() -> anyhow::Result<()> {
    let Some(client) = funded_client().await? else {
        return Ok(());
    };
    let asset = Asset::Native;
    let pending = match client.account.withdrawal_recipient(asset).await {
        Ok(pending) => pending,
        Err(err) => {
            eprintln!("skipping: the Treasury predates requestWithdrawalTo ({err})");
            return Ok(());
        }
    };
    // One left by an earlier run would be overwritten, or refuse this one.
    if pending.is_some() {
        client.withdraw.cancel(asset).self_funded().send().await?;
    }

    let amount = U256::from(1_000u64);
    if client.account.withdrawable_balance(asset).await? < amount {
        client
            .deposit
            .of(asset, U256::from(1_000_000_000_000_000u64))
            .send()
            .await?;
    }

    let recipient = PrivateKeySigner::random().address();
    let receipt = client
        .withdraw
        .request_to(asset, amount, recipient)
        .send()
        .await?;
    assert_eq!(
        receipt.route,
        Route::SelfFunded,
        "no facilitator is configured"
    );
    assert_eq!(receipt.recipient, Some(recipient));
    assert_eq!(
        client.account.withdrawal_recipient(asset).await?,
        Some(recipient),
        "the Treasury must record the recipient the request named"
    );

    client.withdraw.cancel(asset).send().await?;
    assert_eq!(client.account.withdrawal_recipient(asset).await?, None);

    // A request that names nobody pays the signer.
    client.withdraw.request(asset, amount).send().await?;
    assert_eq!(
        client.account.withdrawal_recipient(asset).await?,
        Some(client.signer_address())
    );

    // One request per asset can be pending: a second is refused and the first stands. A
    // Treasury deployed before that rule lets the second replace the first.
    match client
        .withdraw
        .request_to(asset, amount, recipient)
        .send()
        .await
    {
        Err(WithdrawError::AlreadyRequested) => assert_eq!(
            client.account.withdrawal_recipient(asset).await?,
            Some(client.signer_address()),
            "the refused request must leave the pending one as it was"
        ),
        Ok(_) => {
            eprintln!("this Treasury predates the one-pending-request rule: the second replaced");
            assert_eq!(
                client.account.withdrawal_recipient(asset).await?,
                Some(recipient)
            );
        }
        Err(other) => return Err(other.into()),
    }

    client.withdraw.cancel(asset).send().await?;
    assert_eq!(client.account.withdrawal_recipient(asset).await?, None);

    Ok(())
}

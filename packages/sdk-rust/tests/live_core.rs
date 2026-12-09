use std::str::FromStr;

use alloy::primitives::B256;
use alloy::signers::local::PrivateKeySigner;
use sdk_4mica::{Address, Asset, Client, ClientBuilder};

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

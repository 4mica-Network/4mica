use alloy::signers::local::PrivateKeySigner;
use sdk_4mica::prelude::*;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let signer: PrivateKeySigner = std::env::var("PRIVATE_KEY")?.parse()?;
    let client = ClientBuilder::default()
        .rpc_url("https://base.sepolia.api.4mica.io/")
        .facilitator_url("https://testnet.payment.4mica.io/")
        .signer(signer)
        .connect()
        .await?;

    let usdc: Address = "0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f".parse()?;
    let receipt = client
        .deposit
        .of(Asset::Erc20(usdc), U256::from(1_000_000)) // 1 USDC, 6 decimals
        .gasless()
        .send()
        .await?;

    println!("{:?}: {}", receipt.route, receipt.tx_hash);
    Ok(())
}

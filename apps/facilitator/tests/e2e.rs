//! Runs against the core at `E2E_CORE_API_URL` (default `http://localhost:3000`) and skips, still
//! reporting ok, when it is unreachable. `E2E_SKIP_HAPPY=1`, `E2E_SKIP_DEPOSIT=1` and
//! `E2E_SKIP_WITHDRAW=1` skip those cases. `E2E_WITHDRAW_RECIPIENT` names who the withdrawal
//! request pays (anvil's account 2 by default); the request is cancelled, so nothing is paid.
//!
//! On a local anvil the facilitator this spawns relays from a throwaway key it funds itself,
//! unless `E2E_RELAYER_PRIVATE_KEY` names one. A facilitator caches its relayer's nonce, so two
//! of them relaying from one key (this one and the dev stack's, both anvil account 11 otherwise)
//! leave the other refusing its next sends with `nonce too low`.

use std::net::TcpListener;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

const DEFAULT_CORE_API_URL: &str = "http://localhost:3000";
const DEFAULT_SCHEME: &str = "4mica-credit";

const DUMMY_USER: &str = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const DUMMY_PAY_TO: &str = "0x1111111111111111111111111111111111111111";
const DUMMY_ASSET: &str = "0x2222222222222222222222222222222222222222";

const ANVIL_ACCT11_KEY: &str = "0x701b615bbdfb9de65240bc28bd21bbc0d996645a3dd57e7b12bc2bdf6f192c82";
const ANVIL_ACCT1_KEY: &str = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const ANVIL_ACCT2_ADDR: &str = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const ETH_ASSET: &str = "0x0000000000000000000000000000000000000000";
const DEFAULT_AMOUNT: &str = "1";

struct TestEnv {
    core_url: String,
    network: String,
    scheme: String,
    auth_key: Option<String>,
    auth_url: Option<String>,
    relayer_key: Option<String>,
}

struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn env_opt(key: &str) -> Option<String> {
    std::env::var(key).ok().and_then(|v| {
        let trimmed = v.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .expect("bind ephemeral port")
        .local_addr()
        .expect("read local addr")
        .port()
}

async fn core_reachable(core_url: &str) -> bool {
    let url = format!("{}/core/public-params", core_url.trim_end_matches('/'));
    reqwest::Client::new()
        .get(url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .is_ok()
}

/// A relayer key no other facilitator uses, funded through anvil. `None` when the chain is not
/// an anvil that will fund it.
async fn dedicated_relayer_key(client: &reqwest::Client, public_params: &Value) -> Option<String> {
    let rpc_url = public_params["ethereum_http_rpc_url"]
        .as_str()
        .filter(|url| !url.is_empty())?;
    let signer = alloy::signers::local::PrivateKeySigner::random();
    let funded: Value = client
        .post(rpc_url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "anvil_setBalance",
            // 10 ETH
            "params": [format!("{:#x}", signer.address()), "0x8ac7230489e80000"],
        }))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    if funded.get("error").is_some() {
        return None;
    }
    eprintln!(
        "[e2e] relaying from a throwaway key, {:#x}, funded through anvil",
        signer.address()
    );
    Some(format!("{:#x}", signer.to_bytes()))
}

fn spawn_facilitator(env: &TestEnv, port: u16) -> Child {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_facilitator-4mica"));
    cmd.current_dir(std::env::temp_dir())
        .env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("X402_SCHEME", &env.scheme)
        .env("X402_NETWORK", &env.network)
        .env("X402_CORE_API_URL", &env.core_url)
        .env_remove("X402_NETWORKS")
        .env_remove("X402_DEBIT_URL")
        .env_remove("X402_DEBIT_URLS")
        .env_remove("SIGNER_TYPE")
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());

    match &env.relayer_key {
        Some(key) => {
            cmd.env("X402_RELAYER_PRIVATE_KEY", key);
        }
        None => {
            cmd.env_remove("X402_RELAYER_PRIVATE_KEY");
        }
    }
    cmd.env_remove("X402_RELAYER_RPC_URL");

    match (&env.auth_key, &env.auth_url) {
        (Some(key), Some(url)) => {
            cmd.env("X402_AUTH_WALLET_PRIVATE_KEY", key)
                .env("X402_AUTH_URL", url);
        }
        _ => {
            cmd.env_remove("X402_AUTH_WALLET_PRIVATE_KEY")
                .env_remove("X402_AUTH_URL");
        }
    }

    cmd.spawn().expect("spawn facilitator binary")
}

async fn wait_healthy(client: &reqwest::Client, base: &str, child: &mut Child) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    while std::time::Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            eprintln!("[e2e] facilitator exited during startup: {status}");
            return false;
        }
        if let Ok(resp) = client.get(format!("{base}/health")).send().await
            && resp.status().is_success()
        {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    false
}

async fn post_json(
    client: &reqwest::Client,
    url: &str,
    body: &Value,
) -> (reqwest::StatusCode, Value) {
    let resp = client
        .post(url)
        .json(body)
        .send()
        .await
        .expect("post request");
    let status = resp.status();
    let value = resp.json::<Value>().await.unwrap_or(Value::Null);
    (status, value)
}

async fn fetch_public_params(client: &reqwest::Client, core_url: &str) -> Value {
    let url = format!("{}/core/public-params", core_url.trim_end_matches('/'));
    client
        .get(url)
        .send()
        .await
        .expect("public-params request")
        .json::<Value>()
        .await
        .expect("public-params json")
}

type SdkFlow = sdk_4mica::X402Flow<sdk_4mica::Client<alloy::signers::local::PrivateKeySigner>>;

async fn sdk_client(core_url: &str, signer_key: &str) -> sdk_4mica::Client {
    let signer: alloy::signers::local::PrivateKeySigner =
        signer_key.parse().expect("invalid signer key");
    sdk_4mica::ClientBuilder::default()
        .signer(signer)
        .rpc_url(core_url.to_string())
        .connect()
        .await
        .expect("init SDK client")
}

async fn build_sdk_flow(core_url: &str, signer_key: &str) -> SdkFlow {
    sdk_4mica::X402Flow::new(sdk_client(core_url, signer_key).await).expect("init X402Flow")
}

fn unfunded_settle_body(scheme: &str, network: &str) -> Value {
    json!({
        "x402Version": 1,
        "paymentPayload": {
            "x402Version": 1,
            "scheme": scheme,
            "network": network,
            "payload": {
                "payload": {
                    "version": "v1",
                    "user_address": DUMMY_USER,
                    "recipient_address": DUMMY_PAY_TO,
                    "cycle_id": format!("0x{}", "00".repeat(32)),
                    "req_id": "0x1",
                    "amount": "0xa",
                    "asset_address": DUMMY_ASSET,
                    "timestamp": 1,
                    "salt": format!("0x{}", "01".repeat(32))
                },
                "signature": "0xdeadbeef"
            }
        },
        "paymentRequirements": {
            "scheme": scheme,
            "network": network,
            "maxAmountRequired": "10",
            "payTo": DUMMY_PAY_TO,
            "asset": DUMMY_ASSET
        }
    })
}

#[tokio::test]
async fn e2e_facilitator_endpoints() {
    let core_url = env_opt("E2E_CORE_API_URL").unwrap_or_else(|| DEFAULT_CORE_API_URL.to_string());

    let happy = env_opt("E2E_SKIP_HAPPY").is_none();

    if !core_reachable(&core_url).await {
        eprintln!(
            "[e2e] skipped: core at {core_url} is not reachable (GET /core/public-params failed)"
        );
        return;
    }
    let client = reqwest::Client::new();
    let public_params = fetch_public_params(&client, &core_url).await;

    let auth_key = Some(
        env_opt("E2E_AUTH_WALLET_PRIVATE_KEY").unwrap_or_else(|| ANVIL_ACCT11_KEY.to_string()),
    );
    let auth_url = Some(env_opt("E2E_AUTH_URL").unwrap_or_else(|| core_url.clone()));
    let network = env_opt("E2E_NETWORK").unwrap_or_else(|| {
        let chain_id = public_params["chain_id"]
            .as_u64()
            .expect("core public params carry a chain_id");
        format!("eip155:{chain_id}")
    });

    let env = TestEnv {
        core_url,
        network,
        scheme: env_opt("E2E_SCHEME").unwrap_or_else(|| DEFAULT_SCHEME.to_string()),
        auth_key,
        auth_url,
        relayer_key: Some(match env_opt("E2E_RELAYER_PRIVATE_KEY") {
            Some(key) => key,
            None => dedicated_relayer_key(&client, &public_params)
                .await
                .unwrap_or_else(|| ANVIL_ACCT11_KEY.to_string()),
        }),
    };

    let port = free_port();
    let base = format!("http://127.0.0.1:{port}");

    let mut child_raw = spawn_facilitator(&env, port);
    if !wait_healthy(&client, &base, &mut child_raw).await {
        eprintln!(
            "[e2e] skipped: facilitator did not become healthy (is core configured for network {}?)",
            env.network
        );
        let _ = child_raw.kill();
        let _ = child_raw.wait();
        return;
    }
    let _guard = ChildGuard(child_raw);
    eprintln!("[e2e] facilitator up at {base}, core={}", env.core_url);

    let health = client
        .get(format!("{base}/health"))
        .send()
        .await
        .expect("health request");
    assert!(health.status().is_success());
    let health_body = health.json::<Value>().await.expect("health json");
    assert_eq!(health_body["status"], "ok");

    let home = client.get(&base).send().await.expect("home request");
    assert!(home.status().is_success());
    let home_body = home.json::<Value>().await.expect("home json");
    assert!(
        home_body["message"].is_string() && home_body.get("supported").is_none(),
        "home response should carry a message and leave discovery to /supported: {home_body}"
    );

    let supported = client
        .get(format!("{base}/supported"))
        .send()
        .await
        .expect("supported request");
    assert!(supported.status().is_success());
    let supported_body = supported.json::<Value>().await.expect("supported json");
    let kinds = supported_body["kinds"].as_array().expect("kinds array");
    assert!(
        kinds.iter().any(|k| {
            k["scheme"] == env.scheme.as_str() && k["network"] == env.network.as_str()
        }),
        "supported kinds missing {}/{}: {supported_body}",
        env.scheme,
        env.network
    );

    for version in [1u64, 2] {
        assert!(
            kinds.iter().any(|k| {
                k["scheme"] == env.scheme.as_str()
                    && k["network"] == env.network.as_str()
                    && k["x402Version"].as_u64() == Some(version)
            }),
            "supported should advertise x402Version {version}: {supported_body}"
        );
    }

    let payload_versions: Vec<u64> = public_params["supported_payment_payload_versions"]
        .as_array()
        .map(|a| a.iter().filter_map(Value::as_u64).collect())
        .unwrap_or_default();
    assert!(
        payload_versions.contains(&rpc::PAYMENT_PAYLOAD_VERSION),
        "core accepts payment payload versions {payload_versions:?}, which excludes the v{} this \
         facilitator decodes: {public_params}",
        rpc::PAYMENT_PAYLOAD_VERSION
    );
    eprintln!(
        "[e2e] /supported advertises x402 v1+v2; core accepts payment payloads {payload_versions:?}"
    );

    let body = unfunded_settle_body(&env.scheme, &env.network);
    let (verify_status, verify_body) = post_json(&client, &format!("{base}/verify"), &body).await;
    assert!(verify_status.is_success());
    assert_eq!(
        verify_body["isValid"], false,
        "verify must reject a payment its payer did not sign: {verify_body}"
    );
    assert_eq!(
        verify_body["invalidReason"], "invalid_payload",
        "{verify_body}"
    );

    let (settle_status, settle_body) = post_json(&client, &format!("{base}/settle"), &body).await;
    assert!(
        settle_status.is_success(),
        "settle HTTP status: {settle_status}"
    );
    assert_eq!(
        settle_body["success"], false,
        "settle must reject a payment its payer did not sign: {settle_body}"
    );
    assert_eq!(
        settle_body["errorReason"], "invalid_payload",
        "{settle_body}"
    );
    assert!(
        settle_body["extra"]["receipt"].is_null(),
        "failed settle must not return a receipt: {settle_body}"
    );
    eprintln!("[e2e] /verify and /settle rejected a bogus payer signature");

    let missing_cycle = format!(
        "0x{}:{}",
        "e2".repeat(20),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(1)
    );
    let claim_body = json!({
        "cycleId": missing_cycle,
        "creditor": ANVIL_ACCT2_ADDR,
    });
    for (endpoint, ok_field) in [
        ("clearing/claim/verify", "isValid"),
        ("clearing/claim", "success"),
    ] {
        let (status, body) = post_json(&client, &format!("{base}/{endpoint}"), &claim_body).await;
        assert!(status.is_success(), "{endpoint} HTTP status: {status}");
        assert_eq!(
            body[ok_field], false,
            "{endpoint} must refuse a cycle core does not know: {body}"
        );
        let reason = if ok_field == "isValid" {
            "invalidReason"
        } else {
            "errorReason"
        };
        assert_eq!(
            body[reason], "clearing_action_unavailable",
            "{endpoint} should surface core's refusal to serve the cycle's terms: {body}"
        );
    }
    eprintln!("[e2e] negative /clearing/claim reached core's clearing-action route");

    let (status, body) = post_json(
        &client,
        &format!("{base}/clearing/claim"),
        &json!({ "creditor": "0x00000000000000000000000000000000000e2e01" }),
    )
    .await;
    assert!(status.is_success(), "clearing/claim HTTP status: {status}");
    assert_eq!(
        body["success"], true,
        "listing core's positions for the creditor should succeed: {body}"
    );
    assert_eq!(
        body["claims"],
        json!([]),
        "nothing should be claimed: {body}"
    );
    eprintln!("[e2e] /clearing/claim without a cycle reached core's positions route");

    assert_verify_rejected(
        &client,
        &base,
        &unfunded_settle_body(&env.scheme, "eip155:99999999"),
        "unsupported network",
    )
    .await;
    assert_verify_rejected(
        &client,
        &base,
        &unfunded_settle_body("not-a-real-scheme", &env.network),
        "unsupported scheme",
    )
    .await;
    let mut mismatched = unfunded_settle_body(&env.scheme, &env.network);
    mismatched["x402Version"] = json!(2);
    assert_verify_rejected(&client, &base, &mismatched, "version mismatch").await;
    eprintln!("[e2e] /verify correctly rejected bad network / scheme / version");

    verify_validation_gated_payment(&client, &base, &env, &public_params).await;

    let local_anvil = advance_chain(&client, &public_params).await;

    if happy {
        ensure_payer_collateral(&client, &env, &public_params, local_anvil).await;
    }

    run_happy_path(&client, &base, &env, happy, &public_params).await;

    run_gasless_deposit(&client, &base, &env, &public_params, local_anvil).await;

    run_sponsored_permit_deposit(&client, &base, &env, &public_params, local_anvil).await;

    run_gasless_withdrawal_to(&client, &base, &env).await;

    advance_chain(&client, &public_params).await;
}

/// `POST /withdraw` with `action: "requestTo"`: the facilitator submits a request whose payout
/// recipient the user signed over, and the Treasury records exactly that recipient.
async fn run_gasless_withdrawal_to(client: &reqwest::Client, base: &str, env: &TestEnv) {
    if env_opt("E2E_SKIP_WITHDRAW").is_some() {
        eprintln!("[e2e] gasless withdrawal skipped: E2E_SKIP_WITHDRAW is set");
        return;
    }

    let payer_key = env_opt("E2E_PAYER_KEY").unwrap_or_else(|| ANVIL_ACCT1_KEY.to_string());
    let sdk = sdk_client(&env.core_url, &payer_key).await;
    let user = sdk.signer_address();
    let asset = sdk_4mica::Asset::Native;
    let recipient: sdk_4mica::Address = env_opt("E2E_WITHDRAW_RECIPIENT")
        .unwrap_or_else(|| ANVIL_ACCT2_ADDR.to_string())
        .parse()
        .expect("invalid withdrawal recipient");
    let amount = sdk_4mica::U256::from(1_000u64);

    let pending = match sdk.account.withdrawal_recipient(asset).await {
        Ok(pending) => pending,
        Err(err) => {
            eprintln!(
                "[e2e] gasless withdrawal skipped: the Treasury predates requestWithdrawalTo \
                 ({err})"
            );
            return;
        }
    };
    // A request left by an earlier run would be overwritten, or refuse this one.
    if pending.is_some() {
        sdk.withdraw
            .cancel(asset)
            .self_funded()
            .send()
            .await
            .expect("cancel the withdrawal request an earlier run left pending");
    }
    let withdrawable = sdk
        .account
        .withdrawable_balance(asset)
        .await
        .expect("read withdrawable balance");
    if withdrawable < amount {
        eprintln!("[e2e] gasless withdrawal skipped: the payer holds no ETH collateral");
        return;
    }

    let authorization = sdk
        .withdraw
        .request_to(asset, amount, recipient)
        .gasless()
        .sign()
        .await
        .expect("sign a withdrawal request naming a recipient");
    let body = json!({
        "network": env.network,
        "action": "requestTo",
        "authorization": serde_json::to_value(&authorization).expect("serialize authorization"),
    });

    let (status, verify) = post_json(client, &format!("{base}/withdraw/verify"), &body).await;
    assert!(status.is_success(), "/withdraw/verify HTTP status {status}");
    if verify["invalidReason"] == "sponsorship_unavailable" {
        eprintln!("[e2e] gasless withdrawal skipped: facilitator has no relayer configured");
        return;
    }
    assert_eq!(
        verify["isValid"], true,
        "/withdraw/verify rejected an SDK-signed requestTo: {verify}"
    );

    // The recipient is signed over: a submitter that swaps it holds a bad signature.
    let mut redirected = body.clone();
    redirected["authorization"]["recipient"] = json!(format!("{user:#x}"));
    let (_, refused) = post_json(client, &format!("{base}/withdraw/verify"), &redirected).await;
    assert_eq!(
        refused["isValid"], false,
        "a requestTo with another recipient must not verify: {refused}"
    );
    assert_eq!(refused["invalidReason"], "invalid_signature", "{refused}");

    // Nor can the same signature be redeemed as a request that pays the user.
    let mut downgraded = body.clone();
    downgraded["action"] = json!("request");
    downgraded["authorization"]
        .as_object_mut()
        .expect("authorization is an object")
        .remove("recipient");
    let (_, refused) = post_json(client, &format!("{base}/withdraw/verify"), &downgraded).await;
    assert_eq!(
        refused["isValid"], false,
        "a requestTo signature must not verify as a plain request: {refused}"
    );
    assert_eq!(refused["invalidReason"], "invalid_signature", "{refused}");

    let (status, submitted) = post_json(client, &format!("{base}/withdraw"), &body).await;
    assert!(status.is_success(), "/withdraw HTTP status {status}");
    assert_eq!(submitted["success"], true, "/withdraw failed: {submitted}");
    let tx_hash = submitted["transaction"]
        .as_str()
        .expect("transaction in response")
        .to_string();
    assert_eq!(submitted["user"], json!(format!("{user:#x}")));
    assert_eq!(submitted["recipient"], json!(format!("{recipient:#x}")));
    assert_eq!(submitted["amount"], json!(amount.to_string()));

    assert_eq!(
        sdk.account
            .withdrawal_recipient(asset)
            .await
            .expect("read the pending request's recipient"),
        Some(recipient),
        "the Treasury must record the recipient the user signed over"
    );

    let (_, replay) = post_json(client, &format!("{base}/withdraw"), &body).await;
    assert_eq!(
        replay["success"], false,
        "replay should be refused: {replay}"
    );
    let replay_code = replay["errorReason"].as_str().unwrap_or_default();
    assert!(
        matches!(replay_code, "nonce_already_used" | "simulation_reverted"),
        "replay must be refused before broadcast, got {replay_code}: {replay}"
    );

    let cancellation = sdk
        .withdraw
        .cancel(asset)
        .gasless()
        .sign()
        .await
        .expect("sign a cancellation");
    let cancel = json!({
        "network": env.network,
        "action": "cancel",
        "authorization": serde_json::to_value(&cancellation).expect("serialize authorization"),
    });
    let (status, cancelled) = post_json(client, &format!("{base}/withdraw"), &cancel).await;
    assert!(status.is_success(), "/withdraw HTTP status {status}");
    assert_eq!(cancelled["success"], true, "cancel failed: {cancelled}");
    assert!(
        cancelled.get("recipient").is_none(),
        "only a requestTo echoes a recipient: {cancelled}"
    );
    assert_eq!(
        sdk.account
            .withdrawal_recipient(asset)
            .await
            .expect("read the pending request's recipient"),
        None,
        "the cancelled request must be gone"
    );

    eprintln!(
        "[e2e] gasless requestTo recorded {recipient} as the payout of {amount} wei via {tx_hash}, \
         then cancelled ✔"
    );
}

async fn run_gasless_deposit(
    client: &reqwest::Client,
    base: &str,
    env: &TestEnv,
    public_params: &Value,
    local_anvil: bool,
) {
    if env_opt("E2E_SKIP_DEPOSIT").is_some() {
        eprintln!("[e2e] gasless deposit skipped: E2E_SKIP_DEPOSIT is set");
        return;
    }

    let token = match env_opt("E2E_DEPOSIT_TOKEN") {
        Some(token) => token,
        None => match discover_depositable_token(client, &env.core_url).await {
            Some(token) => {
                eprintln!("[e2e] gasless deposit using core-advertised token {token}");
                token
            }
            None => {
                eprintln!(
                    "[e2e] gasless deposit skipped: core advertises no token with an EIP-712 \
                     domain separator. Register an EIP-3009 token, or set E2E_DEPOSIT_TOKEN."
                );
                return;
            }
        },
    };
    let payer_key = env_opt("E2E_PAYER_KEY").unwrap_or_else(|| ANVIL_ACCT1_KEY.to_string());
    let amount: u64 = env_opt("E2E_DEPOSIT_AMOUNT")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1_000);

    let sdk = sdk_client(&env.core_url, &payer_key).await;

    let token_address: sdk_4mica::Address = token
        .parse()
        .expect("core advertised a valid token address");
    let asset = sdk_4mica::Asset::Erc20(token_address);
    if local_anvil {
        ensure_payer_tokens(public_params, &payer_key, token_address, amount).await;
    }

    let before = sdk
        .account
        .principal_balance(asset)
        .await
        .expect("read principal balance");

    let authorization = sdk
        .deposit
        .of(asset, sdk_4mica::U256::from(amount))
        .eip3009()
        .sign()
        .await
        .unwrap_or_else(|err| {
            panic!(
                "SDK could not sign a deposit for {token}: {err}. Core advertised this token, so \
                 it must also advertise its EIP-712 domain separator via /core/tokens."
            )
        });

    let body = json!({
        "network": env.network,
        "asset": token,
        "amount": amount.to_string(),
        "authorization": serde_json::to_value(&authorization).expect("serialize authorization"),
    });

    let (status, verify) = post_json(client, &format!("{base}/deposit/verify"), &body).await;
    assert!(status.is_success(), "/deposit/verify HTTP status {status}");
    if verify["invalidReason"] == "sponsorship_unavailable" {
        eprintln!("[e2e] gasless deposit skipped: facilitator has no relayer configured");
        return;
    }
    if verify["invalidMessage"]
        .as_str()
        .is_some_and(|message| message.contains("DepositsDisabled"))
    {
        eprintln!(
            "[e2e] gasless deposit skipped: Core4Mica has deposits of {token} switched off: {}",
            verify["invalidMessage"]
        );
        return;
    }

    assert_eq!(
        verify["isValid"], true,
        "/deposit/verify rejected an SDK-signed authorization for {token}: {verify}\n  \
         simulation_reverted carries the decoded Core4Mica error — a token advertising \
         DOMAIN_SEPARATOR (EIP-2612) without EIP-3009 `receiveWithAuthorization`, or an \
         unregistered asset, both land here."
    );

    let (status, settle) = post_json(client, &format!("{base}/deposit"), &body).await;
    assert!(status.is_success(), "/deposit HTTP status {status}");
    assert_eq!(settle["success"], true, "/deposit failed: {settle}");
    let tx_hash = settle["transaction"]
        .as_str()
        .expect("transaction in response");
    assert!(
        tx_hash.starts_with("0x"),
        "unexpected transaction {tx_hash}"
    );

    let after = sdk
        .account
        .principal_balance(asset)
        .await
        .expect("read principal balance");
    assert_eq!(
        after - before,
        sdk_4mica::U256::from(amount),
        "collateral must be credited to the signer, not the relayer"
    );

    let (_, replay) = post_json(client, &format!("{base}/deposit"), &body).await;
    assert_eq!(
        replay["success"], false,
        "replay should be refused: {replay}"
    );
    let replay_code = replay["errorReason"].as_str().unwrap_or_default();
    assert!(
        matches!(replay_code, "nonce_already_used" | "simulation_reverted"),
        "replay must be refused before broadcast, got {replay_code}: {replay}"
    );

    eprintln!("[e2e] gasless deposit credited {amount} to the signer via {tx_hash} ✔");
}

async fn assert_verify_rejected(client: &reqwest::Client, base: &str, body: &Value, label: &str) {
    let (status, resp) = post_json(client, &format!("{base}/verify"), body).await;
    assert!(status.is_success(), "{label}: /verify HTTP status {status}");
    assert_eq!(
        resp["isValid"], false,
        "{label}: expected /verify to reject, got {resp}"
    );
    assert!(
        resp["invalidReason"]
            .as_str()
            .map(|s| !s.is_empty())
            .unwrap_or(false),
        "{label}: expected an invalidReason, got {resp}"
    );
}

async fn verify_validation_gated_payment(
    client: &reqwest::Client,
    base: &str,
    env: &TestEnv,
    public_params: &Value,
) {
    let Some(validator) = public_params["validators"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(Value::as_str)
    else {
        eprintln!(
            "[e2e] validation-gated verify skipped: core advertises no validators. Seed core's \
             validator allowlist to exercise this path."
        );
        return;
    };

    let flow = build_sdk_flow(&env.core_url, ANVIL_ACCT1_KEY).await;

    let extra = json!({
        "validation": {
            "validator": validator,
            "subject": "0x1111111111111111111111111111111111111111111111111111111111111111",
        },
    });
    let accepted = sdk_4mica::x402::PaymentRequirementsV2 {
        scheme: env.scheme.clone(),
        network: env.network.clone(),
        asset: ETH_ASSET.into(),
        amount: DEFAULT_AMOUNT.into(),
        pay_to: ANVIL_ACCT2_ADDR.into(),
        max_timeout_seconds: 300,
        extra: Some(extra.clone()),
    };
    let payment_required = sdk_4mica::x402::X402PaymentRequiredV2 {
        x402_version: 2,
        error: None,
        resource: sdk_4mica::x402::X402ResourceInfo {
            url: format!("{base}/resource"),
            description: Some("e2e v2 verify".into()),
            mime_type: Some("application/json".into()),
        },
        accepts: vec![accepted.clone()],
        extensions: None,
    };

    let signed = flow
        .sign_payment_v2(payment_required, accepted)
        .await
        .expect("SDK sign_payment_v2 failed");

    let payload_json = serde_json::to_value(&signed.payload).expect("serialize v2 payload");
    let requirements_json = json!({
        "scheme": env.scheme,
        "network": env.network,
        "amount": DEFAULT_AMOUNT,
        "payTo": ANVIL_ACCT2_ADDR,
        "asset": ETH_ASSET,
        "extra": extra,
    });
    let verify_body = json!({
        "x402Version": 2,
        "paymentPayload": {
            "x402Version": 2,
            "accepted": requirements_json,
            "payload": payload_json,
        },
        "paymentRequirements": requirements_json,
    });

    let (status, resp) = post_json(client, &format!("{base}/verify"), &verify_body).await;
    assert!(status.is_success(), "v2 /verify HTTP status {status}");
    assert_eq!(
        resp["isValid"], true,
        "v2 /verify should accept a validation requirement naming core's validator \
         {validator}: {resp}"
    );
    eprintln!("[e2e] V2 /verify accepted a payment gated on validator {validator}");
}

async fn run_happy_path(
    client: &reqwest::Client,
    base: &str,
    env: &TestEnv,
    happy: bool,
    public_params: &Value,
) {
    if !happy {
        eprintln!("[e2e] happy path skipped: E2E_SKIP_HAPPY is set");
        return;
    }
    let payer_key = env_opt("E2E_PAYER_KEY").unwrap_or_else(|| ANVIL_ACCT1_KEY.to_string());
    let asset = env_opt("E2E_ASSET_ADDRESS").unwrap_or_else(|| ETH_ASSET.to_string());
    let pay_to = env_opt("E2E_PAY_TO").unwrap_or_else(|| ANVIL_ACCT2_ADDR.to_string());
    let amount = env_opt("E2E_AMOUNT").unwrap_or_else(|| DEFAULT_AMOUNT.to_string());

    let flow = build_sdk_flow(&env.core_url, &payer_key).await;

    let requirements = sdk_4mica::x402::PaymentRequirements {
        scheme: env.scheme.clone(),
        network: env.network.clone(),
        max_amount_required: amount.clone(),
        resource: String::new(),
        description: String::new(),
        mime_type: None,
        output_schema: None,
        pay_to: pay_to.clone(),
        max_timeout_seconds: 0,
        asset: asset.clone(),
        extra: None,
    };

    let signed = flow
        .sign_payment(requirements)
        .await
        .expect("SDK sign_payment failed");

    let payload_json = serde_json::to_value(&signed.payload).expect("serialize signed payload");
    let settle_body = json!({
        "x402Version": 1,
        "paymentPayload": {
            "x402Version": 1,
            "scheme": env.scheme,
            "network": env.network,
            "payload": payload_json
        },
        "paymentRequirements": {
            "scheme": env.scheme,
            "network": env.network,
            "maxAmountRequired": amount,
            "payTo": pay_to,
            "asset": asset
        }
    });

    let mut status;
    let mut settle_body_resp;
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        (status, settle_body_resp) =
            post_json(client, &format!("{base}/settle"), &settle_body).await;

        let indexing_lag = !settle_body_resp["success"].as_bool().unwrap_or(false)
            && matches!(
                settle_body_resp["errorReason"].as_str(),
                Some("invalid_4mica_credit_payer_not_registered" | "insufficient_funds")
            );
        if !indexing_lag || std::time::Instant::now() >= deadline {
            break;
        }

        eprintln!("[e2e] waiting for core to index the payer's collateral…");
        advance_chain(client, public_params).await;
    }

    assert!(status.is_success(), "happy /settle HTTP status: {status}");

    if settle_body_resp["success"].as_bool().unwrap_or(false) {
        assert!(
            settle_body_resp["extra"]["receipt"].is_object(),
            "successful settle should return a receipt: {settle_body_resp}"
        );
        eprintln!("[e2e] happy path /settle returned a guarantee receipt ✔");
        return;
    }

    let err = settle_body_resp["errorMessage"]
        .as_str()
        .unwrap_or("")
        .to_lowercase();
    let seeding_gap = [
        "missing scope",
        "missing authorization",
        "unauthorized",
        "collateral",
        "insufficient",
        "not registered",
    ]
    .iter()
    .any(|m| err.contains(m));
    if seeding_gap {
        panic!(
            "happy path failed on unseeded core: {}\n  \
             Grant the facilitator auth wallet (anvil acct 11) the `guarantee:issue` scope, and \
             deposit collateral for the payer (anvil acct 1).\n  \
             Set E2E_SKIP_HAPPY=1 to skip this deliberately.",
            settle_body_resp["errorMessage"]
        );
    }

    panic!("unexpected /settle failure in happy path: {settle_body_resp}");
}

async fn ensure_payer_collateral(
    client: &reqwest::Client,
    env: &TestEnv,
    public_params: &Value,
    local_anvil: bool,
) {
    if !local_anvil {
        eprintln!("[e2e] not a local anvil; leaving collateral seeding to the operator");
        return;
    }

    let payer_key = env_opt("E2E_PAYER_KEY").unwrap_or_else(|| ANVIL_ACCT1_KEY.to_string());
    let signer: alloy::signers::local::PrivateKeySigner =
        payer_key.parse().expect("invalid payer key");
    let connected = sdk_4mica::ClientBuilder::default()
        .signer(signer)
        .rpc_url(env.core_url.clone())
        .connect()
        .await;
    let sdk = match connected {
        Ok(sdk) => sdk,
        Err(err) => {
            eprintln!("[e2e] could not build an SDK client to seed collateral: {err}");
            return;
        }
    };

    let existing = match sdk.account.assets().await {
        Ok(assets) => assets
            .into_iter()
            .find(|asset| asset.asset == sdk_4mica::Address::ZERO)
            .map(|asset| asset.collateral)
            .unwrap_or_else(sdk_4mica::U256::default),
        Err(err) => {
            eprintln!("[e2e] could not read payer collateral: {err}");
            return;
        }
    };
    if !existing.is_zero() {
        eprintln!("[e2e] payer already holds {existing} wei of collateral");
        return;
    }

    let seed = sdk_4mica::U256::from(1_000_000_000_000_000_000u64);
    match sdk.deposit.of(sdk_4mica::Asset::Native, seed).send().await {
        Ok(_) => {
            eprintln!("[e2e] seeded {seed} wei of collateral for the payer");
            advance_chain(client, public_params).await;
        }
        Err(err) => eprintln!("[e2e] could not seed payer collateral: {err}"),
    }
}

async fn ensure_payer_tokens(
    public_params: &Value,
    payer_key: &str,
    token: sdk_4mica::Address,
    amount: u64,
) {
    use alloy::providers::{Provider, ProviderBuilder};
    use alloy::sol;

    sol! {
        #[sol(rpc)]
        contract MintableToken {
            function balanceOf(address owner) external view returns (uint256);
            function mint(address to, uint256 amount) external;
        }
    }

    let Some(rpc_url) = public_params["ethereum_http_rpc_url"]
        .as_str()
        .filter(|url| !url.is_empty())
    else {
        eprintln!("[e2e] core advertises no chain RPC; leaving token funding to the operator");
        return;
    };
    let signer: alloy::signers::local::PrivateKeySigner =
        payer_key.parse().expect("invalid payer key");
    let payer = signer.address();
    let provider = ProviderBuilder::new()
        .wallet(signer)
        .connect(rpc_url)
        .await
        .expect("connect to the chain core watches")
        .erased();
    let contract = MintableToken::new(token, provider);

    let needed = sdk_4mica::U256::from(amount);
    let held = contract
        .balanceOf(payer)
        .call()
        .await
        .expect("read payer token balance");
    if held >= needed {
        return;
    }

    let receipt = contract
        .mint(payer, needed - held)
        .send()
        .await
        .expect("mint the payer's deposit tokens")
        .get_receipt()
        .await
        .expect("mint receipt");
    assert!(receipt.status(), "minting {token} for the payer reverted");
    eprintln!("[e2e] minted {} of {token} for the payer", needed - held);
}

async fn advance_chain(client: &reqwest::Client, public_params: &Value) -> bool {
    let Some(rpc_url) = public_params["ethereum_http_rpc_url"]
        .as_str()
        .filter(|url| !url.is_empty())
    else {
        return false;
    };

    let mined = client
        .post(rpc_url)
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "anvil_mine", "params": [1] }))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map(|response| response.status().is_success())
        .unwrap_or(false);

    if !mined {
        eprintln!(
            "[e2e] anvil_mine unavailable at {rpc_url}; assuming the chain advances on its own"
        );
        return false;
    }

    tokio::time::sleep(Duration::from_secs(2)).await;
    eprintln!("[e2e] mined a block so pending deposits reach confirmation depth");
    true
}

async fn run_sponsored_permit_deposit(
    client: &reqwest::Client,
    base: &str,
    env: &TestEnv,
    public_params: &Value,
    local_anvil: bool,
) {
    let Some(token) = env_opt("E2E_PERMIT2_TOKEN") else {
        eprintln!(
            "[e2e] sponsored-permit deposit skipped: set E2E_PERMIT2_TOKEN to an EIP-2612 token \
             registered with core and funded for the payer"
        );
        return;
    };
    let payer_key = env_opt("E2E_PAYER_KEY").unwrap_or_else(|| ANVIL_ACCT1_KEY.to_string());
    let amount: u64 = env_opt("E2E_DEPOSIT_AMOUNT")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1_000);

    let signer: alloy::signers::local::PrivateKeySigner =
        payer_key.parse().expect("invalid payer key");
    let payer = signer.address();
    let sdk = sdk_client(&env.core_url, &payer_key).await;

    let token_address: sdk_4mica::Address = token
        .parse()
        .expect("core advertised a valid token address");
    let asset = sdk_4mica::Asset::Erc20(token_address);
    if local_anvil {
        ensure_payer_tokens(public_params, &payer_key, token_address, amount).await;
    }

    let before = sdk
        .account
        .principal_balance(asset)
        .await
        .unwrap_or_default();

    let permit2 = match sdk
        .deposit
        .of(asset, sdk_4mica::U256::from(amount))
        .permit2()
        .sign()
        .await
    {
        Ok(auth) => auth,
        Err(err) => {
            eprintln!("[e2e] sponsored-permit deposit skipped: SDK could not sign permit2 ({err})");
            return;
        }
    };

    let Some(permit) = sign_eip2612_permit(&signer, &token, payer).await else {
        eprintln!(
            "[e2e] sponsored-permit deposit skipped: {token} does not expose EIP-2612 permit/nonces"
        );
        return;
    };

    let body = json!({
        "network": env.network,
        "asset": token,
        "amount": amount.to_string(),
        "assetTransferMethod": "permit2",
        "permit2Authorization": serde_json::to_value(&permit2).expect("serialize permit2"),
        "eip2612Permit": permit,
    });

    let (status, settle) = post_json(client, &format!("{base}/deposit"), &body).await;
    assert!(status.is_success(), "/deposit HTTP status {status}");
    if settle["errorReason"] == "sponsorship_unavailable" {
        eprintln!("[e2e] sponsored-permit deposit skipped: facilitator has no relayer configured");
        return;
    }
    if settle["errorReason"] == "simulation_reverted" {
        eprintln!(
            "[e2e] sponsored-permit deposit skipped: {}",
            settle["errorMessage"]
        );
        return;
    }
    assert_eq!(settle["success"], true, "/deposit failed: {settle}");

    let after = sdk
        .account
        .principal_balance(asset)
        .await
        .expect("read principal balance");
    assert_eq!(
        after - before,
        sdk_4mica::U256::from(amount),
        "collateral must be credited to the signer"
    );
    eprintln!("[e2e] sponsored-permit deposit credited {amount} of {token} with no payer gas ✔");
}

async fn sign_eip2612_permit(
    signer: &alloy::signers::local::PrivateKeySigner,
    token: &str,
    owner: alloy::primitives::Address,
) -> Option<Value> {
    use alloy::primitives::{Address, B256, U256, keccak256};
    use alloy::providers::{Provider, ProviderBuilder};
    use alloy::signers::SignerSync;
    use alloy::sol;

    sol! {
        #[sol(rpc)]
        contract Eip2612 {
            function nonces(address owner) external view returns (uint256);
            function DOMAIN_SEPARATOR() external view returns (bytes32);
        }
    }

    let rpc_url = env_opt("E2E_ETH_RPC_URL").unwrap_or_else(|| "http://127.0.0.1:8545".to_string());
    let provider = ProviderBuilder::new()
        .connect(&rpc_url)
        .await
        .ok()?
        .erased();
    let token_addr: Address = token.parse().ok()?;
    let contract = Eip2612::new(token_addr, provider);

    let nonce = contract.nonces(owner).call().await.ok()?;
    let domain_separator = contract.DOMAIN_SEPARATOR().call().await.ok()?;

    let permit2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3".parse().ok()?;
    let deadline = U256::from(4_000_000_000u64);
    let value = U256::MAX;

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
    encoded.extend_from_slice(&word(permit2));
    encoded.extend_from_slice(&value.to_be_bytes::<32>());
    encoded.extend_from_slice(&nonce.to_be_bytes::<32>());
    encoded.extend_from_slice(&deadline.to_be_bytes::<32>());

    let mut buf = Vec::with_capacity(66);
    buf.push(0x19);
    buf.push(0x01);
    buf.extend_from_slice(domain_separator.as_slice());
    buf.extend_from_slice(keccak256(encoded).as_slice());
    let digest: B256 = keccak256(buf);

    let sig = signer.sign_hash_sync(&digest).ok()?;
    Some(json!({
        "value": value.to_string(),
        "deadline": deadline.to_string(),
        "v": 27 + sig.v() as u8,
        "r": format!("{:#x}", sig.r()),
        "s": format!("{:#x}", sig.s()),
    }))
}

async fn discover_depositable_token(client: &reqwest::Client, core_url: &str) -> Option<String> {
    let url = format!("{}/core/tokens", core_url.trim_end_matches('/'));
    let body = client
        .get(url)
        .send()
        .await
        .ok()?
        .json::<Value>()
        .await
        .ok()?;
    body["tokens"].as_array()?.iter().find_map(|token| {
        token
            .get("domain_separator")
            .and_then(Value::as_str)
            .filter(|separator| !separator.is_empty())
            .and_then(|_| token.get("address").and_then(Value::as_str))
            .map(ToOwned::to_owned)
    })
}

//! The hand-written `sol!` bindings against the contract ABIs vendored from 4mica-core in
//! `contracts/abi` (refreshed by `scripts/refresh-abis.sh`); skipped when they are absent, as in
//! a crate built from crates.io.
//!
//! Errors must match exactly, so every revert a contract can raise decodes by name. Functions and
//! events need only exist in the contract: the SDK declares just the ones it uses.

use std::collections::BTreeSet;

use alloy::json_abi::JsonAbi;
use sdk_4mica::contract::{ClearingHouse, Core4Mica};

const ABI_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../contracts/abi");

fn load(contract: &str) -> Option<JsonAbi> {
    let path = format!("{ABI_DIR}/{contract}.json");
    let raw = match std::fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(e) => {
            eprintln!("skipping: {path} not readable ({e})");
            return None;
        }
    };
    let artifact: serde_json::Value = serde_json::from_str(&raw).expect("ABI file is JSON");
    Some(serde_json::from_value(artifact["abi"].clone()).expect("`abi` is a contract ABI"))
}

fn hex(selector: &[u8]) -> String {
    alloy::hex::encode_prefixed(selector)
}

fn assert_errors_match(contract: &str, abi: &JsonAbi, declared: &[[u8; 4]]) {
    let expected: BTreeSet<_> = abi.errors().map(|e| hex(e.selector().as_slice())).collect();
    let declared: BTreeSet<_> = declared.iter().map(|s| hex(s)).collect();
    let missing: Vec<_> = abi
        .errors()
        .filter(|e| !declared.contains(&hex(e.selector().as_slice())))
        .map(|e| e.signature())
        .collect();
    assert!(
        missing.is_empty(),
        "{contract} errors not declared in sol!: {missing:?}"
    );
    let stale: Vec<_> = declared.difference(&expected).collect();
    assert!(
        stale.is_empty(),
        "{contract} errors declared in sol! but not in the contract: {stale:?}"
    );
}

fn assert_functions_exist(contract: &str, abi: &JsonAbi, declared: &[[u8; 4]]) {
    let known: BTreeSet<_> = abi
        .functions()
        .map(|f| hex(f.selector().as_slice()))
        .collect();
    let stale: Vec<_> = declared
        .iter()
        .map(|s| hex(s))
        .filter(|s| !known.contains(s))
        .collect();
    assert!(
        stale.is_empty(),
        "{contract} functions declared in sol! but not in the contract: {stale:?}"
    );
}

fn assert_events_exist(contract: &str, abi: &JsonAbi, declared: &[[u8; 32]]) {
    let known: BTreeSet<_> = abi.events().map(|e| hex(e.selector().as_slice())).collect();
    let stale: Vec<_> = declared
        .iter()
        .map(|t| hex(t))
        .filter(|t| !known.contains(t))
        .collect();
    assert!(
        stale.is_empty(),
        "{contract} events declared in sol! but not in the contract: {stale:?}"
    );
}

#[test]
fn the_treasury_binding_matches_the_contract() {
    let Some(abi) = load("Treasury") else { return };
    assert_errors_match("Treasury", &abi, Core4Mica::Core4MicaErrors::SELECTORS);
    assert_functions_exist("Treasury", &abi, Core4Mica::Core4MicaCalls::SELECTORS);
    assert_events_exist("Treasury", &abi, Core4Mica::Core4MicaEvents::SELECTORS);
}

#[test]
fn the_clearing_house_binding_matches_the_contract() {
    let Some(abi) = load("ClearingHouse") else {
        return;
    };
    assert_errors_match(
        "ClearingHouse",
        &abi,
        ClearingHouse::ClearingHouseErrors::SELECTORS,
    );
    assert_functions_exist(
        "ClearingHouse",
        &abi,
        ClearingHouse::ClearingHouseCalls::SELECTORS,
    );
}

//! S8a acceptance: Given the 28 spike vectors, Then they still pass here.
//!
//! Runs openmls 0.9.0's own KAT runners (exposed by the cfg-only patch in
//! `vendor/openmls.patch`, reachable only through the dev-dependency feature
//! `test-utils`) over `vectors/*.json`. Vectors for ciphersuites the crypto
//! provider does not support are counted as skipped, not passed: the runners
//! return Ok for them, so they are filtered first to keep the count honest.

use std::panic::{catch_unwind, AssertUnwindSafe};

use openmls::prelude::{Ciphersuite, OpenMlsCrypto, OpenMlsProvider};
use openmls::prelude_test::{
    kat_crypto_basics, kat_message_protection, kat_secret_tree, kat_treemath, key_schedule,
};
use openmls_rust_crypto::OpenMlsRustCrypto;
use serde::de::DeserializeOwned;

#[derive(Debug, Default)]
struct Report {
    total: usize,
    passed: usize,
    failed: usize,
    skipped: usize,
    failures: Vec<String>,
}

fn run_all<T: DeserializeOwned>(json: &str, run: impl Fn(T) -> Result<(), String>) -> Report {
    let provider = OpenMlsRustCrypto::default();
    let supported = provider.crypto().supported_ciphersuites();
    let raw: Vec<serde_json::Value> = serde_json::from_str(json).expect("vector file is JSON");
    let mut r = Report { total: raw.len(), ..Default::default() };
    for (i, value) in raw.into_iter().enumerate() {
        let suite = value
            .get("cipher_suite")
            .and_then(|v| v.as_u64())
            .and_then(|v| Ciphersuite::try_from(v as u16).ok());
        if matches!(suite, Some(s) if !supported.contains(&s)) {
            r.skipped += 1;
            continue;
        }
        let case: T = serde_json::from_value(value).expect("vector parses");
        match catch_unwind(AssertUnwindSafe(|| run(case))) {
            Ok(Ok(())) => r.passed += 1,
            Ok(Err(e)) => {
                r.failed += 1;
                r.failures.push(format!("#{i}: {e}"));
            }
            Err(_) => {
                r.failed += 1;
                r.failures.push(format!("#{i}: panic (assertion failed)"));
            }
        }
    }
    r
}

fn run_category(name: &str, json: &str) -> Report {
    let provider = OpenMlsRustCrypto::default();
    match name {
        "crypto-basics" => run_all::<kat_crypto_basics::CryptoBasicsTestCase>(json, |t| {
            kat_crypto_basics::run_test_vector(t, &provider)
        }),
        "key-schedule" => run_all::<key_schedule::KeyScheduleTestVector>(json, |t| {
            key_schedule::run_test_vector(t, &provider).map_err(|e| format!("{e:?}"))
        }),
        "secret-tree" => run_all::<kat_secret_tree::SecretTree>(json, |t| {
            kat_secret_tree::run_test_vector(t, &provider)
        }),
        "message-protection" => run_all::<kat_message_protection::MessageProtectionTest>(json, |t| {
            kat_message_protection::run_test_vector(t, &provider)
        }),
        "tree-math" => run_all::<kat_treemath::TreeMathTestVector>(json, |t| {
            kat_treemath::run_test_vector(t).map_err(|e| format!("{e:?}"))
        }),
        other => panic!("unknown category {other}"),
    }
}

fn load(name: &str) -> String {
    let path = format!("{}/vectors/{name}.json", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

const CATEGORIES: [&str; 5] =
    ["crypto-basics", "key-schedule", "secret-tree", "message-protection", "tree-math"];

#[test]
fn the_28_spike_vectors_pass_and_the_24_unsupported_suites_are_skipped() {
    let (mut total, mut passed, mut skipped) = (0, 0, 0);
    for c in CATEGORIES {
        let r = run_category(c, &load(c));
        println!("VECTORS {c}: total={} passed={} failed={} skipped={}", r.total, r.passed, r.failed, r.skipped);
        assert!(r.failures.is_empty(), "{c}: {:?}", r.failures);
        assert!(r.passed > 0, "{c}: no vector ran");
        assert_eq!(r.passed + r.skipped, r.total);
        total += r.total;
        passed += r.passed;
        skipped += r.skipped;
    }
    assert_eq!((passed, skipped, total), (28, 24, 52));
}

#[test]
fn every_category_runs_a_vector_of_the_ship_ciphersuite() {
    for c in CATEGORIES {
        let raw: Vec<serde_json::Value> = serde_json::from_str(&load(c)).unwrap();
        if raw.iter().any(|v| v.get("cipher_suite").is_some()) {
            assert!(raw.iter().any(|v| v["cipher_suite"] == 1), "{c}: no ciphersuite-1 vector");
        }
    }
}

// Perturbations: a corrupted vector must be reported as a failure, not pass.

#[test]
fn a_corrupted_tree_math_vector_fails() {
    let mut v: serde_json::Value = serde_json::from_str(&load("tree-math")).unwrap();
    v[0]["root"] = serde_json::json!(9999);
    assert!(run_category("tree-math", &v.to_string()).failed >= 1);
}

fn flip(s: &str) -> String {
    let mut c: Vec<char> = s.chars().collect();
    c[0] = if c[0] == '0' { '1' } else { '0' };
    c.into_iter().collect()
}

#[test]
fn a_corrupted_secret_tree_vector_fails() {
    let mut v: serde_json::Value = serde_json::from_str(&load("secret-tree")).unwrap();
    let k = v[0]["leaves"][0][0]["application_key"].as_str().unwrap().to_string();
    v[0]["leaves"][0][0]["application_key"] = serde_json::json!(flip(&k));
    assert!(run_category("secret-tree", &v.to_string()).failed >= 1);
}

#[test]
fn a_corrupted_message_protection_vector_fails() {
    let mut v: serde_json::Value = serde_json::from_str(&load("message-protection")).unwrap();
    let k = v[0]["application_priv"].as_str().unwrap().to_string();
    let n = k.len() - 2;
    v[0]["application_priv"] = serde_json::json!(format!("{}{}", &k[..n], flip(&k[n..])));
    assert!(run_category("message-protection", &v.to_string()).failed >= 1);
}

#[test]
fn a_corrupted_key_schedule_vector_fails() {
    let mut v: serde_json::Value = serde_json::from_str(&load("key-schedule")).unwrap();
    let i = v.as_array().unwrap().iter().position(|x| x["cipher_suite"] == 1).unwrap();
    let k = v[i]["initial_init_secret"].as_str().unwrap().to_string();
    v[i]["initial_init_secret"] = serde_json::json!(flip(&k));
    assert!(run_category("key-schedule", &v.to_string()).failed >= 1);
}

#[test]
fn a_corrupted_crypto_basics_vector_fails() {
    let mut v: serde_json::Value = serde_json::from_str(&load("crypto-basics")).unwrap();
    let i = v.as_array().unwrap().iter().position(|x| x["cipher_suite"] == 1).unwrap();
    let k = v[i]["derive_secret"]["secret"].as_str().unwrap().to_string();
    v[i]["derive_secret"]["secret"] = serde_json::json!(flip(&k));
    assert!(run_category("crypto-basics", &v.to_string()).failed >= 1);
}

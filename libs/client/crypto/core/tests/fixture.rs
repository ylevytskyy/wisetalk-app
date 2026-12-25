//! The committed envelope fixture (`../fixtures/envelope.v1.json`) is the shared
//! contract with the server-side verifier (slice S7). Every case must give the
//! verdict it declares, and every package in it must be a valid KeyPackage.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::Value;
use wt_crypto_core::{validate_key_package, verify_envelope, Envelope};

fn b64(v: &Value) -> Vec<u8> {
    B64.decode(v.as_str().unwrap()).unwrap()
}

fn decode(v: &Value) -> Envelope {
    Envelope {
        device_id: v["deviceId"].as_str().unwrap().to_string(),
        packages: v["packages"].as_array().unwrap().iter().map(b64).collect(),
        last_resort: b64(&v["lastResort"]),
        signature: b64(&v["signature"]),
    }
}

fn fixture() -> Value {
    let path = format!("{}/../fixtures/envelope.v1.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("fixture exists")).unwrap()
}

#[test]
fn every_fixture_case_gets_the_verdict_it_declares() {
    let f = fixture();
    let key = b64(&f["identityPublicKey"]);
    let cases = f["cases"].as_array().unwrap();
    assert!(cases.len() >= 8);
    for c in cases {
        let verdict = verify_envelope(&decode(&c["envelope"]), &key).is_ok();
        let expected = c["expect"] == "accept";
        assert_eq!(verdict, expected, "case {}", c["name"]);
    }
}

#[test]
fn the_valid_fixture_holds_real_key_packages_with_one_last_resort() {
    let f = fixture();
    let valid = decode(&f["cases"][0]["envelope"]);
    assert_eq!(f["cases"][0]["name"], "valid");
    assert_eq!(valid.packages.len(), 3);
    for p in &valid.packages {
        assert!(!validate_key_package(p).unwrap().last_resort);
    }
    assert!(validate_key_package(&valid.last_resort).unwrap().last_resort);
}

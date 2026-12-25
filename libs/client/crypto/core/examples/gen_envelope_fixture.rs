//! Regenerates `../fixtures/envelope.v1.json` (format: `../fixtures/README.md`).
//! Run: `cargo run --example gen_envelope_fixture` from this crate. The fixture is
//! committed; regenerate only when the envelope format changes (bump the version).

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use wt_crypto_core::{generate_device, sign_publish, Device, Envelope};

fn env_json(e: &Envelope) -> Value {
    json!({
        "deviceId": e.device_id,
        "packages": e.packages.iter().map(|p| B64.encode(p)).collect::<Vec<_>>(),
        "lastResort": B64.encode(&e.last_resort),
        "signature": B64.encode(&e.signature),
    })
}

fn main() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let packages = device.key_packages(3).unwrap();
    let last_resort = device.last_resort_key_package().unwrap();
    let env = sign_publish(&keys, "0b6f3c1e-5d0a-4c3e-9a57-2f1d8b7a4e10", &packages, &last_resort).unwrap();

    let mut cases = vec![json!({"name": "valid", "expect": "accept", "envelope": env_json(&env)})];
    let mut reject = |name: &str, mutate: &dyn Fn(&mut Envelope)| {
        let mut e = env.clone();
        mutate(&mut e);
        cases.push(json!({"name": name, "expect": "reject", "envelope": env_json(&e)}));
    };
    reject("device-id-changed", &|e| e.device_id = "0b6f3c1e-5d0a-4c3e-9a57-2f1d8b7a4e11".into());
    reject("package-byte-flipped", &|e| e.packages[0][10] ^= 1);
    reject("package-dropped", &|e| {
        e.packages.pop();
    });
    reject("packages-reordered", &|e| e.packages.swap(0, 1));
    reject("last-resort-replaced", &|e| e.last_resort = e.packages[0].clone());
    reject("signature-flipped", &|e| e.signature[0] ^= 1);
    reject("signature-truncated", &|e| e.signature.truncate(63));

    let fixture = json!({
        "format": "wisetalk.publish-envelope/v1",
        "ciphersuite": "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
        "identityPublicKey": B64.encode(&keys.public_key),
        "cases": cases,
    });
    let path = format!("{}/../fixtures/envelope.v1.json", env!("CARGO_MANIFEST_DIR"));
    std::fs::write(&path, serde_json::to_string_pretty(&fixture).unwrap() + "\n").unwrap();
    println!("wrote {path}");
}

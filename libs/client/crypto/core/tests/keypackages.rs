//! S8a acceptance: Given a fresh Device, When 100 KeyPackages and one last-resort
//! are created, Then each parses under the ship ciphersuite with a valid signature.

use std::collections::HashSet;

use openmls::prelude::{
    tls_codec::Deserialize as _,
    Ciphersuite, KeyPackageIn, OpenMlsProvider, ProtocolVersion,
};
use openmls_rust_crypto::OpenMlsRustCrypto;
use wt_crypto_core::{generate_device, validate_key_package, Device};

const SHIP: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;

fn parse_and_verify(bytes: &[u8]) -> openmls::prelude::KeyPackage {
    let provider = OpenMlsRustCrypto::default();
    KeyPackageIn::tls_deserialize_exact(bytes)
        .expect("parses")
        .validate(provider.crypto(), ProtocolVersion::Mls10)
        .expect("signature and structure valid")
}

#[test]
fn a_fresh_device_has_an_ed25519_identity_key() {
    let keys = generate_device().unwrap();
    assert_eq!(keys.public_key.len(), 32);
    assert_eq!(keys.secret_key.len(), 32);
    let other = generate_device().unwrap();
    assert_ne!(keys.public_key, other.public_key);
}

#[test]
fn one_hundred_one_time_packages_parse_under_the_ship_suite_with_valid_signatures() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let packages = device.key_packages(100).unwrap();
    assert_eq!(packages.len(), 100);
    for bytes in &packages {
        let kp = parse_and_verify(bytes);
        assert_eq!(kp.ciphersuite(), SHIP);
        assert!(!kp.last_resort());
        // credential key is the Device's identity key
        assert_eq!(kp.leaf_node().signature_key().as_slice(), keys.public_key.as_slice());
    }
    let distinct: HashSet<_> = packages.iter().collect();
    assert_eq!(distinct.len(), 100, "every package is distinct");
}

#[test]
fn the_last_resort_package_parses_verifies_and_is_marked() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let bytes = device.last_resort_key_package().unwrap();
    let kp = parse_and_verify(&bytes);
    assert_eq!(kp.ciphersuite(), SHIP);
    assert!(kp.last_resort());
    assert_eq!(kp.leaf_node().signature_key().as_slice(), keys.public_key.as_slice());
}

#[test]
fn validate_key_package_reports_the_marker_and_signing_key() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let one = validate_key_package(&device.key_packages(1).unwrap()[0]).unwrap();
    assert!(!one.last_resort);
    assert_eq!(one.signature_key, keys.public_key);
    let lr = validate_key_package(&device.last_resort_key_package().unwrap()).unwrap();
    assert!(lr.last_resort);
}

/// Perturbation: a flipped byte in the signature (the last bytes of the
/// serialized package) must no longer verify.
#[test]
fn a_package_with_a_flipped_signature_byte_is_rejected() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let mut bytes = device.key_packages(1).unwrap().remove(0);
    let last = bytes.len() - 1;
    bytes[last] ^= 0x01;
    let provider = OpenMlsRustCrypto::default();
    let parsed = KeyPackageIn::tls_deserialize_exact(&bytes[..]);
    let rejected = match parsed {
        Err(_) => true,
        Ok(p) => p.validate(provider.crypto(), ProtocolVersion::Mls10).is_err(),
    };
    assert!(rejected);
    assert!(validate_key_package(&bytes).is_err());
}

/// A package from another suite's bytes or garbage is not accepted.
#[test]
fn garbage_is_not_a_key_package() {
    assert!(validate_key_package(&[1, 2, 3]).is_err());
}

#[test]
fn a_device_restored_from_its_keys_signs_with_the_same_identity() {
    let keys = generate_device().unwrap();
    let a = Device::from_keys(&keys).unwrap().key_packages(1).unwrap();
    let b = Device::from_keys(&keys).unwrap().key_packages(1).unwrap();
    let ka = parse_and_verify(&a[0]);
    let kb = parse_and_verify(&b[0]);
    assert_eq!(ka.leaf_node().signature_key(), kb.leaf_node().signature_key());
    assert_ne!(a[0], b[0], "fresh init keys each time");
}

#[test]
fn exported_state_round_trips_and_rejects_corrupt_blobs() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let _one = device.key_packages(3).unwrap();
    let _lr = device.last_resort_key_package().unwrap();

    let state = device.export_state().unwrap();
    assert!(!state.is_empty());

    // Restoring and exporting without changes yields identical deterministic bytes.
    let restored = Device::from_keys_and_state(&keys, &state).unwrap();
    assert_eq!(restored.export_state().unwrap(), state);

    // Generating more packages after restore grows the persisted state.
    let _more = restored.key_packages(2).unwrap();
    let after_more = restored.export_state().unwrap();
    assert!(after_more.len() > state.len());

    // Corrupt, empty, truncated, wrong-magic, wrong-version, and trailing-byte blobs are rejected.
    assert!(Device::from_keys_and_state(&keys, &[]).is_err());
    assert!(Device::from_keys_and_state(&keys, b"NOPE\x01\x00\x00\x00\x00").is_err());
    let mut bad_ver = state.clone();
    bad_ver[4] = 99;
    assert!(Device::from_keys_and_state(&keys, &bad_ver).is_err());
    assert!(Device::from_keys_and_state(&keys, &state[..state.len() - 1]).is_err());
    let mut trailing = state.clone();
    trailing.push(0x42);
    assert!(Device::from_keys_and_state(&keys, &trailing).is_err());
}

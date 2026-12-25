//! S8a acceptance: Given `signPublish`, Then S7's envelope verifier accepts it.
//!
//! The signed message is `utf8(deviceId) ‖ sha256(framed(packages ++ [lastResort]))`
//! where `framed` writes each package as u32 big-endian length then the bytes.
//! The expectations below are computed here with an independent SHA-256 / Ed25519
//! path (the `sha2` and `ed25519-dalek` crates), not with the code under test.

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use sha2::{Digest, Sha256};
use wt_crypto_core::{generate_device, sign_publish, verify_envelope, Device, DeviceKeys, Envelope};

fn independent_message(device_id: &str, packages: &[Vec<u8>], last_resort: &[u8]) -> Vec<u8> {
    let mut h = Sha256::new();
    for p in packages.iter().map(|p| p.as_slice()).chain([last_resort]) {
        h.update((p.len() as u32).to_be_bytes());
        h.update(p);
    }
    let mut m = device_id.as_bytes().to_vec();
    m.extend_from_slice(&h.finalize());
    m
}

fn independent_verify(e: &Envelope, public_key: &[u8]) -> bool {
    let vk = VerifyingKey::from_bytes(public_key.try_into().unwrap()).unwrap();
    let Ok(sig) = Signature::from_slice(&e.signature) else {
        return false;
    };
    vk.verify(&independent_message(&e.device_id, &e.packages, &e.last_resort), &sig)
        .is_ok()
}

fn setup(n: usize) -> (DeviceKeys, Envelope) {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let packages = device.key_packages(n).unwrap();
    let lr = device.last_resort_key_package().unwrap();
    let env = sign_publish(&keys, "device-1", &packages, &lr).unwrap();
    (keys, env)
}

#[test]
fn a_signed_envelope_verifies_with_an_independent_ed25519_and_sha256() {
    let (keys, env) = setup(100);
    assert_eq!(env.device_id, "device-1");
    assert_eq!(env.packages.len(), 100);
    assert_eq!(env.signature.len(), 64);
    assert!(independent_verify(&env, &keys.public_key));
    assert!(verify_envelope(&env, &keys.public_key).is_ok());
}

#[test]
fn the_envelope_fails_under_another_devices_key() {
    let (_, env) = setup(3);
    let other = generate_device().unwrap();
    assert!(verify_envelope(&env, &other.public_key).is_err());
    assert!(!independent_verify(&env, &other.public_key));
}

#[test]
fn changing_the_device_id_breaks_the_signature() {
    let (keys, mut env) = setup(3);
    env.device_id = "device-2".into();
    assert!(verify_envelope(&env, &keys.public_key).is_err());
}

#[test]
fn swapping_dropping_or_adding_a_package_breaks_the_signature() {
    let (keys, env) = setup(3);
    let mut swapped = env.clone();
    swapped.packages[0][10] ^= 1;
    assert!(verify_envelope(&swapped, &keys.public_key).is_err());
    let mut dropped = env.clone();
    dropped.packages.pop();
    assert!(verify_envelope(&dropped, &keys.public_key).is_err());
    let mut reordered = env.clone();
    reordered.packages.swap(0, 1);
    assert!(verify_envelope(&reordered, &keys.public_key).is_err());
    let mut added = env.clone();
    added.packages.push(env.packages[0].clone());
    assert!(verify_envelope(&added, &keys.public_key).is_err());
}

#[test]
fn replacing_the_last_resort_breaks_the_signature() {
    let (keys, env) = setup(3);
    let mut swapped = env.clone();
    swapped.last_resort = env.packages[0].clone();
    assert!(verify_envelope(&swapped, &keys.public_key).is_err());
}

#[test]
fn a_truncated_signature_is_rejected_not_a_panic() {
    let (keys, mut env) = setup(1);
    env.signature.truncate(10);
    assert!(verify_envelope(&env, &keys.public_key).is_err());
}

#[test]
fn sign_publish_refuses_a_package_that_is_not_signed_by_this_device() {
    let keys = generate_device().unwrap();
    let foreign = Device::from_keys(&generate_device().unwrap()).unwrap();
    let lr = Device::from_keys(&keys).unwrap().last_resort_key_package().unwrap();
    let packages = foreign.key_packages(1).unwrap();
    assert!(sign_publish(&keys, "device-1", &packages, &lr).is_err());
}

#[test]
fn sign_publish_refuses_an_empty_device_id() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(&keys).unwrap();
    let lr = device.last_resort_key_package().unwrap();
    assert!(sign_publish(&keys, "", &device.key_packages(1).unwrap(), &lr).is_err());
}

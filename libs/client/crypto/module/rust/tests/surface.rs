//! The uniffi surface that `crypto.native.ts` wraps (S8b). These run on the host: the FFI
//! types (records, byte vectors, errors) are the same ones the generated TypeScript sees.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::Value;
use wt_crypto_uniffi::{
    decrypt_group_metadata, decrypt_media_blob, decrypt_media_chunk, derive_call_key_from_secret,
    encrypt_group_metadata, encrypt_media_blob, encrypt_media_chunk, generate_device, generate_group_meta_key,
    generate_media_key, oprf_blind, oprf_finalize, sha256, sign_publish, validate_key_package, verify_envelope,
    CryptoError, Device,
};

#[test]
fn a_fresh_device_makes_100_one_time_and_one_last_resort_package_that_each_validate() {
    let keys = generate_device().unwrap();
    assert_eq!(keys.public_key.len(), 32);
    assert_eq!(keys.secret_key.len(), 32);
    let device = Device::from_keys(keys).unwrap();
    let one = device.key_packages(100).unwrap();
    assert_eq!(one.len(), 100);
    for p in &one {
        assert!(!validate_key_package(p.clone()).unwrap());
    }
    assert!(validate_key_package(device.last_resort_key_package().unwrap()).unwrap());
}

#[test]
fn key_packages_start_with_mls10_and_the_ship_ciphersuite() {
    // RFC 9420 section 10.1: KeyPackage = version u16, cipher_suite u16, ...
    // ship suite MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519 = 0x0001 (RFC 9420 section 17.1).
    let device = Device::from_keys(generate_device().unwrap()).unwrap();
    for p in device.key_packages(3).unwrap() {
        assert_eq!(&p[..4], &[0x00, 0x01, 0x00, 0x01]);
    }
}

#[test]
fn a_signed_publish_verifies_and_a_tampered_one_does_not() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(keys.clone()).unwrap();
    let packages = device.key_packages(3).unwrap();
    let last = device.last_resort_key_package().unwrap();
    let sig = sign_publish(keys.clone(), "dev-1".into(), packages.clone(), last.clone()).unwrap();
    assert_eq!(sig.len(), 64);
    verify_envelope("dev-1".into(), packages.clone(), last.clone(), sig.clone(), keys.public_key.clone()).unwrap();
    let err = verify_envelope("dev-2".into(), packages, last, sig, keys.public_key).unwrap_err();
    assert!(matches!(err, CryptoError::BadSignature));
}

#[test]
fn a_key_of_the_wrong_length_is_an_invalid_input_error() {
    let mut keys = generate_device().unwrap();
    keys.secret_key.pop();
    match Device::from_keys(keys) {
        Err(CryptoError::InvalidInput { .. }) => {}
        Err(e) => panic!("wrong error: {e}"),
        Ok(_) => panic!("accepted a 31-byte secret"),
    }
}

#[test]
fn garbage_is_not_a_key_package() {
    assert!(matches!(validate_key_package(vec![1, 2, 3]), Err(CryptoError::InvalidInput { .. })));
}

#[test]
fn device_state_exports_and_restores_across_instances() {
    let keys = generate_device().unwrap();
    let device = Device::from_keys(keys.clone()).unwrap();
    let _ = device.key_packages(2).unwrap();
    let _ = device.last_resort_key_package().unwrap();
    let blob = device.export_state().unwrap();
    assert!(!blob.is_empty());

    let restored = Device::from_keys_and_state(keys.clone(), blob.clone()).unwrap();
    assert_eq!(restored.export_state().unwrap(), blob);
    assert!(matches!(Device::from_keys_and_state(keys, vec![1, 2, 3]), Err(CryptoError::InvalidInput { .. })));
}

#[test]
fn every_case_of_the_shared_envelope_fixture_gets_its_declared_verdict_through_the_wrapper() {
    let b64 = |v: &Value| B64.decode(v.as_str().unwrap()).unwrap();
    let path = format!("{}/../../fixtures/envelope.v1.json", env!("CARGO_MANIFEST_DIR"));
    let f: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let key = b64(&f["identityPublicKey"]);
    let cases = f["cases"].as_array().unwrap();
    assert!(cases.len() >= 8);
    for c in cases {
        let e = &c["envelope"];
        let ok = verify_envelope(
            e["deviceId"].as_str().unwrap().to_string(),
            e["packages"].as_array().unwrap().iter().map(b64).collect(),
            b64(&e["lastResort"]),
            b64(&e["signature"]),
            key.clone(),
        )
        .is_ok();
        assert_eq!(ok, c["expect"] == "accept", "case {}", c["name"]);
    }
}

#[test]
fn mls_1_to_1_conversation_round_trip_and_state_export_restore() {
    let alice_keys = generate_device().unwrap();
    let bob_keys = generate_device().unwrap();

    let alice = Device::from_keys(alice_keys.clone()).unwrap();
    let bob = Device::from_keys(bob_keys.clone()).unwrap();

    let bob_kp = bob.key_packages(1).unwrap().remove(0);
    let created = alice.create_conversation(bob_kp).unwrap();
    assert!(!created.group_id.is_empty());
    assert!(!created.welcome.is_empty());
    assert!(!created.commit.is_empty());

    let joined = bob.join_from_welcome(created.welcome).unwrap();
    assert_eq!(joined.group_id, created.group_id);
    assert_eq!(joined.epoch, 1);

    let m1 = alice.encrypt_message(created.group_id.clone(), b"hi bob".to_vec()).unwrap();
    assert_eq!(m1.epoch, 1);
    let d1 = bob.decrypt_message(joined.group_id.clone(), m1.ciphertext).unwrap();
    assert_eq!(d1.plaintext, b"hi bob");
    assert_eq!(d1.epoch, 1);

    let m2 = bob.encrypt_message(joined.group_id.clone(), b"hi alice".to_vec()).unwrap();
    assert_eq!(m2.epoch, 1);
    let d2 = alice.decrypt_message(created.group_id.clone(), m2.ciphertext).unwrap();
    assert_eq!(d2.plaintext, b"hi alice");
    assert_ne!(d1.sender_leaf_index, d2.sender_leaf_index);

    let alice_state = alice.export_state().unwrap();
    let bob_state = bob.export_state().unwrap();
    drop(alice);
    drop(bob);

    let alice_restored = Device::from_keys_and_state(alice_keys, alice_state).unwrap();
    let bob_restored = Device::from_keys_and_state(bob_keys, bob_state).unwrap();

    let m3 = alice_restored.encrypt_message(created.group_id.clone(), b"after restart".to_vec()).unwrap();
    let d3 = bob_restored.decrypt_message(joined.group_id, m3.ciphertext).unwrap();
    assert_eq!(d3.plaintext, b"after restart");
}

#[test]
fn decrypt_and_encrypt_before_welcome_return_unknown_group_without_corrupting_state() {
    let alice = Device::from_keys(generate_device().unwrap()).unwrap();
    let bob = Device::from_keys(generate_device().unwrap()).unwrap();

    let bob_kp = bob.key_packages(1).unwrap().remove(0);
    let created = alice.create_conversation(bob_kp).unwrap();
    let early = alice.encrypt_message(created.group_id.clone(), b"early bird".to_vec()).unwrap();

    let state_before = bob.export_state().unwrap();
    let dec_err = bob.decrypt_message(created.group_id.clone(), early.ciphertext.clone()).unwrap_err();
    assert!(matches!(dec_err, CryptoError::UnknownGroup), "expected UnknownGroup, got {dec_err:?}");
    let enc_err = bob.encrypt_message(created.group_id.clone(), b"nope".to_vec()).unwrap_err();
    assert!(matches!(enc_err, CryptoError::UnknownGroup), "expected UnknownGroup, got {enc_err:?}");
    assert_eq!(bob.export_state().unwrap(), state_before);

    let joined = bob.join_from_welcome(created.welcome).unwrap();
    assert_eq!(joined.group_id, created.group_id);
    let dec = bob.decrypt_message(created.group_id, early.ciphertext).unwrap();
    assert_eq!(dec.plaintext, b"early bird");
    assert_eq!(dec.epoch, 1);
}

#[test]
fn oprf_blind_and_finalize_round_trip_matches_hash_direct_byte_for_byte() {
    let server_key = [0x5au8; 32];
    let inputs = vec!["+380501234567".to_string(), "+380671112233".to_string()];

    let blinded = oprf_blind(inputs.clone()).unwrap();
    assert_eq!(blinded.blinded.len(), 2);
    assert_eq!(blinded.states.len(), 2);
    assert_eq!(blinded.blinded[0].len(), 32);

    let evaluated = wt_crypto_core::oprf_evaluate(&server_key, &blinded.blinded).unwrap();
    let tokens = oprf_finalize(blinded.states, evaluated).unwrap();
    assert_eq!(tokens.len(), 2);
    assert_eq!(tokens[0].len(), 64);

    for (input, token) in inputs.iter().zip(tokens.iter()) {
        let direct = wt_crypto_core::oprf_hash_direct(&server_key, input).unwrap();
        assert_eq!(token, &direct);
    }
    assert_ne!(tokens[0], tokens[1]);

    assert!(matches!(oprf_blind(vec![String::new()]), Err(CryptoError::InvalidInput { .. })));
    assert!(matches!(oprf_finalize(vec![vec![0u8; 33]], vec![]), Err(CryptoError::InvalidInput { .. })));
}

fn pattern(len: usize) -> Vec<u8> {
    (0..len).map(|i| ((i.wrapping_mul(31).wrapping_add(17)) & 0xff) as u8).collect()
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0);
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn media_aead_round_trip_and_chunk_parity_through_uniffi() {
    let k1 = generate_media_key();
    let k2 = generate_media_key();
    assert_eq!(k1.blob_key.len(), 32);
    assert_eq!(k1.salt.len(), 16);
    assert_ne!(k1.blob_key, k2.blob_key);
    assert_ne!(k1.salt, k2.salt);

    assert_eq!(to_hex(&sha256(Vec::new())), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert_eq!(to_hex(&sha256(b"abc".to_vec())), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

    let chunk_size: u32 = 65_536;
    for size in [0usize, 100, chunk_size as usize, 150 * 1024] {
        let pt = pattern(size);
        let enc = encrypt_media_blob(pt.clone(), chunk_size).unwrap();
        assert_eq!(enc.blob_key.len(), 32);
        assert_eq!(enc.salt.len(), 16);
        assert_eq!(enc.chunk_size, chunk_size);
        assert_eq!(enc.ciphertext_sha256, sha256(enc.ciphertext.clone()));

        let dec = decrypt_media_blob(
            enc.ciphertext.clone(),
            enc.blob_key.clone(),
            enc.salt.clone(),
            enc.ciphertext_sha256.clone(),
            chunk_size,
        )
        .unwrap();
        assert_eq!(dec, pt, "blob round-trip failed for size {size}");

        let mut streamed_ct = Vec::new();
        let mut streamed_pt = Vec::new();
        if pt.is_empty() {
            let ct = encrypt_media_chunk(enc.blob_key.clone(), enc.salt.clone(), 0, true, Vec::new()).unwrap();
            streamed_pt.extend_from_slice(
                &decrypt_media_chunk(enc.blob_key.clone(), enc.salt.clone(), 0, true, ct.clone()).unwrap(),
            );
            streamed_ct.extend_from_slice(&ct);
        } else {
            let total = pt.len().div_ceil(chunk_size as usize);
            for (i, chunk) in pt.chunks(chunk_size as usize).enumerate() {
                let is_final = i + 1 == total;
                let ct = encrypt_media_chunk(enc.blob_key.clone(), enc.salt.clone(), i as u64, is_final, chunk.to_vec())
                    .unwrap();
                let pt_chunk =
                    decrypt_media_chunk(enc.blob_key.clone(), enc.salt.clone(), i as u64, is_final, ct.clone()).unwrap();
                streamed_ct.extend_from_slice(&ct);
                streamed_pt.extend_from_slice(&pt_chunk);
            }
        }
        assert_eq!(streamed_ct, enc.ciphertext, "chunk parity failed for size {size}");
        assert_eq!(streamed_pt, pt, "chunk decrypt parity failed for size {size}");
    }
}

#[test]
fn media_aead_rejects_tamper_reorder_truncation_and_invalid_params_as_media_integrity() {
    let chunk_size: u32 = 65_536;
    let enc_chunk_len = chunk_size as usize + 16;
    let pt = pattern(150 * 1024); // 3 chunks
    let enc = encrypt_media_blob(pt, chunk_size).unwrap();

    // 1. Flip a byte (original digest + recomputed digest)
    let mut flipped = enc.ciphertext.clone();
    flipped[500] ^= 0x01;
    assert!(matches!(
        decrypt_media_blob(
            flipped.clone(),
            enc.blob_key.clone(),
            enc.salt.clone(),
            enc.ciphertext_sha256.clone(),
            chunk_size,
        ),
        Err(CryptoError::MediaIntegrity { .. })
    ));
    assert!(matches!(
        decrypt_media_blob(flipped.clone(), enc.blob_key.clone(), enc.salt.clone(), sha256(flipped), chunk_size),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    // 2. Reorder (swap chunk 0 and chunk 1, even with recomputed digest)
    let mut swapped = enc.ciphertext.clone();
    let (c0, rest) = swapped.split_at_mut(enc_chunk_len);
    c0.swap_with_slice(&mut rest[..enc_chunk_len]);
    assert!(matches!(
        decrypt_media_blob(swapped.clone(), enc.blob_key.clone(), enc.salt.clone(), sha256(swapped), chunk_size),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    // 3. Truncate final chunk completely (recomputed digest -> is_final AAD mismatch)
    let truncated_final = enc.ciphertext[..2 * enc_chunk_len].to_vec();
    assert!(matches!(
        decrypt_media_blob(
            truncated_final.clone(),
            enc.blob_key.clone(),
            enc.salt.clone(),
            sha256(truncated_final),
            chunk_size,
        ),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    // 4. Truncate mid-chunk below tag len
    let truncated_mid = enc.ciphertext[..enc_chunk_len + 5].to_vec();
    assert!(matches!(
        decrypt_media_blob(
            truncated_mid.clone(),
            enc.blob_key.clone(),
            enc.salt.clone(),
            sha256(truncated_mid),
            chunk_size,
        ),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    // 5. Wrong key, wrong salt, wrong digest, wrong is_final, invalid chunk_size
    let mut wrong_key = enc.blob_key.clone();
    wrong_key[0] ^= 0xff;
    assert!(matches!(
        decrypt_media_blob(
            enc.ciphertext.clone(),
            wrong_key,
            enc.salt.clone(),
            enc.ciphertext_sha256.clone(),
            chunk_size,
        ),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    let mut wrong_salt = enc.salt.clone();
    wrong_salt[0] ^= 0xff;
    assert!(matches!(
        decrypt_media_blob(
            enc.ciphertext.clone(),
            enc.blob_key.clone(),
            wrong_salt,
            enc.ciphertext_sha256.clone(),
            chunk_size,
        ),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    let mut wrong_digest = enc.ciphertext_sha256.clone();
    wrong_digest[0] ^= 0xff;
    assert!(matches!(
        decrypt_media_blob(enc.ciphertext.clone(), enc.blob_key.clone(), enc.salt.clone(), wrong_digest, chunk_size),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    assert!(matches!(
        decrypt_media_chunk(enc.blob_key.clone(), enc.salt.clone(), 0, true, enc.ciphertext[..enc_chunk_len].to_vec()),
        Err(CryptoError::MediaIntegrity { .. })
    ));

    assert!(matches!(encrypt_media_blob(vec![1, 2, 3], 0), Err(CryptoError::MediaIntegrity { .. })));
    assert!(matches!(
        encrypt_media_chunk(vec![0u8; 31], enc.salt, 0, true, vec![1]),
        Err(CryptoError::MediaIntegrity { .. })
    ));
}

#[test]
fn media_aead_matches_shared_fixture_media_vectors_json() {
    let path = format!("{}/../../fixtures/media-vectors.json", env!("CARGO_MANIFEST_DIR"));
    let f: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(f["format"], "wisetalk.media-aead/v1");
    assert_eq!(f["version"], 1);
    let chunk_size = f["chunkSize"].as_u64().unwrap() as u32;
    assert_eq!(chunk_size, 65_536);

    let vectors = f["vectors"].as_array().unwrap();
    assert_eq!(vectors.len(), 4);
    for v in vectors {
        let name = v["name"].as_str().unwrap();
        let pt_len = v["plaintextLen"].as_u64().unwrap() as usize;
        let blob_key = from_hex(v["blobKeyHex"].as_str().unwrap());
        let salt = from_hex(v["saltHex"].as_str().unwrap());
        let pt = pattern(pt_len);

        assert_eq!(to_hex(&sha256(pt.clone())), v["plaintextSha256Hex"].as_str().unwrap(), "{name} pt sha256");

        let mut ct = Vec::new();
        if pt.is_empty() {
            ct.extend_from_slice(&encrypt_media_chunk(blob_key.clone(), salt.clone(), 0, true, Vec::new()).unwrap());
        } else {
            let total = pt.len().div_ceil(chunk_size as usize);
            for (i, chunk) in pt.chunks(chunk_size as usize).enumerate() {
                ct.extend_from_slice(
                    &encrypt_media_chunk(blob_key.clone(), salt.clone(), i as u64, i + 1 == total, chunk.to_vec())
                        .unwrap(),
                );
            }
        }

        let digest = sha256(ct.clone());
        assert_eq!(ct.len(), v["ciphertextLen"].as_u64().unwrap() as usize, "{name} ct len");
        assert_eq!(to_hex(&digest), v["ciphertextSha256Hex"].as_str().unwrap(), "{name} ct sha256");
        assert_eq!(to_hex(&ct[..ct.len().min(32)]), v["firstChunkPrefixHex"].as_str().unwrap(), "{name} prefix");
        assert_eq!(
            to_hex(&ct[ct.len().saturating_sub(32)..]),
            v["lastChunkSuffixHex"].as_str().unwrap(),
            "{name} suffix"
        );

        let dec = decrypt_media_blob(ct, blob_key, salt, digest, chunk_size).unwrap();
        assert_eq!(dec, pt, "{name} decrypt");
    }
}

#[test]
fn call_key_derivation_matches_shared_fixture_call_key_vectors_json() {
    let path = format!("{}/../../fixtures/call-key-vectors.json", env!("CARGO_MANIFEST_DIR"));
    let f: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(f["format"], "wisetalk.call-key/v1");
    assert_eq!(f["exporterLabel"], "wisetalk-call");
    assert_eq!(f["hkdfInfoPrefix"], "wisetalk-call-v1");
    assert_eq!(f["keyLengthBytes"], 32);

    let vectors = f["vectors"].as_array().unwrap();
    assert_eq!(vectors.len(), 5);
    for v in vectors {
        let name = v["name"].as_str().unwrap();
        let secret = from_hex(v["exporterSecretHex"].as_str().unwrap());
        let epoch = v["epoch"].as_u64().unwrap();
        let expected_hex = v["expectedKeyHex"].as_str().unwrap();

        let mat = derive_call_key_from_secret(secret, epoch).unwrap();
        assert_eq!(mat.epoch, epoch, "{name} epoch");
        assert_eq!(mat.key_bytes.len(), 32, "{name} key_bytes len");
        assert_eq!(mat.key_hex.len(), 64, "{name} key_hex len");
        assert_eq!(mat.key_hex, expected_hex, "{name} key_hex");
        assert_eq!(mat.key_bytes, from_hex(expected_hex), "{name} key_bytes");
    }

    assert!(matches!(
        derive_call_key_from_secret(vec![0u8; 31], 1),
        Err(CryptoError::InvalidInput { .. })
    ));
    assert!(matches!(
        derive_call_key_from_secret(vec![0u8; 33], 1),
        Err(CryptoError::InvalidInput { .. })
    ));
    assert!(matches!(
        derive_call_key_from_secret(vec![0x11u8; 32], u64::from(u32::MAX) + 1),
        Err(CryptoError::InvalidInput { .. })
    ));
}

#[test]
fn export_call_key_matches_across_peers_persists_across_restore_and_rejects_unknown_group() {
    let alice_keys = generate_device().unwrap();
    let bob_keys = generate_device().unwrap();
    let alice = Device::from_keys(alice_keys.clone()).unwrap();
    let bob = Device::from_keys(bob_keys.clone()).unwrap();

    let mut bob_kps = bob.key_packages(2).unwrap();
    let g1 = alice.create_conversation(bob_kps.remove(0)).unwrap();
    let g2 = alice.create_conversation(bob_kps.remove(0)).unwrap();

    let joined_g1 = bob.join_from_welcome(g1.welcome).unwrap();
    assert_eq!(joined_g1.group_id, g1.group_id);

    let alice_k1 = alice.export_call_key(g1.group_id.clone()).unwrap();
    let bob_k1 = bob.export_call_key(joined_g1.group_id.clone()).unwrap();
    assert_eq!(alice_k1.epoch, 1);
    assert_eq!(alice_k1.key_bytes.len(), 32);
    assert_eq!(alice_k1.key_hex.len(), 64);
    assert!(alice_k1.key_hex.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));
    assert_eq!(alice_k1, bob_k1);

    let alice_k2 = alice.export_call_key(g2.group_id.clone()).unwrap();
    assert_ne!(alice_k2.key_bytes, alice_k1.key_bytes);
    assert_ne!(alice_k2.key_hex, alice_k1.key_hex);

    // Restored device exports the exact same call key.
    let alice_state = alice.export_state().unwrap();
    drop(alice);
    let alice_restored = Device::from_keys_and_state(alice_keys, alice_state).unwrap();
    assert_eq!(alice_restored.export_call_key(g1.group_id).unwrap(), alice_k1);

    // Unknown group maps to CryptoError::UnknownGroup.
    let err = bob.export_call_key(b"unknown-group-id".to_vec()).unwrap_err();
    assert!(matches!(err, CryptoError::UnknownGroup), "expected UnknownGroup, got {err:?}");
}

#[test]
fn group_metadata_aead_matches_shared_fixture_and_rejects_tampering() {
    let k1 = generate_group_meta_key();
    let k2 = generate_group_meta_key();
    assert_eq!(k1.len(), 32);
    assert_eq!(k2.len(), 32);
    assert_ne!(k1, k2);

    let path = format!("{}/../../fixtures/group-meta-vectors.json", env!("CARGO_MANIFEST_DIR"));
    let f: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(f["format"], "wisetalk.group-meta-aead/v1");
    assert_eq!(f["aadPrefix"], "wisetalk-group-meta-v1");

    let vectors = f["vectors"].as_array().unwrap();
    assert_eq!(vectors.len(), 4);
    for v in vectors {
        let name = v["name"].as_str().unwrap();
        let key = from_hex(v["keyHex"].as_str().unwrap());
        let conv_id = v["conversationId"].as_str().unwrap().to_string();
        let meta_version = v["metaVersion"].as_u64().unwrap() as u32;
        let expected_pt = from_hex(v["plaintextHex"].as_str().unwrap());
        let fixture_ct = from_hex(v["ciphertextHex"].as_str().unwrap());

        let dec = decrypt_group_metadata(key.clone(), conv_id.clone(), meta_version, fixture_ct).unwrap();
        assert_eq!(dec, expected_pt, "{name} fixture decrypt");

        let ct = encrypt_group_metadata(key.clone(), conv_id.clone(), meta_version, expected_pt.clone()).unwrap();
        assert_eq!(ct.len(), 12 + expected_pt.len() + 16, "{name} ct len");
        let rt = decrypt_group_metadata(key, conv_id, meta_version, ct).unwrap();
        assert_eq!(rt, expected_pt, "{name} round-trip");
    }

    let ct = encrypt_group_metadata(k1.clone(), "conv-tamper".into(), 3, b"secret".to_vec()).unwrap();
    let mut flipped = ct.clone();
    let last = flipped.len() - 1;
    flipped[last] ^= 0x01;
    assert!(matches!(decrypt_group_metadata(k1.clone(), "conv-tamper".into(), 3, flipped), Err(CryptoError::Mls { .. })));
    assert!(matches!(decrypt_group_metadata(k1.clone(), "conv-other".into(), 3, ct.clone()), Err(CryptoError::Mls { .. })));
    assert!(matches!(decrypt_group_metadata(k1.clone(), "conv-tamper".into(), 4, ct.clone()), Err(CryptoError::Mls { .. })));
    assert!(matches!(decrypt_group_metadata(k2, "conv-tamper".into(), 3, ct), Err(CryptoError::Mls { .. })));
    assert!(matches!(encrypt_group_metadata(vec![0u8; 31], "conv".into(), 1, vec![]), Err(CryptoError::InvalidInput { .. })));
    assert!(matches!(encrypt_group_metadata(k1, String::new(), 1, vec![]), Err(CryptoError::InvalidInput { .. })));
}

#[test]
fn group_mls_lifecycle_removal_conflict_recovery_and_external_commit_through_uniffi() {
    let alice_keys = generate_device().unwrap();
    let bob_keys = generate_device().unwrap();
    let charlie_keys = generate_device().unwrap();
    let dave_keys = generate_device().unwrap();

    let alice = Device::from_keys(alice_keys.clone()).unwrap();
    let bob = Device::from_keys(bob_keys.clone()).unwrap();
    let charlie = Device::from_keys(charlie_keys.clone()).unwrap();
    let dave = Device::from_keys(dave_keys.clone()).unwrap();

    // 0-peer group starts at epoch 0 with no Welcome.
    let solo = alice.create_group(vec![]).unwrap();
    assert_eq!(solo.epoch, 0);
    assert!(solo.welcome.is_none());
    assert!(!solo.group_info.is_empty());
    assert_eq!(alice.group_epoch(solo.group_id.clone()).unwrap(), 0);
    assert_eq!(alice.own_leaf_index(solo.group_id.clone()).unwrap(), 0);
    let solo_members = alice.list_group_members(solo.group_id).unwrap();
    assert_eq!(solo_members.len(), 1);
    assert_eq!(solo_members[0].identity_public_key, alice_keys.public_key);

    // 3-device group: Alice creates with Bob & Charlie.
    let bob_kp = bob.key_packages(1).unwrap().remove(0);
    let charlie_kp = charlie.key_packages(1).unwrap().remove(0);
    let created = alice.create_group(vec![bob_kp, charlie_kp]).unwrap();
    assert_eq!(created.epoch, 1);
    let welcome = created.welcome.expect("welcome for peers");
    bob.join_from_welcome(welcome.clone()).unwrap();
    charlie.join_from_welcome(welcome).unwrap();

    let charlie_leaf = charlie.own_leaf_index(created.group_id.clone()).unwrap();
    let members = alice.list_group_members(created.group_id.clone()).unwrap();
    assert_eq!(members.len(), 3);
    assert!(members.iter().any(|m| m.leaf_index == charlie_leaf && m.identity_public_key == charlie_keys.public_key));

    // Stage removal of Charlie, verify epoch unchanged until merge, then merge.
    let staged_remove = alice.stage_remove_members(created.group_id.clone(), vec![charlie_leaf]).unwrap();
    assert_eq!(staged_remove.new_epoch, 2);
    assert_eq!(alice.group_epoch(created.group_id.clone()).unwrap(), 1);
    let merged_remove = alice.merge_pending_commit(created.group_id.clone()).unwrap();
    assert_eq!(merged_remove.epoch, 2);
    assert!(!merged_remove.group_info.is_empty());

    let bob_proc = bob.process_commit(created.group_id.clone(), staged_remove.commit.clone()).unwrap();
    assert_eq!(bob_proc.epoch, 2);
    assert!(!bob_proc.removed_self);
    assert_eq!(bob_proc.removed_leaf_indices, vec![charlie_leaf]);

    let charlie_proc = charlie.process_commit(created.group_id.clone(), staged_remove.commit).unwrap();
    assert!(charlie_proc.removed_self);

    let post_msg = alice.encrypt_message(created.group_id.clone(), b"after removal".to_vec()).unwrap();
    assert_eq!(bob.decrypt_message(created.group_id.clone(), post_msg.ciphertext.clone()).unwrap().plaintext, b"after removal");
    assert!(charlie.decrypt_message(created.group_id.clone(), post_msg.ciphertext).is_err());

    // 409 EPOCH_CONFLICT recovery: Alice stages self-update, clears it, processes Bob's self-update, then adds Dave via External Commit.
    let _alice_losing = alice.stage_self_update(created.group_id.clone()).unwrap();
    let bob_winning = bob.stage_self_update(created.group_id.clone()).unwrap();
    bob.merge_pending_commit(created.group_id.clone()).unwrap();
    alice.clear_pending_commit(created.group_id.clone()).unwrap();
    assert_eq!(alice.group_epoch(created.group_id.clone()).unwrap(), 2);
    let alice_proc_bob = alice.process_commit(created.group_id.clone(), bob_winning.commit).unwrap();
    assert_eq!(alice_proc_bob.epoch, 3);

    // Stage add + clear to verify stage_add_members FFI surface as well.
    let dave_kp = dave.key_packages(1).unwrap().remove(0);
    let staged_add = alice.stage_add_members(created.group_id.clone(), vec![dave_kp]).unwrap();
    assert_eq!(staged_add.new_epoch, 4);
    assert!(!staged_add.welcome.is_empty());
    alice.clear_pending_commit(created.group_id.clone()).unwrap();

    // External Commit join from exported GroupInfo.
    let gi = alice.export_group_info(created.group_id.clone()).unwrap();
    let ext = dave.join_group_by_external_commit(gi).unwrap();
    assert_eq!(ext.group_id, created.group_id);
    assert_eq!(ext.epoch, 4);
    let dave_merged = dave.merge_pending_commit(ext.group_id.clone()).unwrap();
    assert_eq!(dave_merged.epoch, 4);

    let alice_ext = alice.process_commit(created.group_id.clone(), ext.commit.clone()).unwrap();
    let bob_ext = bob.process_commit(created.group_id.clone(), ext.commit).unwrap();
    assert_eq!(alice_ext.epoch, 4);
    assert_eq!(bob_ext.epoch, 4);
    assert_eq!(alice_ext.added_leaf_indices.len(), 1);
    assert_eq!(alice_ext.added_leaf_indices, bob_ext.added_leaf_indices);

    let from_dave = dave.encrypt_message(ext.group_id, b"hello via external commit".to_vec()).unwrap();
    assert_eq!(alice.decrypt_message(created.group_id.clone(), from_dave.ciphertext.clone()).unwrap().plaintext, b"hello via external commit");
    assert_eq!(bob.decrypt_message(created.group_id, from_dave.ciphertext).unwrap().plaintext, b"hello via external commit");

    // Unknown group errors map to CryptoError::UnknownGroup.
    assert!(matches!(alice.group_epoch(b"missing".to_vec()), Err(CryptoError::UnknownGroup)));
    assert!(matches!(alice.own_leaf_index(b"missing".to_vec()), Err(CryptoError::UnknownGroup)));
    assert!(matches!(alice.list_group_members(b"missing".to_vec()), Err(CryptoError::UnknownGroup)));
    assert!(matches!(alice.export_group_info(b"missing".to_vec()), Err(CryptoError::UnknownGroup)));
}

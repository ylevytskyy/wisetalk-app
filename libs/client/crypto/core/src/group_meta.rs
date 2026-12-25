//! Group Metadata AEAD (ADR 0013, M7 S1).
//!
//! Encrypts opaque group metadata `{ title, description, avatarBlobRef, avatarKey, version }`
//! with AES-256-GCM using a random 32-byte `groupMetaKey` and a fresh 12-byte random nonce.
//! Wire layout: `nonce (12B) || ciphertext || tag (16B)`.
//! AAD: `b"wisetalk-group-meta-v1" || utf8(conversation_id) || meta_version_u32_be`.

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use rand_core::{OsRng, RngCore};

use crate::CryptoError;

/// Length of `groupMetaKey` in bytes (AES-256).
pub const GROUP_META_KEY_LEN: usize = 32;
/// Length of the AES-256-GCM nonce prepended to ciphertext.
pub const GROUP_META_NONCE_LEN: usize = 12;
/// Length of the AES-256-GCM authentication tag.
pub const GROUP_META_TAG_LEN: usize = 16;
/// Domain-separation prefix bound into Group Metadata AAD.
pub const GROUP_META_AAD_PREFIX: &str = "wisetalk-group-meta-v1";

fn build_aad(conversation_id: &str, meta_version: u32) -> Result<Vec<u8>, CryptoError> {
    if conversation_id.is_empty() {
        return Err(CryptoError::InvalidInput("conversation_id must not be empty".into()));
    }
    let prefix = GROUP_META_AAD_PREFIX.as_bytes();
    let cid = conversation_id.as_bytes();
    let mut aad = Vec::with_capacity(prefix.len() + cid.len() + 4);
    aad.extend_from_slice(prefix);
    aad.extend_from_slice(cid);
    aad.extend_from_slice(&meta_version.to_be_bytes());
    Ok(aad)
}

/// Generates a fresh 32-byte random `groupMetaKey`.
pub fn generate_group_meta_key() -> Vec<u8> {
    let mut key = vec![0u8; GROUP_META_KEY_LEN];
    OsRng.fill_bytes(&mut key);
    key
}

/// Encrypts `plaintext` with a caller-supplied 12-byte `nonce` (deterministic; used for KAT vectors).
pub fn encrypt_group_metadata_with_nonce(
    key: &[u8],
    nonce: &[u8],
    conversation_id: &str,
    meta_version: u32,
    plaintext: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    if key.len() != GROUP_META_KEY_LEN {
        return Err(CryptoError::InvalidInput(format!(
            "group metadata key must be {GROUP_META_KEY_LEN} bytes"
        )));
    }
    if nonce.len() != GROUP_META_NONCE_LEN {
        return Err(CryptoError::InvalidInput(format!(
            "group metadata nonce must be {GROUP_META_NONCE_LEN} bytes"
        )));
    }
    let aad = build_aad(conversation_id, meta_version)?;
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| CryptoError::InvalidInput("invalid group metadata key".into()))?;
    let ct_and_tag = cipher
        .encrypt(Nonce::from_slice(nonce), Payload { msg: plaintext, aad: &aad })
        .map_err(|_| CryptoError::Mls("group metadata encryption failed".into()))?;
    let mut out = Vec::with_capacity(GROUP_META_NONCE_LEN + ct_and_tag.len());
    out.extend_from_slice(nonce);
    out.extend_from_slice(&ct_and_tag);
    Ok(out)
}

/// Encrypts `plaintext` with a fresh random 12-byte nonce, returning `nonce || ciphertext || tag`.
pub fn encrypt_group_metadata(
    key: &[u8],
    conversation_id: &str,
    meta_version: u32,
    plaintext: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    let mut nonce = [0u8; GROUP_META_NONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    encrypt_group_metadata_with_nonce(key, &nonce, conversation_id, meta_version, plaintext)
}

/// Decrypts `nonce || ciphertext || tag` and verifies the AES-256-GCM tag and AAD.
pub fn decrypt_group_metadata(
    key: &[u8],
    conversation_id: &str,
    meta_version: u32,
    ciphertext: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    if key.len() != GROUP_META_KEY_LEN {
        return Err(CryptoError::InvalidInput(format!(
            "group metadata key must be {GROUP_META_KEY_LEN} bytes"
        )));
    }
    if ciphertext.len() < GROUP_META_NONCE_LEN + GROUP_META_TAG_LEN {
        return Err(CryptoError::InvalidInput("group metadata ciphertext too short".into()));
    }
    let aad = build_aad(conversation_id, meta_version)?;
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| CryptoError::InvalidInput("invalid group metadata key".into()))?;
    let (nonce, ct_and_tag) = ciphertext.split_at(GROUP_META_NONCE_LEN);
    cipher
        .decrypt(Nonce::from_slice(nonce), Payload { msg: ct_and_tag, aad: &aad })
        .map_err(|_| CryptoError::Mls("group metadata authentication failed".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GroupMetaVectors {
        format: String,
        cipher: String,
        aad_prefix: String,
        nonce_length_bytes: usize,
        tag_length_bytes: usize,
        vectors: Vec<GroupMetaVector>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GroupMetaVector {
        name: String,
        key_hex: String,
        nonce_hex: String,
        conversation_id: String,
        meta_version: u32,
        plaintext_hex: String,
        ciphertext_hex: String,
    }

    fn decode_hex(s: &str) -> Vec<u8> {
        assert_eq!(s.len() % 2, 0);
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn generate_group_meta_key_returns_fresh_32_byte_keys() {
        let k1 = generate_group_meta_key();
        let k2 = generate_group_meta_key();
        assert_eq!(k1.len(), GROUP_META_KEY_LEN);
        assert_eq!(k2.len(), GROUP_META_KEY_LEN);
        assert_ne!(k1, k2);
    }

    #[test]
    fn matches_shared_fixture_vectors_byte_for_byte() {
        let raw = include_str!("../../fixtures/group-meta-vectors.json");
        let fixture: GroupMetaVectors = serde_json::from_str(raw).unwrap();
        assert_eq!(fixture.format, "wisetalk.group-meta-aead/v1");
        assert_eq!(fixture.cipher, "AES-256-GCM");
        assert_eq!(fixture.aad_prefix, GROUP_META_AAD_PREFIX);
        assert_eq!(fixture.nonce_length_bytes, GROUP_META_NONCE_LEN);
        assert_eq!(fixture.tag_length_bytes, GROUP_META_TAG_LEN);
        assert_eq!(fixture.vectors.len(), 4);

        for v in &fixture.vectors {
            let key = decode_hex(&v.key_hex);
            let nonce = decode_hex(&v.nonce_hex);
            let pt = decode_hex(&v.plaintext_hex);
            let expected_ct = decode_hex(&v.ciphertext_hex);

            let ct = encrypt_group_metadata_with_nonce(&key, &nonce, &v.conversation_id, v.meta_version, &pt).unwrap();
            assert_eq!(ct, expected_ct, "vector {} encrypt mismatch", v.name);

            let dec = decrypt_group_metadata(&key, &v.conversation_id, v.meta_version, &expected_ct).unwrap();
            assert_eq!(dec, pt, "vector {} decrypt mismatch", v.name);
        }
    }

    #[test]
    fn round_trips_with_fresh_random_nonce_and_rejects_tampering() {
        let key = generate_group_meta_key();
        let pt = br#"{"title":"Weekend Trip","version":2}"#;
        let ct1 = encrypt_group_metadata(&key, "conv-1", 2, pt).unwrap();
        let ct2 = encrypt_group_metadata(&key, "conv-1", 2, pt).unwrap();
        assert_eq!(ct1.len(), GROUP_META_NONCE_LEN + pt.len() + GROUP_META_TAG_LEN);
        assert_ne!(&ct1[..GROUP_META_NONCE_LEN], &ct2[..GROUP_META_NONCE_LEN]);
        assert_eq!(decrypt_group_metadata(&key, "conv-1", 2, &ct1).unwrap(), pt);
        assert_eq!(decrypt_group_metadata(&key, "conv-1", 2, &ct2).unwrap(), pt);

        // Tamper ciphertext byte
        let mut flipped = ct1.clone();
        let last = flipped.len() - 1;
        flipped[last] ^= 0x01;
        assert!(decrypt_group_metadata(&key, "conv-1", 2, &flipped).is_err());

        // Tamper conversationId
        assert!(decrypt_group_metadata(&key, "conv-2", 2, &ct1).is_err());

        // Tamper metaVersion
        assert!(decrypt_group_metadata(&key, "conv-1", 3, &ct1).is_err());

        // Wrong key (simulates post-rotation undecryptability by removed member)
        let rotated_key = generate_group_meta_key();
        assert!(decrypt_group_metadata(&rotated_key, "conv-1", 2, &ct1).is_err());

        // Invalid lengths
        assert!(encrypt_group_metadata(&[0u8; 31], "conv-1", 1, pt).is_err());
        assert!(decrypt_group_metadata(&[0u8; 31], "conv-1", 1, &ct1).is_err());
        assert!(decrypt_group_metadata(&key, "conv-1", 1, &[0u8; 27]).is_err());
        assert!(encrypt_group_metadata(&key, "", 1, pt).is_err());
        assert!(decrypt_group_metadata(&key, "", 1, &ct1).is_err());
    }
}

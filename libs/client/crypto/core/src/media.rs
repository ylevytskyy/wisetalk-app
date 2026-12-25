//! Chunked streaming AEAD for Media Blobs (ADR 0011, M5 S1).
//!
//! Plaintext is split into fixed 64 KiB chunks and encrypted with AES-256-GCM.
//! Per-chunk 32-byte key and 12-byte nonce are derived via HKDF-SHA256 from
//! `(blob_key, salt)` with `info = b"wisetalk-media-v1" || chunk_index_be64`.
//! AAD binds `(MEDIA_VERSION, chunk_index_be64, is_final_u8)` to prevent chunk
//! reordering, splicing, or truncation. Ciphertext is pure concatenated chunks
//! with no plaintext header; the full ciphertext SHA-256 digest is verified in
//! constant time before decrypting any chunk.

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use hkdf::Hkdf;
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

/// Default plaintext chunk size (64 KiB).
pub const MEDIA_CHUNK_SIZE: usize = 65_536;
/// Framing version bound into every chunk's AAD.
pub const MEDIA_VERSION: u8 = 1;
/// Per-blob master key length in bytes (AES-256).
pub const MEDIA_KEY_LEN: usize = 32;
/// Per-blob HKDF salt length in bytes.
pub const MEDIA_SALT_LEN: usize = 16;
/// AES-256-GCM authentication tag length in bytes.
pub const MEDIA_TAG_LEN: usize = 16;

const MEDIA_NONCE_LEN: usize = 12;
const MEDIA_SHA256_LEN: usize = 32;
const MEDIA_HKDF_INFO_PREFIX: &[u8] = b"wisetalk-media-v1";
const MEDIA_OKM_LEN: usize = MEDIA_KEY_LEN + MEDIA_NONCE_LEN;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum MediaError {
    #[error("invalid media key length: expected {MEDIA_KEY_LEN} bytes")]
    InvalidKeyLength,
    #[error("invalid media salt length: expected {MEDIA_SALT_LEN} bytes")]
    InvalidSaltLength,
    #[error("invalid media chunk size: must be positive")]
    InvalidChunkSize,
    #[error("invalid media sha256 digest length: expected 32 bytes")]
    InvalidDigestLength,
    #[error("media ciphertext sha256 mismatch")]
    DigestMismatch,
    #[error("media ciphertext truncated or malformed")]
    TruncatedCiphertext,
    #[error("media chunk authentication failed")]
    AuthenticationFailed,
    #[error("media encryption failed")]
    EncryptionFailed,
}

#[derive(Clone, PartialEq, Eq)]
pub struct EncryptedMediaBlob {
    pub blob_key: Vec<u8>,
    pub salt: Vec<u8>,
    pub ciphertext: Vec<u8>,
    pub ciphertext_sha256: [u8; 32],
    pub chunk_size: usize,
}

impl std::fmt::Debug for EncryptedMediaBlob {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EncryptedMediaBlob")
            .field("ciphertext_len", &self.ciphertext.len())
            .field("ciphertext_sha256", &self.ciphertext_sha256)
            .field("chunk_size", &self.chunk_size)
            .finish_non_exhaustive()
    }
}

fn validate_key_and_salt(blob_key: &[u8], salt: &[u8]) -> Result<(), MediaError> {
    if blob_key.len() != MEDIA_KEY_LEN {
        return Err(MediaError::InvalidKeyLength);
    }
    if salt.len() != MEDIA_SALT_LEN {
        return Err(MediaError::InvalidSaltLength);
    }
    Ok(())
}

fn derive_chunk_material(blob_key: &[u8], salt: &[u8], chunk_index: u64) -> Result<Zeroizing<[u8; MEDIA_OKM_LEN]>, MediaError> {
    let hk = Hkdf::<Sha256>::new(Some(salt), blob_key);
    let mut info = [0u8; 25]; // b"wisetalk-media-v1" (17) + u64 be (8)
    info[..MEDIA_HKDF_INFO_PREFIX.len()].copy_from_slice(MEDIA_HKDF_INFO_PREFIX);
    info[MEDIA_HKDF_INFO_PREFIX.len()..].copy_from_slice(&chunk_index.to_be_bytes());

    let mut okm = Zeroizing::new([0u8; MEDIA_OKM_LEN]);
    hk.expand(&info, okm.as_mut()).map_err(|_| MediaError::EncryptionFailed)?;
    Ok(okm)
}

fn build_aad(chunk_index: u64, is_final: bool) -> [u8; 10] {
    let mut aad = [0u8; 10];
    aad[0] = MEDIA_VERSION;
    aad[1..9].copy_from_slice(&chunk_index.to_be_bytes());
    aad[9] = u8::from(is_final);
    aad
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Generates a fresh 32-byte `blob_key` and 16-byte `salt` via `OsRng`.
pub fn generate_media_key() -> (Vec<u8>, Vec<u8>) {
    let mut blob_key = vec![0u8; MEDIA_KEY_LEN];
    let mut salt = vec![0u8; MEDIA_SALT_LEN];
    OsRng.fill_bytes(&mut blob_key);
    OsRng.fill_bytes(&mut salt);
    (blob_key, salt)
}

/// Computes the SHA-256 digest of `data`.
pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.finalize().into()
}

/// Encrypts a single media chunk with per-chunk HKDF-SHA256 derived key & nonce and AAD.
pub fn encrypt_media_chunk(
    blob_key: &[u8],
    salt: &[u8],
    chunk_index: u64,
    is_final: bool,
    plaintext: &[u8],
) -> Result<Vec<u8>, MediaError> {
    validate_key_and_salt(blob_key, salt)?;
    let okm = derive_chunk_material(blob_key, salt, chunk_index)?;
    let cipher = Aes256Gcm::new_from_slice(&okm[..MEDIA_KEY_LEN]).map_err(|_| MediaError::EncryptionFailed)?;
    let nonce = Nonce::from_slice(&okm[MEDIA_KEY_LEN..]);
    let aad = build_aad(chunk_index, is_final);
    cipher
        .encrypt(nonce, Payload { msg: plaintext, aad: &aad })
        .map_err(|_| MediaError::EncryptionFailed)
}

/// Decrypts a single media chunk and verifies its AES-256-GCM tag and AAD.
pub fn decrypt_media_chunk(
    blob_key: &[u8],
    salt: &[u8],
    chunk_index: u64,
    is_final: bool,
    ciphertext: &[u8],
) -> Result<Vec<u8>, MediaError> {
    validate_key_and_salt(blob_key, salt)?;
    if ciphertext.len() < MEDIA_TAG_LEN {
        return Err(MediaError::TruncatedCiphertext);
    }
    let okm = derive_chunk_material(blob_key, salt, chunk_index)?;
    let cipher = Aes256Gcm::new_from_slice(&okm[..MEDIA_KEY_LEN]).map_err(|_| MediaError::AuthenticationFailed)?;
    let nonce = Nonce::from_slice(&okm[MEDIA_KEY_LEN..]);
    let aad = build_aad(chunk_index, is_final);
    cipher
        .decrypt(nonce, Payload { msg: ciphertext, aad: &aad })
        .map_err(|_| MediaError::AuthenticationFailed)
}

/// Encrypts a full plaintext blob with a caller-supplied `(blob_key, salt)` and `chunk_size`.
///
/// Returns `(ciphertext, ciphertext_sha256)`. Empty plaintext encrypts as a single
/// final chunk (`chunk_index = 0`, `is_final = true`, 16-byte GCM tag).
pub fn encrypt_media_blob_with_key(
    blob_key: &[u8],
    salt: &[u8],
    plaintext: &[u8],
    chunk_size: usize,
) -> Result<(Vec<u8>, [u8; 32]), MediaError> {
    validate_key_and_salt(blob_key, salt)?;
    if chunk_size == 0 {
        return Err(MediaError::InvalidChunkSize);
    }

    let total_chunks = if plaintext.is_empty() { 1 } else { plaintext.len().div_ceil(chunk_size) };
    let mut ciphertext = Vec::with_capacity(plaintext.len().saturating_add(total_chunks * MEDIA_TAG_LEN));

    if plaintext.is_empty() {
        let ct = encrypt_media_chunk(blob_key, salt, 0, true, &[])?;
        ciphertext.extend_from_slice(&ct);
    } else {
        for (i, chunk) in plaintext.chunks(chunk_size).enumerate() {
            let is_final = i + 1 == total_chunks;
            let ct = encrypt_media_chunk(blob_key, salt, i as u64, is_final, chunk)?;
            ciphertext.extend_from_slice(&ct);
        }
    }

    let digest = sha256(&ciphertext);
    Ok((ciphertext, digest))
}

/// Generates a fresh `(blob_key, salt)` and encrypts `plaintext` into chunked AEAD ciphertext.
pub fn encrypt_media_blob(plaintext: &[u8], chunk_size: usize) -> Result<EncryptedMediaBlob, MediaError> {
    if chunk_size == 0 {
        return Err(MediaError::InvalidChunkSize);
    }
    let (blob_key, salt) = generate_media_key();
    let (ciphertext, ciphertext_sha256) = encrypt_media_blob_with_key(&blob_key, &salt, plaintext, chunk_size)?;
    Ok(EncryptedMediaBlob { blob_key, salt, ciphertext, ciphertext_sha256, chunk_size })
}

/// Verifies `expected_sha256` against the full `ciphertext` in constant time, then
/// decrypts every chunk in order with `is_final = true` on the last chunk.
pub fn decrypt_media_blob(
    ciphertext: &[u8],
    blob_key: &[u8],
    salt: &[u8],
    expected_sha256: &[u8],
    chunk_size: usize,
) -> Result<Vec<u8>, MediaError> {
    validate_key_and_salt(blob_key, salt)?;
    if chunk_size == 0 {
        return Err(MediaError::InvalidChunkSize);
    }
    if expected_sha256.len() != MEDIA_SHA256_LEN {
        return Err(MediaError::InvalidDigestLength);
    }

    let actual_sha256 = sha256(ciphertext);
    if !constant_time_eq(&actual_sha256, expected_sha256) {
        return Err(MediaError::DigestMismatch);
    }

    if ciphertext.len() < MEDIA_TAG_LEN {
        return Err(MediaError::TruncatedCiphertext);
    }

    let enc_chunk_size = chunk_size.checked_add(MEDIA_TAG_LEN).ok_or(MediaError::InvalidChunkSize)?;
    let total_chunks = ciphertext.len().div_ceil(enc_chunk_size);
    let mut plaintext = Vec::with_capacity(ciphertext.len().saturating_sub(total_chunks * MEDIA_TAG_LEN));

    for (i, ct_chunk) in ciphertext.chunks(enc_chunk_size).enumerate() {
        let is_final = i + 1 == total_chunks;
        match decrypt_media_chunk(blob_key, salt, i as u64, is_final, ct_chunk) {
            Ok(pt_chunk) => plaintext.extend_from_slice(&pt_chunk),
            Err(e) => {
                plaintext.zeroize();
                return Err(e);
            }
        }
    }

    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pattern(len: usize) -> Vec<u8> {
        (0..len).map(|i| ((i.wrapping_mul(31).wrapping_add(17)) & 0xff) as u8).collect()
    }

    #[test]
    fn generate_media_key_produces_fresh_32_and_16_byte_values() {
        let (k1, s1) = generate_media_key();
        let (k2, s2) = generate_media_key();
        assert_eq!(k1.len(), MEDIA_KEY_LEN);
        assert_eq!(s1.len(), MEDIA_SALT_LEN);
        assert_ne!(k1, k2);
        assert_ne!(s1, s2);
    }

    #[test]
    fn sha256_matches_nist_vectors() {
        let empty = sha256(b"");
        let empty_hex: String = empty.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(empty_hex, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");

        let abc = sha256(b"abc");
        let abc_hex: String = abc.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(abc_hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn round_trip_sizes_0_100_64k_and_150k_via_blob_and_chunks() {
        let sizes = [0usize, 100, MEDIA_CHUNK_SIZE, 150 * 1024];
        for size in sizes {
            let pt = pattern(size);
            let enc = encrypt_media_blob(&pt, MEDIA_CHUNK_SIZE).unwrap();
            assert_eq!(enc.blob_key.len(), MEDIA_KEY_LEN);
            assert_eq!(enc.salt.len(), MEDIA_SALT_LEN);
            assert_eq!(enc.chunk_size, MEDIA_CHUNK_SIZE);
            assert_eq!(enc.ciphertext_sha256, sha256(&enc.ciphertext));

            let dec = decrypt_media_blob(
                &enc.ciphertext,
                &enc.blob_key,
                &enc.salt,
                &enc.ciphertext_sha256,
                MEDIA_CHUNK_SIZE,
            )
            .unwrap();
            assert_eq!(dec, pt, "blob round-trip failed for size {size}");

            // Chunk-by-chunk encryption must produce byte-for-byte identical ciphertext.
            let mut streamed = Vec::new();
            if pt.is_empty() {
                streamed.extend_from_slice(&encrypt_media_chunk(&enc.blob_key, &enc.salt, 0, true, &[]).unwrap());
            } else {
                let total_chunks = pt.len().div_ceil(MEDIA_CHUNK_SIZE);
                for (i, chunk) in pt.chunks(MEDIA_CHUNK_SIZE).enumerate() {
                    let is_final = i + 1 == total_chunks;
                    let ct_chunk = encrypt_media_chunk(&enc.blob_key, &enc.salt, i as u64, is_final, chunk).unwrap();
                    streamed.extend_from_slice(&ct_chunk);
                }
            }
            assert_eq!(streamed, enc.ciphertext, "streaming parity failed for size {size}");
        }
    }

    #[test]
    fn empty_plaintext_encrypts_as_single_16_byte_final_chunk() {
        let key = [0x11u8; MEDIA_KEY_LEN];
        let salt = [0x22u8; MEDIA_SALT_LEN];
        let (ct, digest) = encrypt_media_blob_with_key(&key, &salt, &[], MEDIA_CHUNK_SIZE).unwrap();
        assert_eq!(ct.len(), MEDIA_TAG_LEN);
        assert_eq!(digest, sha256(&ct));
        assert_eq!(decrypt_media_chunk(&key, &salt, 0, true, &ct).unwrap(), Vec::<u8>::new());
        // Non-final flag must fail AAD check.
        assert_eq!(
            decrypt_media_chunk(&key, &salt, 0, false, &ct).unwrap_err(),
            MediaError::AuthenticationFailed
        );
    }

    #[test]
    fn tamper_resistance_rejects_flip_swap_truncation_wrong_key_salt_and_digest() {
        let key = [0x33u8; MEDIA_KEY_LEN];
        let salt = [0x44u8; MEDIA_SALT_LEN];
        let pt = pattern(150 * 1024); // 3 chunks
        let (ct, digest) = encrypt_media_blob_with_key(&key, &salt, &pt, MEDIA_CHUNK_SIZE).unwrap();
        let enc_chunk_len = MEDIA_CHUNK_SIZE + MEDIA_TAG_LEN;
        assert_eq!(ct.len(), pt.len() + 3 * MEDIA_TAG_LEN);

        // 1. Flipping a byte without updating digest -> DigestMismatch.
        let mut flipped = ct.clone();
        flipped[1234] ^= 0x01;
        assert_eq!(
            decrypt_media_blob(&flipped, &key, &salt, &digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::DigestMismatch
        );
        // Even with a recomputed digest, GCM tag check fails.
        let flipped_digest = sha256(&flipped);
        assert_eq!(
            decrypt_media_blob(&flipped, &key, &salt, &flipped_digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::AuthenticationFailed
        );

        // 2. Swapping chunk 0 and chunk 1 (even with recomputed digest) -> AuthenticationFailed.
        let mut swapped = ct.clone();
        let (first, rest) = swapped.split_at_mut(enc_chunk_len);
        first.swap_with_slice(&mut rest[..enc_chunk_len]);
        let swapped_digest = sha256(&swapped);
        assert_eq!(
            decrypt_media_blob(&swapped, &key, &salt, &swapped_digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::AuthenticationFailed
        );

        // 3. Truncating the final chunk completely (even with recomputed digest) -> is_final AAD mismatch.
        let truncated_full_chunk = &ct[..2 * enc_chunk_len];
        let trunc_digest = sha256(truncated_full_chunk);
        assert_eq!(
            decrypt_media_blob(truncated_full_chunk, &key, &salt, &trunc_digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::AuthenticationFailed
        );

        // 4. Truncating mid-chunk below tag len -> TruncatedCiphertext.
        let truncated_partial = &ct[..enc_chunk_len + 5];
        let partial_digest = sha256(truncated_partial);
        assert_eq!(
            decrypt_media_blob(truncated_partial, &key, &salt, &partial_digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::TruncatedCiphertext
        );

        // 5. Wrong key -> AuthenticationFailed.
        let mut wrong_key = key;
        wrong_key[0] ^= 0xff;
        assert_eq!(
            decrypt_media_blob(&ct, &wrong_key, &salt, &digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::AuthenticationFailed
        );

        // 6. Wrong salt -> AuthenticationFailed.
        let mut wrong_salt = salt;
        wrong_salt[0] ^= 0xff;
        assert_eq!(
            decrypt_media_blob(&ct, &key, &wrong_salt, &digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::AuthenticationFailed
        );

        // 7. Wrong expected sha256 -> DigestMismatch.
        let mut wrong_digest = digest;
        wrong_digest[0] ^= 0xff;
        assert_eq!(
            decrypt_media_blob(&ct, &key, &salt, &wrong_digest, MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::DigestMismatch
        );
    }

    #[test]
    fn rejects_invalid_parameters() {
        let key = [0x11u8; MEDIA_KEY_LEN];
        let salt = [0x22u8; MEDIA_SALT_LEN];
        let digest = [0u8; 32];
        assert_eq!(
            encrypt_media_chunk(&[0u8; 31], &salt, 0, true, b"hi").unwrap_err(),
            MediaError::InvalidKeyLength
        );
        assert_eq!(
            encrypt_media_chunk(&key, &[0u8; 15], 0, true, b"hi").unwrap_err(),
            MediaError::InvalidSaltLength
        );
        assert_eq!(
            encrypt_media_blob_with_key(&key, &salt, b"hi", 0).unwrap_err(),
            MediaError::InvalidChunkSize
        );
        assert_eq!(
            decrypt_media_blob(&[0u8; 16], &key, &salt, &[0u8; 31], MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::InvalidDigestLength
        );
        assert_eq!(
            decrypt_media_blob(&[], &key, &salt, &sha256(&[]), MEDIA_CHUNK_SIZE).unwrap_err(),
            MediaError::TruncatedCiphertext
        );
        assert_eq!(
            decrypt_media_blob(&[0u8; 16], &key, &salt, &digest, 0).unwrap_err(),
            MediaError::InvalidChunkSize
        );
    }
}

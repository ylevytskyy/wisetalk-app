//! uniffi wrapper around `wt-crypto-core` (M3 S8b). `uniffi-bindgen-react-native` turns this
//! surface into the TypeScript and C++ that `module/` ships; `src/crypto.native.ts` wraps the
//! TypeScript into the shared client-crypto API. Same functions as the WASM wrapper
//! (`core/wasm`): the web and native builds run the same Rust, so their output has one format.
//! Logs never contain key material; this crate does not log.

use wt_crypto_core as core;

uniffi::setup_scaffolding!();

/// The one error type that crosses the FFI boundary.
#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum CryptoError {
    #[error("invalid input: {msg}")]
    InvalidInput { msg: String },
    #[error("signature invalid")]
    BadSignature,
    #[error("unknown group")]
    UnknownGroup,
    #[error("mls: {msg}")]
    Mls { msg: String },
    #[error("media integrity: {msg}")]
    MediaIntegrity { msg: String },
}

impl From<core::CryptoError> for CryptoError {
    fn from(e: core::CryptoError) -> Self {
        match e {
            core::CryptoError::InvalidInput(msg) => CryptoError::InvalidInput { msg },
            core::CryptoError::BadSignature => CryptoError::BadSignature,
            core::CryptoError::UnknownGroup => CryptoError::UnknownGroup,
            core::CryptoError::Mls(msg) => CryptoError::Mls { msg },
        }
    }
}

impl From<core::MediaError> for CryptoError {
    fn from(e: core::MediaError) -> Self {
        CryptoError::MediaIntegrity { msg: e.to_string() }
    }
}

/// The Device's Ed25519 identity key: 32-byte public key, 32-byte secret seed.
#[derive(Clone, uniffi::Record)]
pub struct DeviceKeys {
    pub public_key: Vec<u8>,
    pub secret_key: Vec<u8>,
}

/// Result of creating a 1:1 MLS conversation with a peer's KeyPackage.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CreatedConversation {
    pub group_id: Vec<u8>,
    pub welcome: Vec<u8>,
    pub commit: Vec<u8>,
}

/// Result of joining an MLS conversation from a Welcome message.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct JoinedConversation {
    pub group_id: Vec<u8>,
    pub epoch: u64,
}

/// Result of encrypting an MLS application message.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct EncryptedMessage {
    pub ciphertext: Vec<u8>,
    pub epoch: u64,
}

/// Result of decrypting an MLS application message.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DecryptedMessage {
    pub plaintext: Vec<u8>,
    pub sender_leaf_index: u32,
    pub epoch: u64,
}

/// Result of blinding a batch of phone numbers with RFC 9497 OPRF.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct OprfBlindResult {
    pub blinded: Vec<Vec<u8>>,
    pub states: Vec<Vec<u8>>,
}

/// Per-blob symmetric key material: 32-byte master key and 16-byte HKDF salt.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct MediaKey {
    pub blob_key: Vec<u8>,
    pub salt: Vec<u8>,
}

/// Output of `encrypt_media_blob`: fresh key material, concatenated ciphertext chunks, and SHA-256 digest.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct EncryptedMediaBlob {
    pub blob_key: Vec<u8>,
    pub salt: Vec<u8>,
    pub ciphertext: Vec<u8>,
    pub ciphertext_sha256: Vec<u8>,
    pub chunk_size: u32,
}

/// LiveKit E2EE media key material derived from a Conversation's MLS epoch.
#[derive(Clone, PartialEq, Eq, uniffi::Record)]
pub struct CallKeyMaterial {
    pub epoch: u64,
    pub key_bytes: Vec<u8>,
    pub key_hex: String,
}

impl std::fmt::Debug for CallKeyMaterial {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CallKeyMaterial")
            .field("epoch", &self.epoch)
            .finish_non_exhaustive()
    }
}

/// Result of creating a multi-member MLS group (0 peers -> epoch 0; >=1 peers -> epoch 1).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CreatedGroup {
    pub group_id: Vec<u8>,
    pub epoch: u64,
    pub welcome: Option<Vec<u8>>,
    pub group_info: Vec<u8>,
}

/// Result of staging an Add-members Commit without merging it yet.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct StagedAddCommit {
    pub commit: Vec<u8>,
    pub welcome: Vec<u8>,
    pub group_info: Vec<u8>,
    pub new_epoch: u64,
}

/// Result of staging a Remove-members or Self-update Commit without merging it yet.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct StagedCommitOutput {
    pub commit: Vec<u8>,
    pub group_info: Vec<u8>,
    pub new_epoch: u64,
}

/// Result of merging a staged pending Commit.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct MergedCommit {
    pub epoch: u64,
    pub group_info: Vec<u8>,
}

/// Result of processing an incoming Commit (member or External Commit).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ProcessedCommit {
    pub epoch: u64,
    pub removed_self: bool,
    pub added_leaf_indices: Vec<u32>,
    pub removed_leaf_indices: Vec<u32>,
}

/// Result of joining an MLS group via an RFC 9420 §12.4.3 External Commit.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct JoinedExternalGroup {
    pub group_id: Vec<u8>,
    pub commit: Vec<u8>,
    pub epoch: u64,
    pub group_info: Vec<u8>,
}

/// One active member leaf in an MLS group.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GroupMember {
    pub leaf_index: u32,
    pub identity_public_key: Vec<u8>,
}

impl From<DeviceKeys> for core::DeviceKeys {
    fn from(k: DeviceKeys) -> Self {
        core::DeviceKeys { public_key: k.public_key, secret_key: k.secret_key }
    }
}

/// Generates a fresh identity key.
#[uniffi::export]
pub fn generate_device() -> Result<DeviceKeys, CryptoError> {
    let k = core::generate_device()?;
    Ok(DeviceKeys { public_key: k.public_key.clone(), secret_key: k.secret_key.clone() })
}

/// A Device that builds KeyPackages.
#[derive(uniffi::Object)]
pub struct Device {
    inner: core::Device,
}

#[uniffi::export]
impl Device {
    #[uniffi::constructor]
    pub fn from_keys(keys: DeviceKeys) -> Result<std::sync::Arc<Self>, CryptoError> {
        let inner = core::Device::from_keys(&keys.into())?;
        Ok(std::sync::Arc::new(Self { inner }))
    }

    #[uniffi::constructor]
    pub fn from_keys_and_state(keys: DeviceKeys, state: Vec<u8>) -> Result<std::sync::Arc<Self>, CryptoError> {
        let inner = core::Device::from_keys_and_state(&keys.into(), &state)?;
        Ok(std::sync::Arc::new(Self { inner }))
    }

    pub fn key_packages(&self, n: u32) -> Result<Vec<Vec<u8>>, CryptoError> {
        Ok(self.inner.key_packages(n as usize)?)
    }

    pub fn last_resort_key_package(&self) -> Result<Vec<u8>, CryptoError> {
        Ok(self.inner.last_resort_key_package()?)
    }

    pub fn export_state(&self) -> Result<Vec<u8>, CryptoError> {
        Ok(self.inner.export_state()?)
    }

    pub fn create_conversation(&self, peer_key_package: Vec<u8>) -> Result<CreatedConversation, CryptoError> {
        let c = self.inner.create_conversation(&peer_key_package)?;
        Ok(CreatedConversation { group_id: c.group_id, welcome: c.welcome, commit: c.commit })
    }

    pub fn join_from_welcome(&self, welcome: Vec<u8>) -> Result<JoinedConversation, CryptoError> {
        let j = self.inner.join_from_welcome(&welcome)?;
        Ok(JoinedConversation { group_id: j.group_id, epoch: j.epoch })
    }

    pub fn encrypt_message(&self, group_id: Vec<u8>, plaintext: Vec<u8>) -> Result<EncryptedMessage, CryptoError> {
        let e = self.inner.encrypt_message(&group_id, &plaintext)?;
        Ok(EncryptedMessage { ciphertext: e.ciphertext, epoch: e.epoch })
    }

    pub fn decrypt_message(&self, group_id: Vec<u8>, ciphertext: Vec<u8>) -> Result<DecryptedMessage, CryptoError> {
        let d = self.inner.decrypt_message(&group_id, &ciphertext)?;
        Ok(DecryptedMessage {
            plaintext: d.plaintext,
            sender_leaf_index: d.sender_leaf_index,
            epoch: d.epoch,
        })
    }

    pub fn export_call_key(&self, group_id: Vec<u8>) -> Result<CallKeyMaterial, CryptoError> {
        let mat = self.inner.export_call_key(&group_id)?;
        Ok(CallKeyMaterial {
            epoch: mat.epoch,
            key_bytes: mat.key_bytes.clone(),
            key_hex: mat.key_hex.clone(),
        })
    }

    pub fn create_group(&self, member_key_packages: Vec<Vec<u8>>) -> Result<CreatedGroup, CryptoError> {
        let g = self.inner.create_group(&member_key_packages)?;
        Ok(CreatedGroup {
            group_id: g.group_id,
            epoch: g.epoch,
            welcome: g.welcome,
            group_info: g.group_info,
        })
    }

    pub fn stage_add_members(
        &self,
        group_id: Vec<u8>,
        key_packages: Vec<Vec<u8>>,
    ) -> Result<StagedAddCommit, CryptoError> {
        let s = self.inner.stage_add_members(&group_id, &key_packages)?;
        Ok(StagedAddCommit {
            commit: s.commit,
            welcome: s.welcome,
            group_info: s.group_info,
            new_epoch: s.new_epoch,
        })
    }

    pub fn stage_remove_members(
        &self,
        group_id: Vec<u8>,
        leaf_indices: Vec<u32>,
    ) -> Result<StagedCommitOutput, CryptoError> {
        let s = self.inner.stage_remove_members(&group_id, &leaf_indices)?;
        Ok(StagedCommitOutput {
            commit: s.commit,
            group_info: s.group_info,
            new_epoch: s.new_epoch,
        })
    }

    pub fn stage_self_update(&self, group_id: Vec<u8>) -> Result<StagedCommitOutput, CryptoError> {
        let s = self.inner.stage_self_update(&group_id)?;
        Ok(StagedCommitOutput {
            commit: s.commit,
            group_info: s.group_info,
            new_epoch: s.new_epoch,
        })
    }

    pub fn merge_pending_commit(&self, group_id: Vec<u8>) -> Result<MergedCommit, CryptoError> {
        let m = self.inner.merge_pending_commit(&group_id)?;
        Ok(MergedCommit { epoch: m.epoch, group_info: m.group_info })
    }

    pub fn clear_pending_commit(&self, group_id: Vec<u8>) -> Result<(), CryptoError> {
        Ok(self.inner.clear_pending_commit(&group_id)?)
    }

    pub fn process_commit(&self, group_id: Vec<u8>, commit_bytes: Vec<u8>) -> Result<ProcessedCommit, CryptoError> {
        let p = self.inner.process_commit(&group_id, &commit_bytes)?;
        Ok(ProcessedCommit {
            epoch: p.epoch,
            removed_self: p.removed_self,
            added_leaf_indices: p.added_leaf_indices,
            removed_leaf_indices: p.removed_leaf_indices,
        })
    }

    pub fn export_group_info(&self, group_id: Vec<u8>) -> Result<Vec<u8>, CryptoError> {
        Ok(self.inner.export_group_info(&group_id)?)
    }

    pub fn join_group_by_external_commit(&self, group_info_bytes: Vec<u8>) -> Result<JoinedExternalGroup, CryptoError> {
        let j = self.inner.join_group_by_external_commit(&group_info_bytes)?;
        Ok(JoinedExternalGroup {
            group_id: j.group_id,
            commit: j.commit,
            epoch: j.epoch,
            group_info: j.group_info,
        })
    }

    pub fn list_group_members(&self, group_id: Vec<u8>) -> Result<Vec<GroupMember>, CryptoError> {
        Ok(self
            .inner
            .list_group_members(&group_id)?
            .into_iter()
            .map(|m| GroupMember { leaf_index: m.leaf_index, identity_public_key: m.identity_public_key })
            .collect())
    }

    pub fn group_epoch(&self, group_id: Vec<u8>) -> Result<u64, CryptoError> {
        Ok(self.inner.group_epoch(&group_id)?)
    }

    pub fn own_leaf_index(&self, group_id: Vec<u8>) -> Result<u32, CryptoError> {
        Ok(self.inner.own_leaf_index(&group_id)?)
    }
}

/// Returns the 64-byte signature of the publish envelope.
#[uniffi::export]
pub fn sign_publish(
    keys: DeviceKeys,
    device_id: String,
    packages: Vec<Vec<u8>>,
    last_resort: Vec<u8>,
) -> Result<Vec<u8>, CryptoError> {
    let e = core::sign_publish(&keys.into(), &device_id, &packages, &last_resort)?;
    Ok(e.signature)
}

/// Errors unless the signature is valid for the envelope under `public_key`.
#[uniffi::export]
pub fn verify_envelope(
    device_id: String,
    packages: Vec<Vec<u8>>,
    last_resort: Vec<u8>,
    signature: Vec<u8>,
    public_key: Vec<u8>,
) -> Result<(), CryptoError> {
    let e = core::Envelope { device_id, packages, last_resort, signature };
    Ok(core::verify_envelope(&e, &public_key)?)
}

/// Errors unless `bytes` is a valid ship-suite KeyPackage; returns whether it is a last-resort one.
#[uniffi::export]
pub fn validate_key_package(bytes: Vec<u8>) -> Result<bool, CryptoError> {
    Ok(core::validate_key_package(&bytes)?.last_resort)
}

/// Blinds a batch of input strings with RFC 9497 OPRF (`ristretto255-SHA512`).
#[uniffi::export]
pub fn oprf_blind(inputs: Vec<String>) -> Result<OprfBlindResult, CryptoError> {
    let res = core::oprf_blind(&inputs)?;
    Ok(OprfBlindResult { blinded: res.blinded, states: res.states })
}

/// Finalizes a batch of server-evaluated OPRF elements using matching client blind states.
#[uniffi::export]
pub fn oprf_finalize(states: Vec<Vec<u8>>, evaluated: Vec<Vec<u8>>) -> Result<Vec<Vec<u8>>, CryptoError> {
    Ok(core::oprf_finalize(&states, &evaluated)?)
}

/// Generates a fresh 32-byte `blob_key` and 16-byte `salt` for chunked media AEAD.
#[uniffi::export]
pub fn generate_media_key() -> MediaKey {
    let (blob_key, salt) = core::generate_media_key();
    MediaKey { blob_key, salt }
}

/// Encrypts a single media chunk with per-chunk HKDF-SHA256 derived key & nonce and AAD.
#[uniffi::export]
pub fn encrypt_media_chunk(
    blob_key: Vec<u8>,
    salt: Vec<u8>,
    chunk_index: u64,
    is_final: bool,
    plaintext: Vec<u8>,
) -> Result<Vec<u8>, CryptoError> {
    Ok(core::encrypt_media_chunk(&blob_key, &salt, chunk_index, is_final, &plaintext)?)
}

/// Decrypts a single media chunk and verifies its AES-256-GCM tag and AAD.
#[uniffi::export]
pub fn decrypt_media_chunk(
    blob_key: Vec<u8>,
    salt: Vec<u8>,
    chunk_index: u64,
    is_final: bool,
    ciphertext: Vec<u8>,
) -> Result<Vec<u8>, CryptoError> {
    Ok(core::decrypt_media_chunk(&blob_key, &salt, chunk_index, is_final, &ciphertext)?)
}

/// Encrypts a full media blob into chunked AEAD ciphertext with a fresh key and salt.
#[uniffi::export]
pub fn encrypt_media_blob(plaintext: Vec<u8>, chunk_size: u32) -> Result<EncryptedMediaBlob, CryptoError> {
    let enc = core::encrypt_media_blob(&plaintext, chunk_size as usize)?;
    Ok(EncryptedMediaBlob {
        blob_key: enc.blob_key,
        salt: enc.salt,
        ciphertext: enc.ciphertext,
        ciphertext_sha256: enc.ciphertext_sha256.to_vec(),
        chunk_size,
    })
}

/// Verifies `expected_sha256` against full `ciphertext` in constant time, then decrypts all chunks.
#[uniffi::export]
pub fn decrypt_media_blob(
    ciphertext: Vec<u8>,
    blob_key: Vec<u8>,
    salt: Vec<u8>,
    expected_sha256: Vec<u8>,
    chunk_size: u32,
) -> Result<Vec<u8>, CryptoError> {
    Ok(core::decrypt_media_blob(&ciphertext, &blob_key, &salt, &expected_sha256, chunk_size as usize)?)
}

/// Computes the 32-byte SHA-256 digest of `data`.
#[uniffi::export]
pub fn sha256(data: Vec<u8>) -> Vec<u8> {
    core::sha256(&data).to_vec()
}

/// Derives a 32-byte LiveKit E2EE call key and 64-char lowercase hex string from a 32-byte MLS exporter secret and epoch.
#[uniffi::export]
pub fn derive_call_key_from_secret(exporter_secret: Vec<u8>, epoch: u64) -> Result<CallKeyMaterial, CryptoError> {
    let mat = core::derive_call_key_from_secret(&exporter_secret, epoch)?;
    Ok(CallKeyMaterial {
        epoch: mat.epoch,
        key_bytes: mat.key_bytes.clone(),
        key_hex: mat.key_hex.clone(),
    })
}

/// Generates a fresh 32-byte random `groupMetaKey` for Group Metadata AEAD.
#[uniffi::export]
pub fn generate_group_meta_key() -> Vec<u8> {
    core::generate_group_meta_key()
}

/// Encrypts group metadata plaintext with AES-256-GCM (AAD: `wisetalk-group-meta-v1 || conversationId || metaVersion_u32_be`).
#[uniffi::export]
pub fn encrypt_group_metadata(
    key: Vec<u8>,
    conversation_id: String,
    meta_version: u32,
    plaintext: Vec<u8>,
) -> Result<Vec<u8>, CryptoError> {
    Ok(core::encrypt_group_metadata(&key, &conversation_id, meta_version, &plaintext)?)
}

/// Decrypts group metadata ciphertext (`nonce || ct || tag`) and verifies AAD + GCM tag.
#[uniffi::export]
pub fn decrypt_group_metadata(
    key: Vec<u8>,
    conversation_id: String,
    meta_version: u32,
    ciphertext: Vec<u8>,
) -> Result<Vec<u8>, CryptoError> {
    Ok(core::decrypt_group_metadata(&key, &conversation_id, meta_version, &ciphertext)?)
}

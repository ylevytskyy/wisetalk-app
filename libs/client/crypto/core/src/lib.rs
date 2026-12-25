//! WiseTalk client crypto core (M3 S8a).
//!
//! One Device = one Ed25519 identity key. Its KeyPackages are signed by that key
//! (the MLS credential's signature key is the identity key), and a publish is
//! wrapped in an [`Envelope`] signed by the same key so the server can verify
//! it without parsing MLS (spec: KeyPackages row).
//!
//! Ciphersuite `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`. Logs never
//! contain key material. Envelope format: `fixtures/README.md` in the parent
//! directory is the contract for the server-side verifier.

use std::collections::HashMap;

use openmls::prelude::{
    tls_codec::{Deserialize as _, Serialize as _},
    BasicCredential, Capabilities, Ciphersuite, CredentialWithKey, ExtensionType, KeyPackage, KeyPackageIn, OpenMlsProvider,
    ProtocolVersion, SignatureScheme,
};
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::{crypto::OpenMlsCrypto, signatures::Signer, types::HashType};
use zeroize::Zeroize;

pub mod call;
pub mod group_meta;
pub mod media;
pub mod mls_group;
pub mod oprf;

pub use call::{
    derive_call_key_from_secret, CallKeyMaterial, CALL_EXPORTER_LABEL, CALL_HKDF_INFO_PREFIX, CALL_KEY_LEN,
};
pub use group_meta::{
    decrypt_group_metadata, encrypt_group_metadata, encrypt_group_metadata_with_nonce, generate_group_meta_key,
    GROUP_META_AAD_PREFIX, GROUP_META_KEY_LEN, GROUP_META_NONCE_LEN, GROUP_META_TAG_LEN,
};

pub use media::{
    decrypt_media_blob, decrypt_media_chunk, encrypt_media_blob, encrypt_media_blob_with_key, encrypt_media_chunk,
    generate_media_key, sha256, EncryptedMediaBlob, MediaError, MEDIA_CHUNK_SIZE, MEDIA_KEY_LEN, MEDIA_SALT_LEN,
    MEDIA_TAG_LEN, MEDIA_VERSION,
};
pub use mls_group::{
    CreatedConversation, CreatedGroup, DecryptedMessage, EncryptedMessage, GroupMember, JoinedConversation,
    JoinedExternalGroup, MergedCommit, ProcessedCommit, StagedAddCommit, StagedCommitOutput,
};
pub use oprf::{oprf_blind, oprf_evaluate, oprf_finalize, oprf_hash_direct, OprfBlindResult};

/// The only ciphersuite the product uses.
pub const CIPHERSUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
const SIGNATURE_SCHEME: SignatureScheme = SignatureScheme::ED25519;
const ED25519_KEY_LEN: usize = 32;
const ED25519_SIGNATURE_LEN: usize = 64;
const STATE_MAGIC: &[u8; 4] = b"WTMS";
const STATE_VERSION: u8 = 1;

#[derive(Debug, thiserror::Error)]
pub enum CryptoError {
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("signature invalid")]
    BadSignature,
    #[error("unknown group")]
    UnknownGroup,
    #[error("mls: {0}")]
    Mls(String),
}

fn mls<E: std::fmt::Display>(e: E) -> CryptoError {
    CryptoError::Mls(e.to_string())
}
fn mls_dbg<E: std::fmt::Debug>(e: E) -> CryptoError {
    CryptoError::Mls(format!("{e:?}"))
}
fn invalid<E: std::fmt::Display>(e: E) -> CryptoError {
    CryptoError::InvalidInput(e.to_string())
}

/// The Device's Ed25519 identity key pair (RFC 8032): 32-byte public key and
/// 32-byte secret seed. The caller stores it (SecretStore, slice S9).
#[derive(Clone)]
pub struct DeviceKeys {
    pub public_key: Vec<u8>,
    pub secret_key: Vec<u8>,
}

impl Zeroize for DeviceKeys {
    fn zeroize(&mut self) {
        self.secret_key.zeroize();
    }
}

impl Drop for DeviceKeys {
    fn drop(&mut self) {
        self.zeroize();
    }
}

impl std::fmt::Debug for DeviceKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DeviceKeys").field("public_key", &self.public_key).finish_non_exhaustive()
    }
}

/// Generates a fresh identity key.
pub fn generate_device() -> Result<DeviceKeys, CryptoError> {
    // `SignatureKeyPair::private()` exists only under openmls's `test-utils`; the
    // provider's key generation returns the same Ed25519 pair in a ship build.
    let (secret_key, public_key) =
        OpenMlsRustCrypto::default().crypto().signature_key_gen(SIGNATURE_SCHEME).map_err(mls)?;
    Ok(DeviceKeys { public_key, secret_key })
}

/// A Device that can build KeyPackages and persist its MLS storage (including
/// KeyPackage private halves) across restarts via `export_state` / `from_keys_and_state`.
pub struct Device {
    provider: OpenMlsRustCrypto,
    signer: SignatureKeyPair,
    credential: CredentialWithKey,
}

impl Device {
    /// Restores a Device from its identity key with an empty MLS storage. The
    /// credential identity is the public key itself (the Device id is assigned
    /// by the server later).
    pub fn from_keys(keys: &DeviceKeys) -> Result<Self, CryptoError> {
        Self::init(keys, None)
    }

    /// Restores a Device from its identity key and a state blob previously
    /// returned by [`Device::export_state`].
    pub fn from_keys_and_state(keys: &DeviceKeys, state: &[u8]) -> Result<Self, CryptoError> {
        let entries = decode_state(state)?;
        Self::init(keys, Some(entries))
    }

    fn init(keys: &DeviceKeys, entries: Option<HashMap<Vec<u8>, Vec<u8>>>) -> Result<Self, CryptoError> {
        check_key_lengths(keys)?;
        let provider = OpenMlsRustCrypto::default();
        if let Some(map) = entries {
            let mut storage = provider
                .storage()
                .values
                .write()
                .map_err(|_| CryptoError::Mls("storage lock poisoned".into()))?;
            *storage = map;
        }
        let signer =
            SignatureKeyPair::from_raw(SIGNATURE_SCHEME, keys.secret_key.clone(), keys.public_key.clone());
        // Reject a secret that does not belong to the public key.
        let probe = b"wisetalk device key check";
        let sig = signer.sign(probe).map_err(mls_dbg)?;
        provider
            .crypto()
            .verify_signature(SIGNATURE_SCHEME, probe, &keys.public_key, sig.as_slice())
            .map_err(|_| CryptoError::InvalidInput("secret key does not match public key".into()))?;
        let credential = CredentialWithKey {
            credential: BasicCredential::new(keys.public_key.clone()).into(),
            signature_key: keys.public_key.clone().into(),
        };
        Ok(Self { provider, signer, credential })
    }

    /// Serializes this Device's MLS storage (including KeyPackage private halves)
    /// for persistence in `MlsStateStore`.
    pub fn export_state(&self) -> Result<Vec<u8>, CryptoError> {
        let storage = self
            .provider
            .storage()
            .values
            .read()
            .map_err(|_| CryptoError::Mls("storage lock poisoned".into()))?;
        encode_state(&storage)
    }

    fn build(&self, last_resort: bool) -> Result<Vec<u8>, CryptoError> {
        let mut builder = KeyPackage::builder();
        if last_resort {
            // The leaf must list the extension it carries, or validation rejects it.
            builder = builder
                .mark_as_last_resort()
                .leaf_node_capabilities(Capabilities::builder().extensions(vec![ExtensionType::LastResort]).build());
        }
        let bundle = builder
            .build(CIPHERSUITE, &self.provider, &self.signer, self.credential.clone())
            .map_err(mls)?;
        bundle.key_package().tls_serialize_detached().map_err(mls)
    }

    /// `n` fresh one-time KeyPackages (TLS-serialized).
    pub fn key_packages(&self, n: usize) -> Result<Vec<Vec<u8>>, CryptoError> {
        (0..n).map(|_| self.build(false)).collect()
    }

    /// One KeyPackage carrying the MLS last-resort extension.
    pub fn last_resort_key_package(&self) -> Result<Vec<u8>, CryptoError> {
        self.build(true)
    }
}

fn encode_state(values: &HashMap<Vec<u8>, Vec<u8>>) -> Result<Vec<u8>, CryptoError> {
    let mut entries: Vec<(&Vec<u8>, &Vec<u8>)> = values.iter().collect();
    entries.sort_by(|(a, _), (b, _)| a.cmp(b));
    let count = u32::try_from(entries.len()).map_err(mls)?;
    let mut out = Vec::new();
    out.extend_from_slice(STATE_MAGIC);
    out.push(STATE_VERSION);
    out.extend_from_slice(&count.to_be_bytes());
    for (k, v) in entries {
        let k_len = u32::try_from(k.len()).map_err(mls)?;
        let v_len = u32::try_from(v.len()).map_err(mls)?;
        out.extend_from_slice(&k_len.to_be_bytes());
        out.extend_from_slice(k);
        out.extend_from_slice(&v_len.to_be_bytes());
        out.extend_from_slice(v);
    }
    Ok(out)
}

fn decode_state(bytes: &[u8]) -> Result<HashMap<Vec<u8>, Vec<u8>>, CryptoError> {
    if bytes.len() < 9 {
        return Err(CryptoError::InvalidInput("mls state blob too short".into()));
    }
    if &bytes[..4] != STATE_MAGIC {
        return Err(CryptoError::InvalidInput("mls state magic mismatch".into()));
    }
    if bytes[4] != STATE_VERSION {
        return Err(CryptoError::InvalidInput("unsupported mls state version".into()));
    }
    let count = u32::from_be_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]) as usize;
    let mut pos = 9;
    let mut map = HashMap::new();
    for _ in 0..count {
        if bytes.len().saturating_sub(pos) < 4 {
            return Err(CryptoError::InvalidInput("truncated mls state key length".into()));
        }
        let k_len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        pos += 4;
        if bytes.len().saturating_sub(pos) < k_len {
            return Err(CryptoError::InvalidInput("truncated mls state key".into()));
        }
        let k = bytes[pos..pos + k_len].to_vec();
        pos += k_len;

        if bytes.len().saturating_sub(pos) < 4 {
            return Err(CryptoError::InvalidInput("truncated mls state value length".into()));
        }
        let v_len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        pos += 4;
        if bytes.len().saturating_sub(pos) < v_len {
            return Err(CryptoError::InvalidInput("truncated mls state value".into()));
        }
        let v = bytes[pos..pos + v_len].to_vec();
        pos += v_len;

        if map.insert(k, v).is_some() {
            return Err(CryptoError::InvalidInput("duplicate mls state key".into()));
        }
    }
    if pos != bytes.len() {
        return Err(CryptoError::InvalidInput("trailing bytes in mls state".into()));
    }
    Ok(map)
}

fn check_key_lengths(keys: &DeviceKeys) -> Result<(), CryptoError> {
    if keys.public_key.len() != ED25519_KEY_LEN || keys.secret_key.len() != ED25519_KEY_LEN {
        return Err(CryptoError::InvalidInput("identity key must be 32 + 32 bytes".into()));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyPackageInfo {
    pub last_resort: bool,
    /// The Ed25519 key that signed the package (the Device's identity key).
    pub signature_key: Vec<u8>,
}

/// Parses a serialized KeyPackage under the ship ciphersuite and verifies its
/// signature and structure.
pub fn validate_key_package(bytes: &[u8]) -> Result<KeyPackageInfo, CryptoError> {
    let provider = OpenMlsRustCrypto::default();
    let kp = KeyPackageIn::tls_deserialize_exact(bytes)
        .map_err(invalid)?
        .validate(provider.crypto(), ProtocolVersion::Mls10)
        .map_err(invalid)?;
    if kp.ciphersuite() != CIPHERSUITE {
        return Err(CryptoError::InvalidInput("not the ship ciphersuite".into()));
    }
    Ok(KeyPackageInfo {
        last_resort: kp.last_resort(),
        signature_key: kp.leaf_node().signature_key().as_slice().to_vec(),
    })
}

/// What a Device publishes: its one-time packages, its last-resort package and
/// an Ed25519 signature over `utf8(device_id) ‖ digest` where `digest` is
/// SHA-256 over every package (one-time packages in order, then the last-resort
/// one), each framed as a u32 big-endian length followed by its bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Envelope {
    pub device_id: String,
    pub packages: Vec<Vec<u8>>,
    pub last_resort: Vec<u8>,
    pub signature: Vec<u8>,
}

fn signed_message(
    crypto: &impl OpenMlsCrypto,
    device_id: &str,
    packages: &[Vec<u8>],
    last_resort: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    let mut framed = Vec::new();
    for p in packages.iter().map(Vec::as_slice).chain([last_resort]) {
        let len = u32::try_from(p.len()).map_err(invalid)?;
        framed.extend_from_slice(&len.to_be_bytes());
        framed.extend_from_slice(p);
    }
    let digest = crypto.hash(HashType::Sha2_256, &framed).map_err(mls)?;
    let mut message = device_id.as_bytes().to_vec();
    message.extend_from_slice(&digest);
    Ok(message)
}

/// Signs a publish. Every package must be a valid ship-suite KeyPackage signed
/// by `keys`; `last_resort` must carry the last-resort marker and the others
/// must not.
pub fn sign_publish(
    keys: &DeviceKeys,
    device_id: &str,
    packages: &[Vec<u8>],
    last_resort: &[u8],
) -> Result<Envelope, CryptoError> {
    check_key_lengths(keys)?;
    if device_id.is_empty() {
        return Err(CryptoError::InvalidInput("empty device id".into()));
    }
    for p in packages {
        let info = validate_key_package(p)?;
        if info.last_resort {
            return Err(CryptoError::InvalidInput("last-resort package among one-time packages".into()));
        }
        if info.signature_key != keys.public_key {
            return Err(CryptoError::InvalidInput("package not signed by this device".into()));
        }
    }
    let info = validate_key_package(last_resort)?;
    if !info.last_resort {
        return Err(CryptoError::InvalidInput("last-resort package lacks the marker".into()));
    }
    if info.signature_key != keys.public_key {
        return Err(CryptoError::InvalidInput("package not signed by this device".into()));
    }
    let signer =
        SignatureKeyPair::from_raw(SIGNATURE_SCHEME, keys.secret_key.clone(), keys.public_key.clone());
    let message = signed_message(OpenMlsRustCrypto::default().crypto(), device_id, packages, last_resort)?;
    let signature = signer.sign(&message).map_err(mls_dbg)?.as_slice().to_vec();
    Ok(Envelope {
        device_id: device_id.to_string(),
        packages: packages.to_vec(),
        last_resort: last_resort.to_vec(),
        signature,
    })
}

/// Verifies the envelope signature against a Device's registered identity key.
/// Does not parse MLS (that is the point of the envelope).
pub fn verify_envelope(envelope: &Envelope, public_key: &[u8]) -> Result<(), CryptoError> {
    if public_key.len() != ED25519_KEY_LEN || envelope.signature.len() != ED25519_SIGNATURE_LEN {
        return Err(CryptoError::BadSignature);
    }
    let provider = OpenMlsRustCrypto::default();
    let message = signed_message(
        provider.crypto(),
        &envelope.device_id,
        &envelope.packages,
        &envelope.last_resort,
    )?;
    provider
        .crypto()
        .verify_signature(SIGNATURE_SCHEME, &message, public_key, &envelope.signature)
        .map_err(|_| CryptoError::BadSignature)
}

#[cfg(test)]
mod tests {
    use super::*;
    use openmls::prelude::{
        MlsGroup, MlsGroupCreateConfig, MlsGroupJoinConfig, MlsMessageBodyIn, MlsMessageIn, ProcessedMessageContent,
        StagedWelcome,
    };

    #[test]
    fn restored_device_joins_group_using_pre_restart_key_package_and_fresh_device_cannot() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();

        // Bob creates a KeyPackage, exports his MLS state, and "restarts" (drops Device).
        let (bob_kp_bytes, bob_state) = {
            let bob = Device::from_keys(&bob_keys).unwrap();
            let kp = bob.key_packages(1).unwrap().remove(0);
            let state = bob.export_state().unwrap();
            (kp, state)
        };

        // Alice creates a group and adds Bob using the pre-restart KeyPackage.
        let alice = Device::from_keys(&alice_keys).unwrap();
        let create_cfg = MlsGroupCreateConfig::builder()
            .ciphersuite(CIPHERSUITE)
            .use_ratchet_tree_extension(true)
            .build();
        let mut alice_group =
            MlsGroup::new(&alice.provider, &alice.signer, &create_cfg, alice.credential.clone()).unwrap();
        let bob_kp = KeyPackageIn::tls_deserialize_exact(&bob_kp_bytes)
            .unwrap()
            .validate(alice.provider.crypto(), ProtocolVersion::Mls10)
            .unwrap();
        let (_commit, welcome_out, _group_info) =
            alice_group.add_members(&alice.provider, &alice.signer, &[bob_kp]).unwrap();
        alice_group.merge_pending_commit(&alice.provider).unwrap();
        let welcome_bytes = welcome_out.tls_serialize_detached().unwrap();

        let join_cfg = MlsGroupJoinConfig::default();

        // Perturbation / negative proof: a fresh Device without persisted state cannot join.
        let bob_no_state = Device::from_keys(&bob_keys).unwrap();
        let welcome_in = match MlsMessageIn::tls_deserialize_exact(&welcome_bytes).unwrap().extract() {
            MlsMessageBodyIn::Welcome(w) => w,
            _ => panic!("expected welcome"),
        };
        assert!(StagedWelcome::new_from_welcome(&bob_no_state.provider, &join_cfg, welcome_in, None).is_err());

        // Restored Bob (even after generating additional top-up packages) joins and decrypts Alice's message.
        let bob_restored = Device::from_keys_and_state(&bob_keys, &bob_state).unwrap();
        let _topup = bob_restored.key_packages(2).unwrap();
        let welcome_in = match MlsMessageIn::tls_deserialize_exact(&welcome_bytes).unwrap().extract() {
            MlsMessageBodyIn::Welcome(w) => w,
            _ => panic!("expected welcome"),
        };
        let mut bob_group = StagedWelcome::new_from_welcome(&bob_restored.provider, &join_cfg, welcome_in, None)
            .unwrap()
            .into_group(&bob_restored.provider)
            .unwrap();

        let ct = alice_group
            .create_message(&alice.provider, &alice.signer, b"hello after restart")
            .unwrap()
            .tls_serialize_detached()
            .unwrap();
        let msg_in = MlsMessageIn::tls_deserialize_exact(&ct).unwrap().try_into_protocol_message().unwrap();
        let processed = bob_group.process_message(&bob_restored.provider, msg_in).unwrap();
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(app) => {
                assert_eq!(app.into_bytes(), b"hello after restart");
            }
            other => panic!("expected application message, got {other:?}"),
        }
    }

    #[test]
    fn device_keys_zeroize_clears_secret_key_bytes() {
        use zeroize::Zeroize;
        let mut keys = generate_device().unwrap();
        assert!(keys.secret_key.iter().any(|&b| b != 0));
        keys.zeroize();
        assert!(keys.secret_key.iter().all(|&b| b == 0));
    }
}

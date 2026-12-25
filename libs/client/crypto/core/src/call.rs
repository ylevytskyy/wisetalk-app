//! MLS call-key exporter and HKDF-SHA256 derivation for LiveKit E2EE (ADR 0012, M6 S1).
//!
//! Exports a 32-byte secret from the Conversation's active MLS group via OpenMLS
//! `export_secret("wisetalk-call", &[], 32)`, then runs HKDF-SHA256 with info
//! `"wisetalk-call-v1" || epoch_u32_be` to derive the 32-byte LiveKit media key
//! and its 64-char lowercase hex encoding.

use hkdf::Hkdf;
use openmls::prelude::{GroupId, MlsGroup, OpenMlsProvider};
use sha2::Sha256;
use zeroize::{Zeroize, Zeroizing};

use crate::{mls, CryptoError, Device};

/// OpenMLS exporter label for WiseTalk 1:1 call media keys.
pub const CALL_EXPORTER_LABEL: &str = "wisetalk-call";
/// HKDF-SHA256 info prefix bound to the 4-byte big-endian MLS epoch.
pub const CALL_HKDF_INFO_PREFIX: &str = "wisetalk-call-v1";
/// Length of the exported MLS secret and derived LiveKit media key in bytes.
pub const CALL_KEY_LEN: usize = 32;

/// Derived LiveKit E2EE media key material for a specific MLS group epoch.
#[derive(Clone, PartialEq, Eq)]
pub struct CallKeyMaterial {
    pub epoch: u64,
    pub key_bytes: Vec<u8>,
    pub key_hex: String,
}

impl Zeroize for CallKeyMaterial {
    fn zeroize(&mut self) {
        self.key_bytes.zeroize();
        self.key_hex.zeroize();
    }
}

impl Drop for CallKeyMaterial {
    fn drop(&mut self) {
        self.zeroize();
    }
}

impl std::fmt::Debug for CallKeyMaterial {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CallKeyMaterial")
            .field("epoch", &self.epoch)
            .finish_non_exhaustive()
    }
}

fn encode_lower_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Deterministic HKDF-SHA256 call-key derivation from a 32-byte MLS exporter secret and epoch.
pub fn derive_call_key_from_secret(exporter_secret: &[u8], epoch: u64) -> Result<CallKeyMaterial, CryptoError> {
    if exporter_secret.len() != CALL_KEY_LEN {
        return Err(CryptoError::InvalidInput(format!(
            "call exporter secret must be {CALL_KEY_LEN} bytes"
        )));
    }
    let epoch_u32 = u32::try_from(epoch)
        .map_err(|_| CryptoError::InvalidInput("call key epoch exceeds u32::MAX".into()))?;

    let prefix = CALL_HKDF_INFO_PREFIX.as_bytes();
    let mut info = [0u8; 20]; // b"wisetalk-call-v1" (16) + epoch_u32_be (4)
    debug_assert_eq!(prefix.len() + 4, info.len());
    info[..prefix.len()].copy_from_slice(prefix);
    info[prefix.len()..].copy_from_slice(&epoch_u32.to_be_bytes());

    let hk = Hkdf::<Sha256>::new(None, exporter_secret);
    let mut okm = Zeroizing::new([0u8; CALL_KEY_LEN]);
    hk.expand(&info, okm.as_mut())
        .map_err(|_| CryptoError::Mls("hkdf expand failed".into()))?;

    let key_bytes = okm.to_vec();
    let key_hex = encode_lower_hex(okm.as_ref());
    Ok(CallKeyMaterial { epoch, key_bytes, key_hex })
}

impl Device {
    /// Exports the LiveKit E2EE media key for the current epoch of `group_id`.
    ///
    /// Returns [`CryptoError::UnknownGroup`] when `group_id` is not present in
    /// the Device's local MLS storage.
    pub fn export_call_key(&self, group_id: &[u8]) -> Result<CallKeyMaterial, CryptoError> {
        let gid = GroupId::from_slice(group_id);
        let group = MlsGroup::load(self.provider.storage(), &gid)
            .map_err(mls)?
            .ok_or(CryptoError::UnknownGroup)?;
        let epoch = group.epoch().as_u64();
        let exporter_secret = Zeroizing::new(
            group
                .export_secret(self.provider.crypto(), CALL_EXPORTER_LABEL, &[], CALL_KEY_LEN)
                .map_err(mls)?,
        );
        derive_call_key_from_secret(&exporter_secret, epoch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generate_device;
    use openmls::prelude::{GroupId, MlsGroup, OpenMlsProvider};
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct CallKeyVectors {
        format: String,
        exporter_label: String,
        hkdf_info_prefix: String,
        key_length_bytes: usize,
        vectors: Vec<CallKeyVector>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct CallKeyVector {
        name: String,
        exporter_secret_hex: String,
        epoch: u64,
        expected_key_hex: String,
    }

    fn decode_hex(s: &str) -> Vec<u8> {
        assert_eq!(s.len() % 2, 0);
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn derive_call_key_matches_shared_fixture_vectors() {
        let raw = include_str!("../../fixtures/call-key-vectors.json");
        let fixture: CallKeyVectors = serde_json::from_str(raw).unwrap();
        assert_eq!(fixture.format, "wisetalk.call-key/v1");
        assert_eq!(fixture.exporter_label, CALL_EXPORTER_LABEL);
        assert_eq!(fixture.hkdf_info_prefix, CALL_HKDF_INFO_PREFIX);
        assert_eq!(fixture.key_length_bytes, CALL_KEY_LEN);
        assert_eq!(fixture.vectors.len(), 5);

        for v in &fixture.vectors {
            let secret = decode_hex(&v.exporter_secret_hex);
            let mat = derive_call_key_from_secret(&secret, v.epoch).unwrap();
            assert_eq!(mat.epoch, v.epoch, "vector {} epoch", v.name);
            assert_eq!(mat.key_bytes.len(), CALL_KEY_LEN, "vector {} key_bytes len", v.name);
            assert_eq!(mat.key_hex.len(), 64, "vector {} key_hex len", v.name);
            assert_eq!(mat.key_hex, v.expected_key_hex, "vector {} key_hex", v.name);
            assert_eq!(mat.key_bytes, decode_hex(&v.expected_key_hex), "vector {} key_bytes", v.name);
        }
    }

    #[test]
    fn derive_call_key_rejects_invalid_secret_length_and_epoch_overflow() {
        let err_short = derive_call_key_from_secret(&[0u8; 31], 1).unwrap_err();
        assert!(matches!(err_short, CryptoError::InvalidInput(_)), "got {err_short:?}");

        let err_long = derive_call_key_from_secret(&[0u8; 33], 1).unwrap_err();
        assert!(matches!(err_long, CryptoError::InvalidInput(_)), "got {err_long:?}");

        let err_epoch = derive_call_key_from_secret(&[0x11u8; 32], u64::from(u32::MAX) + 1).unwrap_err();
        assert!(matches!(err_epoch, CryptoError::InvalidInput(_)), "got {err_epoch:?}");
    }

    #[test]
    fn alice_and_bob_derive_identical_call_keys_in_same_group_and_epoch() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();

        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let created = alice.create_conversation(&bob_kp).unwrap();
        let joined = bob.join_from_welcome(&created.welcome).unwrap();
        assert_eq!(joined.group_id, created.group_id);

        let alice_key = alice.export_call_key(&created.group_id).unwrap();
        let bob_key = bob.export_call_key(&joined.group_id).unwrap();

        assert_eq!(alice_key.epoch, 1);
        assert_eq!(bob_key.epoch, 1);
        assert_eq!(alice_key.key_bytes.len(), CALL_KEY_LEN);
        assert_eq!(alice_key.key_hex.len(), 64);
        assert!(alice_key.key_hex.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));
        assert_eq!(alice_key, bob_key);
    }

    #[test]
    fn different_group_or_next_epoch_derives_different_call_key() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();

        let mut bob_kps = bob.key_packages(2).unwrap();
        let group1 = alice.create_conversation(&bob_kps.remove(0)).unwrap();
        let group2 = alice.create_conversation(&bob_kps.remove(0)).unwrap();

        let k_g1_e1 = alice.export_call_key(&group1.group_id).unwrap();
        let k_g2_e1 = alice.export_call_key(&group2.group_id).unwrap();
        assert_eq!(k_g1_e1.epoch, 1);
        assert_eq!(k_g2_e1.epoch, 1);
        assert_ne!(k_g1_e1.key_bytes, k_g2_e1.key_bytes);
        assert_ne!(k_g1_e1.key_hex, k_g2_e1.key_hex);

        // Advance group1 epoch from 1 -> 2 via a self-update commit.
        let gid = GroupId::from_slice(&group1.group_id);
        let mut group = MlsGroup::load(alice.provider.storage(), &gid).unwrap().unwrap();
        let _commit = group.self_update(&alice.provider, &alice.signer, Default::default()).unwrap();
        group.merge_pending_commit(&alice.provider).unwrap();

        let k_g1_e2 = alice.export_call_key(&group1.group_id).unwrap();
        assert_eq!(k_g1_e2.epoch, 2);
        assert_ne!(k_g1_e2.key_bytes, k_g1_e1.key_bytes);
        assert_ne!(k_g1_e2.key_hex, k_g1_e1.key_hex);
    }

    #[test]
    fn unknown_group_returns_unknown_group_error() {
        let keys = generate_device().unwrap();
        let device = Device::from_keys(&keys).unwrap();
        let err = device.export_call_key(b"nonexistent-group-id").unwrap_err();
        assert!(matches!(err, CryptoError::UnknownGroup), "expected UnknownGroup, got {err:?}");
    }

    #[test]
    fn call_key_material_zeroize_clears_key_and_debug_redacts() {
        let mut mat = derive_call_key_from_secret(&[0x11u8; 32], 1).unwrap();
        let dbg = format!("{mat:?}");
        assert!(!dbg.contains(&mat.key_hex), "Debug output must not leak key_hex: {dbg}");
        assert!(mat.key_bytes.iter().any(|&b| b != 0));
        mat.zeroize();
        assert!(mat.key_bytes.iter().all(|&b| b == 0));
        assert!(mat.key_hex.is_empty());
    }
}

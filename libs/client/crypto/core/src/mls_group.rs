//! MLS 1:1 group lifecycle and message encryption/decryption (M4 S1).
//!
//! All active MLS group state lives inside the `Device`'s `OpenMlsRustCrypto`
//! storage provider, so [`Device::export_state`] and [`Device::from_keys_and_state`]
//! persist and restore active groups automatically alongside KeyPackage private halves.
//! Groups are created with the ratchet-tree extension enabled so a single Welcome
//! suffices for the peer to join.

use std::collections::HashMap;

use openmls::prelude::{
    group_info::GroupInfo,
    tls_codec::{Deserialize as _, Serialize as _},
    GroupId, KeyPackage, KeyPackageIn, LeafNodeIndex, MlsGroup, MlsGroupCreateConfig, MlsGroupJoinConfig,
    MlsMessageBodyIn, MlsMessageIn, MlsMessageOut, OpenMlsProvider, ProcessedMessageContent, ProtocolVersion, Sender,
    StagedWelcome,
};

use crate::{invalid, mls, CryptoError, Device, CIPHERSUITE};

/// Result of creating a 1:1 MLS conversation with a peer's KeyPackage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedConversation {
    pub group_id: Vec<u8>,
    pub welcome: Vec<u8>,
    pub commit: Vec<u8>,
}

/// Result of joining an MLS conversation from a Welcome message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JoinedConversation {
    pub group_id: Vec<u8>,
    pub epoch: u64,
}

/// Result of encrypting an application message for an MLS group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptedMessage {
    pub ciphertext: Vec<u8>,
    pub epoch: u64,
}

/// Result of decrypting an application message from an MLS group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecryptedMessage {
    pub plaintext: Vec<u8>,
    pub sender_leaf_index: u32,
    pub epoch: u64,
}

/// Result of creating a multi-member MLS group (0 initial peers -> epoch 0; >=1 peers -> epoch 1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedGroup {
    pub group_id: Vec<u8>,
    pub epoch: u64,
    pub welcome: Option<Vec<u8>>,
    pub group_info: Vec<u8>,
}

/// Result of staging an Add-members Commit without merging it yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StagedAddCommit {
    pub commit: Vec<u8>,
    pub welcome: Vec<u8>,
    pub group_info: Vec<u8>,
    pub new_epoch: u64,
}

/// Result of staging a Remove-members or Self-update Commit without merging it yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StagedCommitOutput {
    pub commit: Vec<u8>,
    pub group_info: Vec<u8>,
    pub new_epoch: u64,
}

/// Result of merging a previously staged Commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergedCommit {
    pub epoch: u64,
    pub group_info: Vec<u8>,
}

/// Result of processing an incoming Commit message from another member or External Commit joiner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessedCommit {
    pub epoch: u64,
    pub removed_self: bool,
    pub added_leaf_indices: Vec<u32>,
    pub removed_leaf_indices: Vec<u32>,
}

/// Result of joining a group via an RFC 9420 §12.4.3 External Commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JoinedExternalGroup {
    pub group_id: Vec<u8>,
    pub commit: Vec<u8>,
    pub epoch: u64,
    pub group_info: Vec<u8>,
}

/// One active member leaf in an MLS group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupMember {
    pub leaf_index: u32,
    pub identity_public_key: Vec<u8>,
}

impl Device {
    /// Creates a new 1:1 MLS group with the ratchet-tree extension enabled and
    /// immediately adds the peer using `peer_key_package`.
    pub fn create_conversation(&self, peer_key_package: &[u8]) -> Result<CreatedConversation, CryptoError> {
        let peer_kp = KeyPackageIn::tls_deserialize_exact(peer_key_package)
            .map_err(invalid)?
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(invalid)?;
        if peer_kp.ciphersuite() != CIPHERSUITE {
            return Err(CryptoError::InvalidInput("peer key package is not the ship ciphersuite".into()));
        }

        let create_cfg = MlsGroupCreateConfig::builder()
            .ciphersuite(CIPHERSUITE)
            .use_ratchet_tree_extension(true)
            .build();
        let mut group =
            MlsGroup::new(&self.provider, &self.signer, &create_cfg, self.credential.clone()).map_err(mls)?;

        let (commit_out, welcome_out, _group_info) =
            group.add_members(&self.provider, &self.signer, &[peer_kp]).map_err(mls)?;
        group.merge_pending_commit(&self.provider).map_err(mls)?;

        let group_id = group.group_id().as_slice().to_vec();
        let welcome = welcome_out.tls_serialize_detached().map_err(mls)?;
        let commit = commit_out.tls_serialize_detached().map_err(mls)?;
        Ok(CreatedConversation { group_id, welcome, commit })
    }

    /// Joins an MLS group from a TLS-serialized Welcome message (with embedded ratchet tree).
    pub fn join_from_welcome(&self, welcome: &[u8]) -> Result<JoinedConversation, CryptoError> {
        let msg_in = MlsMessageIn::tls_deserialize_exact(welcome).map_err(invalid)?;
        let welcome_in = match msg_in.extract() {
            MlsMessageBodyIn::Welcome(w) => w,
            _ => return Err(CryptoError::InvalidInput("expected MLS Welcome message".into())),
        };
        let join_cfg = MlsGroupJoinConfig::builder().use_ratchet_tree_extension(true).build();
        let group = StagedWelcome::new_from_welcome(&self.provider, &join_cfg, welcome_in, None)
            .map_err(mls)?
            .into_group(&self.provider)
            .map_err(mls)?;

        Ok(JoinedConversation {
            group_id: group.group_id().as_slice().to_vec(),
            epoch: group.epoch().as_u64(),
        })
    }

    /// Encrypts an application message for an existing MLS group.
    pub fn encrypt_message(&self, group_id: &[u8], plaintext: &[u8]) -> Result<EncryptedMessage, CryptoError> {
        let gid = GroupId::from_slice(group_id);
        let mut group = MlsGroup::load(self.provider.storage(), &gid)
            .map_err(mls)?
            .ok_or(CryptoError::UnknownGroup)?;
        let epoch = group.epoch().as_u64();
        let msg = group.create_message(&self.provider, &self.signer, plaintext).map_err(mls)?;
        let ciphertext = msg.tls_serialize_detached().map_err(mls)?;
        Ok(EncryptedMessage { ciphertext, epoch })
    }

    /// Decrypts an incoming application message for an existing MLS group.
    ///
    /// Returns [`CryptoError::UnknownGroup`] without mutating storage when the
    /// Welcome for `group_id` has not been processed yet.
    pub fn decrypt_message(&self, group_id: &[u8], ciphertext: &[u8]) -> Result<DecryptedMessage, CryptoError> {
        let gid = GroupId::from_slice(group_id);
        let mut group = MlsGroup::load(self.provider.storage(), &gid)
            .map_err(mls)?
            .ok_or(CryptoError::UnknownGroup)?;

        let msg_in = MlsMessageIn::tls_deserialize_exact(ciphertext)
            .map_err(invalid)?
            .try_into_protocol_message()
            .map_err(invalid)?;
        let processed = group.process_message(&self.provider, msg_in).map_err(mls)?;
        let epoch = processed.epoch().as_u64();
        let sender_leaf_index = match processed.sender() {
            Sender::Member(idx) => idx.u32(),
            _ => return Err(CryptoError::InvalidInput("unexpected non-member sender".into())),
        };
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(app) => {
                Ok(DecryptedMessage { plaintext: app.into_bytes(), sender_leaf_index, epoch })
            }
            _ => Err(CryptoError::InvalidInput("expected MLS application message".into())),
        }
    }

    fn load_group(&self, group_id: &[u8]) -> Result<MlsGroup, CryptoError> {
        let gid = GroupId::from_slice(group_id);
        MlsGroup::load(self.provider.storage(), &gid)
            .map_err(mls)?
            .ok_or(CryptoError::UnknownGroup)
    }

    fn parse_key_package(&self, bytes: &[u8]) -> Result<KeyPackage, CryptoError> {
        let kp = KeyPackageIn::tls_deserialize_exact(bytes)
            .map_err(invalid)?
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(invalid)?;
        if kp.ciphersuite() != CIPHERSUITE {
            return Err(CryptoError::InvalidInput("key package is not the ship ciphersuite".into()));
        }
        Ok(kp)
    }

    fn serialize_group_info(group_info: Option<GroupInfo>) -> Result<Vec<u8>, CryptoError> {
        let gi = group_info.ok_or_else(|| CryptoError::Mls("missing group info".into()))?;
        MlsMessageOut::from(gi).tls_serialize_detached().map_err(mls)
    }

    /// Creates a new multi-member MLS group with `member_key_packages`.
    /// 0 initial peers -> epoch 0 (`welcome: None`); >=1 peers -> epoch 1 (`welcome: Some(_)`).
    pub fn create_group(&self, member_key_packages: &[Vec<u8>]) -> Result<CreatedGroup, CryptoError> {
        let kps: Vec<KeyPackage> =
            member_key_packages.iter().map(|raw| self.parse_key_package(raw)).collect::<Result<_, _>>()?;

        let create_cfg = MlsGroupCreateConfig::builder()
            .ciphersuite(CIPHERSUITE)
            .use_ratchet_tree_extension(true)
            .build();
        let mut group =
            MlsGroup::new(&self.provider, &self.signer, &create_cfg, self.credential.clone()).map_err(mls)?;

        let welcome = if kps.is_empty() {
            None
        } else {
            let (_commit_out, welcome_out, _group_info) =
                group.add_members(&self.provider, &self.signer, &kps).map_err(mls)?;
            group.merge_pending_commit(&self.provider).map_err(mls)?;
            Some(welcome_out.tls_serialize_detached().map_err(mls)?)
        };

        let group_info = group
            .export_group_info(self.provider.crypto(), &self.signer, true)
            .map_err(mls)?
            .tls_serialize_detached()
            .map_err(mls)?;

        Ok(CreatedGroup {
            group_id: group.group_id().as_slice().to_vec(),
            epoch: group.epoch().as_u64(),
            welcome,
            group_info,
        })
    }

    /// Stages an Add-members Commit without merging it locally.
    pub fn stage_add_members(
        &self,
        group_id: &[u8],
        key_packages: &[Vec<u8>],
    ) -> Result<StagedAddCommit, CryptoError> {
        if key_packages.is_empty() {
            return Err(CryptoError::InvalidInput("key_packages must not be empty".into()));
        }
        let kps: Vec<KeyPackage> =
            key_packages.iter().map(|raw| self.parse_key_package(raw)).collect::<Result<_, _>>()?;

        let mut group = self.load_group(group_id)?;
        let new_epoch =
            group.epoch().as_u64().checked_add(1).ok_or_else(|| CryptoError::Mls("epoch overflow".into()))?;
        let (commit_out, welcome_out, group_info_opt) =
            group.add_members(&self.provider, &self.signer, &kps).map_err(mls)?;
        let commit = commit_out.tls_serialize_detached().map_err(mls)?;
        let welcome = welcome_out.tls_serialize_detached().map_err(mls)?;
        let group_info = Self::serialize_group_info(group_info_opt)?;
        Ok(StagedAddCommit { commit, welcome, group_info, new_epoch })
    }

    /// Stages a Remove-members Commit without merging it locally.
    pub fn stage_remove_members(
        &self,
        group_id: &[u8],
        leaf_indices: &[u32],
    ) -> Result<StagedCommitOutput, CryptoError> {
        if leaf_indices.is_empty() {
            return Err(CryptoError::InvalidInput("leaf_indices must not be empty".into()));
        }
        let mut group = self.load_group(group_id)?;
        let new_epoch =
            group.epoch().as_u64().checked_add(1).ok_or_else(|| CryptoError::Mls("epoch overflow".into()))?;
        let indices: Vec<LeafNodeIndex> = leaf_indices.iter().copied().map(LeafNodeIndex::new).collect();
        let (commit_out, _welcome_opt, group_info_opt) =
            group.remove_members(&self.provider, &self.signer, &indices).map_err(mls)?;
        let commit = commit_out.tls_serialize_detached().map_err(mls)?;
        let group_info = Self::serialize_group_info(group_info_opt)?;
        Ok(StagedCommitOutput { commit, group_info, new_epoch })
    }

    /// Stages a Self-update Commit without merging it locally.
    pub fn stage_self_update(&self, group_id: &[u8]) -> Result<StagedCommitOutput, CryptoError> {
        let mut group = self.load_group(group_id)?;
        let new_epoch =
            group.epoch().as_u64().checked_add(1).ok_or_else(|| CryptoError::Mls("epoch overflow".into()))?;
        let bundle = group.self_update(&self.provider, &self.signer, Default::default()).map_err(mls)?;
        let (commit_out, _welcome_opt, group_info_opt) = bundle.into_contents();
        let commit = commit_out.tls_serialize_detached().map_err(mls)?;
        let group_info = Self::serialize_group_info(group_info_opt)?;
        Ok(StagedCommitOutput { commit, group_info, new_epoch })
    }

    /// Merges the pending staged Commit and exports updated `GroupInfo` (with ratchet tree).
    pub fn merge_pending_commit(&self, group_id: &[u8]) -> Result<MergedCommit, CryptoError> {
        let mut group = self.load_group(group_id)?;
        group.merge_pending_commit(&self.provider).map_err(mls)?;
        let group_info = group
            .export_group_info(self.provider.crypto(), &self.signer, true)
            .map_err(mls)?
            .tls_serialize_detached()
            .map_err(mls)?;
        Ok(MergedCommit { epoch: group.epoch().as_u64(), group_info })
    }

    /// Clears a staged pending Commit (e.g. after `409 EPOCH_CONFLICT`).
    pub fn clear_pending_commit(&self, group_id: &[u8]) -> Result<(), CryptoError> {
        let mut group = self.load_group(group_id)?;
        group.clear_pending_commit(self.provider.storage()).map_err(mls)?;
        Ok(())
    }

    /// Processes an incoming Commit (member or External Commit) and merges it.
    pub fn process_commit(&self, group_id: &[u8], commit_bytes: &[u8]) -> Result<ProcessedCommit, CryptoError> {
        let mut group = self.load_group(group_id)?;
        let members_before: HashMap<u32, Vec<u8>> =
            group.members().map(|m| (m.index.u32(), m.signature_key)).collect();

        let msg_in = MlsMessageIn::tls_deserialize_exact(commit_bytes)
            .map_err(invalid)?
            .try_into_protocol_message()
            .map_err(invalid)?;
        let processed = group.process_message(&self.provider, msg_in).map_err(mls)?;
        match processed.into_content() {
            ProcessedMessageContent::StagedCommitMessage(staged) => {
                let removed_self = staged.self_removed();
                let mut removed_leaf_indices: Vec<u32> =
                    staged.remove_proposals().map(|p| p.remove_proposal().removed().u32()).collect();
                removed_leaf_indices.sort_unstable();
                removed_leaf_indices.dedup();

                group.merge_staged_commit(&self.provider, *staged).map_err(mls)?;
                let epoch = group.epoch().as_u64();

                let mut added_leaf_indices = Vec::new();
                if !removed_self {
                    for m in group.members() {
                        let idx = m.index.u32();
                        if members_before.get(&idx) != Some(&m.signature_key) {
                            added_leaf_indices.push(idx);
                        }
                    }
                    added_leaf_indices.sort_unstable();
                }

                Ok(ProcessedCommit { epoch, removed_self, added_leaf_indices, removed_leaf_indices })
            }
            _ => Err(CryptoError::InvalidInput("expected MLS commit message".into())),
        }
    }

    /// Exports a signed `GroupInfo` (with embedded ratchet tree) for the current epoch.
    pub fn export_group_info(&self, group_id: &[u8]) -> Result<Vec<u8>, CryptoError> {
        let group = self.load_group(group_id)?;
        group
            .export_group_info(self.provider.crypto(), &self.signer, true)
            .map_err(mls)?
            .tls_serialize_detached()
            .map_err(mls)
    }

    /// Joins an existing group via RFC 9420 §12.4.3 External Commit from a `GroupInfo`.
    pub fn join_group_by_external_commit(&self, group_info_bytes: &[u8]) -> Result<JoinedExternalGroup, CryptoError> {
        let msg_in = MlsMessageIn::tls_deserialize_exact(group_info_bytes).map_err(invalid)?;
        let verifiable_group_info = match msg_in.extract() {
            MlsMessageBodyIn::GroupInfo(gi) => gi,
            _ => return Err(CryptoError::InvalidInput("expected MLS GroupInfo message".into())),
        };
        if verifiable_group_info.ciphersuite() != CIPHERSUITE {
            return Err(CryptoError::InvalidInput("group info is not the ship ciphersuite".into()));
        }

        let join_cfg = MlsGroupJoinConfig::builder().use_ratchet_tree_extension(true).build();
        let (group, bundle) = MlsGroup::external_commit_builder()
            .with_config(join_cfg)
            .build_group(&self.provider, verifiable_group_info, self.credential.clone())
            .map_err(mls)?
            .load_psks(self.provider.storage())
            .map_err(mls)?
            .build(self.provider.rand(), self.provider.crypto(), &self.signer, |_| true)
            .map_err(mls)?
            .finalize(&self.provider)
            .map_err(mls)?;

        let (commit_out, _welcome_opt, _group_info_opt) = bundle.into_contents();
        let commit = commit_out.tls_serialize_detached().map_err(mls)?;
        let group_info = group
            .export_group_info(self.provider.crypto(), &self.signer, true)
            .map_err(mls)?
            .tls_serialize_detached()
            .map_err(mls)?;

        Ok(JoinedExternalGroup {
            group_id: group.group_id().as_slice().to_vec(),
            commit,
            epoch: group.epoch().as_u64(),
            group_info,
        })
    }

    /// Lists active MLS group members `(leaf_index, identity_public_key)`.
    pub fn list_group_members(&self, group_id: &[u8]) -> Result<Vec<GroupMember>, CryptoError> {
        let group = self.load_group(group_id)?;
        let mut members: Vec<GroupMember> = group
            .members()
            .map(|m| GroupMember { leaf_index: m.index.u32(), identity_public_key: m.signature_key })
            .collect();
        members.sort_by_key(|m| m.leaf_index);
        Ok(members)
    }

    /// Returns the current MLS epoch of `group_id`.
    pub fn group_epoch(&self, group_id: &[u8]) -> Result<u64, CryptoError> {
        let group = self.load_group(group_id)?;
        Ok(group.epoch().as_u64())
    }

    /// Returns this Device's own leaf index in `group_id`.
    pub fn own_leaf_index(&self, group_id: &[u8]) -> Result<u32, CryptoError> {
        let group = self.load_group(group_id)?;
        Ok(group.own_leaf_index().u32())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generate_device;

    #[test]
    fn alice_and_bob_exchange_messages_and_survive_state_export_restore() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();

        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();

        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let created = alice.create_conversation(&bob_kp).unwrap();
        assert!(!created.group_id.is_empty());
        assert!(!created.welcome.is_empty());
        assert!(!created.commit.is_empty());

        let joined = bob.join_from_welcome(&created.welcome).unwrap();
        assert_eq!(joined.group_id, created.group_id);
        assert_eq!(joined.epoch, 1);

        // Bidirectional exchange before restart
        let m1 = alice.encrypt_message(&created.group_id, b"hi bob").unwrap();
        assert_eq!(m1.epoch, 1);
        let d1 = bob.decrypt_message(&joined.group_id, &m1.ciphertext).unwrap();
        assert_eq!(d1.plaintext, b"hi bob");
        assert_eq!(d1.epoch, 1);

        let m2 = bob.encrypt_message(&joined.group_id, b"hi alice").unwrap();
        let d2 = alice.decrypt_message(&created.group_id, &m2.ciphertext).unwrap();
        assert_eq!(d2.plaintext, b"hi alice");
        assert_ne!(d1.sender_leaf_index, d2.sender_leaf_index);

        // Export and restore both devices (simulate process restart)
        let alice_state = alice.export_state().unwrap();
        let bob_state = bob.export_state().unwrap();
        drop(alice);
        drop(bob);

        let alice_restored = Device::from_keys_and_state(&alice_keys, &alice_state).unwrap();
        let bob_restored = Device::from_keys_and_state(&bob_keys, &bob_state).unwrap();

        let m3 = alice_restored.encrypt_message(&created.group_id, b"after restart a->b").unwrap();
        let d3 = bob_restored.decrypt_message(&joined.group_id, &m3.ciphertext).unwrap();
        assert_eq!(d3.plaintext, b"after restart a->b");

        let m4 = bob_restored.encrypt_message(&joined.group_id, b"after restart b->a").unwrap();
        let d4 = alice_restored.decrypt_message(&created.group_id, &m4.ciphertext).unwrap();
        assert_eq!(d4.plaintext, b"after restart b->a");
    }

    #[test]
    fn ciphertext_before_welcome_returns_unknown_group_and_succeeds_after_join() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();

        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();

        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let created = alice.create_conversation(&bob_kp).unwrap();
        let early_msg = alice.encrypt_message(&created.group_id, b"early bird").unwrap();

        // Bob tries to decrypt before receiving Welcome.
        let state_before = bob.export_state().unwrap();
        let err = bob.decrypt_message(&created.group_id, &early_msg.ciphertext).unwrap_err();
        assert!(matches!(err, CryptoError::UnknownGroup), "expected UnknownGroup, got {err:?}");
        // State must not be corrupted by the failed lookup.
        assert_eq!(bob.export_state().unwrap(), state_before);

        // Once Welcome arrives, decrypting the buffered ciphertext succeeds.
        let joined = bob.join_from_welcome(&created.welcome).unwrap();
        assert_eq!(joined.group_id, created.group_id);
        let dec = bob.decrypt_message(&created.group_id, &early_msg.ciphertext).unwrap();
        assert_eq!(dec.plaintext, b"early bird");
        assert_eq!(dec.epoch, 1);
    }

    #[test]
    fn replay_and_tampered_ciphertext_are_rejected() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();

        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let created = alice.create_conversation(&bob_kp).unwrap();
        bob.join_from_welcome(&created.welcome).unwrap();

        let enc = alice.encrypt_message(&created.group_id, b"once only").unwrap();
        let mut tampered = enc.ciphertext.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xff;
        assert!(bob.decrypt_message(&created.group_id, &tampered).is_err());

        // Legitimate first decrypt succeeds; replaying the exact same ciphertext fails.
        let dec = bob.decrypt_message(&created.group_id, &enc.ciphertext).unwrap();
        assert_eq!(dec.plaintext, b"once only");
        assert!(bob.decrypt_message(&created.group_id, &enc.ciphertext).is_err());
    }

    #[test]
    fn create_group_with_zero_peers_starts_at_epoch_0_and_exports_group_info() {
        let alice_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();

        let created = alice.create_group(&[]).unwrap();
        assert!(!created.group_id.is_empty());
        assert_eq!(created.epoch, 0);
        assert!(created.welcome.is_none());
        assert!(!created.group_info.is_empty());
        assert_eq!(alice.group_epoch(&created.group_id).unwrap(), 0);
        assert_eq!(alice.own_leaf_index(&created.group_id).unwrap(), 0);
        let members = alice.list_group_members(&created.group_id).unwrap();
        assert_eq!(members.len(), 1);
        assert_eq!(members[0].leaf_index, 0);
        assert_eq!(members[0].identity_public_key, alice_keys.public_key);
    }

    #[test]
    fn remove_member_advances_epoch_detects_self_removal_and_blocks_post_removal_decryption() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();
        let charlie_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();
        let charlie = Device::from_keys(&charlie_keys).unwrap();

        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let charlie_kp = charlie.key_packages(1).unwrap().remove(0);
        let created = alice.create_group(&[bob_kp, charlie_kp]).unwrap();
        assert_eq!(created.epoch, 1);
        let welcome = created.welcome.as_ref().expect("welcome for initial peers");

        let bob_joined = bob.join_from_welcome(welcome).unwrap();
        let charlie_joined = charlie.join_from_welcome(welcome).unwrap();
        assert_eq!(bob_joined.group_id, created.group_id);
        assert_eq!(charlie_joined.group_id, created.group_id);
        assert_eq!(alice.list_group_members(&created.group_id).unwrap().len(), 3);

        // Find Charlie's leaf index by his Ed25519 identity public key.
        let charlie_leaf = alice
            .list_group_members(&created.group_id)
            .unwrap()
            .into_iter()
            .find(|m| m.identity_public_key == charlie_keys.public_key)
            .expect("charlie in member list")
            .leaf_index;
        assert_eq!(charlie_leaf, charlie.own_leaf_index(&created.group_id).unwrap());

        // Stage removal (epoch remains 1 until merge).
        let staged = alice.stage_remove_members(&created.group_id, &[charlie_leaf]).unwrap();
        assert_eq!(staged.new_epoch, 2);
        assert_eq!(alice.group_epoch(&created.group_id).unwrap(), 1);

        let merged = alice.merge_pending_commit(&created.group_id).unwrap();
        assert_eq!(merged.epoch, 2);
        assert_eq!(alice.group_epoch(&created.group_id).unwrap(), 2);
        assert_eq!(alice.list_group_members(&created.group_id).unwrap().len(), 2);

        // Bob processes the Commit and stays active at epoch 2.
        let bob_proc = bob.process_commit(&created.group_id, &staged.commit).unwrap();
        assert_eq!(bob_proc.epoch, 2);
        assert!(!bob_proc.removed_self);
        assert_eq!(bob_proc.removed_leaf_indices, vec![charlie_leaf]);
        assert!(bob_proc.added_leaf_indices.is_empty());

        // Charlie processes the Commit and detects self-removal.
        let charlie_proc = charlie.process_commit(&created.group_id, &staged.commit).unwrap();
        assert!(charlie_proc.removed_self);
        assert_eq!(charlie_proc.removed_leaf_indices, vec![charlie_leaf]);

        // Post-removal message: Bob decrypts; Charlie fails to decrypt.
        let post_msg = alice.encrypt_message(&created.group_id, b"secret after removal").unwrap();
        assert_eq!(post_msg.epoch, 2);
        let bob_dec = bob.decrypt_message(&created.group_id, &post_msg.ciphertext).unwrap();
        assert_eq!(bob_dec.plaintext, b"secret after removal");
        assert!(charlie.decrypt_message(&created.group_id, &post_msg.ciphertext).is_err());
    }

    #[test]
    fn clear_pending_commit_recovers_from_epoch_conflict_and_converges_on_retry() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();
        let charlie_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();
        let charlie = Device::from_keys(&charlie_keys).unwrap();

        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let created = alice.create_group(&[bob_kp]).unwrap();
        bob.join_from_welcome(created.welcome.as_ref().unwrap()).unwrap();

        // Alice stages adding Charlie, while Bob concurrently commits a self-update that wins.
        let mut charlie_kps = charlie.key_packages(2).unwrap();
        let _alice_losing = alice.stage_add_members(&created.group_id, &[charlie_kps.remove(0)]).unwrap();
        let bob_winning = bob.stage_self_update(&created.group_id).unwrap();
        bob.merge_pending_commit(&created.group_id).unwrap();
        assert_eq!(bob.group_epoch(&created.group_id).unwrap(), 2);

        // Alice receives 409 EPOCH_CONFLICT: clears pending commit, processes Bob's commit, retries.
        alice.clear_pending_commit(&created.group_id).unwrap();
        assert_eq!(alice.group_epoch(&created.group_id).unwrap(), 1);
        let proc = alice.process_commit(&created.group_id, &bob_winning.commit).unwrap();
        assert_eq!(proc.epoch, 2);
        assert!(!proc.removed_self);

        let alice_retry = alice.stage_add_members(&created.group_id, &[charlie_kps.remove(0)]).unwrap();
        assert_eq!(alice_retry.new_epoch, 3);
        alice.merge_pending_commit(&created.group_id).unwrap();

        let bob_proc = bob.process_commit(&created.group_id, &alice_retry.commit).unwrap();
        assert_eq!(bob_proc.epoch, 3);
        assert_eq!(bob_proc.added_leaf_indices.len(), 1);

        charlie.join_from_welcome(&alice_retry.welcome).unwrap();
        assert_eq!(charlie.group_epoch(&created.group_id).unwrap(), 3);

        // All three exchange E2EE messages on epoch 3.
        let msg = alice.encrypt_message(&created.group_id, b"converged at epoch 3").unwrap();
        assert_eq!(bob.decrypt_message(&created.group_id, &msg.ciphertext).unwrap().plaintext, b"converged at epoch 3");
        assert_eq!(
            charlie.decrypt_message(&created.group_id, &msg.ciphertext).unwrap().plaintext,
            b"converged at epoch 3"
        );
    }

    #[test]
    fn external_commit_join_from_exported_group_info_exchanges_messages_with_existing_members() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();
        let dave_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();
        let dave = Device::from_keys(&dave_keys).unwrap();

        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let created = alice.create_group(&[bob_kp]).unwrap();
        bob.join_from_welcome(created.welcome.as_ref().unwrap()).unwrap();

        let group_info = alice.export_group_info(&created.group_id).unwrap();
        let joined = dave.join_group_by_external_commit(&group_info).unwrap();
        assert_eq!(joined.group_id, created.group_id);
        assert_eq!(joined.epoch, 2);
        assert!(!joined.commit.is_empty());
        assert!(!joined.group_info.is_empty());

        let merged = dave.merge_pending_commit(&joined.group_id).unwrap();
        assert_eq!(merged.epoch, 2);

        let alice_proc = alice.process_commit(&created.group_id, &joined.commit).unwrap();
        assert_eq!(alice_proc.epoch, 2);
        assert!(!alice_proc.removed_self);
        assert_eq!(alice_proc.added_leaf_indices.len(), 1);

        let bob_proc = bob.process_commit(&created.group_id, &joined.commit).unwrap();
        assert_eq!(bob_proc.epoch, 2);
        assert!(!bob_proc.removed_self);
        assert_eq!(bob_proc.added_leaf_indices, alice_proc.added_leaf_indices);

        // Bidirectional messages across Alice, Bob, and Dave on epoch 2.
        let m_dave = dave.encrypt_message(&joined.group_id, b"hello from external joiner").unwrap();
        assert_eq!(m_dave.epoch, 2);
        assert_eq!(
            alice.decrypt_message(&created.group_id, &m_dave.ciphertext).unwrap().plaintext,
            b"hello from external joiner"
        );
        assert_eq!(
            bob.decrypt_message(&created.group_id, &m_dave.ciphertext).unwrap().plaintext,
            b"hello from external joiner"
        );

        let m_alice = alice.encrypt_message(&created.group_id, b"welcome dave").unwrap();
        assert_eq!(
            dave.decrypt_message(&joined.group_id, &m_alice.ciphertext).unwrap().plaintext,
            b"welcome dave"
        );
        assert_eq!(
            bob.decrypt_message(&created.group_id, &m_alice.ciphertext).unwrap().plaintext,
            b"welcome dave"
        );
    }

    #[test]
    fn staged_commit_group_info_supports_external_commit_join_directly() {
        let alice_keys = generate_device().unwrap();
        let bob_keys = generate_device().unwrap();
        let dave_keys = generate_device().unwrap();
        let alice = Device::from_keys(&alice_keys).unwrap();
        let bob = Device::from_keys(&bob_keys).unwrap();
        let dave = Device::from_keys(&dave_keys).unwrap();

        let created = alice.create_group(&[]).unwrap();
        let bob_kp = bob.key_packages(1).unwrap().remove(0);
        let staged = alice.stage_add_members(&created.group_id, &[bob_kp]).unwrap();
        alice.merge_pending_commit(&created.group_id).unwrap();
        bob.join_from_welcome(&staged.welcome).unwrap();

        // Dave joins using the GroupInfo emitted directly by stage_add_members.
        let joined = dave.join_group_by_external_commit(&staged.group_info).unwrap();
        assert_eq!(joined.epoch, 2);
        dave.merge_pending_commit(&joined.group_id).unwrap();
        alice.process_commit(&created.group_id, &joined.commit).unwrap();
        bob.process_commit(&created.group_id, &joined.commit).unwrap();

        let msg = dave.encrypt_message(&joined.group_id, b"joined via staged group info").unwrap();
        assert_eq!(
            alice.decrypt_message(&created.group_id, &msg.ciphertext).unwrap().plaintext,
            b"joined via staged group info"
        );
        assert_eq!(
            bob.decrypt_message(&created.group_id, &msg.ciphertext).unwrap().plaintext,
            b"joined via staged group info"
        );
    }
}

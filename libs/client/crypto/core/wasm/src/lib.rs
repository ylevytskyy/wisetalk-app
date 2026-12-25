//! wasm-bindgen wrapper around `wt-crypto-core`. The camelCase surface is what
//! `src/crypto.web.ts` and `src/oprf-server.ts` wrap into the shared TypeScript API.
//! Errors become JS `Error`s.

use js_sys::{Array, Uint8Array};
use wasm_bindgen::prelude::*;
use wt_crypto_core::{CryptoError, Device, DeviceKeys, Envelope, MediaError};

fn err(e: CryptoError) -> JsError {
    match e {
        CryptoError::UnknownGroup => JsError::new("UnknownGroupError: unknown group"),
        other => JsError::new(&format!("CryptoError: {other}")),
    }
}

fn media_err(e: MediaError) -> JsError {
    JsError::new(&format!("MediaIntegrityError: {e}"))
}

fn parse_chunk_index(chunk_index: f64) -> Result<u64, JsError> {
    if !chunk_index.is_finite()
        || chunk_index < 0.0
        || chunk_index.fract() != 0.0
        || chunk_index > 9_007_199_254_740_991.0
    {
        return Err(JsError::new(
            "MediaIntegrityError: chunkIndex must be a non-negative safe integer",
        ));
    }
    Ok(chunk_index as u64)
}

fn parse_epoch(epoch: f64) -> Result<u64, JsError> {
    if !epoch.is_finite() || epoch < 0.0 || epoch.fract() != 0.0 || epoch > f64::from(u32::MAX) {
        return Err(JsError::new(
            "CryptoError: invalid input: epoch must be a non-negative 32-bit integer",
        ));
    }
    Ok(epoch as u64)
}

fn byte_arrays(a: &Array) -> Vec<Vec<u8>> {
    a.iter().map(|v| Uint8Array::new(&v).to_vec()).collect()
}

fn to_array(items: Vec<Vec<u8>>) -> Array {
    items.iter().map(|p| Uint8Array::from(p.as_slice())).collect()
}

/// Returns `[publicKey, secretKey]`.
#[wasm_bindgen(js_name = generateDevice)]
pub fn generate_device() -> Result<Array, JsError> {
    let k = wt_crypto_core::generate_device().map_err(err)?;
    let arr = Array::new();
    arr.push(&Uint8Array::from(k.public_key.as_slice()));
    arr.push(&Uint8Array::from(k.secret_key.as_slice()));
    Ok(arr)
}

#[wasm_bindgen]
pub struct WasmDevice {
    inner: Device,
}

#[wasm_bindgen]
impl WasmDevice {
    #[wasm_bindgen(js_name = fromKeys)]
    pub fn from_keys(public_key: Vec<u8>, secret_key: Vec<u8>) -> Result<WasmDevice, JsError> {
        let inner = Device::from_keys(&DeviceKeys { public_key, secret_key }).map_err(err)?;
        Ok(WasmDevice { inner })
    }

    #[wasm_bindgen(js_name = fromKeysAndState)]
    pub fn from_keys_and_state(public_key: Vec<u8>, secret_key: Vec<u8>, state: Vec<u8>) -> Result<WasmDevice, JsError> {
        let inner = Device::from_keys_and_state(&DeviceKeys { public_key, secret_key }, &state).map_err(err)?;
        Ok(WasmDevice { inner })
    }

    #[wasm_bindgen(js_name = keyPackages)]
    pub fn key_packages(&self, n: u32) -> Result<Array, JsError> {
        Ok(to_array(self.inner.key_packages(n as usize).map_err(err)?))
    }

    #[wasm_bindgen(js_name = lastResortKeyPackage)]
    pub fn last_resort_key_package(&self) -> Result<Vec<u8>, JsError> {
        self.inner.last_resort_key_package().map_err(err)
    }

    #[wasm_bindgen(js_name = exportState)]
    pub fn export_state(&self) -> Result<Vec<u8>, JsError> {
        self.inner.export_state().map_err(err)
    }

    /// Returns `[groupId, welcome, commit]`.
    #[wasm_bindgen(js_name = createConversation)]
    pub fn create_conversation(&self, peer_key_package: Vec<u8>) -> Result<Array, JsError> {
        let created = self.inner.create_conversation(&peer_key_package).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(created.group_id.as_slice()));
        arr.push(&Uint8Array::from(created.welcome.as_slice()));
        arr.push(&Uint8Array::from(created.commit.as_slice()));
        Ok(arr)
    }

    /// Returns `[groupId, epoch]`.
    #[wasm_bindgen(js_name = joinFromWelcome)]
    pub fn join_from_welcome(&self, welcome: Vec<u8>) -> Result<Array, JsError> {
        let joined = self.inner.join_from_welcome(&welcome).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(joined.group_id.as_slice()));
        arr.push(&JsValue::from_f64(joined.epoch as f64));
        Ok(arr)
    }

    /// Returns `[ciphertext, epoch]`.
    #[wasm_bindgen(js_name = encryptMessage)]
    pub fn encrypt_message(&self, group_id: Vec<u8>, plaintext: Vec<u8>) -> Result<Array, JsError> {
        let encrypted = self.inner.encrypt_message(&group_id, &plaintext).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(encrypted.ciphertext.as_slice()));
        arr.push(&JsValue::from_f64(encrypted.epoch as f64));
        Ok(arr)
    }

    /// Returns `[plaintext, senderLeafIndex, epoch]`.
    #[wasm_bindgen(js_name = decryptMessage)]
    pub fn decrypt_message(&self, group_id: Vec<u8>, ciphertext: Vec<u8>) -> Result<Array, JsError> {
        let decrypted = self.inner.decrypt_message(&group_id, &ciphertext).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(decrypted.plaintext.as_slice()));
        arr.push(&JsValue::from_f64(decrypted.sender_leaf_index as f64));
        arr.push(&JsValue::from_f64(decrypted.epoch as f64));
        Ok(arr)
    }

    /// Returns `[epoch, keyBytes, keyHex]`.
    #[wasm_bindgen(js_name = exportCallKey)]
    pub fn export_call_key(&self, group_id: Vec<u8>) -> Result<Array, JsError> {
        let mat = self.inner.export_call_key(&group_id).map_err(err)?;
        let arr = Array::new();
        arr.push(&JsValue::from_f64(mat.epoch as f64));
        arr.push(&Uint8Array::from(mat.key_bytes.as_slice()));
        arr.push(&JsValue::from_str(&mat.key_hex));
        Ok(arr)
    }

    /// Returns `[groupId, epoch, welcomeOrNull, groupInfo]`.
    #[wasm_bindgen(js_name = createGroup)]
    pub fn create_group(&self, member_key_packages: Array) -> Result<Array, JsError> {
        let created = self.inner.create_group(&byte_arrays(&member_key_packages)).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(created.group_id.as_slice()));
        arr.push(&JsValue::from_f64(created.epoch as f64));
        match created.welcome {
            Some(w) => arr.push(&Uint8Array::from(w.as_slice())),
            None => arr.push(&JsValue::NULL),
        };
        arr.push(&Uint8Array::from(created.group_info.as_slice()));
        Ok(arr)
    }

    /// Returns `[commit, welcome, groupInfo, newEpoch]`.
    #[wasm_bindgen(js_name = stageAddMembers)]
    pub fn stage_add_members(&self, group_id: Vec<u8>, key_packages: Array) -> Result<Array, JsError> {
        let staged = self.inner.stage_add_members(&group_id, &byte_arrays(&key_packages)).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(staged.commit.as_slice()));
        arr.push(&Uint8Array::from(staged.welcome.as_slice()));
        arr.push(&Uint8Array::from(staged.group_info.as_slice()));
        arr.push(&JsValue::from_f64(staged.new_epoch as f64));
        Ok(arr)
    }

    /// Returns `[commit, groupInfo, newEpoch]`.
    #[wasm_bindgen(js_name = stageRemoveMembers)]
    pub fn stage_remove_members(&self, group_id: Vec<u8>, leaf_indices: Vec<u32>) -> Result<Array, JsError> {
        let staged = self.inner.stage_remove_members(&group_id, &leaf_indices).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(staged.commit.as_slice()));
        arr.push(&Uint8Array::from(staged.group_info.as_slice()));
        arr.push(&JsValue::from_f64(staged.new_epoch as f64));
        Ok(arr)
    }

    /// Returns `[commit, groupInfo, newEpoch]`.
    #[wasm_bindgen(js_name = stageSelfUpdate)]
    pub fn stage_self_update(&self, group_id: Vec<u8>) -> Result<Array, JsError> {
        let staged = self.inner.stage_self_update(&group_id).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(staged.commit.as_slice()));
        arr.push(&Uint8Array::from(staged.group_info.as_slice()));
        arr.push(&JsValue::from_f64(staged.new_epoch as f64));
        Ok(arr)
    }

    /// Returns `[epoch, groupInfo]`.
    #[wasm_bindgen(js_name = mergePendingCommit)]
    pub fn merge_pending_commit(&self, group_id: Vec<u8>) -> Result<Array, JsError> {
        let merged = self.inner.merge_pending_commit(&group_id).map_err(err)?;
        let arr = Array::new();
        arr.push(&JsValue::from_f64(merged.epoch as f64));
        arr.push(&Uint8Array::from(merged.group_info.as_slice()));
        Ok(arr)
    }

    #[wasm_bindgen(js_name = clearPendingCommit)]
    pub fn clear_pending_commit(&self, group_id: Vec<u8>) -> Result<(), JsError> {
        self.inner.clear_pending_commit(&group_id).map_err(err)
    }

    /// Returns `[epoch, removedSelf, addedLeafIndices, removedLeafIndices]`.
    #[wasm_bindgen(js_name = processCommit)]
    pub fn process_commit(&self, group_id: Vec<u8>, commit_bytes: Vec<u8>) -> Result<Array, JsError> {
        let processed = self.inner.process_commit(&group_id, &commit_bytes).map_err(err)?;
        let added = Array::new();
        for idx in processed.added_leaf_indices {
            added.push(&JsValue::from_f64(f64::from(idx)));
        }
        let removed = Array::new();
        for idx in processed.removed_leaf_indices {
            removed.push(&JsValue::from_f64(f64::from(idx)));
        }
        let arr = Array::new();
        arr.push(&JsValue::from_f64(processed.epoch as f64));
        arr.push(&JsValue::from_bool(processed.removed_self));
        arr.push(&added);
        arr.push(&removed);
        Ok(arr)
    }

    #[wasm_bindgen(js_name = exportGroupInfo)]
    pub fn export_group_info(&self, group_id: Vec<u8>) -> Result<Vec<u8>, JsError> {
        self.inner.export_group_info(&group_id).map_err(err)
    }

    /// Returns `[groupId, commit, epoch, groupInfo]`.
    #[wasm_bindgen(js_name = joinGroupByExternalCommit)]
    pub fn join_group_by_external_commit(&self, group_info_bytes: Vec<u8>) -> Result<Array, JsError> {
        let joined = self.inner.join_group_by_external_commit(&group_info_bytes).map_err(err)?;
        let arr = Array::new();
        arr.push(&Uint8Array::from(joined.group_id.as_slice()));
        arr.push(&Uint8Array::from(joined.commit.as_slice()));
        arr.push(&JsValue::from_f64(joined.epoch as f64));
        arr.push(&Uint8Array::from(joined.group_info.as_slice()));
        Ok(arr)
    }

    /// Returns `Array<[leafIndex, identityPublicKey]>`.
    #[wasm_bindgen(js_name = listGroupMembers)]
    pub fn list_group_members(&self, group_id: Vec<u8>) -> Result<Array, JsError> {
        let members = self.inner.list_group_members(&group_id).map_err(err)?;
        let out = Array::new();
        for m in members {
            let pair = Array::new();
            pair.push(&JsValue::from_f64(f64::from(m.leaf_index)));
            pair.push(&Uint8Array::from(m.identity_public_key.as_slice()));
            out.push(&pair);
        }
        Ok(out)
    }

    #[wasm_bindgen(js_name = groupEpoch)]
    pub fn group_epoch(&self, group_id: Vec<u8>) -> Result<f64, JsError> {
        Ok(self.inner.group_epoch(&group_id).map_err(err)? as f64)
    }

    #[wasm_bindgen(js_name = ownLeafIndex)]
    pub fn own_leaf_index(&self, group_id: Vec<u8>) -> Result<u32, JsError> {
        self.inner.own_leaf_index(&group_id).map_err(err)
    }
}

/// Returns the 64-byte signature of the envelope.
#[wasm_bindgen(js_name = signPublish)]
pub fn sign_publish(
    public_key: Vec<u8>,
    secret_key: Vec<u8>,
    device_id: String,
    packages: Array,
    last_resort: Vec<u8>,
) -> Result<Vec<u8>, JsError> {
    let keys = DeviceKeys { public_key, secret_key };
    let e = wt_crypto_core::sign_publish(&keys, &device_id, &byte_arrays(&packages), &last_resort).map_err(err)?;
    Ok(e.signature)
}

/// Throws unless the signature is valid for the envelope under `public_key`.
#[wasm_bindgen(js_name = verifyEnvelope)]
pub fn verify_envelope(
    device_id: String,
    packages: Array,
    last_resort: Vec<u8>,
    signature: Vec<u8>,
    public_key: Vec<u8>,
) -> Result<(), JsError> {
    let e = Envelope { device_id, packages: byte_arrays(&packages), last_resort, signature };
    wt_crypto_core::verify_envelope(&e, &public_key).map_err(err)
}

/// Throws unless `bytes` is a valid ship-suite KeyPackage; returns whether it is a last-resort one.
#[wasm_bindgen(js_name = validateKeyPackage)]
pub fn validate_key_package(bytes: Vec<u8>) -> Result<bool, JsError> {
    Ok(wt_crypto_core::validate_key_package(&bytes).map_err(err)?.last_resort)
}

/// Blinds a batch of input strings. Returns `[blinded: Uint8Array[], states: Uint8Array[]]`.
#[wasm_bindgen(js_name = oprfBlind)]
pub fn oprf_blind(inputs: Vec<String>) -> Result<Array, JsError> {
    let res = wt_crypto_core::oprf_blind(&inputs).map_err(err)?;
    let arr = Array::new();
    arr.push(&to_array(res.blinded));
    arr.push(&to_array(res.states));
    Ok(arr)
}

/// Finalizes a batch of server-evaluated OPRF elements. Returns `Uint8Array[]` (64-byte tokens).
#[wasm_bindgen(js_name = oprfFinalize)]
pub fn oprf_finalize(states: Array, evaluated: Array) -> Result<Array, JsError> {
    let outputs = wt_crypto_core::oprf_finalize(&byte_arrays(&states), &byte_arrays(&evaluated)).map_err(err)?;
    Ok(to_array(outputs))
}

/// Server-side blind evaluation of a batch of 32-byte blinded elements.
#[wasm_bindgen(js_name = oprfEvaluate)]
pub fn oprf_evaluate(server_key: Vec<u8>, blinded: Array) -> Result<Array, JsError> {
    let evaluated = wt_crypto_core::oprf_evaluate(&server_key, &byte_arrays(&blinded)).map_err(err)?;
    Ok(to_array(evaluated))
}

/// Server-side direct OPRF evaluation for a single plaintext input.
#[wasm_bindgen(js_name = oprfHashDirect)]
pub fn oprf_hash_direct(server_key: Vec<u8>, input: String) -> Result<Vec<u8>, JsError> {
    wt_crypto_core::oprf_hash_direct(&server_key, &input).map_err(err)
}

/// Generates a fresh `[blobKey, salt]` (32 bytes, 16 bytes) for chunked media AEAD.
#[wasm_bindgen(js_name = generateMediaKey)]
pub fn generate_media_key() -> Array {
    let (blob_key, salt) = wt_crypto_core::generate_media_key();
    let arr = Array::new();
    arr.push(&Uint8Array::from(blob_key.as_slice()));
    arr.push(&Uint8Array::from(salt.as_slice()));
    arr
}

/// Encrypts a single media chunk with per-chunk HKDF-SHA256 derived key & nonce and AAD.
#[wasm_bindgen(js_name = encryptMediaChunk)]
pub fn encrypt_media_chunk(
    blob_key: Vec<u8>,
    salt: Vec<u8>,
    chunk_index: f64,
    is_final: bool,
    plaintext: Vec<u8>,
) -> Result<Vec<u8>, JsError> {
    let idx = parse_chunk_index(chunk_index)?;
    wt_crypto_core::encrypt_media_chunk(&blob_key, &salt, idx, is_final, &plaintext).map_err(media_err)
}

/// Decrypts a single media chunk and verifies its AES-256-GCM tag and AAD.
#[wasm_bindgen(js_name = decryptMediaChunk)]
pub fn decrypt_media_chunk(
    blob_key: Vec<u8>,
    salt: Vec<u8>,
    chunk_index: f64,
    is_final: bool,
    ciphertext: Vec<u8>,
) -> Result<Vec<u8>, JsError> {
    let idx = parse_chunk_index(chunk_index)?;
    wt_crypto_core::decrypt_media_chunk(&blob_key, &salt, idx, is_final, &ciphertext).map_err(media_err)
}

/// Encrypts a full media blob with a fresh key and salt.
/// Returns `[blobKey, salt, ciphertext, ciphertextSha256]`.
#[wasm_bindgen(js_name = encryptMediaBlob)]
pub fn encrypt_media_blob(plaintext: Vec<u8>, chunk_size: u32) -> Result<Array, JsError> {
    let enc = wt_crypto_core::encrypt_media_blob(&plaintext, chunk_size as usize).map_err(media_err)?;
    let arr = Array::new();
    arr.push(&Uint8Array::from(enc.blob_key.as_slice()));
    arr.push(&Uint8Array::from(enc.salt.as_slice()));
    arr.push(&Uint8Array::from(enc.ciphertext.as_slice()));
    arr.push(&Uint8Array::from(enc.ciphertext_sha256.as_slice()));
    Ok(arr)
}

/// Verifies `expectedSha256` against full `ciphertext` in constant time, then decrypts all chunks.
#[wasm_bindgen(js_name = decryptMediaBlob)]
pub fn decrypt_media_blob(
    ciphertext: Vec<u8>,
    blob_key: Vec<u8>,
    salt: Vec<u8>,
    expected_sha256: Vec<u8>,
    chunk_size: u32,
) -> Result<Vec<u8>, JsError> {
    wt_crypto_core::decrypt_media_blob(&ciphertext, &blob_key, &salt, &expected_sha256, chunk_size as usize)
        .map_err(media_err)
}

/// Computes SHA-256 of `data`.
#[wasm_bindgen(js_name = sha256)]
pub fn sha256(data: Vec<u8>) -> Vec<u8> {
    wt_crypto_core::sha256(&data).to_vec()
}

/// Derives `[epoch, keyBytes, keyHex]` deterministically from a 32-byte MLS exporter secret and u32 epoch.
#[wasm_bindgen(js_name = deriveCallKeyFromSecret)]
pub fn derive_call_key_from_secret(exporter_secret: Vec<u8>, epoch: f64) -> Result<Array, JsError> {
    let epoch = parse_epoch(epoch)?;
    let mat = wt_crypto_core::derive_call_key_from_secret(&exporter_secret, epoch).map_err(err)?;
    let arr = Array::new();
    arr.push(&JsValue::from_f64(mat.epoch as f64));
    arr.push(&Uint8Array::from(mat.key_bytes.as_slice()));
    arr.push(&JsValue::from_str(&mat.key_hex));
    Ok(arr)
}

/// Generates a fresh 32-byte `groupMetaKey` for Group Metadata AEAD.
#[wasm_bindgen(js_name = generateGroupMetaKey)]
pub fn generate_group_meta_key() -> Vec<u8> {
    wt_crypto_core::generate_group_meta_key()
}

/// Encrypts group metadata plaintext with AES-256-GCM and AAD `wisetalk-group-meta-v1 || conversationId || metaVersion_u32_be`.
#[wasm_bindgen(js_name = encryptGroupMetadata)]
pub fn encrypt_group_metadata(
    key: Vec<u8>,
    conversation_id: String,
    meta_version: u32,
    plaintext: Vec<u8>,
) -> Result<Vec<u8>, JsError> {
    wt_crypto_core::encrypt_group_metadata(&key, &conversation_id, meta_version, &plaintext).map_err(err)
}

/// Decrypts group metadata ciphertext (`nonce || ct || tag`) and verifies AAD + GCM tag.
#[wasm_bindgen(js_name = decryptGroupMetadata)]
pub fn decrypt_group_metadata(
    key: Vec<u8>,
    conversation_id: String,
    meta_version: u32,
    ciphertext: Vec<u8>,
) -> Result<Vec<u8>, JsError> {
    wt_crypto_core::decrypt_group_metadata(&key, &conversation_id, meta_version, &ciphertext).map_err(err)
}

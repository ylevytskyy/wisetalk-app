//! RFC 9497 OPRF (`ristretto255-SHA512`, base mode) for privacy-preserving
//! Contact Discovery (ADR 0010, M4 S1).
//!
//! Client side: [`oprf_blind`] and [`oprf_finalize`].
//! Server side: [`oprf_evaluate`] and [`oprf_hash_direct`].
//!
//! Each serialized client state packs the 32-byte Ristretto255 blind scalar
//! followed by the UTF-8 input bytes so `oprf_finalize(states, evaluated)` is
//! self-contained without needing the caller to pass `inputs` a second time.

use rand_core::OsRng;
use voprf::{BlindedElement, EvaluationElement, OprfClient, OprfServer, Ristretto255};

use crate::CryptoError;

/// Required byte length of the server OPRF key seed.
pub const OPRF_SERVER_KEY_LEN: usize = 32;
/// Byte length of a serialized Ristretto255 blind scalar (and group element).
const OPRF_BLIND_LEN: usize = 32;
/// Domain-separation info for RFC 9497 `DeriveKeyPair(seed, info)`.
const OPRF_KEY_INFO: &[u8] = b"wisetalk-oprf-v1";

/// Result of blinding a batch of input strings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OprfBlindResult {
    pub blinded: Vec<Vec<u8>>,
    pub states: Vec<Vec<u8>>,
}

fn oprf_err(e: voprf::Error) -> CryptoError {
    CryptoError::InvalidInput(format!("oprf: {e}"))
}

fn server_from_key(server_key: &[u8]) -> Result<OprfServer<Ristretto255>, CryptoError> {
    if server_key.len() != OPRF_SERVER_KEY_LEN {
        return Err(CryptoError::InvalidInput(format!(
            "oprf server key must be {OPRF_SERVER_KEY_LEN} bytes"
        )));
    }
    OprfServer::<Ristretto255>::new_from_seed(server_key, OPRF_KEY_INFO).map_err(oprf_err)
}

/// Blinds each input string using fresh CSPRNG randomness.
///
/// Returns matching-length `blinded` (32-byte Ristretto255 elements to send to
/// `svc-contacts`) and opaque `states` (kept locally until [`oprf_finalize`]).
pub fn oprf_blind(inputs: &[String]) -> Result<OprfBlindResult, CryptoError> {
    let mut blinded = Vec::with_capacity(inputs.len());
    let mut states = Vec::with_capacity(inputs.len());
    let mut rng = OsRng;

    for input in inputs {
        if input.is_empty() {
            return Err(CryptoError::InvalidInput("oprf input must not be empty".into()));
        }
        let res = OprfClient::<Ristretto255>::blind(input.as_bytes(), &mut rng).map_err(oprf_err)?;
        blinded.push(res.message.serialize().to_vec());

        let blind_bytes = res.state.serialize();
        let mut state = Vec::with_capacity(blind_bytes.len() + input.len());
        state.extend_from_slice(&blind_bytes);
        state.extend_from_slice(input.as_bytes());
        states.push(state);
    }

    Ok(OprfBlindResult { blinded, states })
}

/// Unblinds and finalizes each server-evaluated element against its matching
/// client state, returning 64-byte RFC 9497 `ristretto255-SHA512` OPRF outputs.
pub fn oprf_finalize(states: &[Vec<u8>], evaluated: &[Vec<u8>]) -> Result<Vec<Vec<u8>>, CryptoError> {
    if states.len() != evaluated.len() {
        return Err(CryptoError::InvalidInput(
            "oprf states and evaluated arrays must have the same length".into(),
        ));
    }

    let mut outputs = Vec::with_capacity(states.len());
    for (state, eval_bytes) in states.iter().zip(evaluated.iter()) {
        if state.len() <= OPRF_BLIND_LEN {
            return Err(CryptoError::InvalidInput("oprf state blob too short".into()));
        }
        let client = OprfClient::<Ristretto255>::deserialize(&state[..OPRF_BLIND_LEN]).map_err(oprf_err)?;
        let input = &state[OPRF_BLIND_LEN..];
        let eval = EvaluationElement::<Ristretto255>::deserialize(eval_bytes).map_err(oprf_err)?;
        let output = client.finalize(input, &eval).map_err(oprf_err)?;
        outputs.push(output.to_vec());
    }

    Ok(outputs)
}

/// Server-side blind evaluation: evaluates a batch of 32-byte blinded elements
/// under `server_key`.
pub fn oprf_evaluate(server_key: &[u8], blinded: &[Vec<u8>]) -> Result<Vec<Vec<u8>>, CryptoError> {
    let server = server_from_key(server_key)?;
    let mut evaluated = Vec::with_capacity(blinded.len());
    for elem_bytes in blinded {
        let elem = BlindedElement::<Ristretto255>::deserialize(elem_bytes).map_err(oprf_err)?;
        let eval = server.blind_evaluate(&elem);
        evaluated.push(eval.serialize().to_vec());
    }
    Ok(evaluated)
}

/// Server-side direct evaluation: computes the exact same 64-byte OPRF output
/// as `blind -> evaluate -> finalize` for a plaintext input during account indexing.
pub fn oprf_hash_direct(server_key: &[u8], input: &str) -> Result<Vec<u8>, CryptoError> {
    if input.is_empty() {
        return Err(CryptoError::InvalidInput("oprf input must not be empty".into()));
    }
    let server = server_from_key(server_key)?;
    let output = server.evaluate(input.as_bytes()).map_err(oprf_err)?;
    Ok(output.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_to_bytes(hex: &str) -> Vec<u8> {
        let clean: String = hex.chars().filter(|c| !c.is_whitespace()).collect();
        assert_eq!(clean.len() % 2, 0);
        (0..clean.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&clean[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn round_trip_matches_hash_direct_byte_for_byte() {
        let server_key = [0x42u8; OPRF_SERVER_KEY_LEN];
        let inputs = vec!["+380501234567".to_string(), "+380671112233".to_string()];

        let blinded = oprf_blind(&inputs).unwrap();
        assert_eq!(blinded.blinded.len(), 2);
        assert_eq!(blinded.states.len(), 2);
        assert_eq!(blinded.blinded[0].len(), 32);

        let evaluated = oprf_evaluate(&server_key, &blinded.blinded).unwrap();
        assert_eq!(evaluated.len(), 2);
        assert_eq!(evaluated[0].len(), 32);

        let finalized = oprf_finalize(&blinded.states, &evaluated).unwrap();
        assert_eq!(finalized.len(), 2);
        assert_eq!(finalized[0].len(), 64);

        for (input, token) in inputs.iter().zip(finalized.iter()) {
            let direct = oprf_hash_direct(&server_key, input).unwrap();
            assert_eq!(token, &direct);
        }
        assert_ne!(finalized[0], finalized[1]);
    }

    #[test]
    fn blinding_is_randomized_yet_finalizes_deterministically() {
        let server_key = [0x99u8; OPRF_SERVER_KEY_LEN];
        let inputs = vec!["+380501234567".to_string()];

        let b1 = oprf_blind(&inputs).unwrap();
        let b2 = oprf_blind(&inputs).unwrap();
        assert_ne!(b1.blinded[0], b2.blinded[0]);

        let e1 = oprf_evaluate(&server_key, &b1.blinded).unwrap();
        let e2 = oprf_evaluate(&server_key, &b2.blinded).unwrap();
        let f1 = oprf_finalize(&b1.states, &e1).unwrap();
        let f2 = oprf_finalize(&b2.states, &e2).unwrap();
        assert_eq!(f1, f2);
    }

    #[test]
    fn rfc_9497_appendix_a1_1_ristretto255_sha512_test_vectors() {
        // RFC 9497 Appendix A.1.1 — ristretto255-SHA512, OPRF Mode (0x00)
        let seed = hex_to_bytes("a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3");
        let key_info = hex_to_bytes("74657374206b6579"); // "test key"
        let sk_sm = hex_to_bytes("5ebcea5ee37023ccb9fc2d2019f9d7737be85591ae8652ffa9ef0f4d37063b0e");

        let server_from_seed = OprfServer::<Ristretto255>::new_from_seed(&seed, &key_info).unwrap();
        let server_from_sk = OprfServer::<Ristretto255>::new_with_key(&sk_sm).unwrap();
        assert_eq!(server_from_seed.serialize().as_slice(), sk_sm.as_slice());

        // Test Vector 1 & Test Vector 2
        let vectors = [
            (
                "00",
                "64d37aed22a27f5191de1c1d69fadb899d8862b58eb4220029e036ec4c1f6706",
                "609a0ae68c15a3cf6903766461307e5c8bb2f95e7e6550e1ffa2dc99e412803c",
                "7ec6578ae5120958eb2db1745758ff379e77cb64fe77b0b2d8cc917ea0869c7e",
                "527759c3d9366f277d8c6020418d96bb393ba2afb20ff90df23fb7708264e2f3\
                 ab9135e3bd69955851de4b1f9fe8a0973396719b7912ba9ee8aa7d0b5e24bcf6",
            ),
            (
                "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a",
                "64d37aed22a27f5191de1c1d69fadb899d8862b58eb4220029e036ec4c1f6706",
                "da27ef466870f5f15296299850aa088629945a17d1f5b7f5ff043f76b3c06418",
                "b4cbf5a4f1eeda5a63ce7b77c7d23f461db3fcab0dd28e4e17cecb5c90d02c25",
                "f4a74c9c592497375e796aa837e907b1a045d34306a749db9f34221f7e750cb4\
                 f2a6413a6bf6fa5e19ba6348eb673934a722a7ede2e7621306d18951e7cf2c73",
            ),
        ];

        for (input_hex, blind_hex, blinded_hex, eval_hex, output_hex) in vectors {
            let input = hex_to_bytes(input_hex);
            let blind = hex_to_bytes(blind_hex);
            let blinded = hex_to_bytes(blinded_hex);
            let expected_eval = hex_to_bytes(eval_hex);
            let expected_output = hex_to_bytes(output_hex);

            let blinded_elem = BlindedElement::<Ristretto255>::deserialize(&blinded).unwrap();
            let eval_elem = server_from_seed.blind_evaluate(&blinded_elem);
            assert_eq!(eval_elem.serialize().as_slice(), expected_eval.as_slice());

            let direct_output = server_from_sk.evaluate(&input).unwrap();
            assert_eq!(direct_output.as_slice(), expected_output.as_slice());

            let client = OprfClient::<Ristretto255>::deserialize(&blind).unwrap();
            let finalized = client.finalize(&input, &eval_elem).unwrap();
            assert_eq!(finalized.as_slice(), expected_output.as_slice());
        }
    }

    #[test]
    fn rejects_invalid_inputs() {
        assert!(oprf_blind(&[String::new()]).is_err());
        assert!(oprf_hash_direct(&[0u8; 31], "+380501234567").is_err());
        assert!(oprf_hash_direct(&[0u8; 32], "").is_err());
        assert!(oprf_evaluate(&[0u8; 31], &[]).is_err());
        assert!(oprf_finalize(&[vec![0u8; 33]], &[]).is_err());
        assert!(oprf_finalize(&[vec![0u8; 10]], &[vec![0u8; 32]]).is_err());
    }
}

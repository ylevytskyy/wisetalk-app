import type { EncryptedMediaBlob } from '@wisetalk/client-crypto';
import type { StoredConversation, StoredMessage } from '@wisetalk/client-store';
import { fromBase64, toBase64 } from './link-uri';

export const HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface HistoryArchivePayload {
  v: 1;
  exportedAtMs: number;
  conversations: StoredConversation[];
  messages: StoredMessage[];
}

export interface TransferManifest {
  v: 1;
  transferId: string;
  blobKeyB64: string;
  saltB64: string;
  sha256B64: string;
  chunkSize: number;
  ciphertextSizeBytes: number;
  conversationCount: number;
  messageCount: number;
}

export interface HistoryArchiveCrypto {
  encryptMediaBlob(plaintext: Uint8Array, chunkSize?: number): Promise<EncryptedMediaBlob>;
  decryptMediaBlob(
    ciphertext: Uint8Array,
    blobKey: Uint8Array,
    salt: Uint8Array,
    expectedSha256: Uint8Array,
    chunkSize?: number,
  ): Promise<Uint8Array>;
  encryptMediaChunk(
    blobKey: Uint8Array,
    salt: Uint8Array,
    chunkIndex: number,
    isFinal: boolean,
    plaintext: Uint8Array,
  ): Promise<Uint8Array>;
  decryptMediaChunk(
    blobKey: Uint8Array,
    salt: Uint8Array,
    chunkIndex: number,
    isFinal: boolean,
    ciphertext: Uint8Array,
  ): Promise<Uint8Array>;
  sha256(data: Uint8Array): Promise<Uint8Array>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function deriveManifestSalt(crypto: Pick<HistoryArchiveCrypto, 'sha256'>, sessionId: string): Promise<Uint8Array> {
  const digest = await crypto.sha256(encoder.encode(`wisetalk-link-manifest-v1:${sessionId}`));
  return digest.slice(0, 16);
}

export async function sealTransferManifest(
  crypto: Pick<HistoryArchiveCrypto, 'encryptMediaChunk' | 'sha256'>,
  linkSecret: Uint8Array,
  sessionId: string,
  manifest: TransferManifest,
): Promise<Uint8Array> {
  const salt = await deriveManifestSalt(crypto, sessionId);
  const plaintext = encoder.encode(JSON.stringify(manifest));
  return crypto.encryptMediaChunk(linkSecret, salt, 0, true, plaintext);
}

export async function unsealTransferManifest(
  crypto: Pick<HistoryArchiveCrypto, 'decryptMediaChunk' | 'sha256'>,
  linkSecret: Uint8Array,
  sessionId: string,
  sealed: Uint8Array,
): Promise<TransferManifest> {
  const salt = await deriveManifestSalt(crypto, sessionId);
  const plaintext = await crypto.decryptMediaChunk(linkSecret, salt, 0, true, sealed);
  const parsed = JSON.parse(decoder.decode(plaintext)) as TransferManifest;
  if (
    parsed.v !== 1 ||
    typeof parsed.transferId !== 'string' ||
    typeof parsed.blobKeyB64 !== 'string' ||
    typeof parsed.saltB64 !== 'string' ||
    typeof parsed.sha256B64 !== 'string' ||
    typeof parsed.chunkSize !== 'number'
  ) {
    throw new Error('Invalid transfer manifest');
  }
  return parsed;
}

export async function encryptHistoryArchive(
  crypto: Pick<HistoryArchiveCrypto, 'encryptMediaBlob'>,
  archive: HistoryArchivePayload,
): Promise<{
  ciphertext: Uint8Array;
  blobKeyB64: string;
  saltB64: string;
  sha256B64: string;
  chunkSize: number;
}> {
  const bytes = encoder.encode(JSON.stringify(archive));
  const encrypted = await crypto.encryptMediaBlob(bytes);
  return {
    ciphertext: encrypted.ciphertext,
    blobKeyB64: toBase64(encrypted.blobKey),
    saltB64: toBase64(encrypted.salt),
    sha256B64: toBase64(encrypted.ciphertextSha256),
    chunkSize: encrypted.chunkSize,
  };
}

export async function decryptHistoryArchive(
  crypto: Pick<HistoryArchiveCrypto, 'decryptMediaBlob'>,
  ciphertext: Uint8Array,
  manifest: TransferManifest,
): Promise<HistoryArchivePayload> {
  const plaintext = await crypto.decryptMediaBlob(
    ciphertext,
    fromBase64(manifest.blobKeyB64),
    fromBase64(manifest.saltB64),
    fromBase64(manifest.sha256B64),
    manifest.chunkSize,
  );
  const parsed = JSON.parse(decoder.decode(plaintext)) as HistoryArchivePayload;
  if (parsed.v !== 1 || !Array.isArray(parsed.conversations) || !Array.isArray(parsed.messages)) {
    throw new Error('Invalid history archive payload');
  }
  return parsed;
}

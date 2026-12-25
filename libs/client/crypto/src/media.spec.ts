import { createCipheriv, createHash, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decryptMediaBlob,
  decryptMediaChunk,
  encryptMediaBlob,
  encryptMediaChunk,
  generateMediaKey,
  MEDIA_CHUNK_SIZE,
  MEDIA_VERSION,
  MediaIntegrityError,
  sha256,
} from './crypto.web';

const TAG_LEN = 16;

function pattern(len: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = (i * 31 + 17) & 0xff;
  }
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Independent node:crypto oracle for ADR 0011 chunked AES-256-GCM + HKDF-SHA256. */
function nodeEncryptMediaChunk(
  blobKey: Uint8Array,
  salt: Uint8Array,
  chunkIndex: number,
  isFinal: boolean,
  plaintext: Uint8Array,
): Uint8Array {
  const indexBuf = Buffer.alloc(8);
  indexBuf.writeBigUInt64BE(BigInt(chunkIndex));
  const info = Buffer.concat([Buffer.from('wisetalk-media-v1', 'utf8'), indexBuf]);
  const okm = Buffer.from(hkdfSync('sha256', blobKey, salt, info, 44));
  const key = okm.subarray(0, 32);
  const nonce = okm.subarray(32, 44);
  const aad = Buffer.concat([Buffer.from([MEDIA_VERSION]), indexBuf, Buffer.from([isFinal ? 1 : 0])]);

  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return new Uint8Array(Buffer.concat([enc, tag]));
}

describe('media chunked streaming AEAD (M5 S1)', () => {
  it('exposes ADR 0011 constants', () => {
    expect(MEDIA_CHUNK_SIZE).toBe(65_536);
    expect(MEDIA_VERSION).toBe(1);
  });

  it('generateMediaKey returns fresh 32-byte blobKey and 16-byte salt', async () => {
    const a = await generateMediaKey();
    const b = await generateMediaKey();
    expect(a.blobKey).toHaveLength(32);
    expect(a.salt).toHaveLength(16);
    expect(Buffer.from(a.blobKey).equals(Buffer.from(b.blobKey))).toBe(false);
    expect(Buffer.from(a.salt).equals(Buffer.from(b.salt))).toBe(false);
  });

  it('sha256 matches node:crypto', async () => {
    const samples = [new Uint8Array(0), new TextEncoder().encode('abc'), pattern(10_000)];
    for (const s of samples) {
      const got = await sha256(s);
      const expected = new Uint8Array(createHash('sha256').update(s).digest());
      expect(got).toEqual(expected);
    }
  });

  it.each([
    ['0-byte', 0],
    ['100-byte', 100],
    ['exact 64 KiB', MEDIA_CHUNK_SIZE],
    ['150 KiB multi-chunk', 150 * 1024],
  ])('round-trips %s via encryptMediaBlob and chunk-by-chunk encryptMediaChunk', async (_label, size) => {
    const pt = pattern(size);
    const enc = await encryptMediaBlob(pt);
    expect(enc.blobKey).toHaveLength(32);
    expect(enc.salt).toHaveLength(16);
    expect(enc.chunkSize).toBe(MEDIA_CHUNK_SIZE);
    expect(enc.ciphertextSha256).toEqual(await sha256(enc.ciphertext));

    const dec = await decryptMediaBlob(enc.ciphertext, enc.blobKey, enc.salt, enc.ciphertextSha256);
    expect(dec).toEqual(pt);

    // Chunk-by-chunk encryption produces identical bytes and matches node:crypto oracle.
    const wasmChunks: Uint8Array[] = [];
    const oracleChunks: Uint8Array[] = [];
    if (pt.length === 0) {
      wasmChunks.push(await encryptMediaChunk(enc.blobKey, enc.salt, 0, true, new Uint8Array(0)));
      oracleChunks.push(nodeEncryptMediaChunk(enc.blobKey, enc.salt, 0, true, new Uint8Array(0)));
    } else {
      const total = Math.ceil(pt.length / MEDIA_CHUNK_SIZE);
      for (let i = 0; i < total; i++) {
        const slice = pt.subarray(i * MEDIA_CHUNK_SIZE, Math.min((i + 1) * MEDIA_CHUNK_SIZE, pt.length));
        const isFinal = i + 1 === total;
        wasmChunks.push(await encryptMediaChunk(enc.blobKey, enc.salt, i, isFinal, slice));
        oracleChunks.push(nodeEncryptMediaChunk(enc.blobKey, enc.salt, i, isFinal, slice));
      }
    }
    expect(concatBytes(wasmChunks)).toEqual(enc.ciphertext);
    expect(concatBytes(oracleChunks)).toEqual(enc.ciphertext);

    // Chunk-by-chunk decryption also round-trips.
    const decChunks: Uint8Array[] = [];
    for (let i = 0; i < wasmChunks.length; i++) {
      decChunks.push(await decryptMediaChunk(enc.blobKey, enc.salt, i, i + 1 === wasmChunks.length, wasmChunks[i]));
    }
    expect(concatBytes(decChunks)).toEqual(pt);
  });

  it('rejects tampering (flip, swap, truncation, wrong key/salt/digest) with MediaIntegrityError', async () => {
    const pt = pattern(150 * 1024); // 3 chunks
    const enc = await encryptMediaBlob(pt);
    const encChunkLen = MEDIA_CHUNK_SIZE + TAG_LEN;

    // 1. Flip a byte (original digest -> digest mismatch)
    const flipped = Uint8Array.from(enc.ciphertext);
    flipped[500] ^= 0x01;
    await expect(
      decryptMediaBlob(flipped, enc.blobKey, enc.salt, enc.ciphertextSha256),
    ).rejects.toBeInstanceOf(MediaIntegrityError);
    // Flip a byte (recomputed digest -> GCM auth tag failure)
    await expect(
      decryptMediaBlob(flipped, enc.blobKey, enc.salt, await sha256(flipped)),
    ).rejects.toBeInstanceOf(MediaIntegrityError);

    // 2. Swap chunk 0 and chunk 1 (even with recomputed digest)
    const swapped = Uint8Array.from(enc.ciphertext);
    const c0 = enc.ciphertext.slice(0, encChunkLen);
    const c1 = enc.ciphertext.slice(encChunkLen, 2 * encChunkLen);
    swapped.set(c1, 0);
    swapped.set(c0, encChunkLen);
    await expect(
      decryptMediaBlob(swapped, enc.blobKey, enc.salt, await sha256(swapped)),
    ).rejects.toBeInstanceOf(MediaIntegrityError);

    // 3. Truncate final chunk completely (even with recomputed digest -> is_final AAD fails)
    const truncated = enc.ciphertext.slice(0, 2 * encChunkLen);
    await expect(
      decryptMediaBlob(truncated, enc.blobKey, enc.salt, await sha256(truncated)),
    ).rejects.toBeInstanceOf(MediaIntegrityError);

    // 4. Truncate mid-chunk below tag length
    const truncatedMid = enc.ciphertext.slice(0, encChunkLen + 5);
    await expect(
      decryptMediaBlob(truncatedMid, enc.blobKey, enc.salt, await sha256(truncatedMid)),
    ).rejects.toBeInstanceOf(MediaIntegrityError);

    // 5. Wrong key
    const wrongKey = Uint8Array.from(enc.blobKey);
    wrongKey[0] ^= 0xff;
    await expect(
      decryptMediaBlob(enc.ciphertext, wrongKey, enc.salt, enc.ciphertextSha256),
    ).rejects.toBeInstanceOf(MediaIntegrityError);

    // 6. Wrong salt
    const wrongSalt = Uint8Array.from(enc.salt);
    wrongSalt[0] ^= 0xff;
    await expect(
      decryptMediaBlob(enc.ciphertext, enc.blobKey, wrongSalt, enc.ciphertextSha256),
    ).rejects.toBeInstanceOf(MediaIntegrityError);

    // 7. Wrong expectedSha256
    const wrongDigest = Uint8Array.from(enc.ciphertextSha256);
    wrongDigest[0] ^= 0xff;
    await expect(
      decryptMediaBlob(enc.ciphertext, enc.blobKey, enc.salt, wrongDigest),
    ).rejects.toBeInstanceOf(MediaIntegrityError);

    // 8. Chunk-level wrong isFinal flag
    await expect(
      decryptMediaChunk(enc.blobKey, enc.salt, 0, true, c0),
    ).rejects.toBeInstanceOf(MediaIntegrityError);
  });

  it('matches deterministic shared fixture media-vectors.json byte-for-byte', async () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/media-vectors.json'), 'utf8')) as {
      format: string;
      version: number;
      chunkSize: number;
      vectors: {
        name: string;
        plaintextLen: number;
        blobKeyHex: string;
        saltHex: string;
        plaintextSha256Hex: string;
        ciphertextLen: number;
        ciphertextSha256Hex: string;
        firstChunkPrefixHex: string;
        lastChunkSuffixHex: string;
      }[];
    };

    expect(fixture.format).toBe('wisetalk.media-aead/v1');
    expect(fixture.version).toBe(MEDIA_VERSION);
    expect(fixture.chunkSize).toBe(MEDIA_CHUNK_SIZE);
    expect(fixture.vectors).toHaveLength(4);

    for (const v of fixture.vectors) {
      const blobKey = new Uint8Array(Buffer.from(v.blobKeyHex, 'hex'));
      const salt = new Uint8Array(Buffer.from(v.saltHex, 'hex'));
      const pt = pattern(v.plaintextLen);
      expect(Buffer.from(await sha256(pt)).toString('hex'), `${v.name} plaintext sha256`).toBe(v.plaintextSha256Hex);

      const chunks: Uint8Array[] = [];
      if (pt.length === 0) {
        chunks.push(await encryptMediaChunk(blobKey, salt, 0, true, new Uint8Array(0)));
      } else {
        const total = Math.ceil(pt.length / fixture.chunkSize);
        for (let i = 0; i < total; i++) {
          const slice = pt.subarray(i * fixture.chunkSize, Math.min((i + 1) * fixture.chunkSize, pt.length));
          chunks.push(await encryptMediaChunk(blobKey, salt, i, i + 1 === total, slice));
        }
      }
      const ciphertext = concatBytes(chunks);
      const digest = await sha256(ciphertext);

      expect(ciphertext.length, `${v.name} ciphertextLen`).toBe(v.ciphertextLen);
      expect(Buffer.from(digest).toString('hex'), `${v.name} ciphertextSha256`).toBe(v.ciphertextSha256Hex);
      expect(Buffer.from(ciphertext.subarray(0, 32)).toString('hex'), `${v.name} prefix`).toBe(v.firstChunkPrefixHex);
      expect(Buffer.from(ciphertext.subarray(Math.max(0, ciphertext.length - 32))).toString('hex'), `${v.name} suffix`).toBe(
        v.lastChunkSuffixHex,
      );

      const decrypted = await decryptMediaBlob(ciphertext, blobKey, salt, digest, fixture.chunkSize);
      expect(decrypted, `${v.name} decrypt`).toEqual(pt);
    }
  });
});

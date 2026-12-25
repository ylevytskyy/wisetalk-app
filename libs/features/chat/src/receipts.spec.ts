import { describe, expect, it } from 'vitest';
import {
  decodeChatPayload,
  encodeChatPayload,
  normalizeProfileName,
  type GroupMetaKeyPayload,
  type GroupSystemPayload,
  type ProfilePayload,
} from './receipts';

const enc = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

describe('receipts chat payload codec (group extensions)', () => {
  it('round-trips a valid group_meta_key payload', () => {
    const payload: GroupMetaKeyPayload = {
      type: 'group_meta_key',
      groupMetaKeyHex: 'ab'.repeat(32),
      metaVersion: 3,
      senderAccountId: 'acc-alice',
    };
    const decoded = decodeChatPayload(encodeChatPayload(payload));
    expect(decoded).toEqual(payload);
  });

  it('rejects malformed group_meta_key payloads (wrong key length or invalid metaVersion)', () => {
    const badKey = new TextEncoder().encode(
      JSON.stringify({ type: 'group_meta_key', groupMetaKeyHex: 'abcd', metaVersion: 1 }),
    );
    const badVer = new TextEncoder().encode(
      JSON.stringify({ type: 'group_meta_key', groupMetaKeyHex: 'ab'.repeat(32), metaVersion: 0 }),
    );
    expect(decodeChatPayload(badKey)).toBeNull();
    expect(decodeChatPayload(badVer)).toBeNull();
  });

  it('round-trips a valid group_system payload', () => {
    const payload: GroupSystemPayload = {
      type: 'group_system',
      messageId: 'sys-1',
      sentAt: 1700000000000,
      senderAccountId: 'acc-alice',
      systemEvent: {
        kind: 'member_removed',
        actorAccountId: 'acc-alice',
        targetAccountIds: ['acc-charlie'],
      },
    };
    const decoded = decodeChatPayload(encodeChatPayload(payload));
    expect(decoded).toEqual(payload);
  });

  it('rejects malformed group_system payloads (unknown kind or missing actorAccountId)', () => {
    const badKind = new TextEncoder().encode(
      JSON.stringify({
        type: 'group_system',
        messageId: 'sys-2',
        sentAt: 1000,
        systemEvent: { kind: 'bogus_kind', actorAccountId: 'acc-alice' },
      }),
    );
    const missingActor = new TextEncoder().encode(
      JSON.stringify({
        type: 'group_system',
        messageId: 'sys-3',
        sentAt: 1000,
        systemEvent: { kind: 'created', actorAccountId: '' },
      }),
    );
    expect(decodeChatPayload(badKind)).toBeNull();
    expect(decodeChatPayload(missingActor)).toBeNull();
  });
});

describe('profile names in the chat payload codec', () => {
  it('round-trips a valid profile payload', () => {
    const payload: ProfilePayload = { type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' };
    expect(decodeChatPayload(encodeChatPayload(payload))).toEqual(payload);
  });

  it('trims the name of a received profile payload', () => {
    const decoded = decodeChatPayload(enc({ type: 'profile', senderAccountId: 'acc-alice', name: '  Alice \n' }));
    expect(decoded).toEqual({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' });
  });

  it('ignores a profile payload whose name is empty, too long, has control characters or is not a string', () => {
    const base = { type: 'profile', senderAccountId: 'acc-alice' };
    expect(decodeChatPayload(enc({ ...base, name: '   ' }))).toBeNull();
    expect(decodeChatPayload(enc({ ...base, name: 'a'.repeat(41) }))).toBeNull();
    expect(decodeChatPayload(enc({ ...base, name: 'Al\u0007ice' }))).toBeNull();
    expect(decodeChatPayload(enc({ ...base, name: 42 }))).toBeNull();
    expect(decodeChatPayload(enc({ ...base }))).toBeNull();
  });

  it('ignores a profile payload without a sender account id', () => {
    expect(decodeChatPayload(enc({ type: 'profile', name: 'Alice' }))).toBeNull();
    expect(decodeChatPayload(enc({ type: 'profile', senderAccountId: '', name: 'Alice' }))).toBeNull();
  });

  it('keeps a text payload and its sender name', () => {
    const payload = { type: 'text', messageId: 'm1', body: 'hi', sentAt: 1000, senderAccountId: 'acc-alice', senderName: 'Alice' };
    expect(decodeChatPayload(enc(payload))).toEqual(payload);
  });

  it('drops an invalid sender name from a text payload but keeps the message', () => {
    const base = { type: 'text', messageId: 'm1', body: 'hi', sentAt: 1000, senderAccountId: 'acc-alice' };
    for (const senderName of ['', 'a'.repeat(41), 'x\u0000y', 7]) {
      expect(decodeChatPayload(enc({ ...base, senderName }))).toEqual(base);
    }
  });

  it('keeps a media payload and its sender name, and drops an invalid one', () => {
    const media = {
      mediaKind: 'image',
      blobId: 'blob-1',
      blobKeyBase64: 'a2V5',
      saltBase64: 'c2FsdA==',
      ciphertextSha256Hex: 'ab'.repeat(32),
      ciphertextSize: 100,
      chunkSize: 64,
      mimeType: 'image/jpeg',
      fileName: 'p.jpg',
      byteSize: 90,
    };
    const base = { type: 'media', messageId: 'm2', media, sentAt: 1000 };
    const named = decodeChatPayload(enc({ ...base, senderName: ' Alice ' }));
    expect(named).toMatchObject({ type: 'media', messageId: 'm2', senderName: 'Alice' });
    const bad = decodeChatPayload(enc({ ...base, senderName: '' }));
    expect(bad).toMatchObject({ type: 'media', messageId: 'm2' });
    expect(bad).not.toHaveProperty('senderName');
  });
});

describe('normalizeProfileName', () => {
  it('accepts names of 1 to 40 characters counted as code points', () => {
    expect(normalizeProfileName('A')).toBe('A');
    expect(normalizeProfileName('я'.repeat(40))).toBe('я'.repeat(40));
    expect(normalizeProfileName('😀'.repeat(40))).toBe('😀'.repeat(40));
    expect(normalizeProfileName('😀'.repeat(41))).toBeNull();
  });

  it('rejects non-strings, blank names and names with control characters', () => {
    expect(normalizeProfileName(undefined)).toBeNull();
    expect(normalizeProfileName(null)).toBeNull();
    expect(normalizeProfileName('')).toBeNull();
    expect(normalizeProfileName(' \t ')).toBeNull();
    expect(normalizeProfileName('a\tb')).toBeNull();
    expect(normalizeProfileName('a\u007fb')).toBeNull();
  });
});

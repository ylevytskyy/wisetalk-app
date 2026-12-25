import type { MediaClass } from '@wisetalk/client-api';
import type { MediaKind } from '@wisetalk/client-store';
import { MAX_THUMBNAIL_BASE64_LENGTH, MAX_WAVEFORM_BARS } from './payload';

export const MAX_SMALL_MEDIA_BYTES = 16 * 1024 * 1024;
export const MAX_LARGE_MEDIA_BYTES = 100 * 1024 * 1024;

export class MediaTooLargeError extends Error {
  override readonly name = 'MediaTooLargeError';

  constructor(
    readonly mediaKind: MediaKind,
    readonly byteSize: number,
    readonly maxBytes: number,
  ) {
    super(`Media ${mediaKind} size ${byteSize} exceeds cap ${maxBytes}`);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface MediaDraft {
  mediaKind: MediaKind;
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  caption?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  waveform?: number[];
  thumbnailBase64?: string;
}

export interface ProcessedMediaDraft extends MediaDraft {
  mediaClass: MediaClass;
  byteSize: number;
}

export interface MediaPreprocessAdapter {
  processImage?(
    draft: MediaDraft,
  ): Promise<Partial<Pick<MediaDraft, 'bytes' | 'mimeType' | 'width' | 'height' | 'thumbnailBase64'>>>;
  processVideo?(
    draft: MediaDraft,
  ): Promise<Partial<Pick<MediaDraft, 'width' | 'height' | 'durationMs' | 'thumbnailBase64'>>>;
  processVoice?(draft: MediaDraft): Promise<Partial<Pick<MediaDraft, 'durationMs' | 'waveform'>>>;
}

export function mediaClassForKind(kind: MediaKind): MediaClass {
  return kind === 'image' || kind === 'voice' ? 'small' : 'large';
}

export function maxPlaintextBytesForKind(kind: MediaKind): number {
  return mediaClassForKind(kind) === 'small' ? MAX_SMALL_MEDIA_BYTES : MAX_LARGE_MEDIA_BYTES;
}

/**
 * Pure JPEG metadata stripper: removes APP1 (EXIF/XMP), APP2–APP15, and COM (0xFE) segments
 * while preserving SOI, APP0 (JFIF), quantization/Huffman/frame tables, and SOS scan data.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return bytes;
  }

  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;

  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      kept.push(bytes.subarray(offset));
      break;
    }

    // Skip fill 0xFF bytes before marker code.
    let markerPos = offset + 1;
    while (markerPos < bytes.byteLength && bytes[markerPos] === 0xff) {
      markerPos += 1;
    }
    if (markerPos >= bytes.byteLength) {
      kept.push(bytes.subarray(offset));
      break;
    }

    const marker = bytes[markerPos];
    // Start of Scan (0xDA) or End of Image (0xD9): keep remainder verbatim.
    if (marker === 0xda || marker === 0xd9) {
      kept.push(bytes.subarray(offset));
      break;
    }

    // Standalone markers without payload length (RST0..RST7, TEM).
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      kept.push(bytes.subarray(offset, markerPos + 1));
      offset = markerPos + 1;
      continue;
    }

    if (markerPos + 2 >= bytes.byteLength) {
      kept.push(bytes.subarray(offset));
      break;
    }

    const segLength = (bytes[markerPos + 1] << 8) | bytes[markerPos + 2];
    const segEnd = markerPos + 1 + segLength;
    if (segLength < 2 || segEnd > bytes.byteLength) {
      kept.push(bytes.subarray(offset));
      break;
    }

    // Strip APP1..APP15 (0xE1..0xEF) and COM (0xFE) segments.
    const isMetadataSegment = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadataSegment) {
      kept.push(bytes.subarray(offset, segEnd));
    }
    offset = segEnd;
  }

  let total = 0;
  for (const part of kept) total += part.byteLength;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of kept) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

export function normalizeWaveform(waveform: readonly number[], maxBars = MAX_WAVEFORM_BARS): number[] {
  const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  if (waveform.length <= maxBars) {
    return waveform.map(clamp);
  }
  const out: number[] = [];
  for (let i = 0; i < maxBars; i += 1) {
    const start = Math.floor((i * waveform.length) / maxBars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * waveform.length) / maxBars));
    let sum = 0;
    for (let j = start; j < end; j += 1) {
      sum += clamp(waveform[j]);
    }
    out.push(clamp(sum / (end - start)));
  }
  return out;
}

export async function preprocessMediaDraft(
  draft: MediaDraft,
  adapter?: MediaPreprocessAdapter,
): Promise<ProcessedMediaDraft> {
  let working: MediaDraft = { ...draft };

  if (draft.mediaKind === 'image' && adapter?.processImage) {
    const patch = await adapter.processImage(working);
    working = { ...working, ...patch };
  } else if (draft.mediaKind === 'video' && adapter?.processVideo) {
    const patch = await adapter.processVideo(working);
    working = { ...working, ...patch };
  } else if (draft.mediaKind === 'voice' && adapter?.processVoice) {
    const patch = await adapter.processVoice(working);
    working = { ...working, ...patch };
  }

  // Always guarantee JPEG EXIF/APP1 stripping even without a platform canvas/manipulator adapter.
  if (
    working.mediaKind === 'image' &&
    (working.mimeType === 'image/jpeg' ||
      working.mimeType === 'image/jpg' ||
      (working.bytes.byteLength >= 2 && working.bytes[0] === 0xff && working.bytes[1] === 0xd8))
  ) {
    working = { ...working, bytes: stripJpegMetadata(working.bytes) };
  }

  const mediaClass = mediaClassForKind(working.mediaKind);
  const maxBytes = maxPlaintextBytesForKind(working.mediaKind);
  if (working.bytes.byteLength > maxBytes) {
    throw new MediaTooLargeError(working.mediaKind, working.bytes.byteLength, maxBytes);
  }

  const normalizedWaveform =
    working.waveform !== undefined && working.waveform.length > 0 ? normalizeWaveform(working.waveform) : undefined;

  const validThumbnail =
    working.thumbnailBase64 !== undefined &&
    working.thumbnailBase64.length > 0 &&
    working.thumbnailBase64.length <= MAX_THUMBNAIL_BASE64_LENGTH
      ? working.thumbnailBase64
      : undefined;

  return {
    mediaKind: working.mediaKind,
    bytes: working.bytes,
    mimeType: working.mimeType,
    fileName: working.fileName,
    ...(working.caption !== undefined ? { caption: working.caption } : {}),
    ...(working.width !== undefined ? { width: working.width } : {}),
    ...(working.height !== undefined ? { height: working.height } : {}),
    ...(working.durationMs !== undefined ? { durationMs: working.durationMs } : {}),
    ...(normalizedWaveform !== undefined ? { waveform: normalizedWaveform } : {}),
    ...(validThumbnail !== undefined ? { thumbnailBase64: validThumbnail } : {}),
    mediaClass,
    byteSize: working.bytes.byteLength,
  };
}

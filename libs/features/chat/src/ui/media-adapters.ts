import type { MediaKind } from '@wisetalk/client-store';

import { toBase64 } from '../encoding';
import { stripJpegMetadata, type MediaPreprocessAdapter } from '../media/preprocess';

export interface PickedMediaFile {
  mediaKind: MediaKind;
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  durationMs?: number;
  waveform?: number[];
}

export interface VoiceRecorderHandle {
  stop(): Promise<PickedMediaFile | null>;
  cancel(): Promise<void>;
}

export interface VoiceRecorderAdapter {
  start(onAmplitude?: (amplitude: number) => void): Promise<VoiceRecorderHandle>;
}

export interface MediaAdapters {
  pickMedia(kind: MediaKind): Promise<PickedMediaFile | null>;
  createBlobObjectUrl(bytes: Uint8Array, mimeType: string): string;
  revokeBlobObjectUrl(url: string): void;
  saveBlobToDevice(bytes: Uint8Array, mimeType: string, fileName: string): Promise<void>;
  createWebMediaPreprocessor(): MediaPreprocessAdapter;
  createVoiceRecorder(): VoiceRecorderAdapter;
}

/** Creates a minimal valid silent PCM WAV buffer for headless/test voice recording fallback. */
export function createFallbackVoiceWav(durationMs: number): Uint8Array {
  const sampleRate = 8000;
  const clampedMs = Math.max(250, Math.min(durationMs, 10_000));
  const numSamples = Math.floor((sampleRate * clampedMs) / 1000);
  const dataSize = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  return new Uint8Array(buf);
}

export function createBlobObjectUrl(bytes: Uint8Array, mimeType: string): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return URL.createObjectURL(new Blob([copy], { type: mimeType }));
  }
  return `data:${mimeType};base64,${toBase64(bytes)}`;
}

export function revokeBlobObjectUrl(url: string): void {
  if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

export async function pickMedia(_kind: MediaKind): Promise<PickedMediaFile | null> {
  return null;
}

export async function saveBlobToDevice(_bytes: Uint8Array, _mimeType: string, _fileName: string): Promise<void> {
  // No-op in headless fallback.
}

export function createWebMediaPreprocessor(): MediaPreprocessAdapter {
  return {
    async processImage(draft) {
      return { bytes: stripJpegMetadata(draft.bytes) };
    },
  };
}

export function createVoiceRecorder(): VoiceRecorderAdapter {
  return {
    async start(onAmplitude) {
      const startedAt = Date.now();
      const samples: number[] = [];
      const timer = setInterval(() => {
        const amp = 0.35 + ((samples.length * 17) % 55) / 100;
        samples.push(amp);
        onAmplitude?.(amp);
      }, 150);

      let stopped = false;
      return {
        async stop() {
          if (stopped) return null;
          stopped = true;
          clearInterval(timer);
          const durationMs = Math.max(500, Date.now() - startedAt);
          return {
            mediaKind: 'voice',
            bytes: createFallbackVoiceWav(durationMs),
            mimeType: 'audio/wav',
            fileName: `voice-${startedAt}.wav`,
            durationMs,
            waveform: samples.length > 0 ? samples : [0.3, 0.6, 0.4, 0.8, 0.5],
          };
        },
        async cancel() {
          if (stopped) return;
          stopped = true;
          clearInterval(timer);
        },
      };
    },
  };
}

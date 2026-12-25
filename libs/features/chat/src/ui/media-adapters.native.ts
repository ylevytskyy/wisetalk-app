import type { MediaKind } from '@wisetalk/client-store';

import { toBase64 } from '../encoding';
import { stripJpegMetadata, type MediaPreprocessAdapter } from '../media/preprocess';
import type { PickedMediaFile, VoiceRecorderAdapter } from './media-adapters';

export interface NativeMediaHooks {
  pickMedia?: (kind: MediaKind) => Promise<PickedMediaFile | null>;
  saveBlobToDevice?: (bytes: Uint8Array, mimeType: string, fileName: string) => Promise<void>;
  createVoiceRecorder?: () => VoiceRecorderAdapter;
}

let registeredHooks: NativeMediaHooks = {};

/** Registers platform-specific native media hooks (picker, saver, recorder) from the host app. */
export function registerNativeMediaHooks(hooks: NativeMediaHooks): void {
  registeredHooks = { ...hooks };
}

export function createBlobObjectUrl(bytes: Uint8Array, mimeType: string): string {
  return `data:${mimeType};base64,${toBase64(bytes)}`;
}

export function revokeBlobObjectUrl(_url: string): void {
  // Data URIs on native do not allocate browser object URLs.
}

export async function pickMedia(kind: MediaKind): Promise<PickedMediaFile | null> {
  if (registeredHooks.pickMedia) {
    return registeredHooks.pickMedia(kind);
  }
  return null;
}

export async function saveBlobToDevice(bytes: Uint8Array, mimeType: string, fileName: string): Promise<void> {
  if (registeredHooks.saveBlobToDevice) {
    await registeredHooks.saveBlobToDevice(bytes, mimeType, fileName);
  }
}

export function createWebMediaPreprocessor(): MediaPreprocessAdapter {
  return {
    async processImage(draft) {
      return { bytes: stripJpegMetadata(draft.bytes) };
    },
  };
}

export function createVoiceRecorder(): VoiceRecorderAdapter {
  if (registeredHooks.createVoiceRecorder) {
    return registeredHooks.createVoiceRecorder();
  }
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
            bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
            mimeType: 'audio/m4a',
            fileName: `voice-${startedAt}.m4a`,
            durationMs,
            waveform: samples.length > 0 ? samples : [0.3, 0.6, 0.5, 0.8],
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

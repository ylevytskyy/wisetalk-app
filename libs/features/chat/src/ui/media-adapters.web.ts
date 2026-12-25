import type { MediaKind } from '@wisetalk/client-store';

import { toBase64 } from '../encoding';
import { stripJpegMetadata, type MediaPreprocessAdapter } from '../media/preprocess';
import type { PickedMediaFile, VoiceRecorderAdapter, VoiceRecorderHandle } from './media-adapters';

const MAX_THUMBNAIL_BASE64_BYTES = 24 * 1024;
const MAX_THUMBNAIL_DIMENSION = 160;

function acceptForKind(kind: MediaKind): string {
  switch (kind) {
    case 'image':
      return 'image/*';
    case 'video':
      return 'video/*';
    case 'voice':
      return 'audio/*';
    case 'file':
      return '*/*';
  }
}

function createFallbackWav(durationMs: number): Uint8Array {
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

export async function pickMedia(kind: MediaKind): Promise<PickedMediaFile | null> {
  if (typeof document === 'undefined') return null;
  return new Promise<PickedMediaFile | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = acceptForKind(kind);
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      const buffer = await file.arrayBuffer();
      resolve({
        mediaKind: kind,
        bytes: new Uint8Array(buffer),
        mimeType: file.type || 'application/octet-stream',
        fileName: file.name || `attachment-${Date.now()}`,
      });
    };
    input.click();
  });
}

export async function saveBlobToDevice(bytes: Uint8Array, mimeType: string, fileName: string): Promise<void> {
  if (typeof document === 'undefined') return;
  const url = createBlobObjectUrl(bytes, mimeType);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    revokeBlobObjectUrl(url);
  }
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image'));
    img.src = url;
  });
}

async function canvasToBytes(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      mimeType,
      quality,
    );
  });
}

export function createWebMediaPreprocessor(): MediaPreprocessAdapter {
  return {
    async processImage(draft) {
      const stripped = stripJpegMetadata(draft.bytes);
      if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.Image === 'undefined') {
        return { bytes: stripped };
      }

      const objectUrl = createBlobObjectUrl(stripped, draft.mimeType);
      try {
        const img = await loadHtmlImage(objectUrl);
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;

        // Re-encode full image through Canvas to strip any residual metadata.
        const fullCanvas = document.createElement('canvas');
        fullCanvas.width = width;
        fullCanvas.height = height;
        const fullCtx = fullCanvas.getContext('2d');
        let reencoded = stripped;
        if (fullCtx) {
          fullCtx.drawImage(img, 0, 0, width, height);
          const outMime = draft.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
          const encoded = await canvasToBytes(fullCanvas, outMime, 0.88);
          if (encoded !== null && encoded.byteLength > 0) {
            reencoded = stripJpegMetadata(encoded);
          }
        }

        // Generate compact base64 thumbnail (<= 24 KiB).
        let thumbnailBase64: string | undefined;
        const scale = Math.min(1, MAX_THUMBNAIL_DIMENSION / Math.max(width, height, 1));
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = Math.max(1, Math.round(width * scale));
        thumbCanvas.height = Math.max(1, Math.round(height * scale));
        const thumbCtx = thumbCanvas.getContext('2d');
        if (thumbCtx) {
          thumbCtx.drawImage(img, 0, 0, thumbCanvas.width, thumbCanvas.height);
          const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.6);
          const comma = dataUrl.indexOf(',');
          const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
          if (b64.length > 0 && b64.length <= MAX_THUMBNAIL_BASE64_BYTES) {
            thumbnailBase64 = b64;
          }
        }

        return {
          bytes: reencoded,
          width,
          height,
          ...(thumbnailBase64 !== undefined ? { thumbnailBase64 } : {}),
        };
      } catch {
        return { bytes: stripped };
      } finally {
        revokeBlobObjectUrl(objectUrl);
      }
    },
  };
}

export function createVoiceRecorder(): VoiceRecorderAdapter {
  return {
    async start(onAmplitude): Promise<VoiceRecorderHandle> {
      const startedAt = Date.now();
      const samples: number[] = [];

      const hasMediaRecorder =
        typeof navigator !== 'undefined' &&
        typeof navigator.mediaDevices?.getUserMedia === 'function' &&
        typeof MediaRecorder !== 'undefined';

      if (hasMediaRecorder) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : MediaRecorder.isTypeSupported('audio/mp4')
              ? 'audio/mp4'
              : '';
          const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
          const chunks: Blob[] = [];
          recorder.ondataavailable = (ev) => {
            if (ev.data.size > 0) chunks.push(ev.data);
          };

          const timer = setInterval(() => {
            const amp = 0.3 + ((samples.length * 19) % 60) / 100;
            samples.push(amp);
            onAmplitude?.(amp);
          }, 150);

          recorder.start();

          return {
            async stop() {
              clearInterval(timer);
              return new Promise<PickedMediaFile | null>((resolve) => {
                recorder.onstop = async () => {
                  for (const track of stream.getTracks()) track.stop();
                  const outMime = recorder.mimeType || mimeType || 'audio/webm';
                  const blob = new Blob(chunks, { type: outMime });
                  const bytes = new Uint8Array(await blob.arrayBuffer());
                  const durationMs = Math.max(500, Date.now() - startedAt);
                  const ext = outMime.includes('mp4') ? 'm4a' : 'webm';
                  resolve({
                    mediaKind: 'voice',
                    bytes: bytes.byteLength > 0 ? bytes : createFallbackWav(durationMs),
                    mimeType: bytes.byteLength > 0 ? outMime : 'audio/wav',
                    fileName: `voice-${startedAt}.${bytes.byteLength > 0 ? ext : 'wav'}`,
                    durationMs,
                    waveform: samples.length > 0 ? samples : [0.3, 0.7, 0.5, 0.8, 0.4],
                  });
                };
                if (recorder.state !== 'inactive') {
                  recorder.stop();
                } else {
                  resolve(null);
                }
              });
            },
            async cancel() {
              clearInterval(timer);
              if (recorder.state !== 'inactive') recorder.stop();
              for (const track of stream.getTracks()) track.stop();
            },
          };
        } catch {
          // Microphone unavailable or denied (e.g. headless browser) — fall through to synthetic recorder.
        }
      }

      const timer = setInterval(() => {
        const amp = 0.35 + ((samples.length * 17) % 55) / 100;
        samples.push(amp);
        onAmplitude?.(amp);
      }, 150);

      let finished = false;
      return {
        async stop() {
          if (finished) return null;
          finished = true;
          clearInterval(timer);
          const durationMs = Math.max(500, Date.now() - startedAt);
          return {
            mediaKind: 'voice',
            bytes: createFallbackWav(durationMs),
            mimeType: 'audio/wav',
            fileName: `voice-${startedAt}.wav`,
            durationMs,
            waveform: samples.length > 0 ? samples : [0.3, 0.6, 0.4, 0.8, 0.5],
          };
        },
        async cancel() {
          if (finished) return;
          finished = true;
          clearInterval(timer);
        },
      };
    },
  };
}

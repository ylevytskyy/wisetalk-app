import { MediaTooLargeError } from '../media/preprocess';
import { formatMediaBytes, formatMediaDuration, formatMediaMeta, mapMediaErrorToKey } from './format-media';
import {
  createBlobObjectUrl,
  createVoiceRecorder,
  createWebMediaPreprocessor,
  revokeBlobObjectUrl,
} from './media-adapters.web';

describe('format-media helpers', () => {
  it('formats byte sizes and durations cleanly', () => {
    expect(formatMediaBytes(512)).toBe('512 B');
    expect(formatMediaBytes(2048)).toBe('2.0 KB');
    expect(formatMediaBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatMediaDuration(0)).toBe('0:00');
    expect(formatMediaDuration(14_000)).toBe('0:14');
    expect(formatMediaDuration(75_000)).toBe('1:15');
    expect(formatMediaMeta(2048, 14_000)).toBe('2.0 KB · 0:14');
  });

  it('maps server error codes and client errors to i18n keys', () => {
    expect(mapMediaErrorToKey(new MediaTooLargeError('image', 20_000_000, 16_000_000))).toBe('media.errorTooLarge');
    expect(mapMediaErrorToKey(Object.assign(new Error('too big'), { code: 'BLOB_TOO_LARGE' }))).toBe(
      'media.errorTooLarge',
    );
    expect(mapMediaErrorToKey(Object.assign(new Error('quota'), { code: 'QUOTA_EXCEEDED' }))).toBe(
      'media.errorQuotaExceeded',
    );
    expect(mapMediaErrorToKey(Object.assign(new Error('forbidden'), { code: 'NOT_A_MEMBER' }))).toBe(
      'media.errorNotAMember',
    );
    expect(
      mapMediaErrorToKey(Object.assign(new Error('digest mismatch'), { name: 'MediaIntegrityError' })),
    ).toBe('media.errorIntegrity');
    expect(mapMediaErrorToKey(new Error('unknown'))).toBe('media.errorGeneric');
  });
});

describe('media-adapters.web', () => {
  it('creates and revokes blob URLs when URL.createObjectURL is present', () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createMock = jest.fn(() => 'blob:https://wisetalk.test/123');
    const revokeMock = jest.fn();
    URL.createObjectURL = createMock;
    URL.revokeObjectURL = revokeMock;

    try {
      const url = createBlobObjectUrl(new Uint8Array([1, 2, 3]), 'image/png');
      expect(url).toBe('blob:https://wisetalk.test/123');
      expect(createMock).toHaveBeenCalledTimes(1);

      revokeBlobObjectUrl(url);
      expect(revokeMock).toHaveBeenCalledWith('blob:https://wisetalk.test/123');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('strips JPEG APP1 EXIF metadata in web image preprocessor', async () => {
    const exifPayload = new TextEncoder().encode('Exif\0\0GPS_SECRET');
    const segLen = exifPayload.byteLength + 2;
    const jpegWithExif = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe1,
      (segLen >> 8) & 0xff,
      segLen & 0xff,
      ...exifPayload,
      0xff,
      0xda,
      0x00,
      0x02,
      0x11,
      0x22,
      0xff,
      0xd9,
    ]);

    const preprocessor = createWebMediaPreprocessor();
    const res = await preprocessor.processImage?.({
      mediaKind: 'image',
      bytes: jpegWithExif,
      mimeType: 'image/jpeg',
      fileName: 'photo.jpg',
    });

    expect(res?.bytes).toBeDefined();
    const text = new TextDecoder().decode(res?.bytes);
    expect(text).not.toContain('GPS_SECRET');
  });

  it('records fallback WAV voice note when MediaRecorder is unavailable', async () => {
    const recorder = createVoiceRecorder();
    const handle = await recorder.start();
    const file = await handle.stop();

    expect(file).not.toBeNull();
    expect(file?.mediaKind).toBe('voice');
    expect(file?.mimeType).toBe('audio/wav');
    expect(file?.bytes.byteLength).toBeGreaterThan(44);
    expect(file?.waveform?.length).toBeGreaterThan(0);
  });
});

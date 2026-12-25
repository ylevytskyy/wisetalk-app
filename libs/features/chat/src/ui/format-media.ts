import type { ChatTranslationKey } from '../i18n';
import { MediaTooLargeError } from '../media/preprocess';

export function formatMediaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

export function formatMediaDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatMediaMeta(byteSize: number, durationMs?: number): string {
  const size = formatMediaBytes(byteSize);
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
    return `${size} · ${formatMediaDuration(durationMs)}`;
  }
  return size;
}

/** Maps a media transfer or validation error to a localized chat i18n key. */
export function mapMediaErrorToKey(err: unknown): ChatTranslationKey {
  if (err instanceof MediaTooLargeError) return 'media.errorTooLarge';
  const code =
    typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined;
  const name = err instanceof Error ? err.name : undefined;
  const message = err instanceof Error ? err.message : '';

  if (code === 'BLOB_TOO_LARGE' || message.includes('BLOB_TOO_LARGE')) return 'media.errorTooLarge';
  if (code === 'QUOTA_EXCEEDED' || message.includes('QUOTA_EXCEEDED')) return 'media.errorQuotaExceeded';
  if (code === 'NOT_A_MEMBER' || message.includes('NOT_A_MEMBER')) return 'media.errorNotAMember';
  if (name === 'MediaIntegrityError' || message.includes('MediaIntegrityError')) return 'media.errorIntegrity';
  return 'media.errorGeneric';
}

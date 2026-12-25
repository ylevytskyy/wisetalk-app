import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';

export interface LiveKitConfig {
  /** Public WebSocket URL clients connect to (e.g. ws://127.0.0.1:4105 or wss://lk.example). */
  url: string;
  /** HTTP(S) URL for RoomServiceClient API calls; defaults to deriving http(s) from `url`. */
  apiUrl?: string;
  apiKey: string;
  apiSecret: string;
  /** Optional override for room deletion (used by unit/service tests). */
  roomDeleter?: (roomName: string) => Promise<void>;
  /** Optional override for participant eviction (used by unit/service tests). */
  participantRemover?: (roomName: string, identity: string) => Promise<void>;
}

export interface LiveKitGateway {
  readonly livekitUrl: string;
  mintToken(opts: { roomName: string; identity: string; ttlSeconds: number }): Promise<string>;
  deleteRoom(roomName: string): Promise<void>;
  removeParticipant(roomName: string, identity: string): Promise<void>;
}

function wsToHttpUrl(url: string): string {
  if (url.startsWith('wss://')) return `https://${url.slice('wss://'.length)}`;
  if (url.startsWith('ws://')) return `http://${url.slice('ws://'.length)}`;
  return url;
}

/**
 * Mints minimal-grant per-Device LiveKit room tokens (`roomJoin: true`, `roomCreate: false`,
 * `canPublish: true`, `canSubscribe: true`) and performs best-effort room eviction via
 * `RoomServiceClient.deleteRoom(roomName)`.
 */
export class LiveKitService implements LiveKitGateway {
  readonly livekitUrl: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly roomService: RoomServiceClient | undefined;
  private readonly roomDeleter: ((roomName: string) => Promise<void>) | undefined;
  private readonly participantRemover: ((roomName: string, identity: string) => Promise<void>) | undefined;

  constructor(config: LiveKitConfig) {
    this.livekitUrl = config.url;
    this.apiKey = config.apiKey;
    this.apiSecret = config.apiSecret;
    this.roomDeleter = config.roomDeleter;
    this.participantRemover = config.participantRemover;
    if (this.roomDeleter === undefined || this.participantRemover === undefined) {
      this.roomService = new RoomServiceClient(config.apiUrl ?? wsToHttpUrl(config.url), config.apiKey, config.apiSecret);
    }
  }

  async mintToken(opts: { roomName: string; identity: string; ttlSeconds: number }): Promise<string> {
    const token = new AccessToken(this.apiKey, this.apiSecret, {
      identity: opts.identity,
      ttl: opts.ttlSeconds,
    });
    token.addGrant({
      room: opts.roomName,
      roomJoin: true,
      roomCreate: false,
      canPublish: true,
      canSubscribe: true,
    });
    return await token.toJwt();
  }

  async deleteRoom(roomName: string): Promise<void> {
    try {
      if (this.roomDeleter !== undefined) {
        await this.roomDeleter(roomName);
      } else if (this.roomService !== undefined) {
        await this.roomService.deleteRoom(roomName);
      }
    } catch {
      // Room deletion is best-effort (room may not have been created yet or already closed).
    }
  }

  async removeParticipant(roomName: string, identity: string): Promise<void> {
    try {
      if (this.participantRemover !== undefined) {
        await this.participantRemover(roomName, identity);
      } else if (this.roomService !== undefined) {
        await this.roomService.removeParticipant(roomName, identity);
      }
    } catch {
      // Eviction is best-effort (participant may already have disconnected or room closed).
    }
  }
}

import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { Valkey } from '@wisetalk/server-kernel';
import { RealtimeMessagingClient } from '../messaging/messaging.client';
import { REALTIME_SUB_VALKEY, REALTIME_VALKEY } from '../realtime.config';

export const mailboxChannel = (deviceId: string): string => `mailbox:${deviceId}`;
export const typingChannel = (deviceId: string): string => `typing:${deviceId}`;

const RESUBSCRIBE_RETRY_MS = 1_000;
/** Channels per SUBSCRIBE when all of them are subscribed again: one replica can hold 100k channels. */
const RESUBSCRIBE_BATCH = 1_000;

export type ChannelHandler = (payload: string) => void;

export interface TypingPubSubMessage {
  conversationId: string;
  senderDeviceId: string;
  payload: string;
  sentAtMs: number;
}

/**
 * Multiplexes Valkey pub/sub subscriptions (`mailbox:<deviceId>`, `typing:<deviceId>`, `presence:<accountId>`)
 * over a single dedicated subscriber connection and forwards `envelope.ack` calls to `svc-messaging`.
 */
@Injectable()
export class DeliverySubscriber implements OnApplicationShutdown {
  private readonly log = new Logger('realtime-subscriber');
  private resubscribeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly handlers = new Map<string, Set<ChannelHandler>>();
  private readonly pendingSubs = new Map<string, Promise<void>>();

  constructor(
    @Inject(REALTIME_VALKEY) private readonly pubValkey: Valkey,
    @Inject(REALTIME_SUB_VALKEY) private readonly subValkey: Valkey,
    @Inject(RealtimeMessagingClient) private readonly messaging: RealtimeMessagingClient,
  ) {
    this.subValkey.on('message', (channel: string, message: string) => {
      const set = this.handlers.get(channel);
      if (set === undefined) return;
      for (const handler of set) {
        try {
          handler(message);
        } catch {
          // Isolate per-connection handler errors.
        }
      }
    });
    this.subValkey.on('ready', () => this.resubscribe());
  }

  /** A new Valkey connection starts without subscriptions: subscribes every channel in use, until that succeeds. */
  private resubscribe(): void {
    clearTimeout(this.resubscribeTimer);
    const channels = [...this.handlers.keys()];
    const batches: Promise<unknown>[] = [];
    for (let i = 0; i < channels.length; i += RESUBSCRIBE_BATCH) {
      batches.push(this.subValkey.subscribe(...channels.slice(i, i + RESUBSCRIBE_BATCH)));
    }
    Promise.all(batches).catch((err: unknown) => {
      this.log.warn(`resubscribe failed, retrying: ${err instanceof Error ? err.name : 'unknown error'}`);
      clearTimeout(this.resubscribeTimer);
      this.resubscribeTimer = setTimeout(() => this.resubscribe(), RESUBSCRIBE_RETRY_MS);
      this.resubscribeTimer.unref();
    });
  }

  async subscribe(channel: string, handler: ChannelHandler): Promise<void> {
    await this.subscribeMany([{ channel, handler }]);
  }

  /**
   * Registers multiple channel handlers and issues a single batched `SUBSCRIBE` command for all newly-observed channels,
   * while awaiting any in-flight subscribe promise for channels already being subscribed concurrently.
   */
  async subscribeMany(entries: ReadonlyArray<{ channel: string; handler: ChannelHandler }>): Promise<void> {
    const newChannels: string[] = [];
    const newSets = new Map<string, Set<ChannelHandler>>();
    const waitPromises: Promise<void>[] = [];

    for (const { channel, handler } of entries) {
      let set = this.handlers.get(channel);
      if (set === undefined) {
        set = new Set<ChannelHandler>();
        this.handlers.set(channel, set);
        newSets.set(channel, set);
        newChannels.push(channel);
      } else {
        const pending = this.pendingSubs.get(channel);
        if (pending !== undefined) waitPromises.push(pending);
      }
      set.add(handler);
    }

    if (newChannels.length > 0) {
      const subPromise = (async () => {
        await this.subValkey.subscribe(...newChannels);
      })();
      for (const ch of newChannels) this.pendingSubs.set(ch, subPromise);
      try {
        await subPromise;
      } catch (err) {
        // Forget these channels so the next subscribe sends SUBSCRIBE again. Everyone else in the set was waiting for this
        // same command and fails with it. A newer set for the channel belongs to a later subscribe and stays.
        for (const [channel, set] of newSets) {
          if (this.handlers.get(channel) === set) this.handlers.delete(channel);
        }
        throw err;
      } finally {
        for (const ch of newChannels) {
          if (this.pendingSubs.get(ch) === subPromise) this.pendingSubs.delete(ch);
        }
      }
    }

    if (waitPromises.length > 0) {
      await Promise.all(waitPromises);
    }
  }

  async unsubscribe(channel: string, handler: ChannelHandler): Promise<void> {
    await this.unsubscribeMany([{ channel, handler }]);
  }

  /** Removes multiple channel handlers and issues a single batched `UNSUBSCRIBE` command for channels with no remaining listeners. */
  async unsubscribeMany(entries: ReadonlyArray<{ channel: string; handler: ChannelHandler }>): Promise<void> {
    const emptyChannels: string[] = [];
    for (const { channel, handler } of entries) {
      const set = this.handlers.get(channel);
      if (set === undefined) continue;
      set.delete(handler);
      if (set.size === 0) {
        this.handlers.delete(channel);
        emptyChannels.push(channel);
      }
    }
    if (emptyChannels.length > 0) {
      await this.subValkey.unsubscribe(...emptyChannels);
    }
  }

  async ackEnvelopes(deviceId: string, envelopeIds: string[]): Promise<{ deletedCount: number }> {
    return await this.messaging.ackEnvelopes({ deviceId, envelopeIds });
  }

  /** Publishes an ephemeral E2EE typing frame to Valkey `typing:<deviceId>`. Dropped if peer is offline. */
  async publishTyping(recipientDeviceId: string, msg: TypingPubSubMessage): Promise<void> {
    await this.pubValkey.publish(typingChannel(recipientDeviceId), JSON.stringify(msg));
  }

  async onApplicationShutdown(): Promise<void> {
    clearTimeout(this.resubscribeTimer);
    this.handlers.clear();
  }
}

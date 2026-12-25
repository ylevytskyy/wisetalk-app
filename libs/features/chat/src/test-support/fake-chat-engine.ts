import type { PrivacySettings } from '@wisetalk/client-api';
import type { StoredConversation, StoredMessage } from '@wisetalk/client-store';

import type { DiscoveredContact } from '../contacts';
import type { ChatEngineLike } from '../context';
import type { ChatEngineSnapshot } from '../engine';

export interface FakeChatEngine extends ChatEngineLike {
  calls: {
    discoverContacts: string[][];
    startOrGetConversation: Array<{ peerAccountId: string; peerDeviceId: string; peerLabel?: string }>;
    sendText: Array<{ conversationId: string; body: string }>;
    markRead: Array<{ conversationId: string; messageIds: string[] }>;
    sendTyping: Array<{ conversationId: string; state: 'typing' | 'stopped' }>;
    setPrivacySettings: PrivacySettings[];
    subscribePresence: string[][];
    setProfileName: Array<string | null>;
  };
  setSnapshot(patch: Partial<ChatEngineSnapshot>): void;
}

export function createFakeChatEngine(
  initial: Partial<ChatEngineSnapshot> = {},
  overrides: Partial<ChatEngineLike> = {},
): FakeChatEngine {
  let snapshot: ChatEngineSnapshot = {
    connectionState: 'connected',
    conversations: [],
    messagesByConversation: {},
    typingByConversation: {},
    presenceByAccount: {},
    privacySettings: { readReceipts: true, presence: 'contacts' },
    profileNamesByAccount: {},
    ...initial,
  };
  const listeners = new Set<() => void>();
  const calls: FakeChatEngine['calls'] = {
    discoverContacts: [],
    startOrGetConversation: [],
    sendText: [],
    markRead: [],
    sendTyping: [],
    setPrivacySettings: [],
    subscribePresence: [],
    setProfileName: [],
  };
  let ownProfileName: string | null = null;

  const setSnapshot = (patch: Partial<ChatEngineSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  };

  return {
    calls,
    setSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    async discoverContacts(phones): Promise<DiscoveredContact[]> {
      calls.discoverContacts.push([...phones]);
      return [];
    },
    async startOrGetConversation(peerAccountId, peerDeviceId, peerLabel): Promise<StoredConversation> {
      calls.startOrGetConversation.push({ peerAccountId, peerDeviceId, peerLabel });
      const conv: StoredConversation = {
        conversationId: `conv-${peerAccountId}`,
        groupId: `conv-${peerAccountId}`,
        peerAccountId,
        peerDeviceId,
        ...(peerLabel !== undefined ? { peerDisplayName: peerLabel } : {}),
        lastMessageAt: 0,
        unreadCount: 0,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      };
      setSnapshot({ conversations: [conv, ...snapshot.conversations.filter((c) => c.conversationId !== conv.conversationId)] });
      return conv;
    },
    async sendText(conversationId, body): Promise<StoredMessage> {
      calls.sendText.push({ conversationId, body });
      const msg: StoredMessage = {
        messageId: `msg-${calls.sendText.length}`,
        conversationId,
        senderAccountId: 'acc-me',
        senderDeviceId: 'dev-me',
        body,
        sentAt: 1_700_000_000_000 + calls.sendText.length * 1000,
        receivedAt: 1_700_000_000_000 + calls.sendText.length * 1000,
        receiptStatus: 'sent',
        isOutgoing: true,
        envelopeId: `env-${calls.sendText.length}`,
      };
      const prev = snapshot.messagesByConversation[conversationId] ?? [];
      setSnapshot({
        messagesByConversation: {
          ...snapshot.messagesByConversation,
          [conversationId]: [...prev, msg],
        },
      });
      return msg;
    },
    async markRead(conversationId, messageIds): Promise<void> {
      calls.markRead.push({ conversationId, messageIds: [...messageIds] });
    },
    async sendTyping(conversationId, state = 'typing'): Promise<boolean> {
      calls.sendTyping.push({ conversationId, state });
      return true;
    },
    async getPrivacySettings(): Promise<PrivacySettings> {
      return snapshot.privacySettings;
    },
    async setPrivacySettings(settings): Promise<PrivacySettings> {
      calls.setPrivacySettings.push(settings);
      setSnapshot({ privacySettings: settings });
      return settings;
    },
    async getProfileName(): Promise<string | null> {
      return ownProfileName;
    },
    async setProfileName(name): Promise<string | null> {
      calls.setProfileName.push(name);
      ownProfileName = name === null || name.trim() === '' ? null : name.trim();
      return ownProfileName;
    },
    subscribePresence(accountIds): boolean {
      calls.subscribePresence.push([...accountIds]);
      return true;
    },
    ...overrides,
  };
}

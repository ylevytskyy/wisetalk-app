import { createAuthService, i18n, overrideAuthService } from '@wisetalk/features-auth';
import type { ChatEngineLike, ChatEngineSnapshot } from '@wisetalk/features-chat';
import { act, fireEvent } from '@testing-library/react-native';
import { renderRouter, screen, waitFor } from 'expo-router/testing-library';

import AppLayout from '../app/(app)/_layout';
import ChatRoute from '../app/(app)/chat/[id]';
import ContactsRoute from '../app/(app)/contacts';
import Home from '../app/(app)/home';
import SettingsRoute from '../app/(app)/settings';
import { overrideChatEngine } from '../config/chat';

const routes = {
  '(app)/_layout': AppLayout,
  '(app)/home': Home,
  '(app)/contacts': ContactsRoute,
  '(app)/settings': SettingsRoute,
  '(app)/chat/[id]': ChatRoute,
};

const SESSION = {
  accessToken: 'at',
  accessExpiresAt: 4_000_000_000,
  refreshToken: 'rt',
  refreshExpiresAt: 4_000_100_000,
};

function setupSignedInAuth() {
  const store = new Map<string, string>([
    ['refresh-token', 'rt-stored'],
    ['device', JSON.stringify({ accountId: 'acc-alice', deviceId: 'dev-alice', publicKey: '', secretKey: '' })],
  ]);
  overrideAuthService(
    createAuthService({
      api: {
        requestCode: async () => undefined,
        verify: async () => ({ accountId: 'acc-alice', deviceId: 'dev-alice', session: SESSION }),
        refresh: async () => SESSION,
        setPin: async () => undefined,
        verifyPin: async () => ({ pinRequired: false }),
      },
      keys: {
        publish: async () => ({ available: 100 }),
        count: async () => ({ available: 100, hasLastResort: true }),
        claim: async () => ({ package: Uint8Array.of(1), lastResort: false }),
      },
      notices: { list: async () => [], readFinal: async () => [] },
      crypto: {
        createKeyPackages: async () => [],
        createLastResortKeyPackage: async () => ({ bytes: Uint8Array.of(2), lastResort: true }),
        signPublish: async () => ({ deviceId: 'dev-alice', packages: [], lastResort: Uint8Array.of(2), signature: new Uint8Array(64) }),
        exportDeviceState: async () => Uint8Array.of(0),
        restoreDeviceState: async () => undefined,
      },
      secrets: {
        get: async (k) => store.get(k) ?? null,
        set: async (k, v) => void store.set(k, v),
        delete: async (k) => void store.delete(k),
      },
      mlsState: { save: async () => undefined, load: async () => null },
      wipeHistory: async () => undefined,
      generateDevice: async () => ({ publicKey: new Uint8Array(32).fill(1), secretKey: new Uint8Array(32).fill(2) }),
      deviceName: 'WiseTalk test',
      clientType: 'native',
    }),
  );
}

function createRouteFakeEngine(): ChatEngineLike {
  let snapshot: ChatEngineSnapshot = {
    connectionState: 'connected',
    conversations: [],
    messagesByConversation: {},
    typingByConversation: {},
    presenceByAccount: { 'acc-bob': { accountId: 'acc-bob', status: 'online' } },
    privacySettings: { readReceipts: true, presence: 'contacts' },
    transferProgressByMessageId: {},
    profileNamesByAccount: {},
  };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of [...listeners]) l();
  };
  return {
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    getSnapshot: () => snapshot,
    discoverContacts: async () => [{ phone: '+380501112233', accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    startOrGetConversation: async (peerAccountId, peerDeviceId, peerLabel) => {
      const conv = {
        conversationId: 'conv-bob',
        groupId: 'conv-bob',
        peerAccountId,
        peerDeviceId,
        peerDisplayName: peerLabel,
        lastMessageAt: 0,
        unreadCount: 0,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      };
      snapshot = { ...snapshot, conversations: [conv] };
      emit();
      return conv;
    },
    sendText: async (conversationId, body) => {
      const msg = {
        messageId: 'msg-1',
        conversationId,
        senderAccountId: 'acc-alice',
        senderDeviceId: 'dev-alice',
        body,
        sentAt: 1_700_000_100_000,
        receivedAt: 1_700_000_100_000,
        receiptStatus: 'sent' as const,
        isOutgoing: true,
        envelopeId: 'env-1',
      };
      snapshot = {
        ...snapshot,
        messagesByConversation: { ...snapshot.messagesByConversation, [conversationId]: [msg] },
      };
      emit();
      return msg;
    },
    sendMedia: async () => {
      throw new Error('not implemented in route fake');
    },
    retryMediaUpload: async () => undefined,
    cancelMediaUpload: async () => undefined,
    downloadMedia: async () => undefined,
    getCachedMedia: async () => null,
    markRead: async () => undefined,
    sendTyping: async () => true,
    getPrivacySettings: async () => snapshot.privacySettings,
    setPrivacySettings: async (settings) => {
      snapshot = { ...snapshot, privacySettings: settings };
      emit();
      return settings;
    },
    subscribePresence: () => true,
    getProfileName: async () => null,
    setProfileName: async () => null,
  };
}

beforeEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

afterEach(() => {
  overrideAuthService(undefined);
  overrideChatEngine(undefined);
});

describe('chat routes', () => {
  it('navigates from Home -> Contacts -> Chat -> Back -> Privacy Settings', async () => {
    setupSignedInAuth();
    overrideChatEngine(createRouteFakeEngine());
    const app = renderRouter(routes, { initialUrl: '/home' });

    expect(await screen.findByTestId('home-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('conversations-screen')).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId('nav-contacts'));
    expect(await screen.findByTestId('contacts-screen')).toBeOnTheScreen();

    fireEvent.changeText(screen.getByTestId('contacts-phone-input'), '+380501112233');
    fireEvent.press(screen.getByTestId('contacts-discover-btn'));
    fireEvent.press(await screen.findByTestId('contact-start-chat-acc-bob'));

    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/chat/conv-bob');
    expect(screen.getByTestId('chat-presence')).toHaveTextContent('Online');

    fireEvent.changeText(screen.getByLabelText('Message'), 'Hello E2EE');
    fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Hello E2EE')).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId('chat-back'));
    expect(await screen.findByTestId('conversations-screen')).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId('nav-settings'));
    expect(await screen.findByTestId('privacy-settings-screen')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('privacy-presence-toggle'));
    await waitFor(() => expect(screen.getByTestId('privacy-presence-toggle')).toHaveTextContent('Nobody'));
  });

  it('saves the profile name from Settings through the chat engine', async () => {
    setupSignedInAuth();
    const engine = createRouteFakeEngine();
    const setProfileName = jest.fn(async (name: string | null) => name);
    overrideChatEngine({ ...engine, setProfileName });
    renderRouter(routes, { initialUrl: '/settings' });

    fireEvent.changeText(await screen.findByTestId('profile-name-input'), ' Alice ');
    fireEvent.press(screen.getByTestId('profile-name-save'));
    await waitFor(() => expect(setProfileName).toHaveBeenCalledWith('Alice'));
    expect(await screen.findByTestId('profile-name-saved')).toBeOnTheScreen();
  });
});

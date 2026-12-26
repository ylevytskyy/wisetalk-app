import type { StoredConversation } from '@wisetalk/client-store';
import { createAuthService, i18n, overrideAuthService } from '@wisetalk/features-auth';
import type { ChatEngineLike, ChatEngineSnapshot } from '@wisetalk/features-chat';
import type { GroupsEngineLike } from '@wisetalk/features-groups';
import { act, fireEvent } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';

import AppLayout from '../app/(app)/_layout';
import ChatRoute from '../app/(app)/chat/[id]';
import JoinInviteRoute from '../app/(app)/g/[token]';
import GroupInfoRoute from '../app/(app)/groups/[id]/info';
import NewGroupRoute from '../app/(app)/groups/new';
import Home from '../app/(app)/home';
import { overrideChatEngine } from '../config/chat';
import { overrideGroupsEngine } from '../config/groups';

const routes = {
  '(app)/_layout': AppLayout,
  '(app)/home': Home,
  '(app)/chat/[id]': ChatRoute,
  '(app)/groups/new': NewGroupRoute,
  '(app)/groups/[id]/info': GroupInfoRoute,
  '(app)/g/[token]': JoinInviteRoute,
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
        signPublish: async () => ({
          deviceId: 'dev-alice',
          packages: [],
          lastResort: Uint8Array.of(2),
          signature: new Uint8Array(64),
        }),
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

function createEngines(opts: { profileNames?: Record<string, string>; bobLabel?: string | null; withGroup?: boolean } = {}) {
  const dmBob: StoredConversation = {
    conversationId: 'conv-bob',
    groupId: 'conv-bob',
    kind: 'dm',
    peerAccountId: 'acc-bob',
    peerDeviceId: 'dev-bob',
    ...(opts.bobLabel === null ? {} : { peerDisplayName: opts.bobLabel ?? 'Bob' }),
    lastMessageAt: 1_700_000_000_000,
    unreadCount: 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };

  let snapshot: ChatEngineSnapshot = {
    connectionState: 'connected',
    conversations: [dmBob],
    profileNamesByAccount: opts.profileNames ?? {},
    messagesByConversation: {},
    typingByConversation: {},
    presenceByAccount: {},
    privacySettings: { readReceipts: true, presence: 'contacts' },
    transferProgressByMessageId: {},
  };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of [...listeners]) l();
  };

  const chat: ChatEngineLike = {
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    getSnapshot: () => snapshot,
    discoverContacts: async () => [],
    startOrGetConversation: async () => dmBob,
    sendText: async () => {
      throw new Error('unused');
    },
    sendMedia: async () => {
      throw new Error('unused');
    },
    retryMediaUpload: async () => undefined,
    cancelMediaUpload: async () => undefined,
    downloadMedia: async () => undefined,
    getCachedMedia: async () => null,
    markRead: async () => undefined,
    sendTyping: async () => true,
    getPrivacySettings: async () => snapshot.privacySettings,
    setPrivacySettings: async (s) => s,
    subscribePresence: () => true,
    getProfileName: async () => null,
    setProfileName: async () => null,
  };

  const makeGroup = (title: string): StoredConversation => ({
    conversationId: 'grp-weekend',
    groupId: 'grp-weekend',
    kind: 'group',
    peerAccountId: '',
    peerDeviceId: '',
    lastMessageAt: 1_700_000_100_000,
    unreadCount: 0,
    createdAt: 1_700_000_100_000,
    updatedAt: 1_700_000_100_000,
    group: {
      title,
      metaVersion: 1,
      epoch: 1,
      myRole: 'ADMIN',
      removed: false,
      members: [
        { accountId: 'acc-alice', role: 'ADMIN', joinedAtMs: 1_700_000_100_000, devices: [] },
        { accountId: 'acc-bob', role: 'MEMBER', joinedAtMs: 1_700_000_100_100, devices: [] },
      ],
    },
  });

  const groups: GroupsEngineLike = {
    createGroup: async (input) => {
      const conv = makeGroup(input.title);
      snapshot = { ...snapshot, conversations: [conv, ...snapshot.conversations] };
      emit();
      return conv;
    },
    addMembers: async () => makeGroup('Weekend Trip'),
    removeMember: async () => makeGroup('Weekend Trip'),
    leaveGroup: async () => ({ promotedAdminAccountId: 'acc-bob', groupClosed: false }),
    setMemberRole: async () => makeGroup('Weekend Trip'),
    updateMetadata: async () => makeGroup('Weekend Trip'),
    createInviteLink: async () => ({
      inviteId: 'inv-1',
      token: 'tok-123',
      inviteUrl: 'https://wisetalk.wiseland.dev/g/tok-123#ERERERERERERERERERERERERERERERERERERERERERE',
      expiresAtMs: 0,
      maxUses: 0,
    }),
    revokeInviteLink: async () => makeGroup('Weekend Trip'),
    previewInviteLink: async () => ({
      conversationId: 'grp-weekend',
      title: 'Weekend Trip',
      metaVersion: 1,
      memberCount: 2,
      currentEpoch: 1,
      alreadyMember: false,
      groupInfoBase64: 'Z3JvdXBpbmZv',
    }),
    joinByInviteLink: async () => {
      const conv = makeGroup('Weekend Trip');
      snapshot = { ...snapshot, conversations: [conv, ...snapshot.conversations] };
      emit();
      return conv;
    },
    refreshGroup: async () => makeGroup('Weekend Trip'),
  };

  if (opts.withGroup === true) {
    snapshot = { ...snapshot, conversations: [makeGroup('Weekend Trip'), ...snapshot.conversations] };
  }

  return { chat, groups };
}

beforeEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

afterEach(() => {
  overrideAuthService(undefined);
  overrideChatEngine(undefined);
  overrideGroupsEngine(undefined);
});

describe('groups routes (people names)', () => {
  it('lists new-group candidates by profile name, then label, then "Unknown contact"', async () => {
    setupSignedInAuth();
    const named = createEngines({ profileNames: { 'acc-bob': 'Robert' } });
    overrideChatEngine(named.chat);
    overrideGroupsEngine(named.groups);
    const app = renderRouter(routes, { initialUrl: '/groups/new' });
    expect(await screen.findByTestId('create-group-contact-acc-bob')).toHaveTextContent(/Robert/);
    app.unmount();

    const labelled = createEngines();
    overrideChatEngine(labelled.chat);
    const second = renderRouter(routes, { initialUrl: '/groups/new' });
    expect(await screen.findByTestId('create-group-contact-acc-bob')).toHaveTextContent(/Bob/);
    second.unmount();

    const nameless = createEngines({ bobLabel: null });
    overrideChatEngine(nameless.chat);
    renderRouter(routes, { initialUrl: '/groups/new' });
    const row = await screen.findByTestId('create-group-contact-acc-bob');
    expect(row).toHaveTextContent(/Unknown contact/);
    expect(row).not.toHaveTextContent(/acc-bob/);
  });

  it('lists group info members by profile name, the signed-in user as "You", and "Unknown contact" for people nobody named', async () => {
    setupSignedInAuth();
    const { chat, groups } = createEngines({ profileNames: { 'acc-bob': 'Robert' }, withGroup: true });
    overrideChatEngine(chat);
    overrideGroupsEngine(groups);
    renderRouter(routes, { initialUrl: '/groups/grp-weekend/info' });
    expect(await screen.findByTestId('group-info-member-acc-bob')).toHaveTextContent(/Robert/);
    expect(screen.getByTestId('group-info-member-acc-alice')).toHaveTextContent(/You/);
    expect(screen.getByTestId('group-info-member-acc-alice')).not.toHaveTextContent(/Unknown contact/);
    expect(screen.queryByText(/acc-/)).toBeNull();
  });
});

describe('groups routes', () => {
  it('navigates Home -> New Group -> Group Chat -> Group Info -> Leave -> Home', async () => {
    setupSignedInAuth();
    const { chat, groups } = createEngines();
    overrideChatEngine(chat);
    overrideGroupsEngine(groups);

    const app = renderRouter(routes, { initialUrl: '/home' });

    fireEvent.press(await screen.findByTestId('new-group-button'));
    expect(await screen.findByTestId('create-group-screen')).toBeOnTheScreen();

    fireEvent.changeText(screen.getByTestId('create-group-title-input'), 'Weekend Trip');
    fireEvent.press(screen.getByTestId('create-group-contact-acc-bob'));
    fireEvent.press(screen.getByTestId('create-group-submit'));

    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/chat/grp-weekend');
    expect(screen.getByTestId('chat-call-audio')).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId('chat-group-header'));
    expect(await screen.findByTestId('group-info-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('group-info-title')).toHaveTextContent('Weekend Trip');

    fireEvent.press(screen.getByTestId('group-info-leave'));
    expect(await screen.findByTestId('conversations-screen')).toBeOnTheScreen();
  });

  it('previews and joins a group from /g/[token] invite route', async () => {
    setupSignedInAuth();
    const { chat, groups } = createEngines();
    overrideChatEngine(chat);
    overrideGroupsEngine(groups);

    const app = renderRouter(routes, {
      initialUrl: '/g/tok-123?metaKey=ERERERERERERERERERERERERERERERERERERERERERE',
    });

    expect(await screen.findByTestId('join-invite-title')).toHaveTextContent('Weekend Trip');
    fireEvent.press(screen.getByTestId('join-invite-submit'));

    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/chat/grp-weekend');
  });
});

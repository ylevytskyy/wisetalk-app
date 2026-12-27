import type { CallEngine } from '@wisetalk/client-calls';
import { createMessageStore, createMlsStateStore } from '@wisetalk/client-store';
import { i18n as authI18n, SignedInHome, useAuth, useAuthState, useRestoreSession } from '@wisetalk/features-auth';
import {
  ActiveCallScreen,
  CallProvider,
  IncomingCallOverlay,
  setCallsLanguage,
  type CallEngineLike,
} from '@wisetalk/features-calls';
import {
  ChatProvider,
  ConversationListScreen,
  setChatLanguage,
  type ChatEngine,
  type ChatEngineLike,
} from '@wisetalk/features-chat';
import { DevicesProvider, type DevicesEngine } from '@wisetalk/features-devices';
import {
  GroupsProvider,
  setGroupsLanguage,
  type GroupsEngine,
  type GroupsEngineLike,
} from '@wisetalk/features-groups';
import { Box, Stack as UiStack } from '@wisetalk/ui-primitives';
import { Redirect, Slot, Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useWindowDimensions } from 'react-native';

import '../../config/auth';
import { resolveCallParticipantName, resolveCallPeerName } from '../../config/call-names';
import { createMobileCallEngine, getCallEngineOverride, IDLE_CALL_ENGINE } from '../../config/calls';
import {
  createMobileChatEngine,
  createMobileMediaCache,
  createMobileRealtimeClient,
  getChatEngineOverride,
  IDLE_CHAT_ENGINE,
} from '../../config/chat';
import {
  consumePendingLinkHistory,
  createMobileDevicesEngine,
  IDLE_DEVICES_ENGINE,
} from '../../config/devices';
import { createMobileGroupsEngine, getGroupsEngineOverride, IDLE_GROUPS_ENGINE } from '../../config/groups';
import { startSystemCalls } from '../../config/system-calls';

const SPLIT_PANE_BREAKPOINT = 768;

/** Routes for a signed-in person; a signed-out visitor goes to the phone screen. */
export default function AppLayout() {
  useRestoreSession();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const auth = useAuth();
  const { status, accountId, deviceId } = useAuthState();
  const chatOverride = getChatEngineOverride();
  const callOverride = getCallEngineOverride();
  const groupsOverride = getGroupsEngineOverride();
  const [liveEngines, setLiveEngines] = useState<
    { chat: ChatEngine; call: CallEngine; groups: GroupsEngine; devices: DevicesEngine } | undefined
  >(undefined);

  useEffect(() => {
    const syncLanguage = (lng: string) => {
      const lang = lng.toLowerCase().startsWith('en') ? 'en' : 'uk';
      void setChatLanguage(lang);
      void setCallsLanguage(lang);
      void setGroupsLanguage(lang);
    };
    syncLanguage(authI18n.language);
    authI18n.on('languageChanged', syncLanguage);
    return () => {
      authI18n.off('languageChanged', syncLanguage);
    };
  }, []);

  const isSignedInWithDevice = status === 'signedIn' && accountId !== undefined && deviceId !== undefined;

  useEffect(() => {
    if (chatOverride !== undefined || !isSignedInWithDevice) {
      return;
    }

    let cancelled = false;
    let activeChat: ChatEngine | undefined;
    let activeCall: CallEngine | undefined;
    let activeGroups: GroupsEngine | undefined;
    let activeDevices: DevicesEngine | undefined;
    let activeSystemCalls: ReturnType<typeof startSystemCalls>;
    const getAccessToken = async () => {
      try {
        return await auth.getAccessToken();
      } catch (err) {
        if (
          typeof err === 'object' &&
          err !== null &&
          (err as { status?: unknown }).status === 401 &&
          (err as { code?: unknown }).code === 'DEVICE_REVOKED'
        ) {
          void activeDevices?.handleDeviceRevoked();
        }
        throw err;
      }
    };
    const sharedRealtime = createMobileRealtimeClient(getAccessToken);
    const sharedMlsStateStore = createMlsStateStore();
    const getOwnDeviceIds = async () => {
      if (activeDevices === undefined) return [];
      const list = await activeDevices.refreshDevices().catch(() => activeDevices?.getSnapshot().devices ?? []);
      return list.map((d) => d.deviceId);
    };

    void Promise.all([createMessageStore(), createMobileMediaCache()])
      .then(async ([sharedMessageStore, sharedMediaCache]) => {
        const chat = await createMobileChatEngine({
          accountId,
          deviceId,
          getAccessToken,
          realtime: sharedRealtime,
          messageStore: sharedMessageStore,
          mlsStateStore: sharedMlsStateStore,
          mediaCache: sharedMediaCache,
          onGroupCommitProcessed: (conversationId, result) =>
            result.removedSelf
              ? undefined
              : activeGroups?.refreshGroup(conversationId).then(
                  () => undefined,
                  () => undefined,
                ),
          onGroupMetaKeyReceived: (conversationId) =>
            activeGroups?.refreshGroup(conversationId).then(
              () => undefined,
              () => undefined,
            ),
          onGroupWelcomeReceived: (conversationId) =>
            activeGroups?.refreshGroup(conversationId).then(
              () => undefined,
              () => undefined,
            ),
          onGroupSystemEventReceived: (conversationId, event) => {
            if (
              event.kind === 'metadata_updated' ||
              event.kind === 'role_changed' ||
              event.kind === 'member_left' ||
              event.kind === 'member_joined_via_invite'
            ) {
              return activeGroups?.refreshGroup(conversationId).then(
                () => undefined,
                () => undefined,
              );
            }
            return undefined;
          },
          onMlsEpochAdvanced: (event) =>
            activeCall?.handleMlsEpochAdvanced(event).then(
              () => undefined,
              () => undefined,
            ),
          isGroupConversation: (conversationId) => activeGroups?.isGroupConversation(conversationId),
          getOwnDeviceIds,
        });
        if (cancelled) {
          chat.stop();
          return;
        }
        const groups = createMobileGroupsEngine({
          accountId,
          deviceId,
          getAccessToken,
          messageStore: sharedMessageStore,
          mlsStateStore: sharedMlsStateStore,
          syncMailbox: () => chat.drainMailbox(),
          onGroupChanged: (conv) => {
            void chat.reloadConversation(conv.conversationId).catch(() => undefined);
          },
          onMlsEpochAdvanced: (event) =>
            activeCall?.handleMlsEpochAdvanced(event).then(
              () => undefined,
              () => undefined,
            ),
          getOwnDeviceIds,
        });
        const call = createMobileCallEngine({
          deviceId,
          getAccessToken,
          realtime: sharedRealtime,
          chatEngine: chat,
          systemCallFor: (callId) => activeSystemCalls?.mediaFor(callId),
        });
        const devices = createMobileDevicesEngine({
          getAccessToken,
          messageStore: sharedMessageStore,
          mediaCache: sharedMediaCache,
          realtime: sharedRealtime,
          syncDelegate: {
            addOwnDevice: async (targetDeviceId) => {
              await chat.addOwnDeviceToDms(targetDeviceId);
              await groups.addOwnDeviceToAllGroups(targetDeviceId);
            },
            removeOwnDevice: async (targetDeviceId, identityPublicKey) => {
              await chat.removeOwnDeviceFromDms(targetDeviceId, identityPublicKey);
              await groups.removeOwnDeviceFromAllGroups(targetDeviceId, identityPublicKey);
            },
            reloadAllConversations: () => chat.reloadAllConversations(),
            adoptLinkedSession: (input) => auth.adoptLinkedSession(input),
            clearAuthSession: () => auth.clearSession(),
          },
        });
        devices.startRealtimeListeners();
        void devices.refreshDevices().catch(() => undefined);
        const pendingHistory = consumePendingLinkHistory();
        if (pendingHistory) {
          devices.startPendingHistorySync(pendingHistory.sessionId, pendingHistory.linkSecret);
        }
        activeChat = chat;
        activeCall = call;
        activeGroups = groups;
        activeDevices = devices;
        setLiveEngines({ chat, call, groups, devices });
        const ready = chat.start().catch(() => undefined);
        activeSystemCalls = startSystemCalls({ deviceId, engine: call, getAccessToken, ready });
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      activeDevices?.stopRealtimeListeners();
      activeSystemCalls?.dispose();
      activeCall?.dispose();
      activeGroups?.stop();
      activeChat?.stop();
      setLiveEngines(undefined);
    };
  }, [auth, chatOverride, isSignedInWithDevice, accountId, deviceId]);

  const chatEngine: ChatEngineLike =
    chatOverride ?? (isSignedInWithDevice ? liveEngines?.chat : undefined) ?? IDLE_CHAT_ENGINE;
  const callEngine: CallEngineLike =
    callOverride ?? (isSignedInWithDevice ? liveEngines?.call : undefined) ?? IDLE_CALL_ENGINE;
  const groupsEngine: GroupsEngineLike =
    groupsOverride ?? (isSignedInWithDevice ? liveEngines?.groups : undefined) ?? IDLE_GROUPS_ENGINE;
  const devicesEngine: DevicesEngine =
    (isSignedInWithDevice ? liveEngines?.devices : undefined) ?? IDLE_DEVICES_ENGINE;

  const resolvePeerName = useCallback(
    (conversationId: string | null, peerAccountId: string | null) => {
      const { conversations, profileNamesByAccount } = chatEngine.getSnapshot();
      return resolveCallPeerName(conversations, conversationId, peerAccountId, profileNamesByAccount);
    },
    [chatEngine],
  );

  const resolveParticipantName = useCallback(
    (conversationId: string | null, participantAccountId: string | null, participantDeviceId: string | null) => {
      const { conversations, profileNamesByAccount } = chatEngine.getSnapshot();
      return resolveCallParticipantName(
        conversations,
        profileNamesByAccount,
        conversationId,
        participantAccountId,
        participantDeviceId,
      );
    },
    [chatEngine],
  );

  if (status === 'loading') return null;
  if (status === 'signedOut') return <Redirect href="/phone" />;

  const isWide = width >= SPLIT_PANE_BREAKPOINT;

  return (
    <ChatProvider engine={chatEngine}>
      <GroupsProvider engine={groupsEngine}>
        <DevicesProvider engine={devicesEngine}>
          <CallProvider
            engine={callEngine}
            resolvePeerName={resolvePeerName}
            resolveParticipantName={resolveParticipantName}
          >
            {isWide ? (
              <UiStack testID="split-pane-layout" direction="row" tone="background" grow>
                <Box testID="split-pane-rail" style={{ width: 340 }}>
                  <ConversationListScreen
                    headerSlot={<SignedInHome />}
                    onOpenConversation={(id) => router.push({ pathname: '/chat/[id]', params: { id } })}
                    onOpenContacts={() => router.push('/contacts')}
                    onOpenSettings={() => router.push('/settings')}
                    onNewGroup={() => router.push('/groups/new')}
                  />
                </Box>
                <Box testID="split-pane-detail" grow>
                  <Slot />
                </Box>
              </UiStack>
            ) : (
              <Stack screenOptions={{ headerShown: false }} />
            )}
            <IncomingCallOverlay />
            <ActiveCallScreen />
          </CallProvider>
        </DevicesProvider>
      </GroupsProvider>
    </ChatProvider>
  );
}

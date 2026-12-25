import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react';

import type { ChatEngine, ChatEngineSnapshot } from './engine';

export type ChatEngineLike = Pick<
  ChatEngine,
  | 'subscribe'
  | 'getSnapshot'
  | 'discoverContacts'
  | 'startOrGetConversation'
  | 'sendText'
  | 'sendMedia'
  | 'retryMediaUpload'
  | 'cancelMediaUpload'
  | 'downloadMedia'
  | 'getCachedMedia'
  | 'markRead'
  | 'sendTyping'
  | 'getPrivacySettings'
  | 'setPrivacySettings'
  | 'subscribePresence'
  | 'getProfileName'
  | 'setProfileName'
>;

const ChatContext = createContext<ChatEngineLike | undefined>(undefined);

/** Provides a `ChatEngine` instance to chat, contacts, and privacy settings screens. */
export function ChatProvider({ engine, children }: { engine: ChatEngineLike; children: ReactNode }) {
  return <ChatContext.Provider value={engine}>{children}</ChatContext.Provider>;
}

/** Returns the active `ChatEngine` from `ChatProvider`. Throws if called outside a provider. */
export function useChatEngine(): ChatEngineLike {
  const engine = useContext(ChatContext);
  if (engine === undefined) {
    throw new Error('useChatEngine must be used inside a <ChatProvider>');
  }
  return engine;
}

/** Subscribes reactively to `ChatEngine`'s immutable snapshot via `useSyncExternalStore`. */
export function useChatSnapshot(): ChatEngineSnapshot {
  const engine = useChatEngine();
  const subscribe = useCallback((listener: () => void) => engine.subscribe(listener), [engine]);
  const getSnapshot = useCallback(() => engine.getSnapshot(), [engine]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

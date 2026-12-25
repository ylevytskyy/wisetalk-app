import { createContext, useContext, type ReactNode } from 'react';

import type { GroupsEngine } from './engine';

export type GroupsEngineLike = Pick<
  GroupsEngine,
  | 'createGroup'
  | 'addMembers'
  | 'removeMember'
  | 'leaveGroup'
  | 'setMemberRole'
  | 'updateMetadata'
  | 'createInviteLink'
  | 'revokeInviteLink'
  | 'previewInviteLink'
  | 'joinByInviteLink'
  | 'refreshGroup'
>;

const GroupsContext = createContext<GroupsEngineLike | undefined>(undefined);

/** Provides a `GroupsEngine` instance to group creation, group info, and invite-join screens. */
export function GroupsProvider({ engine, children }: { engine: GroupsEngineLike; children: ReactNode }) {
  return <GroupsContext.Provider value={engine}>{children}</GroupsContext.Provider>;
}

/** Returns the active `GroupsEngine` from `GroupsProvider`. Throws if called outside a provider. */
export function useGroupsEngine(): GroupsEngineLike {
  const engine = useContext(GroupsContext);
  if (engine === undefined) {
    throw new Error('useGroupsEngine must be used inside a <GroupsProvider>');
  }
  return engine;
}

/** Returns the active `GroupsEngine`, or `undefined` when rendered outside a `<GroupsProvider>`. */
export function useOptionalGroupsEngine(): GroupsEngineLike | undefined {
  return useContext(GroupsContext);
}

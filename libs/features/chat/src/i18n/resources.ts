/**
 * Shape of a chat language catalog. Both `uk` and `en` are typed with it so a missing key
 * is a compile-time error.
 */
export interface ChatResources {
  conversations: {
    title: string;
    emptyTitle: string;
    emptySubtitle: string;
    navContacts: string;
    navSettings: string;
    navNewGroup: string;
    noMessages: string;
    /** `{{count}}` is the number of members in the group. */
    groupMemberCount: string;
    groupFallbackTitle: string;
  };
  chat: {
    back: string;
    inputLabel: string;
    inputPlaceholder: string;
    sendLabel: string;
    emptyState: string;
    presenceOnline: string;
    /** `{{time}}` is the formatted coarse last-seen time. */
    presenceLastSeen: string;
    presenceOffline: string;
    presenceHidden: string;
    peerFallback: string;
    you: string;
    sendError: string;
    callAudio: string;
    callVideo: string;
    ongoingGroupCall: string;
    ongoingGroupCallParticipants: string;
    joinCall: string;
    /** `{{count}}` is the number of members in the group. */
    groupMemberCount: string;
    groupFallbackTitle: string;
    groupRemovedBanner: string;
    /** `{{name}}` is the display name of the single typing sender. */
    typingSingle: string;
    /** `{{names}}` is a comma-separated list of typing sender names. */
    typingMultiple: string;
    systemCreated: string;
    systemMembersAdded: string;
    systemMemberRemoved: string;
    systemMemberLeft: string;
    systemMemberJoinedInvite: string;
    systemRolePromoted: string;
    systemRoleDemoted: string;
    systemMetadataUpdated: string;
    systemMetadataTitleUpdated: string;
    systemInviteRevoked: string;
  };
  contacts: {
    title: string;
    subtitle: string;
    back: string;
    phoneLabel: string;
    phonePlaceholder: string;
    discoverButton: string;
    discoveringButton: string;
    importDeviceButton: string;
    emptyResult: string;
    startChat: string;
    invalidPhone: string;
    discoverError: string;
    deviceContactsUnavailable: string;
  };
  settings: {
    title: string;
    subtitle: string;
    back: string;
    readReceiptsTitle: string;
    readReceiptsDescription: string;
    readReceiptsOn: string;
    readReceiptsOff: string;
    presenceTitle: string;
    presenceDescription: string;
    presenceContacts: string;
    presenceNobody: string;
    saveError: string;
  };
  profile: {
    title: string;
    description: string;
    placeholder: string;
    save: string;
    saved: string;
    invalid: string;
    saveError: string;
  };
  media: {
    attachButton: string;
    attachImage: string;
    attachVideo: string;
    attachVoice: string;
    attachFile: string;
    pickerTitle: string;
    pickerClose: string;
    kindImage: string;
    kindVoice: string;
    kindVideo: string;
    kindFile: string;
    uploading: string;
    downloading: string;
    download: string;
    cancel: string;
    retry: string;
    open: string;
    play: string;
    pause: string;
    save: string;
    failed: string;
    recordStart: string;
    recordStop: string;
    recordCancel: string;
    recordSend: string;
    /** `{{duration}}` is the formatted recording duration (e.g. `0:05`). */
    recordingStatus: string;
    viewerClose: string;
    viewerSave: string;
    viewerImageAlt: string;
    errorTooLarge: string;
    errorQuotaExceeded: string;
    errorNotAMember: string;
    errorIntegrity: string;
    errorGeneric: string;
  };
}

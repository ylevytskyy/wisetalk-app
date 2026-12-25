/**
 * Shape of a calls language catalog. Both `uk` and `en` are typed with it so a missing key
 * is a compile-time error.
 */
export interface CallsResources {
  incoming: {
    audio: string;
    video: string;
    groupAudio: string;
    groupVideo: string;
  };
  status: {
    outgoingRinging: string;
    connecting: string;
    active: string;
    ended: string;
    encrypted: string;
  };
  controls: {
    mute: string;
    camera: string;
    speaker: string;
    flipCamera: string;
    upgradeToVideo: string;
    end: string;
    leave: string;
    join: string;
    cancel: string;
    accept: string;
    decline: string;
    dismiss: string;
  };
  participant: {
    you: string;
    peerFallback: string;
    muted: string;
    speaking: string;
  };
  errors: {
    busy: string;
    missed: string;
    declined: string;
    cancelled: string;
    epoch_mismatch: string;
    e2ee_required: string;
    mic_permission: string;
    not_a_member: string;
    call_full: string;
    already_active: string;
    generic: string;
  };
  group: {
    ongoingTitle: string;
    participantCount: string;
    rosterTitle: string;
  };
  events: {
    completedAudio: string;
    completedVideo: string;
    missedAudio: string;
    missedVideo: string;
    declinedAudio: string;
    declinedVideo: string;
    cancelledAudio: string;
    cancelledVideo: string;
    busyAudio: string;
    busyVideo: string;
  };
}

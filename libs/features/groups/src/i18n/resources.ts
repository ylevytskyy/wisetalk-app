/**
 * Shape of a groups language catalog. Both `uk` and `en` are typed with it so a missing key
 * is a compile-time error.
 */
export interface GroupsResources {
  common: {
    back: string;
    cancel: string;
    save: string;
    loading: string;
    errorGeneric: string;
    roleAdmin: string;
    roleMember: string;
  };
  create: {
    title: string;
    groupTitleLabel: string;
    groupTitlePlaceholder: string;
    descriptionLabel: string;
    descriptionPlaceholder: string;
    avatarLabel: string;
    pickAvatar: string;
    clearAvatar: string;
    avatarSelected: string;
    membersTitle: string;
    membersEmpty: string;
    submitButton: string;
    submittingButton: string;
    errorTitleRequired: string;
    errorCreateFailed: string;
  };
  info: {
    title: string;
    notFound: string;
    membersSection: string;
    /** `{{count}}` is the number of members in the group. */
    memberCount: string;
    addMemberButton: string;
    addMemberSubmit: string;
    addMemberEmpty: string;
    removeMemberButton: string;
    promoteButton: string;
    demoteButton: string;
    editButton: string;
    editTitleLabel: string;
    editDescriptionLabel: string;
    editAvatarButton: string;
    clearAvatarButton: string;
    saveMetadataButton: string;
    inviteSection: string;
    createInviteButton: string;
    copyInviteButton: string;
    copiedInvite: string;
    revokeInviteButton: string;
    leaveButton: string;
    leavingButton: string;
    removedBanner: string;
    errorAdminRequired: string;
    errorActionFailed: string;
  };
  invite: {
    title: string;
    loadingPreview: string;
    /** `{{count}}` is the number of members in the group. */
    memberCount: string;
    alreadyMember: string;
    joinButton: string;
    joiningButton: string;
    openGroupButton: string;
    errorInvalidLink: string;
    errorRevoked: string;
    errorExpired: string;
    errorJoinFailed: string;
  };
}

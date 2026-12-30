import type { AnyOperation } from '../define.js';
import { createRegistry } from '../registry.js';
import {
  debugArchive,
  debugUnarchive,
  debugCreate,
  debugDelete,
  debugEcho,
  debugListItems,
  debugRename,
  debugTouch,
} from './debug.js';
import { userUpdatePreferences } from './preferences.js';
import {
  teamAddMember,
  teamCreate,
  teamJoin,
  teamLeave,
  teamRemoveMember,
  teamSuggestKey,
  teamUpdate,
  teamSetDefaultStatus,
  teamSetEstimates,
  teamUpdateAutomations,
  teamUpdateTriage,
} from './team.js';
import { triageAccept, triageDecline, triageList, triageSnooze } from './triage.js';
import { userCreateResetLink } from './account.js';
import { userGet, userList, userSetRole } from './member.js';
import { workspaceGet, workspaceUpdate } from './workspace.js';
import { auditList } from './audit.js';
import { inviteCreate, inviteList, inviteRevoke } from './invite.js';
import { userChangePassword, userMe, userUpdateProfile } from './profile.js';
import { sessionList, sessionRevoke, sessionRevokeOthers } from './session.js';
import {
  apiKeyCreate,
  apiKeyList,
  apiKeyListWorkspace,
  apiKeyRevoke,
  apiSettingsGet,
  apiSettingsUpdate,
} from './api-key.js';
import { systemGet, systemSendTestEmail } from './system.js';
import {
  labelArchive,
  labelCreate,
  labelDelete,
  labelList,
  labelMoveToWorkspace,
  labelUnarchive,
  labelUpdate,
  labelUsage,
} from './label.js';
import { statusCreate, statusDelete, statusList, statusReorder, statusUpdate } from './status.js';
import {
  issueCount,
  issueBulkCreate,
  issueCreate,
  issueGet,
  issueGroupBy,
  issueList,
  issueUpdate,
  issueUpdateDescription,
} from './issue.js';
import {
  issueAutoArchive,
  issueAutoClose,
  issueAutomate,
  issueBulkDelete,
  issueBulkRestore,
  issueDelete,
  issueListDeleted,
  issuePurge,
  issueRestore,
} from './issue-lifecycle.js';
import { issueMoveTeam, issueMoveTeamPreview } from './issue-move.js';
import { issueBulkUpdate } from './issue-bulk.js';
import { issueSearch } from './search.js';
import { issueLookup } from './issue-lookup.js';
import {
  notificationDelete,
  notificationDeleteRead,
  notificationList,
  notificationMarkAllRead,
  notificationMarkRead,
  notificationSnooze,
  notificationUpdateSettings,
} from './notification.js';
import {
  notificationFanOut,
  notificationPrune,
  notificationSendDigest,
  notificationSkipDigests,
} from './notification-system.js';
import { subscriptionSet } from './subscription.js';
import { draftDiscard, draftSave } from './draft.js';
import {
  commentCreate,
  commentDelete,
  commentList,
  commentReopen,
  commentResolve,
  commentUpdate,
} from './comment.js';
import { reactionSet } from './reaction.js';
import {
  attachmentCreateFile,
  attachmentCreateLink,
  attachmentDelete,
  attachmentSetPreview,
  attachmentUpdate,
} from './attachment.js';
import {
  viewCreate,
  viewGet,
  viewList,
  viewDelete,
  viewSetDefaultDisplay,
  viewUpdate,
} from './view.js';
import { viewPreferenceReset, viewPreferenceSet } from './view-preference.js';
import {
  templateCreate,
  templateDelete,
  templateGet,
  templateList,
  templateUpdate,
} from './template.js';
import {
  cycleGet,
  cycleList,
  cycleProgress,
  cycleTick,
  cycleUpdate,
  teamUpdateCycleSettings,
} from './cycle.js';
import {
  milestoneCreate,
  milestoneDelete,
  milestoneUpdate,
  projectAddMember,
  projectAddTeam,
  projectCreate,
  projectDelete,
  projectExpire,
  projectGet,
  projectList,
  projectProgress,
  projectRemoveMember,
  projectRemoveTeam,
  projectRestore,
  projectUpdate,
  projectUpdateOverview,
} from './project.js';
import { relationCreate, relationDelete, relationList } from './relation.js';
import { favoriteAdd, favoriteList, favoriteRemove, favoriteReorder } from './favorite.js';
import { recentRecord, recentRemove } from './recent.js';
import {
  documentCreate,
  documentDelete,
  documentExpire,
  documentGet,
  documentList,
  documentRestore,
  documentUpdate,
  documentUpdateBody,
} from './document.js';
import { resourceLinkCreate, resourceLinkDelete, resourceLinkUpdate } from './resource-link.js';

export * from './debug.js';
export * from './preferences.js';
export * from './team.js';
export * from './triage.js';
export * from './account.js';
export * from './member.js';
export * from './workspace.js';
export * from './audit.js';
export * from './invite.js';
export * from './profile.js';
export * from './session.js';
export * from './api-key.js';
export * from './system.js';
export * from './status.js';
export * from './label.js';
export * from './issue.js';
export * from './issue-lifecycle.js';
export { issueMoveTeam, issueMoveTeamPreview };
export * from './issue-bulk.js';
export * from './draft.js';
export * from './comment.js';
export * from './reaction.js';
export * from './attachment.js';
export * from './document.js';
export * from './resource-link.js';
export * from './view.js';
export * from './view-preference.js';
export * from './cycle.js';
export * from './relation.js';
export * from './project.js';
export * from './template.js';
export * from './issue-lookup.js';
export * from './notification.js';
export * from './notification-system.js';
export * from './subscription.js';

/**
 * Every operation, listed explicitly (no filesystem globbing) so the client bundle can
 * tree-shake (PLAN-003 S1). Define each operation in `ops/<domain>.ts` (or a folder per
 * domain once it grows), export it from this file, and add it here.
 */
export const ALL_OPERATIONS: readonly AnyOperation[] = [
  debugEcho,
  debugTouch,
  debugListItems,
  debugCreate,
  debugRename,
  debugDelete,
  debugArchive,
  debugUnarchive,
  teamSuggestKey,
  teamCreate,
  teamUpdate,
  // Leave before join: the examples run in this order (registry contract test) and leave the
  // seed's actor a member of ENG again.
  teamLeave,
  teamJoin,
  teamAddMember,
  teamRemoveMember,
  userUpdatePreferences,
  userCreateResetLink,
  workspaceGet,
  workspaceUpdate,
  userList,
  userGet,
  userSetRole,
  inviteCreate,
  inviteList,
  inviteRevoke,
  userMe,
  userUpdateProfile,
  // API keys (SPEC-060 §6.1): list, create, then revoke the seed's key, then the Admin's list and
  // the settings. Before the password changes below: `apiKey.create`'s example needs the seed's
  // password and the actor's seed session, which `session.revoke` and the password change end.
  apiKeyList,
  apiKeyCreate,
  apiKeyRevoke,
  apiKeyListWorkspace,
  apiSettingsGet,
  apiSettingsUpdate,
  systemGet,
  systemSendTestEmail,
  // Revoke one, then the others, then change the password (which ends the others too): the
  // examples run in this order on one seed, and each needs the seed's second session first.
  sessionList,
  sessionRevoke,
  sessionRevokeOthers,
  userChangePassword,
  // Create before update, reorder and delete: the examples run in this order on one seed, and
  // each acts on the status the one before it made (SPEC-010 §6).
  statusList,
  statusCreate,
  statusUpdate,
  statusReorder,
  statusDelete,
  // Create, edit, archive, unarchive, move, then delete: the examples run in this order on one
  // seed, and each acts on the label the one before it made (SPEC-010 §6).
  labelList,
  labelCreate,
  labelUpdate,
  // Archive then unarchive the same label, before the move and the delete take it away.
  labelArchive,
  labelUnarchive,
  labelMoveToWorkspace,
  labelDelete,
  // Settings of the team the seed's actor belongs to; run after the statuses above (SPEC-010 §6).
  teamSetDefaultStatus,
  teamSetEstimates,
  teamUpdateAutomations,
  // Turning cycles on creates the current and next cycles the examples after it name.
  teamUpdateCycleSettings,
  cycleList,
  cycleGet,
  cycleProgress,
  cycleUpdate,
  cycleTick,
  // Create first: the examples after it name the project and the milestone it makes.
  projectCreate,
  projectList,
  projectGet,
  projectProgress,
  projectUpdate,
  projectUpdateOverview,
  projectAddTeam,
  projectRemoveTeam,
  projectAddMember,
  projectRemoveMember,
  milestoneCreate,
  milestoneUpdate,
  milestoneDelete,
  projectDelete,
  projectRestore,
  projectExpire,
  // Reads first, then create and update: the examples run in this order on one seed, which holds
  // ENG-1 to ENG-3 (SPEC-011 §6.1); `issue.update` edits ENG-1.
  issueList,
  issueCount,
  issueGroupBy,
  issueGet,
  issueCreate,
  issueBulkCreate,
  issueUpdate,
  relationList,
  relationCreate,
  relationDelete,
  // Two patches on ENG-2 and ENG-1, after their single edit (PLAN-022 S9b).
  issueBulkUpdate,
  // Delete, then restore, the same issue (ENG-3): the seed ends as it started (SPEC-015 §6.1).
  issueDelete,
  issueRestore,
  // The same ENG-3 through the bulk forms: delete, then restore (PLAN-022 S11).
  issueBulkDelete,
  issueBulkRestore,
  // The Recently deleted tab's read (PLAN-015 S4): it lists the seed's deleted ENG-4, purged next.
  issueListDeleted,
  // Reads the seed after the edits above (SPEC-023 §6).
  issueSearch,
  // The seed's deleted ENG-4 (PLAN-015 S2), purged for good.
  issuePurge,
  // System only: the jobs call them (SPEC-015 §6.1); no seed example runs.
  issueAutoArchive,
  issueAutoClose,
  issueAutomate,
  issueMoveTeam,
  issueMoveTeamPreview,
  // The actor's own drafts (SPEC-012 §4.3): save, then discard what was saved.
  draftSave,
  draftDiscard,
  // Read, create, edit, resolve, reopen, then delete (SPEC-013 §6.1): the examples run in this
  // order on one seed, which holds a thread on ENG-1 with a reply and a resolved thread.
  commentList,
  commentCreate,
  commentUpdate,
  commentResolve,
  commentReopen,
  commentDelete,
  // A reaction on the seed's first thread, then one on ENG-1 itself (SPEC-013 §6.1).
  reactionSet,
  // A read of every label's issue count (SPEC-010 §6; PLAN-010 S5).
  labelUsage,
  // ENG-2's description, still at version 1 (SPEC-011 §6.1; PLAN-011 S6).
  issueUpdateDescription,
  // Attach the seed's upload and a link to ENG-1, rename the seed's link, then remove the seed's
  // file attachment (SPEC-014 §6.2). System only, no seed example runs: setPreview (the job's).
  attachmentCreateFile,
  attachmentCreateLink,
  attachmentUpdate,
  attachmentDelete,
  attachmentSetPreview,
  // The views the seed holds (PLAN-021 S4): read one by its name, then list them. The writes join
  // after these reads: S7a's create and update, then S7b's and S8's.
  viewGet,
  viewList,
  viewCreate,
  viewUpdate,
  viewSetDefaultDisplay,
  viewDelete,
  viewPreferenceSet,
  viewPreferenceReset,
  favoriteAdd,
  favoriteRemove,
  favoriteReorder,
  favoriteList,
  recentRecord,
  recentRemove,
  // Create first: the examples after it name the document and the link it makes.
  documentCreate,
  documentGet,
  documentList,
  documentUpdate,
  documentUpdateBody,
  documentDelete,
  documentRestore,
  documentExpire,
  resourceLinkCreate,
  resourceLinkUpdate,
  resourceLinkDelete,
  // Read the seed's template, then create, change and delete (SPEC-044 §6).
  templateGet,
  templateList,
  templateCreate,
  templateUpdate,
  templateDelete,
  issueLookup,
  // The Inbox (SPEC-040 §6): read, snooze on the seed's row, then delete it.
  notificationList,
  notificationMarkRead,
  notificationSnooze,
  notificationMarkAllRead,
  notificationDelete,
  notificationDeleteRead,
  notificationUpdateSettings,
  notificationFanOut,
  notificationPrune,
  notificationSendDigest,
  notificationSkipDigests,
  subscriptionSet,
  teamUpdateTriage,
  triageList,
  triageAccept,
  triageDecline,
  triageSnooze,
  auditList,
];

/** The registry the executor, the HTTP surfaces and the client dispatch read from. */
export const registry = createRegistry(ALL_OPERATIONS);

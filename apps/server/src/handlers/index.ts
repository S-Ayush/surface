import type { Handler } from '../executor/context.js';
import debugCreate from './debug/create.js';
import debugDelete from './debug/delete.js';
import debugEcho from './debug/echo.js';
import debugListItems from './debug/list-items.js';
import debugRename from './debug/rename.js';
import debugTouch from './debug/touch.js';
import debugArchive from './debug/archive.js';
import debugUnarchive from './debug/unarchive.js';
import userUpdatePreferences from './users/update-preferences.js';
import labelArchive from './labels/archive.js';
import labelCreate from './labels/create.js';
import labelDelete from './labels/delete.js';
import labelList from './labels/list.js';
import labelMoveToWorkspace from './labels/move-to-workspace.js';
import labelUnarchive from './labels/unarchive.js';
import labelUpdate from './labels/update.js';
import statusCreate from './statuses/create.js';
import statusDelete from './statuses/delete.js';
import statusList from './statuses/list.js';
import statusReorder from './statuses/reorder.js';
import statusUpdate from './statuses/update.js';
import teamAddMember from './teams/add-member.js';
import teamCreate from './teams/create.js';
import teamJoin from './teams/join.js';
import teamLeave from './teams/leave.js';
import teamRemoveMember from './teams/remove-member.js';
import teamSuggestKey from './teams/suggest-key.js';
import teamUpdate from './teams/update.js';
import teamSetDefaultStatus from './teams/set-default-status.js';
import teamSetEstimates from './teams/set-estimates.js';
import teamUpdateAutomations from './teams/update-automations.js';
import teamUpdateTriage from './teams/update-triage.js';
import { TRIAGE_HANDLERS } from './triage/index.js';
import issueAutoArchive from './issues/auto-archive.js';
import issueAutoClose from './issues/auto-close.js';
import issueAutomate from './issues/automate.js';
import issueBulkCreate from './issues/bulk-create.js';
import { MOVE_HANDLERS } from './issues/move-team.js';
import userCreateResetLink from './account/create-reset-link.js';
import userGet from './members/get.js';
import userList from './members/list.js';
import userSetRole from './members/set-role.js';
import workspaceGet from './workspace/get.js';
import workspaceUpdate from './workspace/update.js';
import inviteCreate from './invites/create.js';
import auditList from './audit/list.js';
import inviteList from './invites/list.js';
import inviteRevoke from './invites/revoke.js';
import userMe from './users/me.js';
import userUpdateProfile from './users/update-profile.js';
import userChangePassword from './users/change-password.js';
import sessionList from './sessions/list.js';
import sessionRevoke from './sessions/revoke.js';
import sessionRevokeOthers from './sessions/revoke-others.js';
import issueCreate from './issues/create.js';
import issueGet from './issues/get.js';
import issueBulkUpdate from './issues/bulk-update.js';
import issueBulkDelete from './issues/bulk-delete.js';
import issueBulkRestore from './issues/bulk-restore.js';
import issueUpdate from './issues/update.js';
import issueDelete from './issues/delete.js';
import issueRestore from './issues/restore.js';
import issuePurge from './issues/purge.js';
import issueListDeleted from './issues/list-deleted.js';
import issueSearch from './issues/search.js';
import issueUpdateDescription from './issues/update-description.js';
import {
  countHandler as issueCount,
  groupByHandler as issueGroupBy,
  listHandler as issueList,
} from './issues/list.js';
import draftSave from './drafts/save.js';
import draftDiscard from './drafts/discard.js';
import commentCreate from './comments/create.js';
import commentDelete from './comments/delete.js';
import commentList from './comments/list.js';
import {
  reopenHandler as commentReopen,
  resolveHandler as commentResolve,
} from './comments/resolve.js';
import commentUpdate from './comments/update.js';
import reactionSet from './reactions/set.js';
import attachmentCreateFile from './attachment/create-file.js';
import attachmentCreateLink from './attachment/create-link.js';
import attachmentDelete from './attachment/delete.js';
import attachmentSetPreview from './attachment/set-preview.js';
import attachmentUpdate from './attachment/update.js';
import labelUsage from './labels/usage.js';
import apiKeyCreate from './api-keys/create.js';
import apiKeyList from './api-keys/list.js';
import apiKeyListWorkspace from './api-keys/list-workspace.js';
import apiKeyRevoke from './api-keys/revoke.js';
import apiSettingsGet from './api-settings/get.js';
import apiSettingsUpdate from './api-settings/update.js';
import systemGet from './system/get.js';
import systemSendTestEmail from './system/send-test-email.js';
import viewCreate from './views/create.js';
import viewGet from './views/get.js';
import viewList from './views/list.js';
import viewUpdate from './views/update.js';
import viewDelete from './views/delete.js';
import viewSetDefaultDisplay from './views/set-default-display.js';
import viewPreferenceReset from './view-preferences/reset.js';
import cycleGet from './cycles/get.js';
import cycleList from './cycles/list.js';
import cycleProgress from './cycles/progress.js';
import cycleTick from './cycles/tick.js';
import cycleUpdate from './cycles/update.js';
import teamUpdateCycleSettings from './cycles/update-settings.js';
import { PROJECT_HANDLERS } from './projects/index.js';
import { DOCUMENT_HANDLERS } from './documents/index.js';
import { RELATION_HANDLERS } from './relations/index.js';
import favoriteAdd from './favorites/add.js';
import favoriteList from './favorites/list.js';
import recentRecord from './recents/record.js';
import recentRemove from './recents/remove.js';
import favoriteRemove from './favorites/remove.js';
import favoriteReorder from './favorites/reorder.js';
import viewPreferenceSet from './view-preferences/set.js';
import { TEMPLATE_HANDLERS } from './templates/index.js';
import issueLookup from './issues/lookup.js';
import subscriptionSet from './subscriptions/set.js';
import notificationList from './notifications/list.js';
import notificationMarkRead from './notifications/mark-read.js';
import notificationMarkAllRead from './notifications/mark-all-read.js';
import notificationSnooze from './notifications/snooze.js';
import notificationDelete from './notifications/delete.js';
import notificationDeleteRead from './notifications/delete-read.js';
import notificationUpdateSettings from './notifications/update-settings.js';
import notificationFanOut from './notifications/fan-out.js';
import notificationPrune from './notifications/prune.js';
import notificationSendDigest from './notifications/send-digest.js';
import notificationSkipDigests from './notifications/skip-digests.js';

/** Every server handler, one per operation in the registry (checked at executor creation). */
export const HANDLERS: readonly Handler[] = [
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
  teamJoin,
  teamLeave,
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
  userChangePassword,
  apiKeyList,
  apiKeyCreate,
  apiKeyRevoke,
  apiKeyListWorkspace,
  apiSettingsGet,
  apiSettingsUpdate,
  systemGet,
  systemSendTestEmail,
  sessionList,
  sessionRevoke,
  sessionRevokeOthers,
  statusList,
  statusCreate,
  statusUpdate,
  statusReorder,
  statusDelete,
  labelList,
  labelCreate,
  labelUpdate,
  labelMoveToWorkspace,
  labelDelete,
  teamSetDefaultStatus,
  teamSetEstimates,
  teamUpdateAutomations,
  teamUpdateTriage,
  ...TRIAGE_HANDLERS,
  labelArchive,
  labelUnarchive,
  issueList,
  issueCount,
  issueGroupBy,
  issueGet,
  issueCreate,
  issueUpdate,
  issueBulkUpdate,
  issueBulkDelete,
  issueBulkRestore,
  issueDelete,
  issueRestore,
  issuePurge,
  issueListDeleted,
  issueSearch,
  issueAutoArchive,
  issueAutoClose,
  issueAutomate,
  issueBulkCreate,
  ...MOVE_HANDLERS,
  draftSave,
  draftDiscard,
  commentList,
  commentCreate,
  commentUpdate,
  commentResolve,
  commentReopen,
  commentDelete,
  reactionSet,
  labelUsage,
  issueUpdateDescription,
  attachmentCreateFile,
  attachmentCreateLink,
  attachmentUpdate,
  attachmentDelete,
  attachmentSetPreview,
  viewGet,
  viewList,
  viewCreate,
  viewUpdate,
  viewDelete,
  viewSetDefaultDisplay,
  viewPreferenceSet,
  viewPreferenceReset,
  teamUpdateCycleSettings,
  cycleList,
  cycleGet,
  cycleProgress,
  cycleUpdate,
  cycleTick,
  ...PROJECT_HANDLERS,
  ...DOCUMENT_HANDLERS,
  ...RELATION_HANDLERS,
  auditList,
  favoriteAdd,
  favoriteRemove,
  favoriteReorder,
  favoriteList,
  recentRecord,
  recentRemove,
  ...TEMPLATE_HANDLERS,
  issueLookup,
  notificationList,
  notificationMarkRead,
  notificationMarkAllRead,
  notificationSnooze,
  notificationDelete,
  notificationDeleteRead,
  notificationUpdateSettings,
  notificationFanOut,
  notificationPrune,
  notificationSendDigest,
  notificationSkipDigests,
  subscriptionSet,
];

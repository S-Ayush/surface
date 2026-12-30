// How the command menu runs each operation with `ui` metadata (SPEC-005 §4.1), gathered from the
// features that own the operations. A feature keeps its entries in its own folder
// (`features/teams/commands.ts` exporting `TEAM_COMMANDS`) and adds one spread line here.
// Shared registry file, append-only for every session (sessions README §7): add your own line
// only, and on a rebase conflict keep both sides. test/command-operations.test.ts fails while an
// operation with `ui` metadata has no entry, or an entry names no operation.
import type { OperationCommand } from '../command-menu/sources/operations.js';
import type { PropertyCommand } from '../command-menu/sources/properties.js';
import { INVITE_COMMANDS } from './invites/commands.js';
import { ESTIMATE_COMMANDS } from './estimates/commands.js';
import { FAVORITE_COMMANDS } from './favorites/commands.js';
import { ISSUE_COMMANDS, ISSUE_PROPERTY_COMMANDS } from './issues/commands.js';
import { SUBSCRIPTION_COMMANDS } from './subscriptions/commands.js';
import { COMMENT_COMMANDS } from './comments/commands.js';
import { ATTACHMENT_COMMANDS } from './attachments/commands.js';
import { LABEL_COMMANDS } from './labels/commands.js';
import { STATUS_COMMANDS } from './statuses/commands.js';
import { PLANNING_COMMANDS } from './planning/commands.js';
import { LINK_PROPERTY_COMMANDS } from './planning/link-commands.js';
import { TEAM_COMMANDS } from './teams/commands.js';
import { SECURITY_COMMANDS } from './security/commands.js';
import { SYSTEM_COMMANDS } from './system/commands.js';

export const OPERATION_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  ...TEAM_COMMANDS,
  ...INVITE_COMMANDS,
  ...STATUS_COMMANDS,
  ...LABEL_COMMANDS,
  ...ESTIMATE_COMMANDS,
  ...ISSUE_COMMANDS,
  ...COMMENT_COMMANDS,
  ...ATTACHMENT_COMMANDS,
  ...PLANNING_COMMANDS,
  ...SECURITY_COMMANDS,
  ...SYSTEM_COMMANDS,
  ...FAVORITE_COMMANDS,
};

/**
 * Property commands (SPEC-012 §3.8). Shared registry file, append-only: spread your own list here.
 */
export const PROPERTY_COMMANDS: readonly PropertyCommand[] = [
  ...ISSUE_PROPERTY_COMMANDS,
  ...SUBSCRIPTION_COMMANDS,
  ...LINK_PROPERTY_COMMANDS,
];

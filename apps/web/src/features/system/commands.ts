// The System page in the command menu (SPEC-072 §7): "Open system status" and "Send test email",
// both for Admins, neither with a chord. Sending opens the page first, so the answer is seen.
import type { Command, CommandContext } from '../../command-menu/model.js';
import type { OperationCommand } from '../../command-menu/sources/operations.js';
import { InviteRequests } from '../invites/requests.js';

export const SYSTEM_PATH = '/settings/workspace/system';

/** "Send test email" waiting for the page to take it (as `INVITE_REQUESTS`). */
export const TEST_EMAIL_REQUESTS = new InviteRequests();

export const OPEN_SYSTEM_STATUS: Command = {
  id: 'nav:system-status',
  title: 'Open system status',
  section: 'navigation',
  keywords: ['system', 'backups', 'version', 'health', 'database'],
  when: (ctx: CommandContext) => ctx.navigate !== undefined && ctx.actor?.role === 'admin',
  run: (ctx) => ctx.navigate?.(SYSTEM_PATH),
};

export function sendTestEmail(
  ctx: CommandContext,
  requests: Pick<InviteRequests, 'request'> = TEST_EMAIL_REQUESTS,
): void {
  requests.request();
  ctx.navigate?.(SYSTEM_PATH);
}

export const SYSTEM_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  'system.sendTestEmail': { run: (ctx) => sendTestEmail(ctx) },
};

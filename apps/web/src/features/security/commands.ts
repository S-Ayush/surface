// Command-menu entry for `apiKey.create` (SPEC-005 §4.1; SPEC-060 §3.1; PLAN-060 S5): "Create API
// key…" opens Settings → Security with its dialog open. The menu's pages are lists, with no text
// field for the name or the password.
import type { CommandContext } from '../../command-menu/model.js';
import type { OperationCommand } from '../../command-menu/sources/operations.js';
import type { InviteRequests } from '../invites/requests.js';
import { API_KEY_REQUESTS } from './requests.js';

export const SECURITY_PATH = '/settings/account/security';

export function openApiKeyDialog(
  ctx: CommandContext,
  requests: Pick<InviteRequests, 'request'> = API_KEY_REQUESTS,
): void {
  requests.request();
  ctx.navigate?.(SECURITY_PATH);
}

export const SECURITY_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  'apiKey.create': { run: (ctx) => openApiKeyDialog(ctx) },
};

// "Create API key…" from the command menu (SPEC-060 §3.1; PLAN-060 S5): it opens Settings →
// Security and asks the screen to open its New API key dialog. The ask waits until a screen takes
// it and is dropped when none does soon, exactly as the invite dialog's does.
import { InviteRequests } from '../invites/requests.js';

export const API_KEY_REQUESTS = new InviteRequests();

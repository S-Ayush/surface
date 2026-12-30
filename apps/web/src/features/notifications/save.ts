// Changing what notifies you (SPEC-040 §4.6): `notification.updateSettings`, as preferences are
// saved (`preferences/save.ts`). A later refusal is the shell's rejection toast.
import type { NotificationSettingsPatch } from '@surface/domain';
import { notificationUpdateSettings } from '@surface/operations';
import { toast } from '@surface/ui';
import type { PreferenceStore } from '../../preferences/save.js';

const WAIT = 'Your workspace is still loading. Try again in a moment.';
const NOT_SAVED = 'Your setting couldn’t be saved. Reload the page, then try again.';

export function saveNotificationSettings(
  store: PreferenceStore | null,
  patch: NotificationSettingsPatch,
): void {
  if (store === null) {
    toast({ tone: 'danger', message: WAIT });
    return;
  }
  try {
    store.dispatch(notificationUpdateSettings, patch).catch(() => undefined);
  } catch (error) {
    // The store refuses with a plain Error that says what to do; anything else is a bug.
    const plain = error instanceof Error && error.name === 'Error';
    toast({ tone: 'danger', message: plain ? error.message : NOT_SAVED });
  }
}

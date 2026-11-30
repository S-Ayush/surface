// How a chosen command runs, for the command menu and the context menu alike (command-menu.md §3.4,
// SPEC-022 §3.11): one place, so the two cannot differ. A failure is a toast, never a thrown error.
import { toast } from '@surface/ui';
import type { Effect } from './state.js';

export const COMMAND_ERROR = "That command didn't finish. Try again.";

/** Runs a command after the menu has closed: a failure is a toast (§3.4). */
export function runSafely(effect: Effect): void {
  try {
    const result = effect();
    if (result instanceof Promise) {
      result.catch(() => toast({ tone: 'danger', message: COMMAND_ERROR }));
    }
  } catch {
    toast({ tone: 'danger', message: COMMAND_ERROR });
  }
}

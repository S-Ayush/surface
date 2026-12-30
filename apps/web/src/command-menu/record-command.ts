// Running a command from the menu puts it in Recent, on every device (SPEC-023 §3.5).
import { RECENT_COMMAND_ID_MAX, RECENT_COMMAND_ID_PATTERN } from '@surface/domain/model';
import { uuidv7 } from '@surface/domain';
import { recentRecord } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';

export function recordCommand(store: SyncStore | null, command: string): void {
  if (store === null || store.status !== 'ready') return;
  // Searching and opening an issue by its identifier are about a text, not a command to repeat.
  if (command === 'action:search' || command === 'nav:open-issue') return;
  if (command.length > RECENT_COMMAND_ID_MAX || !RECENT_COMMAND_ID_PATTERN.test(command)) return;
  // History is a convenience: a refusal is never worth interrupting anyone for.
  try {
    store.dispatch(recentRecord, { id: uuidv7(), target: { command } }).then(undefined, () => {});
  } catch {
    // The store can't take a mutation now.
  }
}

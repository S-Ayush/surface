// The warning dot at System in the settings navigation (SPEC-072 §7): while backups are overdue,
// failing or incomplete. Admins only, and read once when the sidebar appears.
import { useEffect, useSyncExternalStore } from 'react';
import { backupsNeedAttention } from './status.js';
import { systemStore } from './store.js';
import { useSystemApi } from './system-api.js';

export function useBackupAttention(isAdmin: boolean): boolean {
  const store = systemStore(useSystemApi());
  const { status } = useSyncExternalStore(store.subscribe, store.view, store.view);
  useEffect(() => {
    if (isAdmin) void store.load();
  }, [store, isAdmin]);
  return isAdmin && backupsNeedAttention(status?.backup);
}

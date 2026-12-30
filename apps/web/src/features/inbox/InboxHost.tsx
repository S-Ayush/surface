// Mounted once in the shell (features/hosts.ts): `G` `I`, and the lookup of records the device
// doesn't hold, so the sidebar's count and the Inbox agree wherever the person is (SPEC-040 §7).
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { useInboxApi } from './inbox-api.js';
import { remoteRecordsFor } from './remote-records.js';
import { readInbox } from './use-inbox.js';

export function InboxHost() {
  const app = useApp();
  const api = useInboxApi();
  const navigate = useNavigate();
  useCommand('nav:inbox', () => {
    void navigate({ to: '/inbox' });
  });

  const view = useObserved(
    useCallback(() => {
      const store = app.readyStore;
      const rows = readInbox(app);
      if (store === null || rows === null) return null;
      const remote = remoteRecordsFor(store);
      const wanted = rows
        .filter(({ record }) => !('local' in record) || !record.local)
        .map(({ row }) => ({ id: row.id, stamp: row.lastEventAt }));
      return {
        online: store.connection === 'online',
        // The ids waiting for an answer, as one string: a change to it asks.
        missing: remote.missing(wanted).map((row) => `${row.id} ${row.stamp}`),
        round: remote.round,
        held: rows.filter(({ record }) => 'local' in record && record.local).map((r) => r.row.id),
      };
    }, [app]),
  );
  const missing = view?.missing.join('\n') ?? '';
  const held = view?.held.join('\n') ?? '';
  const online = view?.online === true;
  const round = view?.round;

  useEffect(() => {
    const store = app.readyStore;
    if (store === null || held === '') return;
    const remote = remoteRecordsFor(store);
    for (const id of held.split('\n')) remote.forget(id);
  }, [app, held]);

  useEffect(() => {
    const store = app.readyStore;
    if (store === null || !online || missing === '') return;
    const wanted = missing.split('\n').map((line) => {
      const [id = '', stamp = ''] = line.split(' ');
      return { id, stamp };
    });
    void remoteRecordsFor(store).load(wanted, api);
    // `round`: "Try again" asks for the same rows.
  }, [app, api, online, missing, round]);

  useEffect(() => {
    const again = () => {
      const store = app.readyStore;
      if (store !== null) remoteRecordsFor(store).refresh();
    };
    window.addEventListener('focus', again);
    window.addEventListener('online', again);
    return () => {
      window.removeEventListener('focus', again);
      window.removeEventListener('online', again);
    };
  }, [app]);
  return null;
}

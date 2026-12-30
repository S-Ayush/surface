// Mounted once in the shell (features/hosts.ts): builds the index for the ready store and ends it
// with the shell, so signing out clears it. Also the `/`, `O` `I` and `O` `U` commands' home.
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect } from 'react';
import { useApp, useObserved } from '../app/context.js';
import { useCommand } from '../shortcuts/ShortcutProvider.js';
import { setCurrentSearch } from './current.js';
import { SearchService } from './service.js';
import { createSearchWorker } from './worker-factory.js';

export function SearchHost() {
  const app = useApp();
  const navigate = useNavigate();
  const store = useObserved(
    useCallback(() => app.readyStore, [app]),
    Object.is,
  );
  useEffect(() => {
    if (store === null) return;
    const worker = createSearchWorker();
    if (worker === null) return;
    const service = new SearchService(store.pool, worker);
    setCurrentSearch(service);
    return () => {
      setCurrentSearch(null);
      service.dispose();
    };
  }, [store]);
  useCommand('nav:search', () => {
    void navigate({ href: '/search' });
  });
  return null;
}

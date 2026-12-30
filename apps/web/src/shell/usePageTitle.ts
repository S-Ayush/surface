// The page title (SPEC-005 §6 focus rules): inside the shell, a new title is announced.
import { use, useEffect } from 'react';
import { ShellContext } from './ShellContext.js';

const APP_TITLE = 'Surface';

export const titleFor = (page: string) => `${page} · ${APP_TITLE}`;

export function usePageTitle(page: string): void {
  const shell = use(ShellContext);
  useEffect(() => {
    const title = titleFor(page);
    document.title = title;
    shell?.showTitle(title);
    // A title can name an issue: it doesn't outlive what showed it (a resync renders no page).
    return () => {
      document.title = APP_TITLE;
      shell?.hideTitle(title);
    };
  }, [page, shell]);
}

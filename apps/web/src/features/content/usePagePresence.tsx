// Who else is on an issue, project or document page (SPEC-045 §5.2), for its header and the line
// under its text. One call per open page: it announces the page while mounted.
import type { PresenceHandle, PresenceSubject } from '@surface/sync-client';
import { User } from '@surface/domain/model';
import { PresenceAvatars, type PresencePerson } from '@surface/ui';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { fileUrl } from '../files/url.js';

export interface PagePresence {
  readonly people: readonly PresencePerson[];
  /** The names of those typing now. */
  readonly editing: readonly string[];
  /** Call on each change to the page's text. */
  readonly changed: () => void;
}

/** `''` announces nothing (an archived or deleted page). */
export function usePagePresence(subject: PresenceSubject | ''): PagePresence {
  const app = useApp();
  const store = useObserved(useCallback(() => app.readyStore, [app]));
  const handle = useRef<PresenceHandle | undefined>(undefined);
  useEffect(() => {
    if (subject === '' || store === null) return undefined;
    const opened = store.presence.open(subject);
    handle.current = opened;
    return () => {
      handle.current = undefined;
      opened.close();
    };
  }, [store, subject]);
  const people = useObserved(
    useCallback((): PresencePerson[] => {
      if (subject === '' || store === null) return [];
      return store.presence.users(subject).flatMap(({ id, state }) => {
        const user = store.pool.get(User, id);
        if (user === undefined) return [];
        const avatarUrl = fileUrl(user.avatarFileId);
        return [
          {
            id,
            name: user.displayName,
            editing: state === 'editing',
            ...(avatarUrl === undefined ? {} : { avatarUrl }),
          },
        ];
      });
    }, [store, subject]),
  );
  const changed = useCallback(() => handle.current?.changed(), []);
  return useMemo(
    () => ({
      people,
      editing: people.filter((person) => person.editing).map((person) => person.name),
      changed,
    }),
    [people, changed],
  );
}

/** The avatars alone, announcing the page: for a header with no text to edit (the peek). */
export function PagePresenceAvatars({ subject }: { subject: PresenceSubject }) {
  return <PresenceAvatars people={usePagePresence(subject).people} />;
}

// Who else is on an issue, project or document page (SPEC-045 §5.2), for its header and the line
// under its text. One call per open page: it announces the page while mounted.
import type { PresenceHandle, PresenceSubject } from '@surface/sync-client';
import { User } from '@surface/domain/model';
import { EditingNotice, PresenceAvatars, type PresencePerson } from '@surface/ui';
import { useCallback, useEffect, useRef } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { fileUrl } from '../files/url.js';

/**
 * Announces the page while mounted (`''`: nothing, for an archived or deleted one). Returns what
 * to call on each change to its text. It reads nobody's presence, so the page that calls it
 * doesn't render again when others come and go.
 */
export function usePresenceAnnounce(subject: PresenceSubject | ''): () => void {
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
  return useCallback(() => handle.current?.changed(), []);
}

/** Who else is there. */
function usePresencePeople(subject: PresenceSubject | ''): PresencePerson[] {
  const app = useApp();
  const store = useObserved(useCallback(() => app.readyStore, [app]));
  return useObserved(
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
}

/** The avatars in a page's header. */
export function PresenceHeader({ subject }: { subject: PresenceSubject | '' }) {
  return <PresenceAvatars people={usePresencePeople(subject)} />;
}

/** "Leo is editing", under the page's text. */
export function PresenceNotice({ subject }: { subject: PresenceSubject | '' }) {
  const people = usePresencePeople(subject);
  return <EditingNotice names={people.filter((p) => p.editing).map((p) => p.name)} />;
}

/** The avatars, announcing the page: for a header with no text to edit (the peek). */
export function PagePresenceAvatars({ subject }: { subject: PresenceSubject }) {
  usePresenceAnnounce(subject);
  return <PresenceHeader subject={subject} />;
}

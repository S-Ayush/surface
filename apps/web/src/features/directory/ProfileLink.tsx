// A person's name that opens their profile, where the name is text and not a control (SPEC-023
// §3.7 item 5). A real link, so it can be opened in a new tab; a plain click stays in the app.
import { useRouter } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { profilePath } from './profile-path.js';
import styles from './ProfileLink.module.css';

export function ProfileLink({
  displayName,
  className,
  children,
}: {
  displayName: string;
  className?: string | undefined;
  children: ReactNode;
}) {
  // Null outside the app (stories, component tests): the link is then an ordinary one.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null;
  const href = profilePath(displayName);
  return (
    <a
      href={href}
      className={className === undefined ? styles.link : `${styles.link} ${className}`}
      onClick={(event) => {
        if (router === null) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        void router.navigate({ href });
      }}
    >
      {children}
    </a>
  );
}

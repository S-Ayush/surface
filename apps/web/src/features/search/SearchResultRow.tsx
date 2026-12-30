// One row of the Search page: an IssueRow's columns with highlights and an optional snippet line
// (SPEC-023 §3.2 item 4), or a project.
import { Avatar, PriorityIcon } from '@surface/ui';
import { isPriority } from '@surface/domain';
import { EntityIcon } from '../../command-menu/EntityRow.js';
import { MarkedText } from '../../command-menu/MarkedText.js';
import { fileUrl } from '../files/url.js';
import { shortDate } from '../issues/issue-view.js';
import type { ServerHit } from './search-server.js';
import styles from './SearchPage.module.css';

export function SearchResultRow({ hit, now }: { hit: ServerHit; now: Date }) {
  const { visual } = hit;
  const issue = visual.type === 'issue' ? visual : undefined;
  const src = fileUrl(issue?.assignee?.avatarFileId);
  return (
    <>
      <span className={styles.line}>
        {issue !== undefined && (
          <>
            <PriorityIcon priority={isPriority(issue.priority) ? issue.priority : 0} label={true} />
            <span className={styles.identifier}>{issue.identifier}</span>
          </>
        )}
        <span className={styles.icon}>
          <EntityIcon entity={hit} />
        </span>
        <span className={styles.title}>
          <MarkedText text={hit.title} ranges={hit.ranges} />
        </span>
        {issue?.archived === true && <span className={styles.badge}>Archived</span>}
        {issue === undefined ? (
          <span className={styles.meta}>{hit.detail}</span>
        ) : (
          <>
            <span className={styles.meta}>{shortDate(new Date(issue.updatedAt), now)}</span>
            <span className={styles.avatar}>
              {issue.assignee !== null && (
                <Avatar name={issue.assignee.name} size={16} {...(src ? { src } : {})} />
              )}
            </span>
          </>
        )}
      </span>
      {hit.snippet !== undefined && <span className={styles.snippet}>{hit.snippet}</span>}
    </>
  );
}

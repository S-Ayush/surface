// One search or recent row in the command menu (SPEC-023 §3.1 item 1).
import { Avatar, PriorityIcon, StatusIcon, ViewIcon } from '@surface/ui';
import { isPriority } from '@surface/domain';
import { Box } from 'lucide-react';
import { fileUrl } from '../features/files/url.js';
import { isColorHue } from '../features/issues/issue-view.js';
import type { Entity } from './entity.js';
import { MarkedText } from './MarkedText.js';
import styles from './EntityRow.module.css';

const hueOf = (color: string) => (isColorHue(color) ? color : 'gray');

export function EntityIcon({ entity }: { entity: Entity }) {
  const { visual } = entity;
  switch (visual.type) {
    case 'issue':
      return <StatusIcon category={visual.status.category} color={hueOf(visual.status.color)} />;
    case 'user': {
      const src = fileUrl(visual.avatarFileId);
      return <Avatar name={visual.name} size={16} aria-hidden="true" {...(src ? { src } : {})} />;
    }
    case 'view':
      return <ViewIcon icon={visual.icon} color={visual.color} />;
    case 'project':
      return (
        <Box
          className={styles.icon}
          style={{ color: `var(--label-${hueOf(visual.color)})` }}
          aria-hidden="true"
        />
      );
    case 'team':
    case 'label':
      return (
        <span
          className={visual.type === 'team' ? styles.square : styles.dot}
          style={{ background: `var(--label-${hueOf(visual.color)})` }}
          aria-hidden="true"
        />
      );
  }
}

export function EntityRow({ entity }: { entity: Entity }) {
  const { visual } = entity;
  const assignee = visual.type === 'issue' ? visual.assignee : null;
  const src = fileUrl(assignee?.avatarFileId);
  return (
    <>
      {visual.type === 'issue' && (
        <PriorityIcon priority={isPriority(visual.priority) ? visual.priority : 0} />
      )}
      {visual.type === 'issue' && <span className={styles.identifier}>{visual.identifier}</span>}
      <span className={styles.lead}>
        <EntityIcon entity={entity} />
      </span>
      <span className={styles.title}>
        <MarkedText text={entity.title} ranges={entity.ranges} />
      </span>
      {visual.type !== 'issue' && entity.detail !== '' && (
        <span className={styles.detail}>{entity.detail}</span>
      )}
      {assignee !== null && <Avatar name={assignee.name} size={16} {...(src ? { src } : {})} />}
    </>
  );
}

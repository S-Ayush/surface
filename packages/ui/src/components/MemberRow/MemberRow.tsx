import type { CSSProperties, MouseEvent } from 'react';
import { cx } from '../../internal/cx.js';
import type { LabelHue } from '../../tokens.gen.js';
import { VisuallyHidden } from '../../visually-hidden.js';
import { Avatar } from '../Avatar/Avatar.js';
import { Badge } from '../Badge/Badge.js';
import { LabelChip } from '../LabelChip/LabelChip.js';
import styles from './MemberRow.module.css';

export type MemberRowTeam = { id: string; key: string; color: LabelHue };

export type MemberRowProps = {
  /** 1-based position in the grid: `aria-rowindex`. */
  rowIndex: number;
  name: string;
  /** Shown as `@displayName`. */
  displayName: string;
  email: string;
  avatarUrl?: string;
  /** Shows the Admin badge. */
  admin?: boolean;
  /** Shows the Deactivated badge (SPEC-023 §3.7 item 2). */
  deactivated?: boolean;
  /** The teams the viewer may see this member in; the caller has already left out the others. */
  teams?: readonly MemberRowTeam[];
  /** Team chips shown before the rest collapse into "+N". Default 4, or 2 when `compact`. */
  maxTeams?: number;
  /**
   * The screen is narrower than 768 px (SPEC-023 §7.3, NFR-20), not the density setting: the row
   * shows the avatar, name and team chips only. `@displayName`, the email and the Admin and
   * Deactivated badges are not rendered, so assistive tech gets what the screen shows.
   */
  compact?: boolean;
  focused?: boolean;
  /** Draw the keyboard-focus treatment for a focused row (the list turns it off until a key). */
  showFocus?: boolean;
  /** Roving tabindex from VirtualList. */
  tabIndex?: 0 | -1;
  /** `aria-level` in a treegrid: rows default to 2, under a group header. */
  level?: number;
  style?: CSSProperties;
  className?: string;
  /** Click on the row. Absent, the row isn't a link and shows no pointer. */
  onOpen?: () => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  /** Marks the row as a right-click target (SPEC-022 §3.11). */
  'data-context-target'?: string;
  'data-context-id'?: string;
};

/**
 * One member in the directory (SPEC-023 §3.7 item 1, design-system §5.3): avatar, name,
 * `@displayName`, email, Admin badge and team chips. It is a `row` of a `treegrid` like IssueRow
 * (44 px, 36 px compact); the list owns focus and the keys.
 */
export function MemberRow({
  rowIndex,
  name,
  displayName,
  email,
  avatarUrl,
  admin = false,
  deactivated = false,
  teams = [],
  maxTeams,
  compact = false,
  focused = false,
  showFocus = true,
  tabIndex = -1,
  level = 2,
  style,
  className,
  onOpen,
  onContextMenu,
  'data-context-target': contextTarget,
  'data-context-id': contextId,
}: MemberRowProps) {
  const shown = teams.slice(0, maxTeams ?? (compact ? 2 : 4));
  const hidden = teams.length - shown.length;
  return (
    <div
      role="row"
      aria-rowindex={rowIndex}
      aria-level={level}
      tabIndex={tabIndex}
      data-focused={focused || undefined}
      data-focus-visible={(focused && showFocus) || undefined}
      data-compact={compact || undefined}
      data-deactivated={deactivated || undefined}
      data-clickable={onOpen !== undefined || undefined}
      className={cx(styles.root, compact && styles.compact, className)}
      style={style}
      onClick={onOpen}
      onContextMenu={onContextMenu}
      data-context-target={contextTarget}
      data-context-id={contextId}
    >
      <div role="gridcell" className={cx(styles.cell, styles.person)}>
        <Avatar name={name} src={avatarUrl} size={24} />
        <span className={styles.name}>{name}</span>
        {!compact && <span className={styles.handle}>@{displayName}</span>}
      </div>
      {!compact && (
        <div role="gridcell" className={cx(styles.cell, styles.badges)}>
          {admin && <Badge variant="accent">Admin</Badge>}
          {deactivated && <Badge>Deactivated</Badge>}
        </div>
      )}
      {!compact && (
        <div role="gridcell" className={cx(styles.cell, styles.email)}>
          <span className={styles.emailText}>{email}</span>
        </div>
      )}
      <div role="gridcell" className={cx(styles.cell, styles.teams)}>
        {teams.length > 0 && (
          <>
            <VisuallyHidden>{`Teams: ${teams.map((team) => team.key).join(', ')}`}</VisuallyHidden>
            <span aria-hidden="true" className={styles.teamsInner}>
              {shown.map((team) => (
                <LabelChip key={team.id} name={team.key} color={team.color} />
              ))}
              {hidden > 0 && <span className={styles.more}>+{hidden}</span>}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

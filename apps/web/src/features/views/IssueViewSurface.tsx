// What a page hosts to show issues on a view state (PLAN-020 S14): the list now, the board from
// S18. PLAN-021 S16's pages render this and own the header, the toolbar and the empty states.
import type { ViewState } from '@surface/domain';
import type { ReactNode } from 'react';
import { IssueList } from '../issues/IssueList.js';
import type { ListScope } from '../issues/list-model.js';
import type { IssueRows } from '../issues/useIssueRows.js';
import { isDefaultViewState } from '../issues/view-groups.js';

export interface IssueViewSurfaceProps {
  /** The teams the view shows: what a drag or keyboard move resolves against. */
  readonly scope: ListScope;
  readonly ariaLabel: string;
  /** Focus memory and collapse state live under this key: the view. */
  readonly viewKey: string;
  readonly href: string;
  readonly viewState: ViewState;
  /** S19's display controls call this; the list itself never changes the state. */
  readonly setViewState: (next: ViewState) => void;
  /** The page's `useIssueRows`, which it reads once for its count and for this. */
  readonly rows: IssueRows;
  /** What the page shows instead of the list: loading, empty or an unreadable filter. */
  readonly fallback: (rows: IssueRows) => ReactNode;
}

const groupingKey = (state: ViewState): string =>
  JSON.stringify([state.grouping, state.subGrouping]);

export function IssueViewSurface(props: IssueViewSurfaceProps) {
  const { scope, viewState, rows } = props;
  if (!rows.ready || rows.groups.length === 0) return props.fallback(rows);
  const custom = !isDefaultViewState(viewState);
  // Collapse choices belong to a view and a grouping (AC-7); the default keeps M1's key.
  const listKey = custom ? `${props.viewKey}:${groupingKey(viewState)}` : props.viewKey;
  return (
    <IssueList
      key={listKey}
      ariaLabel={props.ariaLabel}
      listKey={listKey}
      href={props.href}
      groups={rows.groups}
      move={{ scope, viewState }}
      {...(custom ? { columns: viewState.properties } : {})}
    />
  );
}

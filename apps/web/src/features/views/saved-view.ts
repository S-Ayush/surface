// The saved view a list page shows (SPEC-021 §3.4). Its own file: the page and its actions both
// need it, and neither may import the other for it.
import type { Filter } from '@surface/domain';

export interface SavedViewRef {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
  /** Who sees it: a copy of the view starts with the same (§3.4 item 2). */
  readonly scope: 'workspace' | 'team' | 'personal';
  readonly teamId: string | null;
  readonly filters: Filter;
}

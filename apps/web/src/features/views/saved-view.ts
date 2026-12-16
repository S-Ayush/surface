// The saved view a list page shows (SPEC-021 §3.4). Its own file: the page and its actions both
// need it, and neither may import the other for it.
import type { Filter } from '@surface/domain';

export interface SavedViewRef {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
  readonly filters: Filter;
}

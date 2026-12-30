// What the search index holds and answers (SPEC-023 §4.1). Plain data only: it crosses the worker
// boundary, so there are no instances, functions or MobX here.
import type { StatusCategory } from '@surface/domain';

export type SearchDoc =
  | {
      readonly kind: 'issue';
      readonly id: string;
      /** `ENG-42`, or empty while the number is pending. */
      readonly identifier: string;
      readonly title: string;
      readonly statusCategory: StatusCategory;
      readonly archived: boolean;
      readonly updatedAt: number;
      readonly createdAt: number;
    }
  | { readonly kind: 'project'; readonly id: string; readonly name: string; readonly extra: string }
  /** `extra` is the display name and email. */
  | { readonly kind: 'user'; readonly id: string; readonly name: string; readonly extra: string }
  /** `extra` is the team key. */
  | { readonly kind: 'team'; readonly id: string; readonly name: string; readonly extra: string }
  /** `extra` is "Group/Label" for a label in a group. */
  | { readonly kind: 'label'; readonly id: string; readonly name: string; readonly extra: string }
  /** `extra` is the description. */
  | { readonly kind: 'view'; readonly id: string; readonly name: string; readonly extra: string };

export type SearchKind = SearchDoc['kind'];
export const SEARCH_KINDS = ['issue', 'project', 'user', 'team', 'label', 'view'] as const;

export type SearchOrder = 'relevance' | 'updatedAt' | 'createdAt';

export interface SearchOptions {
  /** How many of each kind to return; a kind left out is not searched. */
  readonly limits: Partial<Record<SearchKind, number>>;
  readonly order?: SearchOrder;
  /** Default true (SPEC-023 §3.2 item 7). */
  readonly includeArchived?: boolean;
}

/** `ranges` are `[start, end)` offsets into the issue's title, or the row's name, as saved. */
export interface SearchMatch {
  readonly id: string;
  readonly ranges: readonly (readonly [number, number])[];
}

export interface SearchResult {
  readonly matches: Readonly<Record<SearchKind, readonly SearchMatch[]>>;
  /** Every matching issue, before the limit. */
  readonly issueTotal: number;
}

export const EMPTY_RESULT: SearchResult = {
  matches: { issue: [], project: [], user: [], team: [], label: [], view: [] },
  issueTotal: 0,
};

export interface DocKey {
  readonly kind: SearchKind;
  readonly id: string;
}

export type ToWorker =
  | {
      readonly type: 'apply';
      readonly upserts: readonly SearchDoc[];
      readonly removes: readonly DocKey[];
    }
  /** The first build is complete. */
  | { readonly type: 'built' }
  | {
      readonly type: 'query';
      readonly id: number;
      readonly text: string;
      readonly options: SearchOptions;
    };

export type FromWorker = {
  readonly type: 'result';
  readonly id: number;
  readonly result: SearchResult;
};

// A made-up workspace behind the editor's `mentions` provider.
import type { MentionCandidate, MentionProvider } from '../../src/mention/provider.js';

export const ANA = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';
export const ISSUE = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7c';
export const PROJECT = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7d';

const candidates: readonly MentionCandidate[] = [
  { kind: 'project', id: PROJECT, label: 'Apollo' },
  { kind: 'user', id: ANA, label: 'ana', detail: 'Ana Ruiz' },
  { kind: 'issue', id: ISSUE, label: 'Fix login', detail: 'ENG-42' },
];

const LABELS: Readonly<Record<string, string>> = {
  [ANA]: '@ana',
  [ISSUE]: 'ENG-42 Fix login',
  [PROJECT]: 'Apollo',
};

export const provider: MentionProvider = {
  search: (query) =>
    candidates.filter((c) =>
      `${c.label} ${c.detail ?? ''}`.toLowerCase().includes(query.toLowerCase()),
    ),
  resolve: ({ id }) => {
    const label = LABELS[id];
    return label === undefined ? null : { label };
  },
  findIssue: (identifier) => (identifier === 'ENG-42' ? ISSUE : null),
};

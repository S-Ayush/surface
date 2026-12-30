// SPEC-041 §7 "`@` list": who and what is offered, in which order, and only a private team's
// members for text in that team.
import { PRODUCTION_MODELS } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { ObjectPool } from '../../../packages/sync-client/src/pool.js';
import { mentionProvider, type MentionScope } from '../src/features/mentions/provider.js';
import { MentionResolver } from '../src/features/mentions/resolver.js';
import { MENTION_IDS, mentionPool } from './mention-fixtures.js';

function provider(
  scope: MentionScope = {},
  go: (href: string, newTab: boolean) => void = () => {},
) {
  const pool = mentionPool(new ObjectPool(PRODUCTION_MODELS));
  const resolver = new MentionResolver({ pool, connection: 'online' }, MENTION_IDS.ada, () =>
    Promise.resolve([]),
  );
  return mentionProvider(
    {
      pool,
      resolver,
      search: () => ({
        query: () =>
          Promise.resolve({
            matches: {
              issue: [{ id: MENTION_IDS.issue, ranges: [] }],
              project: [],
              user: [],
              team: [],
              label: [],
              view: [],
            },
            issueTotal: 1,
          }),
      }),
      go,
    },
    scope,
  );
}

const listed = async (scope: MentionScope, query: string) =>
  (await provider(scope).search(query)).map((c) => `${c.kind}:${c.label}`);

describe('mentionProvider', () => {
  it('opens what a chip names, and nothing the reader cannot see (SPEC-041 §3 flow 3)', () => {
    const went: [string, boolean][] = [];
    const made = provider({}, (href, newTab) => went.push([href, newTab]));
    expect(made.open?.({ kind: 'issue', id: MENTION_IDS.issue }, { newTab: false })).toBe(true);
    expect(made.open?.({ kind: 'user', id: MENTION_IDS.ada }, { newTab: true })).toBe(true);
    const unseen = '00000000-0000-7000-8000-000000000999';
    expect(made.open?.({ kind: 'project', id: unseen }, { newTab: false })).toBe(false);
    expect(went).toEqual([
      ['/issue/ENG-4/fix-sign-in', false],
      ['/profiles/ada', true],
    ]);
  });

  it('offers only people before anything is typed, and no deactivated one', async () => {
    expect(await listed({}, '')).toEqual(['user:ada', 'user:ben']);
  });

  it('matches people by display name before name, then issues and projects', async () => {
    expect(await listed({}, 'ad')).toEqual([
      'user:ada',
      'user:ben',
      'issue:Fix sign-in',
      'project:Adoption',
    ]);
  });

  it('offers only members for text in a private team', async () => {
    expect(await listed({ teamId: MENTION_IDS.secret }, '')).toEqual(['user:ada']);
    expect(await listed({ issueId: MENTION_IDS.secretIssue }, '')).toEqual(['user:ada']);
    expect(await listed({ issueId: MENTION_IDS.issue }, '')).toEqual(['user:ada', 'user:ben']);
  });

  it('resolves what it can see, and finds an issue by identifier', () => {
    const made = provider();
    expect(made.resolve({ kind: 'user', id: MENTION_IDS.ben })).toEqual({ label: '@ben' });
    expect(made.resolve({ kind: 'project', id: MENTION_IDS.issue })).toBeNull();
    expect(made.findIssue('ENG-4')).toBe(MENTION_IDS.issue);
    expect(made.findIssue('ENG-5')).toBeNull();
    expect(made.findIssue('NOPE-1')).toBeNull();
  });
});

// SPEC-023 §3.3, §4.1 (PLAN-023 S12): the device's index. The shared case table is the one the
// server answers too, so the two agree.
import { SEARCH_CASES } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { SearchIndex } from '../src/search/index-core.js';
import type { SearchDoc, SearchOptions } from '../src/search/types.js';

const issue = (
  id: string,
  identifier: string,
  title: string,
  more: Partial<Extract<SearchDoc, { kind: 'issue' }>> = {},
): SearchDoc => ({
  kind: 'issue',
  id,
  identifier,
  title,
  statusCategory: 'started',
  archived: false,
  updatedAt: 0,
  createdAt: 0,
  ...more,
});

const indexOf = (...docs: SearchDoc[]) => {
  const index = new SearchIndex();
  for (const doc of docs) index.upsert(doc);
  return index;
};
const all: SearchOptions = { limits: { issue: 50, user: 5, team: 5, label: 5 } };
const ids = (index: SearchIndex, query: string, options = all) =>
  index.search(query, options).matches.issue.map((m) => m.id);

describe('the shared search cases', () => {
  it.each(SEARCH_CASES)('$name', ({ query, issues, expected }) => {
    const index = indexOf(...issues.map((i) => issue(i.id, i.identifier, i.title)));
    expect(ids(index, query).sort()).toEqual([...expected].sort());
  });
});

describe('matching', () => {
  const index = indexOf(
    issue('a', 'ENG-1', 'Fix the login redirect'),
    issue('b', 'ENG-2', 'Redirect loop after sign in'),
  );

  it('needs every word, and reads only the last one as a prefix', () => {
    expect(ids(index, 'login redir')).toEqual(['a']);
    expect(ids(index, 'redir login')).toEqual([]);
    expect(ids(index, 'redirect missing')).toEqual([]);
  });

  it('tolerates one typo from four letters', () => {
    expect(ids(index, 'logim redirect')).toEqual(['a']);
    expect(ids(index, 'fis redirect')).toEqual([]);
  });

  it('drops stop words', () => {
    expect(ids(index, 'the login')).toEqual(['a']);
  });

  it('always reads the word being typed as a prefix, common words too', () => {
    const own = indexOf(
      issue('a', 'ENG-1', 'Tidy up the onboarding copy'),
      issue('b', 'ENG-2', 'Login theory'),
      issue('c', 'ENG-3', 'Login page'),
    );
    expect(ids(own, 'on')).toEqual(['a']);
    expect(ids(own, 'the').sort()).toEqual(['a', 'b']);
    expect(ids(own, 'login the')).toEqual(['b']);
    // Nothing starts with it: a common word among others is still left out.
    expect(ids(own, 'page the')).toEqual(['c']);
  });

  it('marks the matched words in the title as saved', () => {
    const [match] = index.search('login redir', all).matches.issue;
    const title = 'Fix the login redirect';
    expect(match?.ranges.map(([s, e]) => title.slice(s, e))).toEqual(['login', 'redir']);
  });

  it('marks text saved in the decomposed form', () => {
    const title = 'Cafe\u0301 menu';
    const [match] = indexOf(issue('c', 'ENG-3', title)).search('caf\u00e9', all).matches.issue;
    expect(match?.ranges.map(([s, e]) => title.slice(s, e))).toEqual(['Cafe\u0301']);
  });

  it('puts the exact identifier first, then open before done, and can leave archived out', () => {
    const ranked = indexOf(
      issue('done', 'ENG-4', 'Ship ENG-6 notes', { statusCategory: 'completed' }),
      issue('open', 'ENG-5', 'Ship ENG-6 build'),
      issue('exact', 'ENG-6', 'Anything', { statusCategory: 'canceled' }),
      issue('old', 'ENG-7', 'Ship ENG-6 archive', { archived: true }),
    );
    expect(ids(ranked, 'eng-6')).toEqual(['exact', 'open', 'done', 'old']);
    expect(ids(ranked, 'eng-6', { ...all, includeArchived: false })).not.toContain('old');
  });

  it('forgets a removed row at once, its identifier too', () => {
    const own = indexOf(issue('a', 'ENG-1', 'Secret plan'));
    own.remove('issue', 'a');
    expect(ids(own, 'secret')).toEqual([]);
    expect(ids(own, 'eng-1')).toEqual([]);
    expect(own.ids('issue')).toEqual([]);
  });

  it('finds people by name, handle and email, and teams by key', () => {
    const entities = indexOf(
      { kind: 'user', id: 'u', name: 'Ada Lovelace', extra: 'ada ada@example.com' },
      { kind: 'team', id: 't', name: 'Engineering', extra: 'ENG' },
    );
    expect(entities.search('love', all).matches.user.map((m) => m.id)).toEqual(['u']);
    expect(entities.search('eng', all).matches.team.map((m) => m.id)).toEqual(['t']);
  });
});

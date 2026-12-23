// PLAN-021 S4 (SPEC-021 §6): the schemas and examples of `view.get` and `view.list`, and that
// they are plain queries any signed-in user may call (visibility is the handlers' job, in SQL).
//
// Mutation to check (nobody has run this test or shown it fails with it): give `viewGet` an
// `optimistic` function or `destructive: true`. The query tests fail.
import { DEFAULT_VIEW_STATE, FilterSchema, userActor, ViewStateSchema } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { evaluatePermission } from '../permission.js';
import { HiddenSettingsSchema, viewGet, viewList, ViewSchema } from './view.js';

const ID = '0192f0c1-7e5a-7b3c-9d4e-0000000000d1';
const user = userActor({ userId: ID, role: 'member', memberships: [] });

describe('view.get and view.list', () => {
  it('are non-destructive queries with no optimistic write', () => {
    for (const op of [viewGet, viewList]) {
      expect(op.kind).toBe('query');
      expect(op.destructive).toBe(false);
      expect(op.domain).toBe('view');
      expect('optimistic' in op && op.optimistic !== undefined).toBe(false);
    }
  });

  it('accept their examples', () => {
    for (const example of viewGet.examples ?? [])
      expect(viewGet.input.safeParse(example).success).toBe(true);
    for (const example of viewList.examples ?? [])
      expect(viewList.input.safeParse(example).success).toBe(true);
  });

  it('refuse a scope that is not workspace, team or personal', () => {
    expect(viewList.input.safeParse({ scope: 'shared' }).success).toBe(false);
    expect(viewList.input.safeParse({ scope: 'personal' }).success).toBe(true);
  });

  it('let any signed-in user call them', () => {
    expect(evaluatePermission(viewGet, user, {}, {}).allowed).toBe(true);
    expect(evaluatePermission(viewList, user, {}, {}).allowed).toBe(true);
  });
});

describe('ViewOutput', () => {
  const output = {
    id: ID,
    model: 'issue',
    name: 'Open bugs',
    description: '',
    icon: null,
    color: null,
    scope: 'personal',
    team: null,
    owner: { id: ID, name: 'Ana' },
    filters: { and: [] },
    display: DEFAULT_VIEW_STATE,
    url: `https://surface.example.com/view/${ID}/open-bugs`,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
  };

  it('accepts a personal view with no team and refuses an unknown model or scope', () => {
    expect(ViewSchema.safeParse(output).success).toBe(true);
    // SPEC-034 §4: `project` is a model since M3; a model nobody defined still fails.
    expect(ViewSchema.safeParse({ ...output, model: 'document' }).success).toBe(false);
    expect(ViewSchema.safeParse({ ...output, scope: 'shared' }).success).toBe(false);
  });
});

describe('ViewOutput with hidden settings (SPEC-021 §5.2, PLAN-021 S7a)', () => {
  const base = {
    id: ID,
    model: 'issue',
    name: 'Open bugs',
    description: '',
    icon: null,
    color: null,
    scope: 'workspace',
    team: null,
    owner: { id: ID, name: 'Ana' },
    url: `https://surface.example.com/view/${ID}/open-bugs`,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
  };
  const hidden = { hidden: true, reason: 'This API key cannot see them.' };

  it('accepts the marker in both fields, so the types and the catalog show both can be missing', () => {
    expect(ViewSchema.safeParse({ ...base, filters: hidden, display: hidden }).success).toBe(true);
  });

  it('never reads the marker as a filter, so passing it on to issue.list is refused', () => {
    expect(FilterSchema.safeParse(hidden).success).toBe(false);
    expect(ViewStateSchema.safeParse(hidden).success).toBe(false);
    expect(HiddenSettingsSchema.safeParse({ ...hidden, hidden: false }).success).toBe(false);
  });

  it('keeps `filters` and `display` required, so `fields` can only pick the marker or the value', () => {
    expect(ViewSchema.safeParse({ ...base, display: DEFAULT_VIEW_STATE }).success).toBe(false);
    expect(ViewSchema.safeParse({ ...base, filters: { and: [] } }).success).toBe(false);
  });
});

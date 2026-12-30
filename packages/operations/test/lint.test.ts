// AC-9: the registry lint catches each SPEC-003 §11 rule, one failing fixture per rule.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { eachOrSkip, elementFail, IssueRef, LabelRef, orAbsent, StatusRef } from '@surface/domain';
import { ALL_OPERATIONS, connectionOf, defineOperation, listInput } from '../src/index.js';
import type { AnyOperation } from '../src/index.js';
import {
  catalogSnapshot,
  CHECKED_ID_ADR_OPERATIONS,
  CHECKED_ID_ADR_PATHS,
  CHECKED_ID_OPERATIONS,
  checkedIdProblems,
  LENIENT_REF_OPERATIONS,
  lenientRefProblems,
  lintOperations,
  OPAQUE_ID_OPERATIONS,
  OWN_PAGE_SHAPE_OPERATIONS,
  parseSnapshot,
  type LintRule,
} from '../src/lint.js';
import { TeamRef, teamUpdate } from './fixtures.js';
import committedSnapshot from '../catalog.snapshot.json' with { type: 'json' };
import { LINT_FIXTURES } from './lint-fixtures/index.js';

describe('one fixture per rule (AC-9)', () => {
  it('has a fixture for each rule', () => {
    expect(LINT_FIXTURES.map((f) => f.rule)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('passes the valid operation the fixtures are made from', () => {
    expect(lintOperations([teamUpdate], { snapshot: catalogSnapshot([teamUpdate]) })).toEqual([]);
  });

  it.each(LINT_FIXTURES)('reports rule $rule, and only rule $rule', (fixture) => {
    const problems = lintOperations(
      [fixture.operation],
      fixture.snapshot ? { snapshot: fixture.snapshot } : {},
    );
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem.rule).toBe(fixture.rule);
      expect(problem.message).toMatch(fixture.message);
    }
  });
});

describe('the built-in operations', () => {
  // This is `pnpm registry:lint` inside `pnpm test`, so CI fails on any problem (§11).
  it('pass every rule against the committed catalog snapshot', () => {
    const snapshot = parseSnapshot(committedSnapshot);
    expect(lintOperations(ALL_OPERATIONS, { snapshot, wholeRegistry: true })).toEqual([]);
  });

  // Rule 9 on the whole registry, as `registry:lint` runs it, without running the command: the
  // default list may name only operations that exist, and the markers and the list agree (§11).
  it('rule 9: every LENIENT_REF_OPERATIONS entry names an operation in the registry', () => {
    const names = new Set(ALL_OPERATIONS.map((op) => String(op.name)));
    const missing = LENIENT_REF_OPERATIONS.filter((entry) => !names.has(entry.operation));
    expect(missing).toEqual([]);
    const snapshot = parseSnapshot(committedSnapshot);
    const rule9 = lintOperations(ALL_OPERATIONS, { snapshot, wholeRegistry: true }).filter(
      (problem) => problem.rule === 9,
    );
    expect(rule9).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

function query(
  name: string,
  input: z.ZodObject,
  output: z.ZodType,
  examples: readonly Record<string, unknown>[] = [{}],
): AnyOperation {
  return defineOperation({
    name,
    kind: 'query',
    domain: 'team',
    summary: 'Fixture',
    description: 'Fixture for lint tests.',
    keywords: ['fixture', 'lint'],
    input,
    output,
    permission: (p) => p.any(),
    destructive: false,
    examples,
  });
}

function rules(ops: readonly AnyOperation[], released?: readonly AnyOperation[]) {
  return lintOperations(ops, released ? { snapshot: catalogSnapshot(released) } : {}).map(
    (p): [LintRule, string] => [p.rule, p.message.replace(/\. Add a new operation.*$/, '')],
  );
}

describe('rules 1 and 7: the other required fields and unique names', () => {
  it('flags no examples, no permission and an overlong description as rule 1', () => {
    const noPermission: AnyOperation = { ...teamUpdate };
    Reflect.deleteProperty(noPermission, 'permission');
    expect(rules([{ ...teamUpdate, examples: [] }])).toEqual([
      [1, 'examples needs at least 1 input, like { team: "ENG" }'],
    ]);
    expect(rules([noPermission])).toEqual([[1, 'permission is required, like (p) => p.admin()']]);
    expect(rules([{ ...teamUpdate, description: 'x'.repeat(401) }])).toEqual([
      [1, 'description must be 400 characters or fewer (401)'],
    ]);
  });

  it('flags a second operation with the same name as rule 7', () => {
    expect(rules([teamUpdate, { ...teamUpdate }])).toEqual([
      [7, 'name is used by another operation. Names must be unique'],
    ]);
  });
});

describe('rule 4: reference types', () => {
  const uuid = '0192f0c1-7e5a-7b3c-9d4e-1f2a3b4c5d6e';
  const mutation = (name: string, input: z.ZodObject, internal = false): AnyOperation => ({
    ...teamUpdate,
    name,
    input,
    examples: [{ id: uuid, team: 'ENG' }],
    internal,
  });

  it("allows a create op's own client-generated id, refs, and internal ops", () => {
    expect(rules([mutation('team.create', z.object({ id: z.uuid(), team: TeamRef }))])).toEqual([]);
    expect(rules([mutation('team.touch', z.object({ id: z.uuid() }), true)])).toEqual([]);
  });

  it('exempts systemOnly ops, which only jobs call (SPEC-003 §11)', () => {
    const { ui: _ui, ...rest } = mutation('team.touch', z.object({ id: z.uuid(), team: z.uuid() }));
    const op = { ...rest, examples: [{ id: uuid, team: uuid }] };
    expect(rules([{ ...op, systemOnly: true }])).toEqual([]);
    // The same input on a public op is flagged, so the exemption is what passes it.
    expect(rules([op]).map(([rule]) => rule)).toEqual([4, 4]);
  });

  it('exempts the opaqueIds an op names, and flags a name that is no uuid path (SPEC-012 D23)', () => {
    const input = z.object({ teamId: z.uuid(), data: z.object({ ids: z.array(z.uuid()) }) });
    const op = {
      ...mutation('draft.save', input),
      examples: [{ teamId: uuid, data: { ids: [] } }],
    };
    expect(rules([op]).map(([rule]) => rule)).toEqual([4, 4]);
    expect(rules([{ ...op, opaqueIds: ['teamId', 'data.ids[]'] }])).toEqual([]);
    // Only the named path is exempt.
    expect(rules([{ ...op, opaqueIds: ['teamId'] }]).map(([, m]) => m.split(' is')[0])).toEqual([
      'input data.ids[]',
    ]);
    expect(rules([{ ...op, opaqueIds: ['teamId', 'data.ids[]', 'gone'] }])).toEqual([
      [4, 'opaqueIds names gone, which is not a uuid in the input. Remove it'],
    ]);
  });

  it('allows opaqueIds only on the reviewed operations (ADR-0025)', () => {
    const input = z.object({ teamId: z.uuid() });
    const op = {
      ...mutation('team.keep', input),
      examples: [{ teamId: uuid }],
      opaqueIds: ['teamId'],
    };
    expect(rules([op])).toEqual([
      [
        4,
        'has opaqueIds, which only the operations in OPAQUE_ID_OPERATIONS may use. Use reference types, or record why in an ADR (ADR-0025)',
      ],
    ]);
  });

  it('the allowlist is the two draft operations and audit.list, and they are the ones that use it', () => {
    // Changing either list is a reviewed decision (ADR-0025, ADR-0042), so this test changes with it.
    expect(OPAQUE_ID_OPERATIONS).toEqual(['draft.save', 'draft.discard', 'audit.list']);
    expect(ALL_OPERATIONS.filter((op) => op.opaqueIds !== undefined).map((op) => op.name)).toEqual([
      'draft.save',
      'draft.discard',
      'audit.list',
    ]);
  });

  it('flags ids elsewhere, nested and in arrays', () => {
    const input = z.object({
      id: z.uuid(),
      team: TeamRef,
      moves: z.array(z.object({ to: z.uuid().nullable() })).optional(),
    });
    expect(
      rules([mutation('team.update', input)]).map(([rule, m]) => [rule, m.split(' is')[0]]),
    ).toEqual([
      [4, 'input id'],
      [4, 'input moves[].to'],
    ]);
  });
});

describe('rule 6: list conventions', () => {
  it('excepts only audit.list, and only it needs the exception (ADR-0042)', () => {
    expect(OWN_PAGE_SHAPE_OPERATIONS).toEqual(['audit.list']);
    const audit = ALL_OPERATIONS.find((op) => op.name === 'audit.list');
    expect(Object.keys((audit?.input as z.ZodObject).shape)).not.toContain('orderBy');
  });

  const node = z.object({ id: z.uuid(), name: z.string() });

  it('passes a list built from listInput and connectionOf, with extra inputs', () => {
    expect(
      rules([
        query('team.list', z.object({ ...listInput, team: TeamRef }), connectionOf(node), [
          { team: 'ENG' },
        ]),
      ]),
    ).toEqual([]);
  });

  it('flags a changed list field and a mutation named list', () => {
    const input = z.object({ ...listInput, limit: z.int().min(1).max(500).default(50) });
    const list = query('team.list', input, connectionOf(node));
    expect(rules([list])).toEqual([[6, expect.stringMatching(/^input limit differs/)]]);
    const valid = query('team.list', z.object(listInput), connectionOf(node));
    expect(rules([{ ...valid, kind: 'mutation' }])).toEqual([[6, 'a list must be a query']]);
  });

  it('applies to list verbs only', () => {
    expect(rules([query('team.listless', z.object({}), node)])).toEqual([]);
  });
});

describe('rule 8: breaking changes against the snapshot', () => {
  const Out = z.object({
    id: z.uuid(),
    name: z.string(),
    icon: z.string(),
    kind: z.enum(['a', 'b']),
    owner: z.object({ id: z.uuid(), name: z.string() }),
  });
  const In = z.object({
    name: z.string().optional(),
    count: z.number().optional(),
    kind: z.enum(['a', 'b']).optional(),
    note: z.string().nullable().optional(),
  });
  const v1 = query('team.read', In, Out);
  const v2 = (input: z.ZodObject, output: z.ZodType = Out) => query('team.read', input, output);
  const breaks = (next: AnyOperation) =>
    rules([next], [v1]).flatMap(([rule, m]) => (rule === 8 ? [m] : []));

  it('allows additions: optional inputs, outputs, wider inputs, new output enum values', () => {
    const input = In.extend({
      extra: z.string().optional(),
      kind: z.enum(['a', 'b', 'c']).optional(),
      count: z.number().nullable().optional(),
      // A required child of a new optional parent: old inputs leave the parent out.
      range: z.object({ from: z.string() }).optional(),
    });
    const output = Out.extend({ extra: z.boolean(), kind: z.enum(['a', 'b', 'c']) });
    expect(breaks(v2(input, output))).toEqual([]);
  });

  it('rejects inputs that are removed, newly required or narrowed', () => {
    const input = z.object({
      name: z.string(),
      count: z.int().optional(),
      kind: z.enum(['a']).optional(),
      note: z.uuid().optional(),
    });
    expect(breaks(v2(input))).toEqual([
      'input count no longer accepts number',
      'input kind no longer accepts "b"',
      'input note no longer accepts null',
      'input note now requires format uuid',
      'input name is now required',
    ]);
    expect(breaks(v2(In.omit({ note: true })))).toEqual(['input note was removed']);
  });

  it('rejects outputs that are removed, made optional or widened', () => {
    const output = Out.omit({ owner: true }).extend({
      name: z.string().optional(),
      icon: z.string().nullable(),
      kind: z.string(),
    });
    expect(breaks(v2(In, output))).toEqual([
      'output name is no longer always present',
      'output icon can now be null',
      'output kind is no longer limited to its values',
      // Only the outermost removed field.
      'output owner was removed',
    ]);
  });

  it('compares list items on their own, so a null item is a change', () => {
    const before = query(
      'team.tags',
      z.object({ ids: z.array(z.string().nullable()).optional() }),
      z.object({ tags: z.array(z.string()), owners: z.array(z.object({ name: z.string() })) }),
    );
    const after = query(
      'team.tags',
      z.object({ ids: z.array(z.string()).optional() }),
      z.object({
        tags: z.array(z.string().nullable()),
        owners: z.array(z.object({ name: z.string() }).nullable()),
      }),
    );
    expect(rules([after], [before]).map(([, m]) => m)).toEqual([
      'input ids[] no longer accepts null',
      'output tags[] can now be null',
      'output owners[] can now be null',
    ]);
  });

  it('rejects tighter input bounds, a new pattern and a strict object, but not looser ones', () => {
    const before = query(
      'team.rename',
      z.object({ name: z.string().max(64).optional(), size: z.int().min(0).optional() }),
      z.object({ name: z.string().max(64) }),
    );
    const tighter = query(
      'team.rename',
      z.strictObject({
        name: z
          .string()
          .min(2)
          .max(8)
          .regex(/^[a-z]+$/)
          .optional(),
        size: z.int().min(1).optional(),
      }),
      // Output bounds are the server's business: callers only read the values.
      z.object({ name: z.string().max(8) }),
    );
    expect(rules([tighter], [before]).map(([, m]) => m)).toEqual([
      'input now rejects fields it does not name',
      'input name now has minLength 2',
      'input name now has maxLength 8 (was 64)',
      'input name must now match the pattern ^[a-z]+$',
      'input size now has minimum 1 (was 0)',
    ]);
    const looser = query(
      'team.rename',
      z.object({ name: z.string().max(100).optional(), size: z.int().optional() }),
      z.object({ name: z.string() }),
    );
    expect(rules([looser], [before])).toEqual([]);
  });

  it('rejects a changed kind and a removed operation, unless it was released deprecated', () => {
    expect(breaks({ ...v1, kind: 'mutation' })).toEqual(['kind changed from query to mutation']);
    expect(rules([], [v1])).toEqual([
      [8, 'was released and is now gone. Keep it, deprecated, until a release replaces it'],
    ]);
    const old = { ...v1, deprecated: { since: '0.2.0', replacedBy: 'team.get' } };
    const replacement = query('team.get', In, Out);
    expect(rules([replacement], [old, replacement])).toEqual([]);
    expect(rules([{ ...replacement, internal: true }], [old, replacement])).toEqual([
      [8, expect.stringMatching(/^was released and is now gone/)],
      [8, expect.stringMatching(/^was released and is now gone/)],
    ]);
  });

  it('rejects a deprecation pointing at an operation that does not exist', () => {
    const old = { ...v1, deprecated: { since: '0.2.0', replacedBy: 'team.gone' } };
    expect(rules([old], [old])).toEqual([
      [8, 'is deprecated in favour of team.gone, which is not a public operation'],
    ]);
  });

  it('ignores internal operations, which are never released', () => {
    expect(catalogSnapshot([{ ...v1, internal: true }])).toEqual({ operations: {} });
  });

  it('ignores systemOnly operations, which are never released', () => {
    expect(catalogSnapshot([{ ...v1, systemOnly: true }])).toEqual({ operations: {} });
    // A systemOnly op may change freely: no caller outside the server depends on it.
    expect(
      rules([{ ...v1, systemOnly: true, kind: 'query' }], [{ ...v1, systemOnly: true }]),
    ).toEqual([]);
  });
});

describe('the snapshot file format', () => {
  it('round-trips through JSON and rejects malformed files', () => {
    const snapshot = catalogSnapshot([teamUpdate]);
    expect(parseSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(() => parseSnapshot({ operations: { 'team.update': { kind: 'other' } } })).toThrow(
      /catalog\.snapshot\.json is malformed/,
    );
  });
});

describe('rule 9: lenient references, both ways (PLAN-020 S7, SPEC-003 §4 and §11)', () => {
  const lenient = (name: string, input: z.ZodObject): AnyOperation => ({
    ...teamUpdate,
    name,
    input,
    examples: [{ team: 'ENG' }],
  });
  const position = lenient(
    'team.place',
    z.object({
      team: TeamRef,
      position: z
        .object({
          after: orAbsent(IssueRef).nullable().optional(),
          before: orAbsent(IssueRef).nullable().optional(),
        })
        .optional(),
    }),
  );
  const both = [
    { operation: 'team.place', path: 'position.after', form: 'orAbsent' },
    { operation: 'team.place', path: 'position.before', form: 'orAbsent' },
  ] as const;

  it('passes when every marked location and every entry match', () => {
    expect(lenientRefProblems([position], both)).toEqual([]);
  });

  it('fails a marked location missing from the list, naming the path', () => {
    const problems = lenientRefProblems([position], [both[0]]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ rule: 9, operation: 'team.place' });
    expect(problems[0]?.message).toContain('input position.before');
  });

  it('fails an entry whose path has no marker', () => {
    const plain = lenient(
      'team.place',
      z.object({ team: TeamRef, position: z.object({ after: IssueRef }) }),
    );
    const problems = lenientRefProblems([plain], [both[0]]);
    expect(problems.map((p) => p.message)).toEqual([
      expect.stringContaining('has no x-surface-ref-mode there'),
    ]);
  });

  it('fails an entry for an operation that does not exist', () => {
    const problems = lenientRefProblems(
      [position],
      [...both, { operation: 'issue.update', path: 'position.after', form: 'orAbsent' }],
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ rule: 9, operation: 'issue.update' });
  });

  it('fails a form that differs, and a path listed twice', () => {
    const wrongForm = lenientRefProblems([position], [{ ...both[0], form: 'eachOrSkip' }, both[1]]);
    expect(wrongForm.map((p) => p.message)).toEqual([
      expect.stringContaining('is orAbsent, but LENIENT_REF_OPERATIONS lists it as eachOrSkip'),
    ]);
    const twice = lenientRefProblems([position], [...both, both[0]]);
    expect(twice.map((p) => p.message)).toEqual([expect.stringContaining('twice')]);
  });

  it('finds a marker inside an array of references and inside a nested optional object', () => {
    const op = lenient(
      'team.many',
      z.object({
        team: TeamRef,
        refs: z.array(orAbsent(IssueRef)).optional(),
        deep: z.object({ inner: z.object({ ref: orAbsent(IssueRef).nullable() }) }).optional(),
      }),
    );
    expect(lenientRefProblems([op], []).map((p) => p.message.split(' is a')[0])).toEqual([
      'input refs[]',
      'input deep.inner.ref',
    ]);
  });

  describe('eachOrSkip and elementFail inside an array of objects (PLAN-022 S4), both ways', () => {
    const bulk = lenient(
      'team.bulk',
      z.object({
        updates: z.array(
          z.object({
            issue: eachOrSkip(IssueRef),
            status: elementFail(StatusRef).optional(),
            addLabels: z.array(elementFail(LabelRef)).optional(),
          }),
        ),
        ids: z.array(eachOrSkip(IssueRef)).optional(),
      }),
    );
    const all = [
      { operation: 'team.bulk', path: 'updates[].issue', form: 'eachOrSkip' },
      { operation: 'team.bulk', path: 'updates[].status', form: 'elementFail' },
      { operation: 'team.bulk', path: 'updates[].addLabels[]', form: 'elementFail' },
      { operation: 'team.bulk', path: 'ids[]', form: 'eachOrSkip' },
    ] as const;

    it('passes when every marker and every entry match', () => {
      expect(lenientRefProblems([bulk], all)).toEqual([]);
    });

    it('fails each marker missing from the list, naming its path', () => {
      const problems = lenientRefProblems([bulk], []);
      expect(problems.map((p) => p.message.split(' is a')[0])).toEqual([
        'input updates[].issue',
        'input updates[].status',
        'input updates[].addLabels[]',
        'input ids[]',
      ]);
    });

    it('fails an entry without a marker, a wrong path, a wrong form and a marker on an unlisted operation', () => {
      const plain = lenient(
        'team.bulk',
        z.object({ updates: z.array(z.object({ issue: IssueRef })) }),
      );
      expect(lenientRefProblems([plain], [all[0]]).map((p) => p.message)).toEqual([
        expect.stringContaining('has no x-surface-ref-mode there'),
      ]);
      const wrongPath = lenientRefProblems(
        [bulk],
        [{ ...all[0], path: 'updates.issue' }, all[1], all[2], all[3]],
      );
      expect(wrongPath).toHaveLength(2);
      const wrongForm = lenientRefProblems(
        [bulk],
        [{ ...all[1], form: 'eachOrSkip' as const }, all[0], all[2], all[3]],
      );
      expect(wrongForm.map((p) => p.message)).toEqual([
        expect.stringContaining(
          'is elementFail, but LENIENT_REF_OPERATIONS lists it as eachOrSkip',
        ),
      ]);
      expect(lenientRefProblems([bulk], all.slice(0, 3)).map((p) => p.message)).toEqual([
        expect.stringContaining('input ids[]'),
      ]);
    });

    it('still fails a plain reference inside an element: no marker means no entry is needed and none is allowed', () => {
      const wholeFail = lenient(
        'team.bulk',
        z.object({ updates: z.array(z.object({ issue: IssueRef, status: StatusRef })) }),
      );
      expect(lenientRefProblems([wholeFail], [])).toEqual([]);
      expect(lenientRefProblems([wholeFail], [all[1]]).map((p) => p.rule)).toEqual([9]);
    });
  });

  it('leaves operations without the marker alone, and the real list matches the real registry', () => {
    expect(lenientRefProblems([teamUpdate], [])).toEqual([]);
    expect(lenientRefProblems(ALL_OPERATIONS, LENIENT_REF_OPERATIONS)).toEqual([]);
  });

  it('pins issue.update position.after and position.before as orAbsent in the real list', () => {
    expect(LENIENT_REF_OPERATIONS).toEqual(
      expect.arrayContaining([
        { operation: 'issue.update', path: 'position.after', form: 'orAbsent' },
        { operation: 'issue.update', path: 'position.before', form: 'orAbsent' },
      ]),
    );
  });

  it('cuts the default list to the operations passed in, unless it is the whole registry', () => {
    // One operation with the default list: the entries of the others are not missing.
    expect(lintOperations([teamUpdate])).toEqual([]);
    const issueUpdate = ALL_OPERATIONS.find((op) => op.name === 'issue.update');
    if (issueUpdate === undefined) throw new Error('issue.update is registered');
    expect(lintOperations([issueUpdate])).toEqual([]);
    // The whole registry without issue.update: its entries have no operation, and that is reported.
    const without = ALL_OPERATIONS.filter((op) => op.name !== 'issue.update');
    expect(lintOperations(without)).toEqual([]);
    const missing = lintOperations(without, { wholeRegistry: true });
    // Its undoable-list entry, then its two lenient-reference entries.
    expect(missing.map((p) => p.rule)).toEqual([9, 9, 9]);
    expect(missing[0]?.message).toContain('is in UNDOABLE_OPERATIONS');
    expect(missing[1]?.message).toContain('no operation is called issue.update');
  });

  it('still fails a marker that is not in the list, with or without wholeRegistry', () => {
    for (const wholeRegistry of [false, true]) {
      const problems = lintOperations([position], { wholeRegistry });
      // The unlisted markers fail either way; the whole list also reports entries with no operation.
      const unlisted = problems.filter((p) => p.message.includes('not in LENIENT_REF_OPERATIONS'));
      expect(unlisted).toHaveLength(2);
      // With wholeRegistry the checked ids of absent operations are reported too (rule 4).
      expect(problems.filter((p) => p.rule !== 4).every((p) => p.rule === 9)).toBe(true);
    }
  });

  it('takes rule 9 problems through lintOperations with the list given in options', () => {
    expect(lintOperations([position], { lenient: both })).toEqual([]);
    expect(lintOperations([position], { lenient: [] }).map((p) => p.rule)).toEqual([9, 9]);
  });
});

// ADR-0034 (the user's decision of 2026-12-01, "Add a checked exception (Recommended)"): the label
// group ids of a view display are raw uuids that a handler must always check. NOT RUN (testing
// pause). Each case names the mistake it catches.
describe('rule 4: the checked ids of ADR-0034', () => {
  const GROUP = 'display.grouping.labelGroup';
  const SUB = 'display.subGrouping.labelGroup';
  const display = z.object({
    grouping: z.union([z.enum(['none']), z.strictObject({ labelGroup: z.uuid() })]),
    subGrouping: z.union([z.enum(['none']), z.strictObject({ labelGroup: z.uuid() })]),
  });
  const op = (name: string, input: z.ZodObject = z.object({ display })): AnyOperation => ({
    ...teamUpdate,
    name,
    input,
    examples: [{}],
    internal: false,
  });
  const rule4 = (operations: AnyOperation[], checked: Record<string, readonly string[]>) =>
    lintOperations(operations, { checked })
      .filter((p) => p.rule === 4)
      .map((p) => p.message);

  it('has the fixed list: the ADR’s four operations and the two exact paths', () => {
    expect(CHECKED_ID_OPERATIONS).toEqual({
      'view.create': [GROUP, SUB],
      'view.update': [GROUP, SUB],
      'view.setDefaultDisplay': [GROUP, SUB],
      'viewPreference.set': [GROUP, SUB],
    });
    expect(CHECKED_ID_ADR_OPERATIONS).toEqual([
      'view.create',
      'view.update',
      'view.setDefaultDisplay',
      'viewPreference.set',
    ]);
    expect(CHECKED_ID_ADR_PATHS).toEqual([GROUP, SUB]);
    // Nothing is opaque and checked at once, and OPAQUE_ID_OPERATIONS is unchanged (ADR-0025).
    expect(OPAQUE_ID_OPERATIONS).toEqual(['draft.save', 'draft.discard', 'audit.list']);
  });

  it('passes the real view operations with the real list, and finds both paths as raw uuids', () => {
    const real = ALL_OPERATIONS.filter((o) => CHECKED_ID_ADR_OPERATIONS.includes(o.name));
    expect(real).toHaveLength(4);
    expect(rule4(real, CHECKED_ID_OPERATIONS)).toEqual([]);
  });

  it('flags a raw uuid that is not listed (a listed path removed, or a new one added to the input)', () => {
    expect(rule4([op('view.create')], { 'view.create': [GROUP] })).toEqual([
      `input ${SUB} is a raw uuid. Use a reference type, like TeamRef or IssueRef (§4)`,
    ]);
    expect(rule4([op('view.create')], {})).toHaveLength(2);
  });

  it('flags an operation outside the ADR’s four that uses the exception, even with real paths', () => {
    const problems = rule4([op('team.touch')], { 'team.touch': [GROUP, SUB] });
    expect(problems).toEqual([
      'CHECKED_ID_OPERATIONS lists team.touch, which ADR-0034 does not allow. Use reference types, or record a new ADR',
    ]);
  });

  it('flags a listed operation that does not exist', () => {
    expect(
      rule4([op('view.create')], { 'view.create': [GROUP, SUB], 'view.update': [GROUP] }),
    ).toEqual([
      'CHECKED_ID_OPERATIONS names view.update, but no operation is called that. Remove the entry, or add it with the operation',
    ]);
  });

  it('flags a listed path that is not a raw uuid in that operation, and one the ADR does not allow', () => {
    const input = z.object({ display: z.object({ grouping: z.enum(['none']) }) });
    expect(rule4([op('view.create', input)], { 'view.create': [GROUP] })).toEqual([
      `CHECKED_ID_OPERATIONS names ${GROUP}, which is not a uuid in the input. Remove it`,
    ]);
    const other = z.object({ display, note: z.uuid() });
    const problems = rule4([op('view.create', other)], { 'view.create': [GROUP, SUB, 'note'] });
    expect(problems).toContain(
      'CHECKED_ID_OPERATIONS lists note, which ADR-0034 does not allow. Use a reference type',
    );
  });

  it('flags a path listed twice and a path that is both opaque and checked', () => {
    expect(rule4([op('view.create')], { 'view.create': [GROUP, GROUP, SUB] })).toEqual([
      `CHECKED_ID_OPERATIONS lists ${GROUP} twice. Remove one`,
    ]);
    const both = { ...op('view.create'), opaqueIds: [GROUP] };
    expect(
      checkedIdProblems([both], { 'view.create': [GROUP, SUB] }).map((p) => p.message),
    ).toEqual([
      `${GROUP} is both opaque and checked. A checked id is always looked up: remove it from opaqueIds`,
    ]);
  });
});

describe('rule 4: the checked ids on a short list and on the whole registry', () => {
  const uuid = '0192f0c1-7e5a-7b3c-9d4e-1f2a3b4c5d6e';
  const real = ALL_OPERATIONS.filter((o) => o.name === 'view.create');
  const rule4 = (operations: AnyOperation[], options: Parameters<typeof lintOperations>[1]) =>
    lintOperations(operations, options)
      .filter((p) => p.rule === 4)
      .map((p) => p.message);

  it('reports nothing for a short list that lacks the listed operations (the default)', () => {
    expect(rule4([teamUpdate], {})).toEqual([]);
    // Only the operations passed in keep their entries.
    expect(rule4(real, {})).toEqual([]);
  });

  it('reports a listed operation that is missing when the list is the whole registry', () => {
    expect(rule4([teamUpdate], { wholeRegistry: true })).toEqual([
      'CHECKED_ID_OPERATIONS names view.create, but no operation is called that. Remove the entry, or add it with the operation',
      'CHECKED_ID_OPERATIONS names view.update, but no operation is called that. Remove the entry, or add it with the operation',
      'CHECKED_ID_OPERATIONS names view.setDefaultDisplay, but no operation is called that. Remove the entry, or add it with the operation',
      'CHECKED_ID_OPERATIONS names viewPreference.set, but no operation is called that. Remove the entry, or add it with the operation',
    ]);
  });

  it('uses a list a test passes as it is, on a short list too', () => {
    expect(rule4([teamUpdate], { checked: { 'view.create': [] } })).toEqual([
      'CHECKED_ID_OPERATIONS names view.create, but no operation is called that. Remove the entry, or add it with the operation',
    ]);
  });

  it('still fails a raw uuid nobody listed, either way', () => {
    const raw = {
      ...teamUpdate,
      name: 'team.touch',
      input: z.object({ team: z.uuid() }),
      examples: [{ team: uuid }],
      internal: false,
    } as AnyOperation;
    for (const options of [{}, { wholeRegistry: true }]) {
      expect(rule4([raw], options)).toContain(
        'input team is a raw uuid. Use a reference type, like TeamRef or IssueRef (§4)',
      );
    }
  });
});

import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  defineOperation,
  OperationDefinitionError,
  type AnyOperation,
  type InputOf,
  type OperationDef,
  type OutputOf,
  type ParsedInputOf,
} from '../src/index.js';
import { skippedSchema } from '../src/skipped.js';
import { teamList, teamUpdate } from './fixtures.js';

const valid = {
  name: 'debug.echo',
  kind: 'query',
  domain: 'debug',
  summary: 'Echo the input back',
  description: 'Returns its input unchanged. Internal, for executor tests.',
  keywords: ['echo', 'ping'],
  input: z.object({ text: z.string().default('hi') }),
  output: z.object({ text: z.string() }),
  permission: () => true,
  destructive: false,
  examples: [{ text: 'hello' }],
  internal: true,
} as const satisfies AnyOperation;

/** Defines `valid` with some fields replaced, and returns the problems it reports. */
function problemsOf(overrides: Record<string, unknown>): readonly string[] {
  try {
    // Spreading a Record keeps the static type of `valid`, so malformed values reach the runtime checks.
    defineOperation({ ...valid, ...overrides });
  } catch (error) {
    if (error instanceof OperationDefinitionError) return error.problems;
    throw error;
  }
  return [];
}

describe('defineOperation', () => {
  it('returns the definition unchanged and frozen', () => {
    const op = defineOperation(valid);
    expect(op).toEqual(valid);
    expect(op).not.toBe(valid);
    expect(Object.isFrozen(op)).toBe(true);
  });

  it.each(['team.update', 'issue.addLabel', 'user.setRole', 'projectUpdate.list'])(
    'accepts the name %s',
    (name) => {
      expect(problemsOf({ name })).toEqual([]);
    },
  );

  it.each([
    'team',
    'Team.update',
    'team.Update',
    'team.update.now',
    'team_x.update',
    'team.up-date',
    '',
  ])('rejects the name "%s" and shows the expected shape', (name) => {
    expect(problemsOf({ name })).toEqual([
      'name must be <domain>.<verb> with a camelCase verb, like team.update',
    ]);
  });

  it('rejects a domain that is not in domain-model §7', () => {
    expect(problemsOf({ domain: 'teams' })).toEqual([
      'domain "teams" is not in domain-model §7. Use one of the listed domains, like team',
    ]);
  });

  it('rejects an unknown kind', () => {
    expect(problemsOf({ kind: 'command' })).toEqual(['kind must be "query" or "mutation"']);
  });

  it('accepts a summary of exactly 80 characters and rejects 81', () => {
    expect(problemsOf({ summary: 'A'.repeat(80) })).toEqual([]);
    expect(problemsOf({ summary: 'A'.repeat(81) })).toEqual([
      'summary must be 80 characters or fewer (81)',
    ]);
  });

  it('rejects a missing or blank summary', () => {
    expect(problemsOf({ summary: '  ' })).toEqual([
      'summary is required, like "Update a team\'s name"',
    ]);
    expect(problemsOf({ summary: undefined })).toHaveLength(1);
  });

  it('requires the summary to start with a capital letter', () => {
    expect(problemsOf({ summary: 'update a team' })).toEqual([
      'summary must start with a capital letter, like "Update a team"',
    ]);
    expect(problemsOf({ summary: 'Échanger les clés' })).toEqual([]);
  });

  it('requires a description of at most 400 characters', () => {
    expect(problemsOf({ description: '' })).toHaveLength(1);
    expect(problemsOf({ description: 'x'.repeat(400) })).toEqual([]);
    expect(problemsOf({ description: 'x'.repeat(401) })).toEqual([
      'description must be 400 characters or fewer (401)',
    ]);
  });

  it('rejects optimistic() on a query', () => {
    expect(problemsOf({ optimistic: () => undefined })).toEqual([
      'queries cannot have optimistic(): only mutations change the store',
    ]);
  });

  it('refuses contentParent() on a query (SPEC-003 §3.1)', () => {
    expect(problemsOf({ contentParent: () => ({ model: 'Issue', id: 'x' }) })).toEqual([
      'queries cannot have contentParent(): only mutations write content',
    ]);
  });

  it('accepts contentParent() and systemOnly on a mutation', () => {
    const parent = { model: 'Issue', id: '0192f0c1-7e5a-7b3c-9d4e-1f2a3b4c5d6e' };
    const { ui: _ui, ...withoutUi } = teamUpdate;
    const op = defineOperation({ ...withoutUi, contentParent: () => parent, systemOnly: true });
    expect(op.systemOnly).toBe(true);
    expect(op.contentParent?.({ team: 'ENG' })).toEqual(parent);
  });

  it('refuses a systemOnly value other than true, and ui on a systemOnly op', () => {
    expect(problemsOf({ systemOnly: false })).toEqual(['systemOnly must be true or left out']);
    expect(problemsOf({ systemOnly: true, ui: { title: 'Sweep', contexts: ['global'] } })).toEqual([
      'a systemOnly operation is hidden from the command menu, so it cannot have ui',
    ]);
  });

  it('reports every problem at once, naming the operation', () => {
    expect(() =>
      defineOperation({ ...valid, name: 'Bad', summary: '' } as unknown as typeof valid),
    ).toThrow(
      'Operation "Bad" is invalid: name must be <domain>.<verb> with a camelCase verb, like team.update; summary is required',
    );
  });
});

// SPEC-060 §5.6: what a key that can't read may get of a create's answer.
describe('createOnlyFields (SPEC-060 §5.6)', () => {
  /** `team.update` as a mutation with a Create permission, with some fields replaced. */
  const createLike = (overrides: Record<string, unknown>): readonly string[] => {
    try {
      defineOperation({ ...teamUpdate, createKeyPermission: 'create_issues', ...overrides });
    } catch (error) {
      if (error instanceof OperationDefinitionError) return error.problems;
      throw error;
    }
    return [];
  };

  it('accepts top-level output fields next to createKeyPermission', () => {
    expect(createLike({ createOnlyFields: ['id'] })).toEqual([]);
    expect(createLike({ createOnlyFields: ['id', 'key', 'name'] })).toEqual([]);
  });

  it('refuses a field the output does not have, naming it', () => {
    expect(createLike({ createOnlyFields: ['id', 'identifier'] })).toEqual([
      'createOnlyFields names "identifier", which is not a top-level output field',
    ]);
  });

  it('refuses dotted paths, empty names, repeats and an empty list', () => {
    expect(createLike({ createOnlyFields: ['id.value'] })).toEqual([
      'createOnlyFields entries must be top-level output field names, like "id" (no dots)',
    ]);
    expect(createLike({ createOnlyFields: [''] })).toEqual([
      'createOnlyFields entries must be top-level output field names, like "id" (no dots)',
    ]);
    expect(createLike({ createOnlyFields: ['id', 'id'] })).toEqual([
      'createOnlyFields lists "id" twice',
    ]);
    expect(createLike({ createOnlyFields: [] })).toEqual([
      'createOnlyFields must list at least one output field, like ["id"]',
    ]);
    expect(createLike({ createOnlyFields: 'id' })).toEqual([
      'createOnlyFields must list at least one output field, like ["id"]',
    ]);
  });

  it('refuses every field of an output with no top-level properties', () => {
    expect(
      createLike({ output: z.array(z.object({ id: z.string() })), createOnlyFields: ['id'] }),
    ).toEqual(['createOnlyFields names "id", which is not a top-level output field']);
    expect(createLike({ output: z.string(), createOnlyFields: ['id'] })).toEqual([
      'createOnlyFields names "id", which is not a top-level output field',
    ]);
  });

  it('fails closed when the output is not a schema that can be described', () => {
    expect(createLike({ output: 'not a schema', createOnlyFields: ['id'] })).toEqual([
      "createOnlyFields can't be checked because the output isn't a schema that describes its fields. Use a z.object output",
    ]);
  });

  it('is required with createKeyPermission, and allowed with nothing else', () => {
    expect(createLike({})).toEqual([
      'createKeyPermission needs createOnlyFields: a key with only a Create permission gets just those fields',
    ]);
    expect(createLike({ createKeyPermission: undefined, createOnlyFields: ['id'] })).toEqual([
      "createOnlyFields is for operations with createKeyPermission, the only ones a key that can't read may run",
    ]);
  });

  it('is for mutations only', () => {
    expect(
      problemsOf({ createKeyPermission: 'create_issues', createOnlyFields: ['text'] }),
    ).toEqual([
      'createKeyPermission is for mutations: it names the Create permission that allows one',
      'createOnlyFields is for mutations',
    ]);
  });
});

// S2 with PLAN-022 S5: M2's rule that `skips` can't be combined with `createOnlyFields` or
// `createKeyPermission`, tested on its own. S2's `createOnlyProblems` also writes messages that
// contain "createOnlyFields", so a test that only matches that word would pass without M2's rule.
// Here the operation is valid in every other way, and the problems list must hold exactly one
// entry: M2's text.
describe('skips next to createOnlyFields and createKeyPermission (SPEC-003 §3.1)', () => {
  const base = {
    name: 'issue.skipCreateFixture',
    kind: 'mutation' as const,
    domain: 'issue' as const,
    summary: 'Skip and create-only fixture',
    description: 'Test fixture for the rule that skips and create-only keys never meet.',
    keywords: ['skip fixture', 'create only fixture'],
    input: z.object({ issues: z.array(z.string()).min(1).max(250) }),
    output: z.object({ id: z.string(), skipped: skippedSchema }),
    permission: () => true,
    destructive: false,
    examples: [{ issues: ['ENG-1'] }],
  };
  const define = (extra: Record<string, unknown>): readonly string[] => {
    try {
      defineOperation({ ...base, ...extra });
    } catch (error) {
      if (error instanceof OperationDefinitionError) return error.problems;
      throw error;
    }
    return [];
  };

  it('refuses skips with createKeyPermission and createOnlyFields, for that reason alone', () => {
    expect(
      define({
        skips: { inputKey: 'issues' },
        createKeyPermission: 'create_issues',
        createOnlyFields: ['id'],
      }),
    ).toEqual(['skips can not be combined with createOnlyFields or createKeyPermission']);
  });

  it('accepts the same operation without skips', () => {
    expect(
      define({
        output: z.object({ id: z.string() }),
        createKeyPermission: 'create_issues',
        createOnlyFields: ['id'],
      }),
    ).toEqual([]);
  });
});

describe('defineOperation types', () => {
  it('keeps the literal name and kind', () => {
    expectTypeOf(teamUpdate.name).toEqualTypeOf<'team.update'>();
    expectTypeOf(teamUpdate.kind).toEqualTypeOf<'mutation'>();
    expectTypeOf(teamList.kind).toEqualTypeOf<'query'>();
  });

  it('flows raw input to callers and parsed input to handlers', () => {
    // `limit` has a default: optional for callers, always present for handlers.
    expectTypeOf<InputOf<typeof teamList>['limit']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<ParsedInputOf<typeof teamList>['limit']>().toEqualTypeOf<number>();
    expectTypeOf<InputOf<typeof teamUpdate>>().toHaveProperty('team').toEqualTypeOf<string>();
  });

  it('flows the output type', () => {
    expectTypeOf<OutputOf<typeof teamList>['pageInfo']['endCursor']>().toEqualTypeOf<
      string | null
    >();
  });

  it('is assignable to AnyOperation', () => {
    expectTypeOf(teamUpdate).toExtend<AnyOperation>();
    expectTypeOf(teamList).toExtend<OperationDef>();
  });

  it('rejects examples that do not match the input type, and optimistic on queries', () => {
    defineOperation({
      ...valid,
      // @ts-expect-error -- `text` must be a string
      examples: [{ text: 1 }],
    });
    expect(() =>
      defineOperation({
        ...valid,
        // @ts-expect-error -- queries cannot have optimistic()
        optimistic: () => undefined,
      }),
    ).toThrow(OperationDefinitionError);
    expect(() =>
      defineOperation({
        ...valid,
        // @ts-expect-error -- queries cannot have contentParent()
        contentParent: () => ({ model: 'Issue', id: 'x' }),
      }),
    ).toThrow(OperationDefinitionError);
  });
});

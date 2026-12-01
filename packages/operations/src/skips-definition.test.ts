// `skips` in a definition (PLAN-022 S5, SPEC-003 §3.1): the published schemas show `skipped`.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { catalogEntry, toOpenApi } from './catalog.js';
import { definitionProblems, defineOperation, OperationDefinitionError } from './define.js';
import { fieldsProblem } from './fields.js';
import { skippedEntrySchema, skippedSchema } from './skipped.js';

const base = {
  name: 'issue.skipDefFixture',
  kind: 'mutation' as const,
  domain: 'issue' as const,
  summary: 'Skip definition fixture',
  description: 'Test fixture for the skips checks.',
  keywords: ['skip fixture', 'definition fixture'],
  input: z.object({ issues: z.array(z.string()).min(1).max(250) }),
  permission: () => true,
  destructive: false,
  examples: [{ issues: ['ENG-1'] }],
};

const withSkipped = z.object({ done: z.array(z.string()), skipped: skippedSchema });

describe('an operation that declares skips', () => {
  const op = defineOperation({ ...base, output: withSkipped, skips: { inputKey: 'issues' } });

  it('shows skipped in the catalog output and the OpenAPI output schema', () => {
    expect(catalogEntry(op).output).toHaveProperty('skipped');
    // A flat key like `skipped[].issue`, so a path lookup (`toHaveProperty`) would misread it.
    expect(Object.keys(catalogEntry(op).output)).toContain('skipped[].issue');
    const doc = JSON.stringify(toOpenApi([op], { version: '0.0.0' }));
    expect(doc).toContain('"skipped"');
  });

  it('lets fields name skipped', () => {
    expect(fieldsProblem(op, ['skipped'])).toBeUndefined();
    expect(fieldsProblem(op, ['done', 'skipped'])).toBeUndefined();
  });

  it('is refused when its output has no skipped', () => {
    expect(() =>
      defineOperation({
        ...base,
        output: z.object({ done: z.array(z.string()) }),
        skips: { inputKey: 'issues' },
      }),
    ).toThrow(OperationDefinitionError);
  });

  it('is refused for a query and for an unknown input key', () => {
    expect(() =>
      defineOperation({
        ...base,
        kind: 'query',
        output: withSkipped,
        skips: { inputKey: 'issues' },
      }),
    ).toThrow(/mutations/);
    expect(() =>
      defineOperation({
        ...base,
        output: withSkipped,
        // @ts-expect-error `inputKey` is one of the two declared keys
        skips: { inputKey: 'rows' },
      }),
    ).toThrow(/inputKey/);
  });
});

describe('the skips definition checks (rule 7)', () => {
  const skips = { inputKey: 'issues' } as const;
  const define = (extra: Record<string, unknown>) =>
    defineOperation({ ...base, output: withSkipped, skips, ...extra });

  it('refuses an inputKey that is not an array of the input', () => {
    expect(() => define({ skips: { inputKey: 'updates' } })).toThrow(/required array/);
    expect(() => define({ input: z.object({ issues: z.string() }) })).toThrow(/required array/);
  });

  it('refuses an optional array', () => {
    expect(() =>
      define({ input: z.object({ issues: z.array(z.string()).max(250).optional() }) }),
    ).toThrow(/required array/);
  });

  it('refuses an array with no maximum or one above 250', () => {
    expect(() => define({ input: z.object({ issues: z.array(z.string()) }) })).toThrow(
      /at most 250/,
    );
    expect(() => define({ input: z.object({ issues: z.array(z.string()).max(251) }) })).toThrow(
      /at most 250/,
    );
    expect(() =>
      define({ input: z.object({ issues: z.array(z.string()).max(250) }) }),
    ).not.toThrow();
  });

  it('refuses a skipped that is not the exact entry shape', () => {
    const loose = z.object({
      done: z.array(z.string()),
      skipped: z.array(z.object({ index: z.number() })),
    });
    expect(() => define({ output: loose })).toThrow(/skippedSchema/);
    const unbounded = z.object({
      done: z.array(z.string()),
      skipped: skippedSchema.element.array(),
    });
    expect(() => define({ output: unbounded })).toThrow(/skippedSchema/);
  });

  it('accepts an otherwise correct operation: skippedSchema as a required field raises no problem', () => {
    expect(definitionProblems({ ...base, output: withSkipped, skips })).toEqual([]);
  });
});

// Each wrong `skipped` is refused with this rule's own message, not just any definition error.
describe('the skipped output check (rule 7)', () => {
  const MESSAGE = 'an operation with skips must list skipped: skippedSchema in its output schema';
  const problems = (output: z.ZodType) =>
    definitionProblems({ ...base, output, skips: { inputKey: 'issues' } });
  const entry = skippedEntrySchema;

  it.each([
    ['no skipped', z.object({ done: z.array(z.string()) })],
    ['an optional skipped', z.object({ skipped: skippedSchema.optional() })],
    ['a nullable skipped', z.object({ skipped: skippedSchema.nullable() })],
    ['a different maximum', z.object({ skipped: z.array(entry).max(100) })],
    ['no maximum', z.object({ skipped: z.array(entry) })],
    ['a looser entry', z.object({ skipped: z.array(z.object({ index: z.number() })).max(250) })],
    [
      'an extra entry field',
      z.object({ skipped: z.array(entry.extend({ more: z.string() })).max(250) }),
    ],
    [
      'a missing entry field',
      z.object({ skipped: z.array(entry.omit({ message: true })).max(250) }),
    ],
    [
      'a looser field type',
      z.object({ skipped: z.array(entry.extend({ code: z.any() })).max(250) }),
    ],
    ['a plain string array', z.object({ skipped: z.array(z.string()).max(250) })],
  ])('refuses %s', (_name, output) => {
    expect(problems(output)).toContain(MESSAGE);
  });

  it('refuses an output that cannot be described, with the same message and no raw error', () => {
    // A schema whose getter throws makes the JSON Schema export throw. The check turns that into
    // its own problem. (A cycle would not: Zod exports it as a `$ref`.)
    const broken = z.object({
      skipped: z.lazy((): z.ZodType => {
        throw new Error('cannot be described');
      }),
    });
    expect(problems(broken)).toContain(MESSAGE);
  });

  it('accepts the exact skippedSchema next to other fields', () => {
    expect(problems(z.object({ done: z.array(z.string()), skipped: skippedSchema }))).not.toContain(
      MESSAGE,
    );
  });
});

describe('skips with createOnlyFields or createKeyPermission (rule 7)', () => {
  const MESSAGE = 'skips can not be combined with createOnlyFields or createKeyPermission';
  // `createOnlyFields` is typed from PLAN-060 S2 on. Going through a loose record type keeps this
  // file compiling before and after it merges, without a cast.
  const problems = (extra: Record<string, unknown>) =>
    definitionProblems({ ...base, output: withSkipped, skips: { inputKey: 'issues' }, ...extra });

  it('is quiet for the same operation without either', () => {
    expect(problems({})).toEqual([]);
  });

  it('refuses both together with this rule exactly, not another rule that names createOnlyFields', () => {
    expect(
      problems({ createKeyPermission: 'create_issues', createOnlyFields: ['done'] }),
    ).toContain(MESSAGE);
  });

  it('refuses a createKeyPermission alone', () => {
    expect(problems({ createKeyPermission: 'create_issues' })).toContain(MESSAGE);
  });

  it('refuses createOnlyFields alone', () => {
    expect(problems({ createOnlyFields: ['done'] })).toContain(MESSAGE);
  });

  it('is refused by defineOperation too', () => {
    expect(() =>
      defineOperation({
        ...base,
        output: withSkipped,
        skips: { inputKey: 'issues' },
        createKeyPermission: 'create_issues',
      }),
    ).toThrow(MESSAGE);
  });
});

describe('an operation without skips', () => {
  it('keeps an output field called skipped as an ordinary field, and its published shape', () => {
    const plain = defineOperation({
      ...base,
      output: z.object({ skipped: z.number() }),
    });
    expect(plain).not.toHaveProperty('skips');
    expect(catalogEntry(plain).output).toEqual({ skipped: { type: 'number', required: true } });
  });
});

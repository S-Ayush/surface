// `skips` in a definition (PLAN-022 S5, SPEC-003 §3.1): the published schemas show `skipped`.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { catalogEntry, toOpenApi } from './catalog.js';
import { defineOperation, OperationDefinitionError } from './define.js';
import { fieldsProblem } from './fields.js';
import { skippedSchema } from './skipped.js';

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
    expect(catalogEntry(op).output).toHaveProperty('skipped[].issue');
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

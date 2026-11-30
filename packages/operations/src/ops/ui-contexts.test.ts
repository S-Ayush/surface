// PLAN-022 S3 / AC-35 (the contexts half): the nine command contexts SPEC-022 §3.11 adds.
import { describe, expect, it } from 'vitest';
import { teamUpdate } from '../../test/fixtures.js';
import { defineOperation, type AnyOperation } from '../define.js';
import { lintOperations } from '../lint.js';
import { UI_CONTEXTS } from '../ui.js';

const NEW_CONTEXTS = [
  'list',
  'view',
  'favorite',
  'teamTab',
  'group',
  'draft',
  'status',
  'label',
  'member',
] as const;

/**
 * A raw definition, as a plain-JS caller or a cast would build it. The fixture lives only here:
 * no real operation names a new context in this slice.
 */
const withContexts = (contexts: unknown): AnyOperation =>
  Object.freeze({
    ...teamUpdate,
    ui: { title: 'Fixture…', icon: 'pencil', contexts, shortcut: null },
  }) as unknown as AnyOperation;

describe('UI_CONTEXTS', () => {
  it('holds the nine new contexts next to the seven that existed', () => {
    for (const context of NEW_CONTEXTS) expect(UI_CONTEXTS).toContain(context);
    for (const old of ['global', 'team', 'issue', 'issues', 'project', 'comment', 'attachment']) {
      expect(UI_CONTEXTS).toContain(old);
    }
    expect(UI_CONTEXTS).toHaveLength(16);
    expect(new Set(UI_CONTEXTS).size).toBe(UI_CONTEXTS.length);
  });

  it.each(NEW_CONTEXTS)('a ui entry with the %s context passes the registry lint', (context) => {
    expect(lintOperations([withContexts([context])])).toEqual([]);
    expect(() => defineOperation(withContexts([context]))).not.toThrow();
  });

  it('an unknown context fails the lint and the definition', () => {
    const problems = lintOperations([withContexts(['team', 'sidebar'])]);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toMatch(/"sidebar", which is not a command context/);
    expect(() => defineOperation(withContexts(['sidebar']))).toThrow(/not a command context/);
  });

  it('a ui entry whose contexts is not a list fails the lint', () => {
    const problems = lintOperations([withContexts('team')]);
    expect(problems.map((p) => p.message).join()).toMatch(/must be a list of contexts/);
  });
});

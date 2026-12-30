// The ESLint ban that keeps editor node views off TipTap's React renderer. jsdom can't reproduce
// what goes wrong (PLAN-041 S4), so the lint rule is the guard.
import { surfaceEslint } from '@surface/config/eslint';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

/** The `no-restricted-imports` entry a file under `packages/editor/src` ends up with. */
const rule = surfaceEslint({ rootDir: '/' })
  .filter((entry) => JSON.stringify(entry.files ?? '').includes('packages/editor/src'))
  .map((entry) => entry.rules?.['no-restricted-imports'])
  .findLast((value) => value !== undefined);

const refused = (code: string) =>
  new Linter({ configType: 'flat' })
    .verify(
      code,
      [{ files: ['**/*.js'], rules: { 'no-restricted-imports': rule ?? 'off' } }],
      'x.js',
    )
    .map((message) => message.ruleId);

describe('rendering into the editor', () => {
  it.each([
    "import { ReactNodeViewRenderer } from '@tiptap/react';",
    "import { ReactRenderer } from '@tiptap/react';",
    "import { flushSync } from 'react-dom';",
  ])('refuses %s', (code) => {
    expect(refused(code)).toEqual(['no-restricted-imports']);
  });

  it.each([
    "import { useEditor } from '@tiptap/react';",
    "import { createPortal } from 'react-dom';",
  ])('allows %s', (code) => {
    expect(refused(code)).toEqual([]);
  });

  it('keeps the emoji ban beside it', () => {
    expect(refused("import { init } from 'emoji-mart';")).toEqual(['no-restricted-imports']);
  });
});

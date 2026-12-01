// SPEC-005 AC-11 (tokens only): every `var(--name)` in the web app's and the design system's CSS
// names a design token, a property defined in the same file, one Radix sets at runtime, or one of
// the few the app sets at runtime (`RUNTIME_PROPERTIES`, by exact name and file). An unknown name silently
// falls back to nothing: the S8 axe sweep found the sync inspector's panel with no background
// (`--bg-surface`), so the drawer's backdrop showed through its text (axe color-contrast).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TOKENS = readFileSync(join(ROOT, 'packages/ui/src/styles/tokens.css'), 'utf8');

const VIEW_COLOR_STYLE = 'packages/ui/src/components/ViewIcon/view-color-style.ts';
const VIEW_ICON_CSS = 'packages/ui/src/components/ViewIcon/ViewIcon.module.css';

/**
 * Properties no stylesheet defines but the app sets, each allowed only by its exact name and only
 * in the files that read it (SPEC-021 §7.1). `viewColorPaint` sets the four on an element's
 * inline style, and ViewIcon.module.css reads them on that same element. `--view-mark` is
 * defined by ViewIcon.module.css's `.custom` on the swatch that carries the four, and
 * ColorPicker.module.css reads it on that swatch's indicator, which inherits it. A name not
 * listed for a file is still unknown there, so a misspelling is caught everywhere.
 */
const RUNTIME_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  [VIEW_ICON_CSS]: [
    '--view-color-light',
    '--view-color-dark',
    '--view-mark-light',
    '--view-mark-dark',
  ],
  'packages/ui/src/components/ColorPicker/ColorPicker.module.css': ['--view-mark'],
};

/** CSS and TypeScript comments never define or use a property. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function definedIn(css: string): Set<string> {
  return new Set([...withoutComments(css).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1] ?? ''));
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.css'))
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * The names `css` (the file `file`, relative to the repo root) uses and nothing defines: not
 * `known` (the tokens), not defined in the file, not Radix's, and not listed for this file in
 * `runtime`. Whole names are compared, so `--view-mark-light` is not `--view-mark`.
 */
function unknownIn(
  css: string,
  file: string,
  known: ReadonlySet<string>,
  runtime: Readonly<Record<string, readonly string[]>> = RUNTIME_PROPERTIES,
): string[] {
  const text = withoutComments(css);
  const local = definedIn(text);
  const allowed = runtime[file] ?? [];
  return [...text.matchAll(/var\(\s*(--[\w-]+)/g)]
    .map((m) => m[1] ?? '')
    .filter(
      (name) =>
        !known.has(name) &&
        !local.has(name) &&
        !allowed.includes(name) &&
        !name.startsWith('--radix-'),
    );
}

/** Whether `source` sets `name` as a quoted key (`'--name': value`), outside a comment. */
function setsProperty(source: string, name: string): boolean {
  return new RegExp(`['"]${name}['"]\\s*:`).test(withoutComments(source));
}

/** `file: --name` for each reference to a custom property nothing defines. */
function unknownProperties(files: readonly string[], tokens: string): string[] {
  const known = definedIn(tokens);
  return files.flatMap((file) => {
    const path = file.slice(ROOT.length);
    return unknownIn(readFileSync(file, 'utf8'), path, known).map((name) => `${path}: ${name}`);
  });
}

describe('custom properties in CSS', () => {
  it.each(['apps/web/src', 'packages/ui/src'])(
    'in %s all name a token, a property of the same file, or a Radix variable',
    (dir) => {
      const files = cssFiles(join(ROOT, dir));
      expect(files.length).toBeGreaterThan(0);
      expect(unknownProperties(files, TOKENS)).toEqual([]);
    },
  );
});

describe('the custom properties set at runtime', () => {
  const COLOR_PICKER_CSS = 'packages/ui/src/components/ColorPicker/ColorPicker.module.css';
  const known = new Set<string>();

  it('are set where the allow-list says, so it cannot go stale', () => {
    const setter = readFileSync(join(ROOT, VIEW_COLOR_STYLE), 'utf8');
    for (const name of RUNTIME_PROPERTIES[VIEW_ICON_CSS] ?? []) {
      expect(setsProperty(setter, name), name).toBe(true);
    }
    expect(definedIn(readFileSync(join(ROOT, VIEW_ICON_CSS), 'utf8')).has('--view-mark')).toBe(
      true,
    );
  });

  it('are read by the files listed, so the list holds nothing unused', () => {
    for (const [file, names] of Object.entries(RUNTIME_PROPERTIES)) {
      const css = withoutComments(readFileSync(join(ROOT, file), 'utf8'));
      for (const name of names) expect(css, `${file}: ${name}`).toContain(`var(${name})`);
    }
  });

  it('is not fooled by a comment in the code that should set a property', () => {
    expect(setsProperty(`'--a-b': 1`, '--a-b')).toBe(true);
    expect(setsProperty(`// '--a-b': 1`, '--a-b')).toBe(false);
    expect(setsProperty(`/* '--a-b': 1 */`, '--a-b')).toBe(false);
    expect(setsProperty(`'--a-bc': 1`, '--a-b')).toBe(false);
  });

  it('reports a misspelling in an allowed file, the right name elsewhere, and an unlisted name', () => {
    const use = (name: string) => `.a { color: var(${name}); }`;
    expect(unknownIn(use('--view-mark-light'), VIEW_ICON_CSS, known)).toEqual([]);
    expect(unknownIn(use('--view-mrak'), COLOR_PICKER_CSS, known)).toEqual(['--view-mrak']);
    expect(unknownIn(use('--view-mrak-light'), VIEW_ICON_CSS, known)).toEqual([
      '--view-mrak-light',
    ]);
    expect(unknownIn(use('--view-color-light'), 'apps/web/src/x.module.css', known)).toEqual([
      '--view-color-light',
    ]);
    expect(unknownIn(use('--view-mark'), VIEW_ICON_CSS, known)).toEqual(['--view-mark']);
    expect(unknownIn(use('--view-mark-light'), COLOR_PICKER_CSS, known)).toEqual([
      '--view-mark-light',
    ]);
    expect(unknownIn(use('--view-color'), VIEW_ICON_CSS, known)).toEqual(['--view-color']);
    expect(unknownIn(use('--not-listed'), VIEW_ICON_CSS, known)).toEqual(['--not-listed']);
  });

  it('ignores a comment, and a name defined only in a comment', () => {
    expect(unknownIn('/* var(--view-mrak) */ .a {}', VIEW_ICON_CSS, known)).toEqual([]);
    expect(unknownIn('/* --x: 1; */ .a { color: var(--x); }', 'a.css', known)).toEqual(['--x']);
  });
});

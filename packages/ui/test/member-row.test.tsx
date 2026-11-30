// PLAN-023 S21 (AC-26): the server-rendered markup of MemberRow: roles, names and states. Axe and
// interaction run in the browser (`pnpm test:storybook`, MemberRow.stories.tsx).
import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MemberRow } from '../src/components/MemberRow/MemberRow.js';
import { PlatformProvider } from '../src/platform.js';

const render = (node: React.ReactElement) =>
  renderToStaticMarkup(<PlatformProvider platform="mac">{node}</PlatformProvider>);

const row = {
  rowIndex: 3,
  name: 'Ada Lovelace',
  displayName: 'ada',
  email: 'ada@example.com',
  teams: [
    { id: 'a', key: 'ENG', color: 'blue' as const },
    { id: 'b', key: 'DES', color: 'violet' as const },
  ],
};

describe('MemberRow', () => {
  it('has a story file', () => {
    expect(readdirSync(new URL('../src/components/MemberRow/', import.meta.url))).toContain(
      'MemberRow.stories.tsx',
    );
  });

  it('is a level-2 treegrid row with an index and a cell per column', () => {
    const html = render(<MemberRow {...row} />);
    expect(html).toContain('role="row"');
    expect(html).toContain('aria-rowindex="3"');
    expect(html).toContain('aria-level="2"');
    expect(html.match(/role="gridcell"/g)).toHaveLength(4);
    for (const text of ['Ada Lovelace', '@ada', 'ada@example.com', 'ENG', 'DES'])
      expect(html).toContain(text);
  });

  it('shows Admin and Deactivated badges only when set', () => {
    expect(render(<MemberRow {...row} />)).not.toContain('Admin');
    expect(render(<MemberRow {...row} admin />)).toContain('Admin');
    const gone = render(<MemberRow {...row} deactivated />);
    expect(gone).toContain('Deactivated');
    expect(gone).toContain('data-deactivated');
  });

  it('names its teams for assistive tech and collapses the overflow into +N', () => {
    const many = ['A', 'B', 'C', 'D', 'E', 'F'].map((key) => ({
      id: key,
      key,
      color: 'teal' as const,
    }));
    const html = render(<MemberRow {...row} teams={many} />);
    expect(html).toContain('Teams: A, B, C, D, E, F');
    expect(html).toContain('+2');
  });

  it('shows avatar, name and team chips only in the compact variant (SPEC-023 §7.3)', () => {
    const html = render(<MemberRow {...row} compact admin />);
    expect(html.match(/role="gridcell"/g)).toHaveLength(2);
    expect(html).toContain('Ada Lovelace');
    expect(html).toContain('Teams: ENG, DES');
    expect(html).toContain('>ENG<');
    expect(html).not.toContain('Admin');
    expect(render(<MemberRow {...row} compact deactivated />)).not.toContain('Deactivated');
    expect(html).not.toContain('@ada');
    expect(html).not.toContain('ada@example.com');
    expect(html).toContain('data-compact');
  });

  it('shows two team chips when compact and collapses the rest into +N', () => {
    const many = ['A', 'B', 'C', 'D'].map((key) => ({ id: key, key, color: 'teal' as const }));
    const html = render(<MemberRow {...row} teams={many} compact />);
    expect(html).toContain('+2');
    expect(html).not.toContain('>C<');
  });

  it('takes its level from the page: 1 with no heading above it', () => {
    expect(render(<MemberRow {...row} level={1} />)).toContain('aria-level="1"');
  });

  it('is clickable only with a handler, and takes the roving tabindex and focus marks', () => {
    expect(render(<MemberRow {...row} />)).not.toContain('data-clickable');
    expect(render(<MemberRow {...row} onOpen={() => {}} />)).toContain('data-clickable');
    const html = render(<MemberRow {...row} tabIndex={0} focused />);
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('data-focused');
    expect(html).toContain('data-focus-visible');
    expect(render(<MemberRow {...row} focused showFocus={false} />)).not.toContain(
      'data-focus-visible',
    );
  });

  it('has a hover fill only for a row that opens something (data-clickable)', () => {
    const css = readFileSync(
      new URL('../src/components/MemberRow/MemberRow.module.css', import.meta.url),
      'utf8',
    );
    // The focus fill wins over the hover fill on a focused row.
    expect(css).toContain('.root[data-clickable]:hover:not([data-focus-visible])');
    expect(css).not.toMatch(/^\.root:hover/m);
  });
});

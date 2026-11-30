// PLAN-020 S13, "the M1 list renders unchanged with no new props": the default markup of IssueRow and
// GroupHeader equals fixed markup rendered by the code of commit 173812f (before this slice) from
// the same props (`m1-list-cases.ts`). Only the CSS Modules hashes are ignored (`m1-normalize.ts`).
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GroupHeader } from '../src/components/GroupHeader/GroupHeader.js';
import { IssueRow } from '../src/components/IssueRow/IssueRow.js';
import { PlatformProvider } from '../src/platform.js';
import { HEADER_CASES, ROW_CASES } from './m1-list-cases.js';
import { normalize } from './m1-normalize.js';

const expected = JSON.parse(
  readFileSync(new URL('./fixtures/m1-list-markup.json', import.meta.url), 'utf8'),
) as Record<string, string>;

describe('the M1 markup with no new props', () => {
  it('has a fixture for every case and no other', () => {
    expect(Object.keys(expected).sort()).toEqual(
      [
        ...Object.keys(ROW_CASES).map((name) => `row: ${name}`),
        ...Object.keys(HEADER_CASES).map((name) => `header: ${name}`),
      ].sort(),
    );
  });

  it.each(Object.entries(ROW_CASES))('IssueRow, %s', (name, props) => {
    const html = renderToStaticMarkup(
      <PlatformProvider platform="mac">
        <IssueRow {...props} />
      </PlatformProvider>,
    );
    expect(normalize(html)).toBe(expected[`row: ${name}`]);
  });

  it.each(Object.entries(HEADER_CASES))('GroupHeader, %s', (name, props) => {
    expect(normalize(renderToStaticMarkup(<GroupHeader {...props} />))).toBe(
      expected[`header: ${name}`],
    );
  });
});

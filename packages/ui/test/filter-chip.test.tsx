// PLAN-021 S13, AC-21 (part): FilterChip and FilterBar markup: names, roles and what is a button
// (SPEC-021 §3.2 item 5, §7.4). Behaviour with real focus and axe is in the story tests.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FilterBar } from '../src/components/FilterBar/FilterBar.js';
import { FilterChip } from '../src/components/FilterChip/FilterChip.js';

const noop = () => undefined;

const values = (extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    <FilterChip
      name="Assignee is Ada"
      property="Assignee"
      operator="is"
      values="Ada"
      onOperatorClick={noop}
      onValuesClick={noop}
      onRemove={noop}
      {...extra}
    />,
  );

describe('FilterChip', () => {
  it('is a group named by the whole filter', () => {
    expect(values()).toContain('role="group"');
    expect(values()).toContain('aria-label="Assignee is Ada"');
  });

  it('names each acting part in full, and the remove button after the filter', () => {
    const html = values();
    expect(html).toContain('aria-label="Assignee is Ada, change operator"');
    expect(html).toContain('aria-label="Assignee is Ada, change values"');
    expect(html).toContain('aria-label="Remove filter Assignee is Ada"');
  });

  it('shows the property as plain text: clicking it does nothing', () => {
    const html = values();
    expect(html).toMatch(/<span class="[^"]*">Assignee<\/span>/);
    expect(html.match(/<button/g)).toHaveLength(3);
  });

  it('has no operator button when the operator can’t change (title contains)', () => {
    const html = values({ onOperatorClick: undefined });
    expect(html).not.toContain('change operator');
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it('marks every acting part for the filter-bar keys', () => {
    expect(values().match(/data-filter-part=""/g)).toHaveLength(3);
  });

  it('puts the full values in the title of a cut value', () => {
    expect(values({ values: 'A very long name' })).toContain('title="A very long name"');
  });

  it('read only: the parts are text and only the remove button stays', () => {
    const html = values({ readOnly: true });
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Remove filter Assignee is Ada"');
  });

  it('the Advanced filter chip is one button plus remove, named as §7.4 says', () => {
    const html = renderToStaticMarkup(
      <FilterChip
        variant="advanced"
        name="Any of 3 conditions"
        summary="Any of 3 conditions"
        onOpen={noop}
        onRemove={noop}
      />,
    );
    expect(html).toContain('aria-label="Advanced filter: Any of 3 conditions, edit"');
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it('the error chip says what is wrong in words, with an icon, and can be removed', () => {
    const html = renderToStaticMarkup(
      <FilterChip
        variant="error"
        name="Assignee is Ada"
        message="This filter can't be read. Remove it."
        onRemove={noop}
      />,
    );
    expect(html).toContain('This filter can&#x27;t be read. Remove it.');
    expect(html).toContain('<svg');
    expect(html).toContain('aria-label="Remove filter Assignee is Ada"');
    expect(html).toContain('aria-label="Assignee is Ada, unreadable"');
  });

  it('passes data attributes and a ref-less className to the root', () => {
    expect(values({ 'data-chip-index': 2, className: 'extra' })).toContain('data-chip-index="2"');
  });
});

describe('FilterBar', () => {
  it('is a toolbar named Filters in the filter-bar scope', () => {
    const html = renderToStaticMarkup(
      <FilterBar>
        <span>chip</span>
      </FilterBar>,
    );
    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-label="Filters"');
    expect(html).toContain('data-shortcut-scope="filter-bar"');
  });

  it('puts the trailing buttons after the chips', () => {
    const html = renderToStaticMarkup(
      <FilterBar trailing={<button>Clear</button>}>
        <span>chip</span>
      </FilterBar>,
    );
    expect(html.indexOf('chip')).toBeLessThan(html.indexOf('Clear'));
  });
});

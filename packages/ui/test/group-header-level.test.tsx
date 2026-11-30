// PLAN-020 S13, AC-7 (headers) and AC-21 (header names): levels, the count toggle, accessible names.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GroupHeader } from '../src/components/GroupHeader/GroupHeader.js';
import type { GroupHeaderProps } from '../src/components/GroupHeader/GroupHeader.js';

const render = (props: Partial<GroupHeaderProps> = {}) =>
  renderToStaticMarkup(
    <GroupHeader
      name="In Progress"
      count={12}
      collapsed={false}
      onToggle={() => {}}
      rowIndex={1}
      {...props}
    />,
  );

describe('GroupHeader level', () => {
  it('is level 1 by default and level 2 for a sub-group', () => {
    expect(render()).toContain('aria-level="1"');
    expect(render({ level: 2 })).toContain('aria-level="2"');
  });

  it('keeps the M1 markup with no new props', () => {
    const html = render();
    expect(html).toContain('<span class="');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('data-row-key');
  });

  it('carries the group path as the row key', () => {
    expect(render({ rowKey: 'label:a/assignee:b' })).toContain('data-row-key="label:a/assignee:b"');
  });
});

describe('GroupHeader name', () => {
  it('includes the count and the state', () => {
    expect(render()).toContain('aria-label="In Progress, 12 issues, expanded"');
    expect(render({ collapsed: true })).toContain('aria-label="In Progress, 12 issues, collapsed"');
    expect(render({ count: 1, collapsed: true })).toContain('In Progress, 1 issue, collapsed');
    expect(render({ level: 2, name: 'Ada', count: 3 })).toContain(
      'aria-label="Ada, 3 issues, expanded"',
    );
  });

  it('adds the estimate sum in estimate mode', () => {
    const html = render({
      countMode: 'estimate',
      estimateLabel: '24 pts',
      onToggleCountMode: () => {},
    });
    expect(html).toContain('aria-label="In Progress, 12 issues, 24 pts, expanded"');
  });
});

describe('GroupHeader count toggle', () => {
  it('is plain text without a handler (no team has estimates)', () => {
    const html = render({ estimateLabel: '24 pts' });
    expect(html).not.toContain('<button');
    expect(html).toContain('>12<');
  });

  it('is a button that shows the count, then the estimate sum', () => {
    const issues = render({ onToggleCountMode: () => {}, estimateLabel: '24 pts' });
    expect(issues).toContain('<button');
    expect(issues).toContain('12 issues. Show estimate sum');
    expect(issues).toContain('>12<');
    const sum = render({
      onToggleCountMode: () => {},
      estimateLabel: '24 pts',
      countMode: 'estimate',
    });
    expect(sum).toContain('24 pts. Show issue count');
    expect(sum).toContain('>24 pts<');
    expect(sum).not.toContain('>12<');
  });

  it('shows the issue count in estimate mode while the sum is unknown', () => {
    expect(render({ onToggleCountMode: () => {}, countMode: 'estimate' })).toContain('>12<');
  });
});

// DisplayOptions and ViewToolbar server-rendered structure (PLAN-020 S17, AC-4 component half,
// E37): which controls show, the reverse button's reason, chips, the footer slot, the narrow set.
// Interaction and axe run in the stories (`pnpm test:storybook`).
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DisplayOptions,
  REVERSE_DISABLED_REASON,
  type DisplayOptionsProps,
} from '../src/components/DisplayOptions/DisplayOptions.js';
import { ViewToolbar } from '../src/components/ViewToolbar/ViewToolbar.js';
import { TooltipProvider } from '../src/components/Tooltip/Tooltip.js';
import { PlatformProvider } from '../src/platform.js';

const noop = () => undefined;
const select = (value: string) => ({
  value,
  choices: [
    { value: 'none', label: 'None' },
    { value: 'status', label: 'Status' },
  ],
  onChange: noop,
});
const base: DisplayOptionsProps = {
  layout: 'list',
  onLayoutChange: noop,
  grouping: select('status'),
  ordering: select('none'),
  reversed: false,
  onReversedChange: noop,
  properties: [
    { id: 'labels', label: 'Labels', shown: true },
    { id: 'due', label: 'Due date', shown: false },
  ],
  onPropertyToggle: noop,
};
const render = (node: React.ReactElement) =>
  renderToStaticMarkup(
    <PlatformProvider platform="mac">
      <TooltipProvider>{node}</TooltipProvider>
    </PlatformProvider>,
  );
const options = (props: Partial<DisplayOptionsProps> = {}) =>
  render(<DisplayOptions {...base} {...props} />);

describe('DisplayOptions controls (SPEC-020 §3.1 item 4)', () => {
  it('shows Layout, Grouping, Ordering and the chips on a list', () => {
    const html = options();
    expect(html).toContain('Layout');
    expect(html).toContain('>Grouping<');
    expect(html).toContain('>Ordering<');
    expect(html).toContain('Display properties');
  });

  it('hides, not disables, Sub-grouping, Completed issues and Show empty groups when omitted', () => {
    const html = options();
    expect(html).not.toContain('Sub-grouping');
    expect(html).not.toContain('Completed issues');
    expect(html).not.toContain('Show empty');
    expect(html).not.toContain('disabled=""');
  });

  it('shows them when the page passes them', () => {
    const html = options({
      subGrouping: select('none'),
      completed: select('all'),
      showEmpty: { checked: false, onCheckedChange: noop },
    });
    expect(html).toContain('>Sub-grouping<');
    expect(html).toContain('>Completed issues<');
    expect(html).toContain('Show empty groups');
  });

  it('names Grouping, Sub-grouping and the switch for a board', () => {
    const html = options({
      layout: 'board',
      subGrouping: select('none'),
      showEmpty: { checked: true, onCheckedChange: noop },
    });
    expect(html).toContain('>Columns<');
    expect(html).toContain('>Rows<');
    expect(html).toContain('Show empty columns');
    expect(html).not.toContain('>Grouping<');
  });

  it('keeps the reverse button, aria-disabled with its reason, for Manual', () => {
    const html = options({ reverseDisabled: true });
    expect(html).toMatch(/<button[^>]*aria-label="Reverse order"[^>]*aria-disabled="true"/);
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(describedBy).toBeDefined();
    expect(html).toContain(`id="${describedBy}"`);
    expect(html).toContain(REVERSE_DISABLED_REASON.replace("'", '&#x27;'));
  });

  it('leaves the reverse button enabled and pressed state reflects `reversed`', () => {
    const html = options({ reversed: true });
    expect(html).not.toContain('aria-disabled');
    expect(html).toContain('aria-pressed="true"');
  });

  it('renders properties as aria-pressed chips named "Show <property>"', () => {
    const html = options();
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="Show Labels"/);
    expect(html).toMatch(/aria-pressed="false"[^>]*aria-label="Show Due date"/);
  });

  it('hides Layout and Display properties below 768 px, keeping the rest', () => {
    const html = options({ narrow: true, completed: select('all') });
    expect(html).not.toContain('Layout');
    expect(html).not.toContain('Display properties');
    expect(html).toContain('>Grouping<');
    expect(html).toContain('>Ordering<');
    expect(html).toContain('>Completed issues<');
  });
});

describe('DisplayOptions footer slot (E37)', () => {
  it('has no footer by default', () => {
    expect(options()).not.toContain('Reset to default');
  });

  it('shows Reset to default and Set as default as asked', () => {
    const html = options({ showReset: true, showSetDefault: true });
    expect(html).toContain('Reset to default');
    expect(html).toContain('Set as default');
  });

  it('shows Reset to default alone on a My issues tab', () => {
    const html = options({ showReset: true });
    expect(html).toContain('Reset to default');
    expect(html).not.toContain('Set as default');
  });
});

describe('ViewToolbar', () => {
  const toolbar = (narrow = false) =>
    render(
      <ViewToolbar
        layout="board"
        onLayoutChange={noop}
        narrow={narrow}
        displayOpen={false}
        onDisplayOpenChange={noop}
        displayOptions={null}
        filter={<button type="button">Filter slot</button>}
      />,
    );

  it('orders the filter slot, the layout toggle and the Display button', () => {
    const html = toolbar();
    const at = (s: string) => html.indexOf(s);
    expect(at('Filter slot')).toBeGreaterThan(-1);
    expect(at('Filter slot')).toBeLessThan(at('aria-label="List layout"'));
    expect(at('aria-label="List layout"')).toBeLessThan(at('aria-label="Board layout"'));
    expect(at('aria-label="Board layout"')).toBeLessThan(at('Display'));
  });

  it('marks the current layout pressed', () => {
    const html = toolbar();
    expect(html).toMatch(
      /aria-label="Board layout"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Board layout"/,
    );
    expect(html).toMatch(
      /aria-pressed="false"[^>]*aria-label="List layout"|aria-label="List layout"[^>]*aria-pressed="false"/,
    );
  });

  it('gives the Display button its shortcut and popup', () => {
    const html = toolbar();
    expect(html).toContain('aria-keyshortcuts="Shift+V"');
    expect(html).toContain('aria-haspopup="dialog"');
  });

  it('hides the layout toggle below 768 px (E16 toolbar half)', () => {
    const html = toolbar(true);
    expect(html).not.toContain('List layout');
    expect(html).toContain('Display');
  });
});

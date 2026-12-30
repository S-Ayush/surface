/**
 * @vitest-environment jsdom
 */
// SPEC-040 §7 (PLAN-040 S5): the issue page inside a split view's detail column.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pickerRequests } from '../src/features/issues/pickers/picker-request.js';
import { countFilePicker, modShiftU } from './attachments-page.js';
import {
  FakeApp,
  ISSUE_A,
  installDomShims,
  issueRow,
  keydown,
  mountIssuePage,
  type Mounted,
} from './issue-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(installDomShims);

let mounted: Mounted | undefined;
afterEach(async () => {
  pickerRequests.close();
  await mounted?.unmount();
  mounted = undefined;
  vi.restoreAllMocks();
});

const open = async (ref: string) =>
  (mounted = await mountIssuePage({
    app: new FakeApp({ issues: [issueRow(ISSUE_A, 41)] }),
    ref,
    embedded: {},
  }));

describe('the embedded issue page', () => {
  it('has a link to the full page instead of the page header, and takes no focus', async () => {
    const page = await open('ENG-41');

    expect(page.host.querySelector('header')).toBeNull();
    expect(page.host.querySelector('a[href="/issue/ENG-41"]')?.textContent).toBe('ENG-41');
    expect(document.activeElement).toBe(document.body);
    expect(document.querySelector('input:focus, [contenteditable]:focus')).toBeNull();
  });

  it('keeps the issue keys, and leaves J and Esc to the list beside it', async () => {
    const page = await open('ENG-41');
    const at = page.router.state.location.pathname;

    await keydown(document.body, 'j', { code: 'KeyJ' });
    await keydown(document.body, 'Escape');
    expect(page.router.state.location.pathname).toBe(at);

    await keydown(document.body, 's', { code: 'KeyS' });
    expect(pickerRequests.snapshot()).toMatchObject({ kind: 'status', issueId: ISSUE_A });
  });

  it('attaches a file with the full page’s key', async () => {
    const picker = countFilePicker();
    await open('ENG-41');

    await keydown(document.body, 'U', modShiftU('other'));
    expect(picker.opened()).toBe(1);
  });
});

/**
 * @vitest-environment jsdom
 */
// shortcuts.md §3.4: the `issue` keys act on the open issue. A page load leaves focus on the
// body, so they must not need the focus to be inside the page first.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pickerRequests } from '../src/features/issues/pickers/picker-request.js';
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
});

describe('issue keys on a freshly opened issue page', () => {
  it.each([
    [['s'], 'status'],
    [['m', 'b'], 'blocking'],
    [['m', 'r'], 'related'],
    [['m', 'd'], 'duplicate'],
  ])('%j asks for the %s picker', async (keys, kind) => {
    mounted = await mountIssuePage({
      app: new FakeApp({ issues: [issueRow(ISSUE_A, 41)] }),
      ref: 'ENG-41',
    });
    expect(document.activeElement).toBe(document.body);
    for (const key of keys) {
      await keydown(document.body, key, { code: `Key${key.toUpperCase()}` });
    }
    expect(pickerRequests.snapshot()).toMatchObject({ kind, issueId: ISSUE_A });
  });
});

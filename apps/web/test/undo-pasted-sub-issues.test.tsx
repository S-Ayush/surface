// @vitest-environment jsdom
// SPEC-030 §6: pasted sub-issues are created with client ids, so one undo deletes them.
import { issueBulkCreate } from '@surface/operations';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { IssuePlanning } from '../src/features/planning/IssuePlanning.js';
import { FakeApp, installDomShims, issueRow, TEAM } from './issue-fixtures.js';

const ISSUE = '01900000-0000-7000-8000-0000000000a1';

describe('pasting several lines into the sub-issue field', () => {
  it('creates them with an id each, which the undo entry can delete', async () => {
    installDomShims();
    const app = new FakeApp({
      issues: [
        issueRow(ISSUE, 42, {
          parentId: null,
          cycleId: null,
          projectId: null,
          projectMilestoneId: null,
        }),
      ],
    });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <AppContext value={app}>
          <IssuePlanning issueId={ISSUE} teamId={TEAM} />
        </AppContext>,
      );
      await Promise.resolve();
    });
    const field = host.querySelector('input[aria-label="New sub-issue title"]');
    expect(field).not.toBeNull();
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'One\nTwo' } });
    await act(async () => {
      field?.dispatchEvent(paste);
      await Promise.resolve();
    });
    const confirm = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Create sub-issues',
    );
    await act(async () => {
      confirm?.click();
      await Promise.resolve();
    });
    const sent = app.dispatched.find((call) => call.op === issueBulkCreate.name);
    const input = issueBulkCreate.input.parse(sent?.input);
    expect(input.ids).toHaveLength(2);
    const read = { get: () => undefined, find: () => [], neighbour: () => undefined };
    expect(issueBulkCreate.inverse?.(input, read)).not.toBeNull();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

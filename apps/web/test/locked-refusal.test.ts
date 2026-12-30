// PLAN-015 S4 (SPEC-015 E1, E2): a description save refused because the issue was deleted or
// archived meanwhile offers **Copy text**, so the typing isn't lost; other refusals don't. After the
// page closed or a reload it is the shell's one toast (`reportRejection`); while the page is open,
// `issue-description.test.tsx`.
import { OUTDATED_TEXT_MESSAGE, type DocNodeJSON } from '@surface/domain';
import type { Rejection } from '@surface/sync-client';
import type { ToastOptions } from '@surface/ui';
import { describe, expect, it } from 'vitest';
import { reportRejection } from '../src/app/rejection-report.js';
import { refusedDescription, refusedTextToast } from '../src/features/issues/locked-refusal.js';

const DOC: DocNodeJSON = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Half a thought' }] }],
};

function deps() {
  const copied: string[] = [];
  const shown: ToastOptions[] = [];
  const clipboard = { works: true };
  return {
    copied,
    shown,
    clipboard,
    deps: {
      markdownOf: (doc: DocNodeJSON) => JSON.stringify(doc.content?.[0]?.content?.[0]?.text),
      copy: (text: string) => {
        copied.push(text);
        return Promise.resolve(clipboard.works);
      },
      show: (options: ToastOptions) => shown.push(options),
    },
  };
}

describe('refusedTextToast', () => {
  it.each([
    'ENG-42 was deleted. Restore it to edit it.',
    'ENG-42 is archived. Restore it to edit it.',
  ])('offers Copy text for "%s" (E1)', (message) => {
    const { copied, deps: d } = deps();
    const options = refusedTextToast(message, DOC, d);
    expect(options.tone).toBe('danger');
    expect(options.message).toBe(message);
    expect(options.action?.label).toBe('Copy text');
    options.action?.onAction();
    expect(copied).toEqual(['"Half a thought"']);
  });

  it.each([
    'Someone else changed this while you were editing.',
    'There’s no such issue.',
    'Description is too long.',
  ])('offers Copy text until it is used for any other refusal too ("%s")', (message) => {
    const { deps: d } = deps();
    const options = refusedTextToast(message, DOC, d);
    expect([options.action?.label, options.duration]).toEqual(['Copy text', Infinity]);
  });

  it('offers it again when the copy fails: the text is only there', async () => {
    const { deps: d, shown, clipboard } = deps();
    clipboard.works = false;
    const options = refusedTextToast('Description is too long.', DOC, d);
    options.action?.onAction();
    await Promise.resolve();
    expect(shown.map((t) => t.message)).toEqual([
      'Description is too long.',
      "Couldn't copy the text.",
    ]);
    expect(shown[0]?.action?.label).toBe('Copy text');
  });

  it('offers nothing without the text', () => {
    const { deps: d } = deps();
    expect(
      refusedTextToast('ENG-42 was deleted. Restore it to edit it.', undefined, d).action,
    ).toBeUndefined();
  });
});

describe('refusedDescription', () => {
  it('reads the text of a queued issue.updateDescription, and only that', () => {
    expect(
      refusedDescription('issue.updateDescription', {
        issue: 'i1',
        baseVersion: 3,
        description: DOC,
      }),
    ).toEqual(DOC);
    expect(refusedDescription('issue.update', { issue: 'i1', description: DOC })).toBeUndefined();
    expect(refusedDescription('issue.updateDescription', { issue: 'i1' })).toBeUndefined();
  });
});

describe("the shell's report of a description refused after the page closed or a reload", () => {
  const LOCKED = 'ENG-42 was deleted. Restore it to edit it.';
  const rejection = (op: string, input: unknown, message = LOCKED): Rejection => ({
    op,
    input,
    message,
    code: 'CONFLICT',
    clientId: 'c1',
    seq: 1,
  });
  function report(r: Rejection, comment = false) {
    const shown: ToastOptions[] = [];
    const { copied, deps: copyText } = deps();
    reportRejection(r, {
      queuedComment: () => comment,
      statusGone: (rejected) => `Gone: ${rejected.message}`,
      toast: (options) => shown.push(options),
      copyText,
    });
    return { shown, copied };
  }

  it('shows exactly one toast, offering Copy text with the typed description (E1)', () => {
    const { shown, copied } = report(
      rejection('issue.updateDescription', { issue: 'i1', baseVersion: 3, description: DOC }),
    );
    expect(shown.map((t) => [t.tone, t.message, t.action?.label])).toEqual([
      ['danger', LOCKED, 'Copy text'],
    ]);
    shown[0]?.action?.onAction();
    expect(copied).toEqual(['"Half a thought"']);
  });

  it('shows one plain toast for any other refusal, and none when a comment took its text back', () => {
    const other = report(rejection('issue.update', { issue: 'i1', title: 'x' }, 'Not found.'));
    expect(other.shown.map((t) => [t.message, t.action])).toEqual([
      ['Gone: Not found.', undefined],
    ]);
    expect(report(rejection('comment.create', { body: DOC }), true).shown).toEqual([]);
  });
});

describe('a refusal because this app is too old to write over the text (SPEC-041 §4.5)', () => {
  it.each([
    ['issue.updateDescription', { issue: 'i1', baseVersion: 3, description: DOC }],
    ['draft.save', { kind: 'comment', issueId: 'i1', data: { text: DOC } }],
    ['draft.save', { kind: 'composer', teamId: 't1', data: { description: DOC } }],
  ])('offers Copy text for %s, so the typing is not lost', (op, input) => {
    const shown: ToastOptions[] = [];
    const { copied, deps: copyText } = deps();
    reportRejection(
      { op, input, message: OUTDATED_TEXT_MESSAGE, code: 'CONFLICT', clientId: 'c1', seq: 1 },
      {
        queuedComment: () => false,
        statusGone: (rejected) => rejected.message,
        toast: (options) => shown.push(options),
        copyText,
      },
    );
    expect(shown.map((t) => [t.message, t.action?.label])).toEqual([
      [OUTDATED_TEXT_MESSAGE, 'Copy text'],
    ]);
    shown[0]?.action?.onAction();
    expect(copied).toEqual(['"Half a thought"']);
  });
});

// @vitest-environment jsdom
// PLAN-022 S24 (SPEC-022 AC-40, SPEC-014 §3.5; E46): removing an attachment joins the undo stack;
// the toast's Undo goes through it, with a fresh id each time, and redo deletes that id.
// jsdom: the recorder stamps each entry with the page's path.
import type { InverseRead } from '@surface/operations';
import type { MutationOutcome } from '@surface/sync-client';
import type { ToastOptions } from '@surface/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { AttachmentActions } from '../src/features/attachments/actions.js';
import type { AttachmentItem } from '../src/features/attachments/model.js';
import { undoController } from '../src/features/undo/runtime.js';

const ISSUE = '01900000-0000-7000-8000-0000000000a1';
const ATTACHMENT = '01900000-0000-7000-8000-0000000000b1';

const row = { issueId: ISSUE, kind: 'link', url: 'https://example.com/spec', title: 'Spec' };
const read = {
  get: (model: string, id: string) =>
    model === 'Attachment' && id === ATTACHMENT ? row : undefined,
  find: () => [],
  neighbour: () => undefined,
} as unknown as InverseRead;

const confirmed = { status: 'confirmed' } as MutationOutcome;

function setup() {
  const sent: { op: string; input: unknown }[] = [];
  const toasts: ToastOptions[] = [];
  const store = {
    readView: () => read,
    dispatch: (
      op: Parameters<typeof undoController.beginAction>[0],
      input: unknown,
      options?: { unrecorded?: boolean },
    ) => {
      if (options?.unrecorded !== true) undoController.beginAction(op, input, read);
      sent.push({ op: op.name, input });
      return Promise.resolve(confirmed);
    },
  };
  const actions = new AttachmentActions({ store, toast: (o) => toasts.push(o) });
  const item = { id: ATTACHMENT, kind: 'link', url: row.url, title: 'Spec' } as AttachmentItem;
  return { actions, sent, toasts, store, item };
}

afterEach(() => {
  undoController.stack.clear();
});

describe('removing an attachment through the undo stack', () => {
  it('records one entry for the removal', async () => {
    const { actions, item } = setup();
    await actions.remove(ISSUE, item);
    expect(undoController.stack.size).toEqual({ undo: 1, redo: 0 });
  });

  it("the toast's Undo re-creates the link with a new id and puts the entry on the redo side", async () => {
    const { actions, sent, toasts, item } = setup();
    await actions.remove(ISSUE, item);
    toasts[0]?.action?.onAction();
    const created = sent.at(-1);
    expect(created?.op).toBe('attachment.createLink');
    const input = created?.input as { id: string; issue: string; url: string };
    expect(input.id).not.toBe(ATTACHMENT);
    expect(input).toMatchObject({ issue: ISSUE, url: row.url });
    expect(undoController.stack.size).toEqual({ undo: 0, redo: 1 });
  });

  it('redo deletes the re-created attachment, not the original (E46)', async () => {
    const { actions, sent, toasts, store, item } = setup();
    await actions.remove(ISSUE, item);
    toasts[0]?.action?.onAction();
    const created = sent.at(-1)?.input as { id: string };
    undoController.redo(store);
    expect(sent.at(-1)).toMatchObject({
      op: 'attachment.delete',
      input: { attachment: created.id },
    });
  });
});

// PLAN-022 S18 (SPEC-022 §3.5 item 6, AC-30): the copy builders on a selection. Written, not run.
import { describe, expect, it } from 'vitest';
import {
  COPY_MANY_ITEMS,
  planCopyMany,
  type CopyManyTarget,
} from '../src/features/issues/copy-selection.js';
import { planCopy } from '../src/features/issues/copy-actions.js';

const ORIGIN = 'https://surface.example';
const ISSUES: CopyManyTarget[] = [
  { identifier: 'ENG-4', title: 'Fix login' },
  { identifier: 'ENG-7', title: 'Add dark mode' },
  { identifier: 'ENG-12', title: 'Speed up sync' },
];

describe('copy on a selection', () => {
  it('lists the seven items of the spec, in order, with no "Copy as prompt"', () => {
    expect(COPY_MANY_ITEMS.map((item) => item.label)).toEqual([
      'Copy IDs',
      'Copy URLs',
      'Copy titles',
      'Copy titles as links',
      'Copy issues as Markdown',
      'Copy everything as Markdown',
      'Copy git branch name',
    ]);
  });

  it('copies the IDs one per line, in view order', () => {
    const plan = planCopyMany('id', ISSUES, ORIGIN, 'Ada');
    expect(plan).toEqual({ ok: true, text: 'ENG-4\nENG-7\nENG-12', message: 'Copied 3 IDs' });
  });

  it.each(['url', 'title', 'title-link', 'branch'] as const)(
    'gives, for %s, the single issue’s string for every issue',
    (kind) => {
      const plan = planCopyMany(kind, ISSUES, ORIGIN, 'Ada');
      const expected = ISSUES.map((issue) => {
        const one = planCopy(kind, issue, ORIGIN, 'Ada');
        return one.ok ? one.text : '';
      });
      expect(plan.ok && plan.text.split('\n')).toEqual(expected);
    },
  );

  it('separates the Markdown items with a blank line', () => {
    const plan = planCopyMany('markdown', ISSUES, ORIGIN, 'Ada');
    expect(plan.ok && plan.text.split('\n\n').length).toBe(6);
    expect(plan.ok && plan.text.startsWith('# ENG-4 Fix login\n\nhttps://surface.example/')).toBe(
      true,
    );
  });

  it('includes loaded descriptions in "everything" and leaves out an issue that has none on this device', () => {
    const plan = planCopyMany(
      'everything',
      [
        { ...ISSUES[0]!, markdownBody: 'The redirect loops.' },
        { ...ISSUES[1]!, markdownBody: null },
        { ...ISSUES[2]!, markdownBody: undefined },
      ],
      ORIGIN,
      'Ada',
    );
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.text).toContain('# ENG-4 Fix login\n\nThe redirect loops.\n\nhttps://');
    expect(plan.text).toContain('# ENG-7 Add dark mode\n\nhttps://');
    expect(plan.text).not.toContain('ENG-12');
    expect(plan.message).toBe(
      "Copied 2 issues as Markdown. 1 left out: their descriptions aren't on this device.",
    );
  });

  it('leaves out an issue with no number yet and says how many', () => {
    const plan = planCopyMany('id', [...ISSUES, { identifier: null, title: 'New' }], ORIGIN, 'Ada');
    expect(plan).toEqual({
      ok: true,
      text: 'ENG-4\nENG-7\nENG-12',
      message: 'Copied 3 IDs. 1 left out: they have no number yet.',
    });
  });

  it('fails when nothing can be copied', () => {
    expect(planCopyMany('id', [{ identifier: null, title: 'New' }], ORIGIN, 'Ada').ok).toBe(false);
    expect(
      planCopyMany('everything', [{ ...ISSUES[0]!, markdownBody: undefined }], ORIGIN, 'Ada').ok,
    ).toBe(false);
  });
});

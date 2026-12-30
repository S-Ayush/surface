// @vitest-environment jsdom
// SPEC-045 §3 flow 3, §7, AC-5, AC-11: the review dialog and the conflict banner.
import { mergeDocs, type DocMergePart, type DocNodeJSON } from '@surface/domain';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConflictBanner } from '../src/components/ConflictBanner/ConflictBanner.js';
import { MergeDialog } from '../src/components/MergeDialog/MergeDialog.js';

const p = (text: string): DocNodeJSON => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});
const doc = (...texts: string[]): DocNodeJSON => ({ type: 'doc', content: texts.map(p) });
const textOf = (node: DocNodeJSON): string =>
  node.text ?? (node.content ?? []).map(textOf).join(' ');

function partsOf(base: DocNodeJSON, mine: DocNodeJSON, theirs: DocNodeJSON) {
  const merged = mergeDocs(base, mine, theirs);
  if (merged.kind !== 'conflict') throw new Error('expected a conflict');
  return merged.parts;
}

let root: Root | undefined;
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
});

function render(node: React.ReactNode): void {
  const host = document.createElement('div');
  document.body.append(host);
  root ??= createRoot(host);
  act(() => {
    root?.render(node);
  });
}

const dialog = (
  parts: readonly DocMergePart[],
  onSave: (doc: DocNodeJSON) => void,
  problem?: (doc: DocNodeJSON) => string | undefined,
) => (
  <MergeDialog
    open
    onOpenChange={() => undefined}
    parts={parts}
    renderBlocks={(blocks) => <p>{blocks.map(textOf).join(' / ')}</p>}
    onSave={onSave}
    {...(problem === undefined ? {} : { problem })}
  />
);

const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );
  if (found === undefined) throw new Error(`no button ${name}`);
  return found;
};
const click = (name: string) =>
  act(() => {
    button(name).click();
  });
const radio = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (b) => b.textContent === name,
  );

const base = doc('intro', 'one', 'outro');
const mine = doc('intro', 'mine', 'outro');
const theirs = doc('intro', 'theirs', 'outro');

describe('MergeDialog', () => {
  it('starts at Both, theirs then mine, and saves it with Mod+Enter', () => {
    const onSave = vi.fn();
    render(dialog(partsOf(base, mine, theirs), onSave));
    expect(radio('Both')?.getAttribute('aria-checked')).toBe('true');
    act(() => {
      radio('Both')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      );
    });
    expect(onSave).toHaveBeenCalledWith(doc('intro', 'theirs', 'mine', 'outro'));
  });

  it('saves the chosen side', () => {
    const onSave = vi.fn();
    render(dialog(partsOf(base, mine, theirs), onSave));
    act(() => {
      radio('Mine')?.click();
    });
    click('Save merged');
    expect(onSave).toHaveBeenCalledWith(mine);
  });

  it('marks the old text "Both" would bring back, and leaves it out on request', () => {
    // Theirs changed the first two lines, mine the last two: overlapping, so one place.
    const onSave = vi.fn();
    const parts = partsOf(
      doc('first', 'second', 'third'),
      doc('first', 'second mine', 'third mine', 'more'),
      doc('first theirs', 'second theirs', 'third'),
    );
    render(dialog(parts, onSave));
    const old = [...document.querySelectorAll('li[data-old="true"]')];
    expect(old.map((li) => li.textContent)).toEqual([
      'thirdOld text · TheirsLeave out',
      'firstOld text · MineLeave out',
    ]);
    click('Leave out block 3 of change 1');
    click('Leave out block 4 of change 1');
    // The name says what pressing it does now.
    expect(button('Put back block 4 of change 1').textContent).toBe('Put back');
    click('Save merged');
    expect(onSave).toHaveBeenCalledWith(
      doc('first theirs', 'second theirs', 'second mine', 'third mine', 'more'),
    );
  });

  it('keeps a choice when the parts are computed again (§4.3 item 3)', () => {
    const two = (first: string, last: string) => doc(first, 'x', 'y', last);
    const onSave = vi.fn();
    const before = partsOf(two('a', 'b'), two('mine a', 'b'), two('theirs a', 'b'));
    render(dialog(before, onSave));
    act(() => {
      radio('Mine')?.click();
    });
    const after = partsOf(two('a', 'b'), two('mine a', 'mine b'), two('theirs a', 'theirs b'));
    render(dialog(after, onSave));
    click('Save merged');
    expect(onSave).toHaveBeenCalledWith(doc('mine a', 'x', 'y', 'theirs b', 'mine b'));
  });

  it('says why the result can’t be saved', () => {
    const onSave = vi.fn();
    render(dialog(partsOf(base, mine, theirs), onSave, () => 'Too long.'));
    expect(button('Save merged').disabled).toBe(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Too long.');
  });
});

describe('ConflictBanner', () => {
  it('is an alert with Review and merge, Overwrite and Discard mine', () => {
    const calls: string[] = [];
    render(
      <ConflictBanner
        message="Someone else changed this."
        onReview={() => calls.push('review')}
        onOverwrite={() => calls.push('overwrite')}
        onDiscard={() => calls.push('discard')}
      />,
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Someone else');
    for (const name of ['Review and merge', 'Overwrite', 'Discard mine']) click(name);
    expect(calls).toEqual(['review', 'overwrite', 'discard']);
  });
});

/**
 * @vitest-environment jsdom
 */
// SPEC-041 §7 "Opening from an editor": in the New issue composer a click on a chip must not move
// the page under the dialog. The real editor, unlike `composer.test.tsx`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { inAct } from './issue-fixtures.js';
import { BOB, ComposerApp, dialogNamed, mountComposer, type Mounted } from './composer-harness.js';

// jsdom has no layout; ProseMirror asks for it on a press.
document.elementFromPoint = () => null;

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  localStorage.clear();
  overlayManager.clear();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/** What TipTap leaves on the element it edits. */
interface Edited extends HTMLElement {
  readonly editor: {
    readonly commands: { insertContent(content: object): boolean };
    getText(): string;
  };
}

describe('a chip in the composer’s description', () => {
  it('stays on the page on a click, and opens in a new tab with Cmd or Ctrl', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    mounted = await mountComposer(new ComposerApp(), '/team/ENG/issues');
    const m = mounted;
    await inAct(() => {
      m.commands().run('issue:create');
    });
    const description = await vi.waitFor(() => {
      const found = dialogNamed('New issue')?.querySelector('.surface-editor-content');
      if (found === null || found === undefined) throw new Error('the editor is still loading');
      return found as Edited;
    });
    await inAct(() => {
      description.editor.commands.insertContent([
        { type: 'text', text: 'Typed text ' },
        { type: 'mention', attrs: { kind: 'user', id: BOB } },
      ]);
    });
    const chip = () => {
      const found = description.querySelector('[data-type="mention"]');
      if (found === null) throw new Error('no chip');
      return found;
    };
    const click = async (init: MouseEventInit = {}) => {
      const base = { bubbles: true, cancelable: true, button: 0, ...init };
      await inAct(() => {
        chip().dispatchEvent(new MouseEvent('mousedown', base));
        chip().dispatchEvent(new MouseEvent('click', base));
      });
      // The router moves after the click is handled.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };

    await click();
    expect(m.path()).toBe('/team/ENG/issues');
    expect(opened).not.toHaveBeenCalled();
    expect(description.editor.getText()).toContain('Typed text');

    await click({ metaKey: true });
    expect(opened).toHaveBeenCalledWith('/profiles/bob', '_blank', 'noopener');
    expect(m.path()).toBe('/team/ENG/issues');
  });
});

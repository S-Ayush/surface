// @vitest-environment jsdom
// SPEC-013 §3.5 and AC-19: `Mod+Enter` (outside a checklist item) and `Escape` reach the shortcut
// engine unprevented. ProseMirror's view takes every `Enter` and `Escape` keydown itself once no
// handler does, whatever the modifiers, so they must be kept from it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { destroyAll, docOf, makeEditor, paragraph, press, type } from './support/web-editor.js';

afterEach(() => {
  destroyAll();
  vi.restoreAllMocks();
});

/** `Mod` is Cmd on a Mac and Ctrl elsewhere; the editor reads the platform at each press. */
const PLATFORMS = [
  ['MacIntel', { meta: true }],
  ['Win32', { ctrl: true }],
] as const;

describe.each(PLATFORMS)('on %s', (platform, mod) => {
  it.each(['comment', 'description'] as const)(
    'leaves Mod+Enter and Escape to the page in a %s',
    (mode) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      const harness = makeEditor({ mode, content: docOf(paragraph('hello')) });
      harness.editor.commands.setTextSelection(3);
      expect(press(harness.editor, { key: 'Enter', ...mod }).defaultPrevented).toBe(false);
      expect(press(harness.editor, { key: 'Escape' }).defaultPrevented).toBe(false);
      expect(harness.json()).toEqual(docOf(paragraph('hello')));
      expect(harness.submit).not.toHaveBeenCalled();
    },
  );
});

describe('in a checklist item', () => {
  // Only the non-Mac `Mod`: TipTap's keymap reads the platform when it loads, not at the press.
  it('takes Mod+Enter to toggle it', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const harness = makeEditor();
    type(harness.editor, '[ ] todo');
    const event = press(harness.editor, { key: 'Enter', ctrl: true });
    expect(event.defaultPrevented).toBe(true);
    expect(JSON.stringify(harness.json())).toContain('"checked":true');
  });
});

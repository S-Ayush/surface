/**
 * The web editor's side of the mention node (SPEC-041 §7): the chip's text, typed identifiers,
 * `Backspace`, and no marks on a chip. It changes nothing of the schema.
 */
import type { MentionRef } from '@surface/domain';
import { Extension, type AnyExtension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorMode } from '../keymap.js';
import { Mention } from '../schema/extensions.js';
import { mentionFallback, mentionRefOf } from '../schema/mentions.js';
import type { ChipStore } from './chips.js';
import { chipsToText, replaceWithMention } from './insert.js';
import type { MentionSource } from './provider.js';

/** An identifier, then the space or punctuation that ends it. */
// A backtick before it is inline code being typed.
const TYPED = /(?<![\p{L}\p{N}_@./\\`-])([A-Za-z][A-Za-z0-9]{0,9}-\d{1,10})$/u;
/** Ten letters of a key, a hyphen, ten digits, and one character before. */
const TYPED_REACH = 22;
const ENDS = /^[\s.,;:!?)\]]$/;

/**
 * The chip's contents are the host's to draw, but a caret the browser puts inside is ProseMirror's
 * to read: unread, it stays in the non-editable chip and typing goes nowhere.
 */
const ignoreChipMutation = (mutation: { readonly type: string }) => mutation.type !== 'selection';

/** The mention node, labelled with what the provider says of it, on screen and on the clipboard. */
export function webMention(source: MentionSource, chips?: ChipStore): AnyExtension {
  const label = (attrs: Readonly<Record<string, unknown>>): string => {
    const mention = mentionRefOf(attrs);
    const shown = mention === null ? null : source()?.resolve(mention);
    return shown?.label ?? mentionFallback(attrs);
  };
  return Mention.extend({
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement('span');
        dom.dataset['type'] = 'mention';
        dom.dataset['kind'] = String(node.attrs['kind']);
        dom.dataset['id'] = String(node.attrs['id']);
        const mention = mentionRefOf(node.attrs);
        // The host fills the box when it can, else it holds the label as it is now.
        if (chips === undefined || mention === null || source()?.render === undefined) {
          dom.textContent = label(node.attrs);
          return { dom, ignoreMutation: ignoreChipMutation };
        }
        const destroy = chips.add(dom, mention);
        return { dom, ignoreMutation: ignoreChipMutation, destroy };
      };
    },
    renderHTML: ({ node }) => [
      'span',
      {
        'data-type': 'mention',
        'data-kind': String(node.attrs['kind']),
        'data-id': String(node.attrs['id']),
      },
      label(node.attrs),
    ],
    renderText: ({ node }) => label(node.attrs),
  });
}

/** How far the pointer may move between press and release and still be a click. */
const CLICK_SLOP = 4;

/**
 * A chip in a description opens what it names. A comment being written is left alone: opening
 * would leave the page it is written on.
 */
export function mentionBehaviour(source: MentionSource, mode: () => EditorMode): Extension {
  const open = (mention: MentionRef, newTab: boolean): boolean =>
    mode() === 'description' && source()?.open?.(mention, { newTab }) === true;
  /** Where the button went down, to tell a click from a drag that selects. */
  let pressed: { readonly x: number; readonly y: number } | null = null;

  const chipAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>('[data-type="mention"]') : null;

  return Extension.create({
    name: 'surfaceMention',
    // Above the input rules and the core keymap.
    priority: 1050,
    addKeyboardShortcuts() {
      return {
        // The keyboard's way to a chip the cursor is beside: `Tab` stays the editor's.
        'Alt-Enter': () => {
          const { selection } = this.editor.state;
          if (!selection.empty) return false;
          const { nodeBefore, nodeAfter } = selection.$from;
          const node = [nodeBefore, nodeAfter].find((n) => n?.type.name === 'mention');
          const mention = node ? mentionRefOf(node.attrs) : null;
          return mention !== null && open(mention, false);
        },
        Delete: () => {
          const { selection, doc } = this.editor.state;
          const { $from, $to } = selection;
          // Joining a line onto the end of a code block: its chips become text first.
          if (!$from.parent.type.spec.code) return false;
          const atEnd = selection.empty && $from.parentOffset === $from.parent.content.size;
          const to = atEnd ? Math.min($from.after() + 1, doc.content.size) : $to.pos;
          this.editor.commands.command(({ tr }) => {
            chipsToText(tr, $from.pos, to);
            return true;
          });
          return false;
        },
        Backspace: () => {
          const { selection, doc } = this.editor.state;
          const { $from, $to } = selection;
          const joinsCode =
            selection.empty &&
            $from.parentOffset === 0 &&
            $from.parent.isTextblock &&
            doc.resolve($from.before()).nodeBefore?.type.spec.code === true;
          if (joinsCode || (!selection.empty && $from.parent.type.spec.code === true)) {
            this.editor.commands.command(({ tr }) => {
              chipsToText(tr, $from.pos, $to.pos);
              return true;
            });
            return false;
          }
          const before = selection.empty ? selection.$from.nodeBefore : null;
          if (before?.type.name !== 'mention') return false;
          return this.editor.commands.deleteRange({
            from: selection.from - before.nodeSize,
            to: selection.from,
          });
        },
      };
    },
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey('surfaceMention'),
          props: {
            handleDOMEvents: {
              mousedown: (_view, event) => {
                pressed = { x: event.clientX, y: event.clientY };
                // `Cmd`+press would select the whole block around the chip.
                if (mode() !== 'description' || !(event.metaKey || event.ctrlKey)) return false;
                if (chipAt(event.target) === null) return false;
                event.preventDefault();
                return true;
              },
              click: (_view, event) => {
                const from = pressed;
                pressed = null;
                const chip = chipAt(event.target);
                if (
                  chip === null ||
                  from === null ||
                  event.button !== 0 ||
                  event.shiftKey ||
                  event.altKey ||
                  Math.hypot(event.clientX - from.x, event.clientY - from.y) > CLICK_SLOP
                ) {
                  return false;
                }
                const mention = mentionRefOf({
                  kind: chip.dataset['kind'],
                  id: chip.dataset['id'],
                });
                if (mention === null || !open(mention, event.metaKey || event.ctrlKey)) {
                  return false;
                }
                event.preventDefault();
                return true;
              },
            },
            handleTextInput: (view, from, to, text) => {
              const provider = source();
              const $from = view.state.doc.resolve(from);
              if (
                provider === undefined ||
                from !== to ||
                !ENDS.test(text) ||
                $from.parent.type.spec.code === true ||
                $from.marks().some((m) => m.type.name === 'code' || m.type.name === 'link')
              ) {
                return false;
              }
              // Only as far back as an identifier and the character before it can reach, so a
              // keystroke doesn't read the whole block.
              const before = $from.parent.textBetween(
                Math.max(0, $from.parentOffset - TYPED_REACH),
                $from.parentOffset,
                undefined,
                '￼',
              );
              const identifier = TYPED.exec(before)?.[1];
              if (identifier === undefined) return false;
              const id = provider.findIssue(identifier.toUpperCase());
              if (id === null) return false;
              view.dispatch(view.state.tr.insertText(text, from, to));
              replaceWithMention(view, from - identifier.length, from, { kind: 'issue', id });
              return true;
            },
          },
          // Marks don't apply to a mention (§4.1): bold or a link over a selection skips it.
          appendTransaction: (transactions, _old, state) => {
            if (!transactions.some((tr) => tr.docChanged)) return null;
            const marked: number[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name === 'mention' && node.marks.length > 0) marked.push(pos);
            });
            if (marked.length === 0) return null;
            return marked.reduce((tr, pos) => tr.removeMark(pos, pos + 1), state.tr);
          },
        }),
      ];
    },
  });
}

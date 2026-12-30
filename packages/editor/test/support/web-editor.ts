// A real web editor in jsdom, with the production extensions, for the key, rule and paste tests.
import { EMPTY_DOC, type DocNodeJSON } from '@surface/domain';
import { Editor } from '@tiptap/core';
import { vi } from 'vitest';
import { toContent } from '../../src/content.js';
import { webEditorOptions, webExtensions } from '../../src/extensions.web.js';
import type { KeyHandlers } from '../../src/keymap.js';
import type { MentionCandidate, MentionProvider } from '../../src/mention/provider.js';
import type { SuggestionState } from '../../src/suggestion.js';
import { nodeJSON } from '../../src/schema/schema.js';
import type { UploadFile } from '../../src/upload.js';
import './layout.js';

export interface Harness {
  readonly editor: Editor;
  readonly submit: ReturnType<typeof vi.fn>;
  readonly openLink: ReturnType<typeof vi.fn>;
  readonly upload: ReturnType<typeof vi.fn<UploadFile>>;
  readonly errors: string[];
  /** The `@` list as last published. */
  mentionList(): SuggestionState<MentionCandidate> | null;
  json(): DocNodeJSON;
  destroy(): void;
}

const live: Harness[] = [];

export function makeEditor(
  options: {
    mode?: 'comment' | 'description';
    content?: DocNodeJSON;
    mentions?: MentionProvider;
  } = {},
): Harness {
  const submit = vi.fn();
  const openLink = vi.fn();
  const upload = vi.fn<UploadFile>();
  const errors: string[] = [];
  const handlers = {
    current: { mode: options.mode ?? 'comment', onSubmit: submit, openLink } satisfies KeyHandlers,
  };
  let list: SuggestionState<MentionCandidate> | null = null;
  const element = document.createElement('div');
  document.body.append(element);
  const editor = new Editor({
    element,
    ...webEditorOptions,
    extensions: webExtensions({
      handlers,
      placeholder: '',
      upload: () => upload,
      onError: () => (message) => errors.push(message),
      canToggle: (editable) => editable,
      onSlash: () => undefined,
      onEmoji: () => undefined,
      onMention: (state) => {
        list = state;
      },
      mentions: () => options.mentions,
      chooseFile: () => undefined,
    }),
    content: toContent(options.content ?? EMPTY_DOC),
  });
  const harness: Harness = {
    editor,
    submit,
    openLink,
    upload,
    errors,
    mentionList: () => list,
    json: () => nodeJSON(editor.state.doc),
    destroy: () => {
      editor.destroy();
      element.remove();
    },
  };
  live.push(harness);
  return harness;
}

export function destroyAll(): void {
  for (const harness of live.splice(0)) harness.destroy();
}

export interface Key {
  readonly key: string;
  readonly code?: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
}

/**
 * The `keyCode` a browser sends with a named key. ProseMirror reads it: left at 0, its own
 * handling of `Enter` and `Escape` never ran in these tests, and `Mod+Enter` looked unconsumed.
 */
const KEY_CODES: Readonly<Record<string, number>> = { Enter: 13, Escape: 27 };

/** Sends a `keydown` to the editor as a browser would; returns the event (check `defaultPrevented`). */
export function press(editor: Editor, key: Key): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: key.key,
    keyCode: key.key.length === 1 ? key.key.toUpperCase().charCodeAt(0) : (KEY_CODES[key.key] ?? 0),
    code: key.code ?? '',
    ctrlKey: key.ctrl ?? false,
    metaKey: key.meta ?? false,
    shiftKey: key.shift ?? false,
    altKey: key.alt ?? false,
    bubbles: true,
    cancelable: true,
  });
  editor.view.dom.dispatchEvent(event);
  return event;
}

/** Types text the way ProseMirror receives it (so input rules run). */
export function type(editor: Editor, text: string): void {
  const { view } = editor;
  for (const char of text) {
    const { from, to } = view.state.selection;
    const handled = view.someProp('handleTextInput', (handler) =>
      handler(view, from, to, char, () => view.state.tr.insertText(char, from, to)),
    );
    if (handled !== true) view.dispatch(view.state.tr.insertText(char, from, to));
  }
}

export const paragraph = (text?: string): DocNodeJSON =>
  text === undefined
    ? { type: 'paragraph' }
    : { type: 'paragraph', content: [{ type: 'text', text }] };

export const docOf = (...content: DocNodeJSON[]): DocNodeJSON => ({ type: 'doc', content });

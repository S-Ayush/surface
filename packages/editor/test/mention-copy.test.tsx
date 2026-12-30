// @vitest-environment jsdom
// SPEC-041 §5: copying a chip from read mode and pasting it in Surface gives the chip again, never
// a link carrying the title and key the copier could see.
import type { DocNodeJSON, MentionRef } from '@surface/domain';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { DocView } from '../src/DocView.js';
import { destroyAll, makeEditor } from './support/web-editor.js';

afterEach(destroyAll);

const ID = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';

const clipboard = (html: string) =>
  Object.assign(new Event('paste'), {
    clipboardData: { getData: (type: string) => (type === 'text/html' ? html : ''), files: [] },
  }) as unknown as ClipboardEvent;

describe('a chip copied from a comment', () => {
  it.each(['issue', 'user', 'project'] as const)('pastes as the %s chip', (kind) => {
    const source: DocNodeJSON = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'See ' },
            { type: 'mention', attrs: { kind, id: ID } },
            { type: 'text', text: ' today' },
          ],
        },
      ],
    };
    const html = renderToStaticMarkup(
      <DocView
        doc={source}
        renderMention={(mention: MentionRef) => (
          <a href="/issue/SEC-2/plan-the-move" title="SEC-2 Plan the move">
            SEC-2 Plan the move {mention.kind}
          </a>
        )}
      />,
    );
    const harness = makeEditor({ mode: 'description' });
    harness.editor.view.pasteHTML(html, clipboard(html));
    expect(harness.json()).toEqual(source);
    expect(JSON.stringify(harness.json())).not.toMatch(/SEC-2|plan-the-move/);
  });
});

import type { DocNodeJSON, MentionLabel } from '@surface/domain';
import { docFileIds } from './files.js';
import { docMentions, mentionRefOf } from './mentions.js';
import { stringAttr } from './schema.js';

const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'codeBlock']);

function inlineText(node: DocNodeJSON, label: MentionLabel | undefined): string {
  return (node.content ?? [])
    .map((child) => {
      if (child.type === 'text') return child.text ?? '';
      if (child.type === 'hardBreak') return '\n';
      if (child.type === 'file') return stringAttr(child, 'name');
      if (child.type === 'mention') {
        const mention = mentionRefOf(child.attrs);
        return mention === null ? '' : (label?.(mention) ?? '');
      }
      return '';
    })
    .join('');
}

/**
 * The plain text of a document, for search (SPEC-013 §4.4 "Text extraction"): the texts of its
 * blocks joined by newlines, list items without prefixes, code kept, images as their alt text and
 * file chips as their name. Empty blocks add nothing. The same document always gives the same
 * text. Server-only use (`issue_search_text`, `comment_search_text`).
 *
 * A mention adds what `label` says of it, and nothing without a resolver (SPEC-041 §4.2).
 */
export function docToText(doc: DocNodeJSON, label?: MentionLabel): string {
  const lines: string[] = [];
  const visit = (node: DocNodeJSON) => {
    let text: string | null = null;
    if (TEXT_BLOCKS.has(node.type)) text = inlineText(node, label);
    else if (node.type === 'image') {
      const alt = node.attrs?.['alt'];
      text = typeof alt === 'string' ? alt : null;
    } else node.content?.forEach(visit);
    if (text !== null && text !== '') lines.push(text);
  };
  visit(doc);
  return lines.join('\n');
}

/**
 * Whether a document says anything: text, a file, an image or a mention (SPEC-041 §4.2). The
 * "empty" check of comments and descriptions.
 */
export function docHasContent(doc: DocNodeJSON): boolean {
  return docToText(doc).trim() !== '' || docFileIds(doc).length > 0 || docMentions(doc).length > 0;
}

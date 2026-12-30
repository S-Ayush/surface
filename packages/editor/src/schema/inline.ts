/**
 * Inline content as a flat list of items, and its Markdown form (SPEC-013 §4.4 "Markdown"). Shared
 * by `normalize` (which must know what Markdown can express) and `markdown.ts` (which writes and
 * reads it), so both use one serializer and one parser.
 *
 * Markdown is CommonMark plus GFM strikethrough and task lists, read by markdown-it. Delimiters:
 * `**` bold, `*` italic, `~~` strikethrough, backticks for code, `[text](href)` for links and
 * `[name](/files/<uuid>)` for file chips. Text is escaped so that nothing in it reads as syntax.
 */
import {
  escapesIdentifier,
  LITERAL_MARK,
  MENTION_FALLBACK_LABEL,
  plainMentionsIn,
  type DocMarkJSON,
  type DocNodeJSON,
  type MentionLabel,
  type MentionRef,
} from '@surface/domain';
import MarkdownIt from 'markdown-it';
import type { StateCore, StateInline, Token } from 'markdown-it';
import { fileIdOfSrc, isAllowedHref } from './links.js';
import { mentionHref, mentionOfHref, mentionRefOf } from './mentions.js';
import { stringAttr } from './schema.js';

// ---------------------------------------------------------------------------------------------
// The markdown-it instance

/** `- [ ] text` / `- [x] text` at the start of a bullet item's first paragraph (GFM task lists). */
const TASK_PREFIX = /^\[([ xX])\](?:[ \t\n]+|$)/;

/**
 * A core rule, run after block parsing and before inline parsing: marks bullet items that start
 * with a checkbox as task items (`meta.task`, `meta.checked`) and strips the checkbox from the
 * paragraph source. markdown-it has no task lists of its own; this is the "small rule" of
 * SPEC-013 §4.4.
 */
function taskItems(state: StateCore): void {
  const tokens = state.tokens;
  const lists: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      lists.push(token.type);
    } else if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      lists.pop();
    } else if (token.type === 'list_item_open' && lists.at(-1) === 'bullet_list_open') {
      const paragraph = tokens[i + 1];
      const inline = tokens[i + 2];
      if (paragraph?.type !== 'paragraph_open' || inline?.type !== 'inline') continue;
      const match = TASK_PREFIX.exec(inline.content);
      if (match === null) continue;
      inline.content = inline.content.slice(match[0].length);
      token.meta = { task: true, checked: match[1] !== ' ' };
    }
  }
}

/**
 * `\@ana` and `\ENG-42` are text, not mentions (SPEC-041 §4.3). The backslash is taken here,
 * inside the inline parser, so code keeps its own. With `env.literalMark`, the mark that tells the
 * linking to leave it alone is put in its place.
 */
function literalMention(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (src.charAt(pos) !== '\\') return false;
  if (!src.startsWith('@', pos + 1) && !escapesIdentifier(src, pos)) return false;
  if (!silent) {
    const env: unknown = state.env;
    const mark = typeof env === 'object' && env !== null && 'literalMark' in env;
    const token = state.push('text', '', 0);
    token.content = mark ? LITERAL_MARK : '';
  }
  state.pos += 1;
  return true;
}

/**
 * markdown-it's nesting limit. Its commonmark preset stops at 20 levels and silently drops what
 * is deeper. A stored document may nest 64 levels (`validateDoc`), and each level of JSON is at
 * most one level here, so 100 reads every document `validateDoc` accepts in full, and reads a
 * deeper text far enough for `validateDoc` to refuse it as too deep instead of losing its end.
 */
const MAX_NESTING = 100;

function createMarkdownIt() {
  // Raw HTML is text (never markup), bare URLs stay text, quotes stay as typed.
  const md = new MarkdownIt('commonmark', {
    html: false,
    linkify: false,
    typographer: false,
    maxNesting: MAX_NESTING,
  });
  md.enable('strikethrough');
  md.inline.ruler.before('escape', 'surface_literal_mention', literalMention);
  // Links are checked by the link rule and stored exactly as written: no percent-encoding.
  md.normalizeLink = (url) => url;
  md.normalizeLinkText = (text) => text;
  md.validateLink = () => true;
  md.core.ruler.after('block', 'surface_task_items', taskItems);
  return md;
}

export const md = createMarkdownIt();

// ---------------------------------------------------------------------------------------------
// Items

export interface CharItem {
  readonly kind: 'char';
  /** One code point. */
  readonly ch: string;
  /** Marks in schema order, never underline (Markdown has none). */
  readonly marks: readonly DocMarkJSON[];
}
export interface BreakItem {
  readonly kind: 'break';
}
export interface FileItem {
  readonly kind: 'file';
  readonly src: string;
  readonly name: string;
}
export interface MentionItem {
  readonly kind: 'mention';
  readonly mention: MentionRef;
}
export type InlineItem = CharItem | BreakItem | FileItem | MentionItem;

/** Marks Markdown writes with delimiter runs (CommonMark flanking rules apply to them). */
export const EMPHASIS = new Set(['bold', 'italic', 'strike']);
/** Schema order of the marks Markdown can express. */
const MARK_RANK: Record<string, number> = { link: 0, bold: 1, italic: 2, strike: 3, code: 4 };

export function markRank(type: string): number {
  return MARK_RANK[type] ?? 99;
}

export function sameMark(a: DocMarkJSON, b: DocMarkJSON): boolean {
  return a.type === b.type && (a.type !== 'link' || a.attrs?.['href'] === b.attrs?.['href']);
}

function hasMark(marks: readonly DocMarkJSON[], mark: DocMarkJSON): boolean {
  return marks.some((other) => sameMark(other, mark));
}

function hasType(marks: readonly DocMarkJSON[], type: string): boolean {
  return marks.some((mark) => mark.type === type);
}

export function sameItem(a: InlinePiece | undefined, b: InlinePiece | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind === 'char' && b.kind === 'char') {
    return (
      a.ch === b.ch &&
      a.marks.length === b.marks.length &&
      a.marks.every((mark) => hasMark(b.marks, mark))
    );
  }
  if (a.kind === 'file' && b.kind === 'file') return a.src === b.src && a.name === b.name;
  if (a.kind === 'mention' && b.kind === 'mention') {
    return a.mention.kind === b.mention.kind && a.mention.id === b.mention.id;
  }
  if (a.kind === 'image' && b.kind === 'image') return a.src === b.src && a.alt === b.alt;
  return a.kind === 'break' && b.kind === 'break';
}

function sortMarks(marks: readonly DocMarkJSON[]): DocMarkJSON[] {
  return [...marks].sort((a, b) => markRank(a.type) - markRank(b.type));
}

/** Inline JSON content (text, hardBreak, file, mention) as items. Underline and unknown marks drop. */
export function itemsFromContent(content: readonly DocNodeJSON[]): InlineItem[] {
  const items: InlineItem[] = [];
  for (const node of content) {
    if (node.type === 'text') {
      const marks = sortMarks(
        (node.marks ?? []).filter((mark) => Object.hasOwn(MARK_RANK, mark.type)),
      );
      for (const ch of node.text ?? '') items.push({ kind: 'char', ch, marks });
    } else if (node.type === 'hardBreak') {
      items.push({ kind: 'break' });
    } else if (node.type === 'file') {
      items.push({
        kind: 'file',
        src: stringAttr(node, 'src'),
        name: stringAttr(node, 'name'),
      });
    } else if (node.type === 'mention') {
      const mention = mentionRefOf(node.attrs);
      if (mention !== null) items.push({ kind: 'mention', mention });
    }
  }
  return items;
}

/** Items back to inline JSON content; adjacent characters with equal marks share a text node. */
export function contentFromItems(items: readonly InlineItem[]): DocNodeJSON[] {
  const content: DocNodeJSON[] = [];
  let text = '';
  let marks: readonly DocMarkJSON[] = [];
  const flush = () => {
    if (text === '') return;
    content.push(marks.length > 0 ? { type: 'text', text, marks } : { type: 'text', text });
    text = '';
  };
  for (const item of items) {
    if (item.kind === 'char') {
      const same =
        item.marks.length === marks.length && item.marks.every((mark) => hasMark(marks, mark));
      if (!same) {
        flush();
        marks = item.marks;
      }
      text += item.ch;
      continue;
    }
    flush();
    content.push(
      item.kind === 'break'
        ? { type: 'hardBreak' }
        : item.kind === 'file'
          ? { type: 'file', attrs: { src: item.src, name: item.name } }
          : { type: 'mention', attrs: { kind: item.mention.kind, id: item.mention.id } },
    );
  }
  flush();
  return content;
}

// ---------------------------------------------------------------------------------------------
// Serializing

/** One emphasis delimiter written by the serializer, for the flanking check in `normalize`. */
export interface Delimiter {
  readonly start: number;
  readonly char: '*' | '~';
  readonly length: number;
  readonly role: 'open' | 'close';
  readonly mark: string;
  /** The item next to the delimiter on the inside of the mark. */
  readonly index: number;
}

export interface SerializedInline {
  readonly text: string;
  readonly delimiters: readonly Delimiter[];
}

const ALWAYS_ESCAPED = new Set(['\\', '`', '*', '_', '~', '[', ']', '<']);
const ESCAPED_AT_LINE_START = new Set(['#', '>', '-', '+', '=']);
const ENTITY_AHEAD = /^#?[A-Za-z0-9]+;/;

/** Text of a link label or image alt: no line starts, so only the always-escaped characters. */
export function escapeLabel(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ALWAYS_ESCAPED.has(ch) || (ch === '&' && ENTITY_AHEAD.test(text.slice(i + 1)))) {
      out += '\\';
    }
    out += ch;
  }
  return out;
}

/** A link destination: backslash-escape what markdown-it would read as syntax or an entity. */
export function escapeDestination(href: string): string {
  return href.replace(/[\\()<>]|&(?=#?[A-Za-z0-9]+;)/g, (ch) => `\\${ch}`);
}

const DELIMITER: Record<string, string> = { bold: '**', italic: '*', strike: '~~' };

/** A code span whose fence is longer or shorter than every backtick run inside it. */
export function codeSpan(code: string): string {
  const runs = new Set(Array.from(code.matchAll(/`+/g), (match) => match[0].length));
  let fence = 1;
  while (runs.has(fence)) fence++;
  const ticks = '`'.repeat(fence);
  const pad =
    code.startsWith('`') ||
    code.endsWith('`') ||
    (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code));
  return pad ? `${ticks} ${code} ${ticks}` : `${ticks}${code}${ticks}`;
}

/**
 * The items before which a backslash keeps a plain `@handle` from being linked, which would notify
 * someone: what linking would look at, so an e-mail address, a path, code and link text stay as
 * they are. Identifiers are written as typed (SPEC-041 §4.3): a backslash before a letter is not a
 * Markdown escape, so every other reader would show it, and linking one notifies nobody.
 */
function escapedMentions(items: readonly InlineItem[]): ReadonlySet<number> {
  let text = '';
  /** The item at each UTF-16 offset of `text`. */
  const at: number[] = [];
  items.forEach((item, index) => {
    const part = item.kind === 'char' ? item.ch : item.kind === 'break' ? '\n' : '\uFFFC';
    for (let i = 0; i < part.length; i += 1) at.push(index);
    text += part;
  });
  const escaped = new Set<number>();
  for (const match of plainMentionsIn(text)) {
    if (match.kind !== 'user') continue;
    const index = at[match.start];
    const first = index === undefined ? undefined : items[index];
    if (index === undefined || first?.kind !== 'char') continue;
    if (hasType(first.marks, 'code') || hasType(first.marks, 'link')) continue;
    escaped.add(index);
  }
  return escaped;
}

/**
 * Markdown for inline items. In `heading` mode every `#` is escaped (a trailing one would close
 * the heading). Marks open longest-first, so a mark that outlasts another nests outside it.
 */
export function serializeInline(
  items: readonly InlineItem[],
  options: { readonly heading?: boolean; readonly label?: MentionLabel | undefined } = {},
): SerializedInline {
  // Linear in the length of the block: parts are joined once, and the escaping rules that depend
  // on the line so far read two flags instead of the line.
  const parts: string[] = [];
  let length = 0;
  /** Nothing written on the current line yet. */
  let lineEmpty = true;
  /** The current line so far is ASCII digits only (and not empty). */
  let lineDigits = false;
  let bareBang = false;
  const delimiters: Delimiter[] = [];
  const stack: DocMarkJSON[] = [];

  const emit = (text: string) => {
    parts.push(text);
    length += text.length;
    const newline = text.lastIndexOf('\n');
    if (newline >= 0) {
      lineEmpty = true;
      lineDigits = false;
    }
    for (let i = newline + 1; i < text.length; i++) {
      const code = text.charCodeAt(i);
      lineDigits = (lineEmpty || lineDigits) && code >= 0x30 && code <= 0x39;
      lineEmpty = false;
    }
    bareBang = false;
  };
  const emitBracket = () => {
    // `![` would start an image. The `!` is the last part written (`emitChar` writes it alone).
    if (bareBang) {
      parts[parts.length - 1] = '\\!';
      length += 1;
    }
    emit('[');
  };
  const runEnd = (mark: DocMarkJSON, from: number): number => {
    let end = from;
    while (true) {
      const next = items[end + 1];
      if (next?.kind !== 'char' || !hasMark(next.marks, mark)) return end;
      end++;
    }
  };
  const open = (mark: DocMarkJSON, index: number) => {
    stack.push(mark);
    if (mark.type === 'link') {
      emitBracket();
      return;
    }
    const delimiter = DELIMITER[mark.type] ?? '';
    delimiters.push({
      start: length,
      char: delimiter === '~~' ? '~' : '*',
      length: delimiter.length,
      role: 'open',
      mark: mark.type,
      index,
    });
    emit(delimiter);
  };
  const close = (index: number) => {
    const mark = stack.pop();
    if (mark === undefined) return;
    if (mark.type === 'link') {
      emit(
        `](${escapeDestination(typeof mark.attrs?.['href'] === 'string' ? mark.attrs['href'] : '')})`,
      );
      return;
    }
    const delimiter = DELIMITER[mark.type] ?? '';
    delimiters.push({
      start: length,
      char: delimiter === '~~' ? '~' : '*',
      length: delimiter.length,
      role: 'close',
      mark: mark.type,
      index,
    });
    emit(delimiter);
  };
  const emitChar = (ch: string, ahead: () => string) => {
    let escape = ALWAYS_ESCAPED.has(ch);
    if (ch === '&') escape = ENTITY_AHEAD.test(ahead());
    else if (ch === '#') escape = options.heading === true || lineEmpty;
    else if (ESCAPED_AT_LINE_START.has(ch)) escape = lineEmpty;
    else if (ch === '.' || ch === ')') escape = lineDigits;
    emit(escape ? `\\${ch}` : ch);
    bareBang = ch === '!';
  };

  // On the way to linking, the marks already say what was escaped. Escaping a plain `@handle` too
  // would read back as one more mark, and that handle would no longer be linked.
  const marked = items.some((item) => item.kind === 'char' && item.ch === LITERAL_MARK);
  const literal = marked ? new Set<number>() : escapedMentions(items);

  let i = 0;
  while (i < items.length) {
    const item = items[i];
    if (item === undefined) break;
    if (item.kind === 'char' && hasType(item.marks, 'code')) {
      while (stack.length > 0) close(i - 1);
      let code = '';
      while (i < items.length) {
        const next = items[i];
        if (next?.kind !== 'char' || !hasType(next.marks, 'code')) break;
        code += next.ch;
        i++;
      }
      emit(codeSpan(code));
      continue;
    }
    const wanted = item.kind === 'char' ? item.marks : [];
    const firstStale = stack.findIndex((mark) => !hasMark(wanted, mark));
    if (firstStale >= 0) while (stack.length > firstStale) close(i - 1);
    const toOpen = wanted
      .filter((mark) => !hasMark(stack, mark))
      .map((mark) => ({ mark, end: runEnd(mark, i) }))
      .sort((a, b) => b.end - a.end || markRank(a.mark.type) - markRank(b.mark.type));
    for (const { mark } of toOpen) open(mark, i);

    if (item.kind === 'char') {
      const ahead = () => {
        let text = '';
        for (let j = i + 1; j < items.length && text.length < 40; j++) {
          const next = items[j];
          if (next?.kind !== 'char') break;
          text += next.ch;
        }
        return text;
      };
      if (item.ch === LITERAL_MARK && ahead().startsWith('@')) {
        // The mark stands for the backslash of `\@ana`, which is written again once it is
        // removed, so emphasis beside it flanks as beside punctuation, not as beside a letter.
        // (An identifier is written without one, so its mark stays a letter.)
        emit('\\');
      } else {
        // Text that would be read back as a mention (SPEC-041 §4.3).
        if (literal.has(i)) emit('\\');
        emitChar(item.ch, ahead);
      }
    } else if (item.kind === 'break') {
      emit('\\\n');
    } else if (item.kind === 'mention') {
      // SPEC-041 §4.3: the label is only what this reader may see.
      const label = options.label?.(item.mention) ?? MENTION_FALLBACK_LABEL[item.mention.kind];
      emitBracket();
      emit(`${escapeLabel(label.replace(/[\r\n]+/g, ' '))}](${mentionHref(item.mention)})`);
    } else {
      emitBracket();
      emit(`${escapeLabel(item.name)}](${item.src})`);
    }
    i++;
  }
  while (stack.length > 0) close(items.length - 1);
  return { text: parts.join(''), delimiters };
}

// ---------------------------------------------------------------------------------------------
// Parsing

/** An image found in inline Markdown; `paragraph` mode lifts `/files/` images to blocks. */
export interface ImagePiece {
  readonly kind: 'image';
  readonly src: string;
  readonly alt: string | null;
}
export type InlinePiece = InlineItem | ImagePiece;

/** Plain text of inline tokens: an image's alt text, a file chip's name. */
export function plainText(tokens: readonly Token[] | null): string {
  let text = '';
  for (const token of tokens ?? []) {
    if (token.type === 'softbreak' || token.type === 'hardbreak') text += ' ';
    else if (token.type === 'image') text += plainText(token.children);
    else if (token.type === 'text' || token.type === 'code_inline' || token.type === 'html_inline')
      text += token.content;
  }
  return text;
}

const TOKEN_MARK: Record<string, string> = {
  strong_open: 'bold',
  strong_close: 'bold',
  em_open: 'italic',
  em_close: 'italic',
  s_open: 'strike',
  s_close: 'strike',
};

/**
 * Inline tokens to pieces. In `paragraph` mode an image of an uploaded file becomes an image
 * piece (the caller lifts it to a block); elsewhere, and inside links, images become their alt
 * text. An image of anything else becomes a link with its alt text (SPEC-013 §4.4, E7, E19).
 */
export function piecesFromTokens(
  tokens: readonly Token[],
  mode: 'paragraph' | 'heading',
): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  // `null` entries are links that failed the link rule: their text stays, unlinked.
  const stack: (DocMarkJSON | null)[] = [];
  let file: { src: string; name: string; depth: number } | null = null;
  // A `surface:` link being skipped: its label is dropped (SPEC-041 §4.3).
  let mentioned: { mention: MentionRef; depth: number } | null = null;

  const currentMarks = (): DocMarkJSON[] => {
    const marks: DocMarkJSON[] = [];
    for (const mark of stack) {
      if (mark === null) continue;
      const existing = marks.findIndex((other) => other.type === mark.type);
      if (existing >= 0) marks.splice(existing, 1);
      marks.push(mark);
    }
    return sortMarks(marks);
  };
  const pushText = (text: string, marks: DocMarkJSON[]) => {
    for (const ch of text) pieces.push({ kind: 'char', ch, marks });
  };
  const insideLink = () => stack.some((mark) => mark?.type === 'link');

  for (const token of tokens) {
    if (mentioned !== null) {
      if (token.type === 'link_open') mentioned.depth++;
      else if (token.type === 'link_close' && --mentioned.depth === 0) {
        pieces.push({ kind: 'mention', mention: mentioned.mention });
        mentioned = null;
      }
      continue;
    }
    if (file !== null) {
      if (token.type === 'link_open') file.depth++;
      else if (token.type === 'link_close' && --file.depth === 0) {
        pieces.push({ kind: 'file', src: file.src, name: file.name === '' ? 'File' : file.name });
        file = null;
      } else file.name += plainText([token]);
      continue;
    }
    const markType = TOKEN_MARK[token.type];
    if (markType !== undefined) {
      if (token.nesting === 1) stack.push({ type: markType });
      else stack.pop();
      continue;
    }
    switch (token.type) {
      case 'text':
      case 'html_inline':
        pushText(token.content, currentMarks());
        break;
      case 'softbreak':
        pushText(' ', currentMarks());
        break;
      case 'hardbreak':
        pieces.push({ kind: 'break' });
        break;
      case 'code_inline':
        pushText(token.content, [{ type: 'code' }]);
        break;
      case 'link_open': {
        const href = String(token.attrGet('href') ?? '');
        // `<surface:…>` is an autolink, not the link form of a mention: it stays text.
        const mention = token.markup === 'autolink' ? null : mentionOfHref(href);
        if (mention !== null) mentioned = { mention, depth: 1 };
        else if (fileIdOfSrc(href) !== null) file = { src: href, name: '', depth: 1 };
        else stack.push(isAllowedHref(href) ? { type: 'link', attrs: { href } } : null);
        break;
      }
      case 'link_close':
        stack.pop();
        break;
      case 'image': {
        const src = String(token.attrGet('src') ?? '');
        const alt = plainText(token.children);
        if (fileIdOfSrc(src) !== null && mode === 'paragraph' && !insideLink()) {
          pieces.push({ kind: 'image', src, alt: alt === '' ? null : alt });
        } else if (fileIdOfSrc(src) === null && isAllowedHref(src) && !insideLink()) {
          pushText(alt === '' ? src : alt, sortMarks([...currentMarks(), linkMark(src)]));
        } else {
          pushText(alt, currentMarks());
        }
        break;
      }
      default:
        if (token.content !== '') pushText(token.content, currentMarks());
    }
  }
  return pieces;
}

function linkMark(href: string): DocMarkJSON {
  return { type: 'link', attrs: { href } };
}

/** Parse one line of inline Markdown (no block syntax) to items. */
export function parseInline(
  text: string,
  mode: 'paragraph' | 'heading',
  options: { readonly literalMark?: boolean } = {},
): InlinePiece[] {
  const env = options.literalMark === true ? { literalMark: true } : {};
  const inline = md.parseInline(text, env)[0];
  return piecesFromTokens(inline?.children ?? [], mode);
}

/**
 * Plain `@handle` and `ENG-42` in Markdown input (SPEC-041 §4.3; AC-8, E-6): finding them in a
 * converted document and putting mention nodes where they name something. Pure: what a name or an
 * identifier stands for is the caller's lookup, made with the actor's own access, and whatever it
 * doesn't answer stays as typed, so an invisible issue reads like one that doesn't exist.
 */
import { parseIssueRef, type DocNodeJSON, type MentionRef } from '@surface/domain';

export interface LinkLookup {
  /** Active users by display name; keys and names are lower case. */
  users(names: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Issues the actor can see, by identifier in upper case (`ENG-42`). */
  issues(identifiers: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** `@` at a word boundary: not after a letter, a digit or what an address or path is made of. */
const HANDLE = /(?<![\p{L}\p{N}_@./\\-])@([A-Za-z0-9][A-Za-z0-9._-]*)(?![\p{L}\p{N}_@-])/gu;
const IDENTIFIER =
  /(?<![\p{L}\p{N}_@./\\-])[A-Za-z][A-Za-z0-9]{0,9}-[0-9]{1,10}(?![\p{L}\p{N}_-]|[./][\p{L}\p{N}])/gu;
/** A bare address stays text (`linkify` is off), and nothing inside it is a mention. */
const ADDRESS = /[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g;

const TEXT_BLOCKS = new Set(['paragraph', 'heading']);

interface Match {
  readonly start: number;
  /** The spellings it could be, longest first: `@ana.` is `ana.` or `ana`. */
  readonly options: readonly { readonly end: number; readonly key: string }[];
  readonly kind: 'user' | 'issue';
}

function matchesIn(text: string): Match[] {
  const addresses = Array.from(text.matchAll(ADDRESS), (m) => [m.index, m.index + m[0].length]);
  const inAddress = (at: number) => addresses.some(([from = 0, to = 0]) => at >= from && at < to);
  const found: Match[] = [];
  for (const match of text.matchAll(HANDLE)) {
    let name = match[1] ?? '';
    const options = [{ end: match.index + 1 + name.length, key: name.toLowerCase() }];
    while (/[._-]$/.test(name)) {
      name = name.slice(0, -1);
      options.push({ end: match.index + 1 + name.length, key: name.toLowerCase() });
    }
    found.push({ start: match.index, options, kind: 'user' });
  }
  for (const match of text.matchAll(IDENTIFIER)) {
    const ref = parseIssueRef(match[0]);
    if (ref?.by !== 'identifier') continue;
    const end = match.index + match[0].length;
    const key = `${ref.key}-${String(ref.number)}`;
    found.push({ start: match.index, options: [{ end, key }], kind: 'issue' });
  }
  return found.filter((m) => !inAddress(m.start)).sort((a, b) => a.start - b.start);
}

/** One character per non-text inline node, so offsets line up and nothing matches across it. */
function blockText(content: readonly DocNodeJSON[]): string {
  return content
    .map((node) =>
      node.type === 'text' ? (node.text ?? '') : node.type === 'hardBreak' ? '\n' : '￼',
    )
    .join('');
}

const plain = (node: DocNodeJSON): boolean =>
  !(node.marks ?? []).some((mark) => mark.type === 'code' || mark.type === 'link');

type Found = (match: Match) => { readonly end: number; readonly mention: MentionRef } | undefined;

/** The block's content with each match that names something, inside one plain text, replaced. */
function linkBlock(content: readonly DocNodeJSON[], find: Found): DocNodeJSON[] {
  const matches = matchesIn(blockText(content));
  const out: DocNodeJSON[] = [];
  let offset = 0;
  for (const node of content) {
    const text = node.type === 'text' ? (node.text ?? '') : null;
    const start = offset;
    offset += text?.length ?? 1;
    if (text === null || !plain(node)) {
      out.push(node);
      continue;
    }
    let done = 0;
    const push = (to: number) => {
      if (to > done) out.push({ ...node, text: text.slice(done, to) });
    };
    for (const match of matches) {
      const from = match.start - start;
      if (from < done || from >= text.length) continue;
      const hit = find(match);
      if (hit === undefined || hit.end - start > text.length) continue;
      push(from);
      out.push({ type: 'mention', attrs: { kind: hit.mention.kind, id: hit.mention.id } });
      done = hit.end - start;
    }
    if (done === 0) out.push(node);
    else push(text.length);
  }
  return out;
}

function mapBlocks(
  node: DocNodeJSON,
  map: (content: readonly DocNodeJSON[]) => DocNodeJSON[],
): DocNodeJSON {
  if (node.content === undefined) return node;
  return {
    ...node,
    content: TEXT_BLOCKS.has(node.type)
      ? map(node.content)
      : node.content.map((child) => mapBlocks(child, map)),
  };
}

/** `doc` with every plain `@handle` and identifier that `lookup` answers made a mention. */
export async function linkMentions(doc: DocNodeJSON, lookup: LinkLookup): Promise<DocNodeJSON> {
  const names = new Set<string>();
  const identifiers = new Set<string>();
  mapBlocks(doc, (content) => {
    for (const match of matchesIn(blockText(content))) {
      for (const { key } of match.options) (match.kind === 'user' ? names : identifiers).add(key);
    }
    return [...content];
  });
  if (names.size === 0 && identifiers.size === 0) return doc;
  const users = names.size > 0 ? await lookup.users([...names]) : new Map<string, string>();
  const issues =
    identifiers.size > 0 ? await lookup.issues([...identifiers]) : new Map<string, string>();
  if (users.size === 0 && issues.size === 0) return doc;
  return mapBlocks(doc, (content) =>
    linkBlock(content, (match) => {
      for (const { end, key } of match.options) {
        const id = (match.kind === 'user' ? users : issues).get(key);
        if (id !== undefined) return { end, mention: { kind: match.kind, id } };
      }
      return undefined;
    }),
  );
}

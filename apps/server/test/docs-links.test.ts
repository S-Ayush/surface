// A link to a heading that was renamed or removed still looks fine in the source: this finds it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

const files = [
  'README.md',
  ...readdirSync(path.join(root, 'docs'), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.md'))
    .map((name) => path.join('docs', name)),
];

const prose = (markdown: string) => markdown.replace(/^ *```.*?^ *```/gms, '');

/** A heading's anchor as GitHub makes it: repeats get `-1`, `-2`. */
export function anchorsOf(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  for (const [, heading = ''] of prose(markdown).matchAll(/^#{1,6} +(.*?) *#*$/gm)) {
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '')
      .replace(/ /g, '-');
    const repeat = seen.get(slug) ?? 0;
    seen.set(slug, repeat + 1);
    anchors.add(repeat === 0 ? slug : `${slug}-${repeat}`);
  }
  return anchors;
}

/** `file → target` for each link to a heading that the target doesn't have. */
function deadAnchors(file: string): string[] {
  const markdown = prose(readFileSync(path.join(root, file), 'utf8')).replace(/`[^`\n]*`/g, '');
  return [...markdown.matchAll(/\]\(([^)\s]*)#([^)\s]+)\)/g)].flatMap(([, target = '', anchor]) => {
    if (/^[a-z]+:/i.test(target)) return [];
    const to = target === '' ? file : path.join(path.dirname(file), target);
    if (!to.endsWith('.md')) return [];
    const found =
      existsSync(path.join(root, to)) &&
      anchorsOf(readFileSync(path.join(root, to), 'utf8')).has(anchor ?? '');
    return found ? [] : [`${file} → ${target}#${anchor}`];
  });
}

describe('links between the docs', () => {
  it('point at headings that exist', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files.flatMap(deadAnchors)).toEqual([]);
  });

  it('are checked against GitHub’s anchors', () => {
    expect([...anchorsOf('## Going back (after `x`)\n## A\n## A\n')]).toEqual([
      'going-back-after-x',
      'a',
      'a-1',
    ]);
  });
});

/**
 * @vitest-environment jsdom
 */
// PLAN-023 S26 (SPEC-023 §3.9): `/new?…` and `/team/:key/new?…` as the shell mounts them.
// AC-20 (the composer opens over the page underneath, prefilled, the address is replaced, nothing
// is created until Create issue, the saved draft is untouched), E20 (an unknown or invisible team),
// E21 (an assignee that doesn't resolve), E22 (the address is replaced), E23 (images and markup),
// E24 (parameters of later milestones), and `next` after sign-in (only paths of this app).
import type { DocNodeJSON } from '@surface/domain';
import { PREFILL_DESCRIPTION_MAX_LENGTH } from '@surface/domain';
import { docFileIds, markdownToDoc, validateDoc } from '@surface/editor/schema';
import { overlayManager } from '@surface/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { guard, loginFor, safeNext } from '../src/app/guards.js';
import {
  buttonNamed,
  BOB,
  ComposerApp,
  DES,
  dialogNamed,
  draftRow,
  ENG,
  ENG_TODO,
  LABEL_BUG,
  LABEL_DUP_DES,
  LABEL_FRONTEND,
  mountComposer,
  titleInput,
  type Mounted,
} from './composer-harness.js';
import { inAct, keydown, setValue } from './issue-fixtures.js';
import { REPLACE_FOR_LINK } from '../src/features/issues/IssuesHost.js';
import {
  prefillDescription,
  prefillRequest,
  removeFileReferences,
} from '../src/features/issues/prefill.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  localStorage.clear();
  overlayManager.clear();
  document.body.innerHTML = '';
});

async function openLink(app: ComposerApp, path: string): Promise<Mounted> {
  mounted = await mountComposer(app, path);
  await inAct(() => undefined);
  return mounted;
}

const composer = () => dialogNamed('New issue');
const note = () => composer()?.querySelector('[role="status"]')?.textContent;
const click = (element: Element) =>
  inAct(() => {
    (element as HTMLElement).click();
  });

describe('a pre-filled link opens the composer (AC-20)', () => {
  it('shows the composer over the page underneath, prefilled with every parameter', async () => {
    const app = new ComposerApp();
    const m = await openLink(
      app,
      '/team/ENG/new?title=Fix+login&description=Steps%0A%0A**bold**&status=todo&priority=high&assignee=bob&estimate=3&labels=Bug,Frontend',
    );
    expect(composer()).toBeDefined();
    expect(titleInput().value).toBe('Fix login');
    const pills = [...(composer()?.querySelectorAll('button') ?? [])].map((b) => b.textContent);
    expect(pills.some((t) => t?.startsWith('Status:') && t.includes('Todo'))).toBe(true);
    expect(pills.some((t) => t?.startsWith('Priority:') && t.includes('High'))).toBe(true);
    expect(pills.some((t) => t?.startsWith('Assignee:') && t.includes('Bob'))).toBe(true);
    expect(note()).toBeUndefined();
    // E22: the address is the page underneath, so a reload doesn't open the composer again.
    // SPEC-021 D3: All issues is `/all`; `/issues` redirects to it.
    expect(m.path()).toBe('/team/ENG/all');
  });

  it('opens from /new in the default team and replaces the address with the home page', async () => {
    const app = new ComposerApp();
    const m = await openLink(app, '/new?title=Hello');
    expect(titleInput().value).toBe('Hello');
    expect(m.path()).toBe('/');
  });

  it('creates nothing on its own: only Create issue does, with the link’s values', async () => {
    const app = new ComposerApp();
    await openLink(
      app,
      '/team/ENG/new?title=Fix&status=todo&priority=high&assignee=bob&estimate=3&labels=Bug,Frontend',
    );
    expect(app.ops()).toEqual([]);
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create']);
    expect(app.dispatched[0]?.input).toMatchObject({
      team: ENG,
      title: 'Fix',
      status: ENG_TODO,
      priority: 2,
      assignee: BOB,
      estimate: 3,
      labels: [LABEL_BUG, LABEL_FRONTEND],
    });
  });

  it('closing it unsaved creates and saves nothing', async () => {
    const app = new ComposerApp();
    await openLink(app, '/new?title=Hello');
    await keydown(titleInput(), 'Escape');
    await click(buttonNamed('Discard', dialogNamed('Save as draft?')));
    expect(composer()).toBeUndefined();
    expect(app.ops()).toEqual([]);
  });

  it('wins over the team’s saved draft and leaves it alone; Save asks before replacing it (D25)', async () => {
    const saved = draftRow({ teamId: ENG, data: { title: 'Saved before' } });
    const app = new ComposerApp({ drafts: [saved] });
    await openLink(app, '/team/ENG/new?title=From+link');
    expect(titleInput().value).toBe('From link');
    expect(app.drafts.get()).toEqual([saved]);
    expect(app.ops()).toEqual([]);
    await keydown(titleInput(), 'Escape');
    await click(buttonNamed('Save', dialogNamed('Save as draft?')));
    expect(dialogNamed('Replace the ENG draft?')).toBeDefined();
    expect(app.ops()).toEqual([]);
  });

  it('asks before replacing a composer that holds something else', async () => {
    const app = new ComposerApp();
    await openLink(app, '/new?title=First');
    await setValue(titleInput(), 'Typed by hand');
    // A second link arrives (the route again, with its own query).
    await inAct(() => {
      prefillRequest.set({ search: '?title=Second', teamKey: undefined });
    });
    expect(dialogNamed(REPLACE_FOR_LINK)).toBeDefined();
    expect(titleInput().value).toBe('Typed by hand');
    await click(buttonNamed('Replace', dialogNamed(REPLACE_FOR_LINK)));
    expect(titleInput().value).toBe('Second');
  });
});

describe('values that do not apply are named under the header', () => {
  it('E21: an assignee and a label that do not resolve are dropped with the note', async () => {
    await openLink(new ComposerApp(), '/new?title=x&assignee=carol&label=flaky');
    expect(note()).toBe('Not applied from the link: assignee "carol", label "flaky".');
  });

  it('E20: a team the user cannot see reads like an unknown one and the default team is used', async () => {
    // SEC is private and the user isn't in it, so it isn't in the replica: the same as ZZZ.
    await openLink(new ComposerApp(), '/team/SEC/new?title=x');
    expect(note()).toBe('Not applied from the link: team "SEC".');
    expect(titleInput().value).toBe('x');
  });

  it('E20: an unknown team key gives the same note', async () => {
    await openLink(new ComposerApp(), '/team/ZZZ/new?title=x');
    expect(note()).toBe('Not applied from the link: team "ZZZ".');
  });

  it('E20: a team parameter that is unknown opens in the default team with the note', async () => {
    await openLink(new ComposerApp(), '/new?team=SEC&title=x');
    expect(note()).toBe('Not applied from the link: team "SEC".');
  });

  it('E24: parameters of later milestones are ignored and named', async () => {
    await openLink(new ComposerApp(), '/new?title=x&cycle=3&template=bug');
    expect(note()).toBe('Not applied from the link: cycle, template.');
  });

  it('a status of another team is dropped like an unknown one', async () => {
    await openLink(new ComposerApp(), '/team/ENG/new?title=x&status=Backlog,');
    expect(note()).toContain('status');
  });
});

/** Lets the dispatcher's settled promises reach the host. */
const flush = () => inAct(() => undefined).then(() => inAct(() => undefined));

const pillOf = (name: string) =>
  [...(composer()?.querySelectorAll('button') ?? [])].find((b) =>
    b.textContent?.startsWith(`${name}:`),
  );

async function chooseTeam(name: string): Promise<void> {
  const team = pillOf('Team');
  if (team === undefined) throw new Error('no team pill');
  await click(team);
  const option = [...document.querySelectorAll('[role="option"]')].find((o) =>
    o.textContent?.includes(name),
  );
  if (option === undefined) throw new Error(`no ${name} option`);
  await click(option);
}

// SPEC-023 §3.9 item 5, AC-20: a composer opened from a link never owns the team's saved draft,
// so nothing the user does in it (Create, switching teams, "Create more", a rejected create,
// Discard) may delete or overwrite one, until it closes. Ordinary composers keep clearing theirs.
describe('the team saved drafts stay (AC-20)', () => {
  const eng = () => draftRow({ teamId: ENG, data: { title: 'Saved ENG' } });
  const des = () => draftRow({ teamId: DES, data: { title: 'Saved DES' } });

  it('Create leaves the team draft alone', async () => {
    const drafts = [eng(), des()];
    const app = new ComposerApp({ drafts });
    await openLink(app, '/team/ENG/new?title=From+link');
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create']);
    expect(app.drafts.get()).toEqual(drafts);
  });

  it('switching teams, then Create, leaves both teams drafts alone', async () => {
    const drafts = [eng(), des()];
    const app = new ComposerApp({ drafts });
    await openLink(app, '/team/ENG/new?title=From+link');
    await chooseTeam('Design');
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create']);
    expect(app.dispatched[0]?.input).toMatchObject({ team: DES });
    expect(app.drafts.get()).toEqual(drafts);
  });

  it('"Create more", twice, leaves the drafts alone', async () => {
    const drafts = [eng(), des()];
    const app = new ComposerApp({ drafts });
    await openLink(app, '/team/ENG/new?title=First');
    await click(document.querySelector('button[role="switch"]') ?? document.body);
    await click(buttonNamed('Create issue'));
    expect(composer()).toBeDefined();
    await setValue(titleInput(), 'Second');
    await click(buttonNamed('Create issue'));
    await setValue(titleInput(), 'Third');
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create', 'issue.create', 'issue.create']);
    expect(app.drafts.get()).toEqual(drafts);
  });

  it('a rejected create that is restored is still a link composer: Create again keeps the drafts', async () => {
    const drafts = [eng(), des()];
    const app = new ComposerApp({ drafts });
    await openLink(app, '/team/ENG/new?title=Rejected');
    await click(buttonNamed('Create issue'));
    app.dispatched[0]?.settle({
      status: 'rejected',
      error: { code: 'INVALID_INPUT', message: 'That status was deleted.' },
    });
    await flush();
    await click(buttonNamed('Restore in composer'));
    expect(titleInput().value).toBe('Rejected');
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create', 'issue.create']);
    expect(app.drafts.get()).toEqual(drafts);
  });

  it('Discard sends nothing and keeps the drafts', async () => {
    const drafts = [eng(), des()];
    const app = new ComposerApp({ drafts });
    await openLink(app, '/team/ENG/new?title=Gone');
    await keydown(titleInput(), 'Escape');
    await click(buttonNamed('Discard', dialogNamed('Save as draft?')));
    expect(app.ops()).toEqual([]);
    expect(app.drafts.get()).toEqual(drafts);
  });

  it('Save asks before replacing the team draft, and Cancel keeps it', async () => {
    const drafts = [eng()];
    const app = new ComposerApp({ drafts });
    await openLink(app, '/team/ENG/new?title=From+link');
    await keydown(titleInput(), 'Escape');
    await click(buttonNamed('Save', dialogNamed('Save as draft?')));
    const ask = dialogNamed('Replace the ENG draft?');
    expect(ask).toBeDefined();
    await click(buttonNamed('Cancel', ask));
    expect(app.ops()).toEqual([]);
    expect(app.drafts.get()).toEqual(drafts);
  });

  it('a second link replaces the first, asks first, and still leaves the drafts alone', async () => {
    const drafts = [eng()];
    const app = new ComposerApp({ drafts });
    await openLink(app, '/team/ENG/new?title=First');
    prefillRequest.set({ search: '?title=Second', teamKey: undefined });
    await flush();
    await click(buttonNamed('Replace', dialogNamed(REPLACE_FOR_LINK)));
    expect(titleInput().value).toBe('Second');
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create']);
    expect(app.drafts.get()).toEqual(drafts);
  });

  it('an ordinary composer still clears its team draft when it creates', async () => {
    const drafts = [eng()];
    const app = new ComposerApp({ drafts });
    mounted = await mountComposer(app, '/team/ENG/issues');
    const m = mounted;
    await inAct(() => {
      m.commands().run('issue:create');
    });
    expect(titleInput().value).toBe('Saved ENG');
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create', 'draft.discard']);
  });
});

/** Every link, image and file chip in a document, wherever it sits. */
function found(doc: DocNodeJSON | null) {
  const out = { hrefs: [] as string[], images: [] as string[], files: [] as string[] };
  const walk = (node: DocNodeJSON) => {
    for (const mark of node.marks ?? []) {
      if (mark.type === 'link') out.hrefs.push(String(mark.attrs?.['href']));
    }
    const src = String(node.attrs?.['src']);
    if (node.type === 'image') out.images.push(src);
    if (node.type === 'file') out.files.push(src);
    node.content?.forEach(walk);
  };
  if (doc !== null) walk(doc);
  return out;
}

const FILE = '0192f0c1-7e5a-7b3c-9d4e-000000000001';

describe('text from the link is plain data (E23)', () => {
  it('shows markup in the title as text', async () => {
    await openLink(new ComposerApp(), '/new?title=%3Cimg+src%3Dx+onerror%3Dalert(1)%3E');
    expect(titleInput().value).toBe('<img src=x onerror=alert(1)>');
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  // SPEC-023 §3.9 item 4, E23 (the user's decision "Leave files out", 2026-11-30): a link never brings in an
  // uploaded file. Every way a reference could get through is a row here; none may leave an
  // image or file node, a link to this server's /files, or anything `docFileIds` (what Create
  // claims) would find.
  const ORIGIN = 'http://localhost';
  const UPPER = FILE.toUpperCase();
  const REFERENCES: readonly (readonly [string, string])[] = [
    ['an image', `![x](/files/${FILE})`],
    ['a file chip', `[x](/files/${FILE})`],
    ['a file chip with no label', `[](/files/${FILE})`],
    ['upper-case id (an image)', `![x](/files/${UPPER})`],
    ['upper-case id (a link)', `[x](/files/${UPPER})`],
    ['reference-style link', `[x][r]\n\n[r]: /files/${FILE}`],
    ['reference-style image', `![x][r]\n\n[r]: /files/${FILE}`],
    ['autolink of this server', `<${ORIGIN}/files/${FILE}>`],
    ['full URL of this server', `[x](${ORIGIN}/files/${FILE})`],
    ['full URL, upper-case host and path', `[x](HTTP://LOCALHOST/FILES/${UPPER})`],
    ['image of a full URL of this server', `![x](${ORIGIN}/files/${FILE})`],
    ['a link around an image', `[![x](/files/${FILE})](https://example.com)`],
    ['an image inside a link to this server', `[![x](/files/${FILE})](${ORIGIN}/files/${FILE})`],
    ['raw HTML', `<img src="/files/${FILE}"> <a href="/files/${FILE}">x</a>`],
    ['encoded path', `[x](/%66iles/${FILE})`],
    ['encoded path (full URL)', `[x](${ORIGIN}/%66iles/${FILE})`],
    ['encoded id', `[x](/files/%30192f0c1-7e5a-7b3c-9d4e-000000000001)`],
    ['a query', `![x](/files/${FILE}?x=1)`],
    ['a fragment', `[x](/files/${FILE}#top)`],
    ['a query on a full URL', `[x](${ORIGIN}/files/${FILE}?download=1)`],
    ['dot segments', `[x](/a/../files/${FILE})`],
    ['inside a list and a quote', `- one\n  - ![x](/files/${FILE})\n\n> [y](/files/${FILE})`],
    ['inside a task list', `- [ ] ![x](/files/${FILE})`],
    ['inside a table-like line', `| a | ![x](/files/${FILE}) |\n|---|---|`],
    ['inside a code span (just text)', `\`![x](/files/${FILE})\``],
  ];

  it.each(REFERENCES)('leaves out an uploaded file: %s', (_name, md) => {
    const { doc } = prefillDescription(`Before\n\n${md}\n\n**after**`, ORIGIN);
    const result = found(doc);
    expect(result.images).toEqual([]);
    expect(result.files).toEqual([]);
    for (const href of result.hrefs) {
      expect(new URL(href).origin === ORIGIN && /files/i.test(href), href).toBe(false);
    }
    // What Create issue would claim: nothing.
    expect(doc === null ? [] : docFileIds(doc)).toEqual([]);
    // The rest of the description still works.
    expect(JSON.stringify(doc)).toContain('"type":"bold"');
  });

  it('turns the file reference forms the schema knows into a count, not a name', () => {
    expect(prefillDescription(`![x](/files/${FILE})`, ORIGIN)).toEqual({ doc: null, files: 1 });
    expect(
      prefillDescription(`[secret.pdf](/files/${FILE}) and ![y](/files/${FILE})`, ORIGIN),
    ).toMatchObject({ files: 2 });
    expect(
      JSON.stringify(prefillDescription(`[secret.pdf](/files/${FILE})`, ORIGIN)),
    ).not.toContain('secret');
  });

  it('drops a paragraph, list item or quote the removal leaves empty, and the document stays valid', () => {
    for (const md of [
      `![x](/files/${FILE})`,
      `- ![x](/files/${FILE})`,
      `- ![x](/files/${FILE})\n  - nested`,
      `> ![x](/files/${FILE})`,
      `1. ![x](/files/${FILE})\n2. kept`,
      `- [ ] ![x](/files/${FILE})\n- [ ] kept`,
    ]) {
      const { doc } = prefillDescription(md, ORIGIN);
      expect(validateDoc(doc ?? { type: 'doc', content: [{ type: 'paragraph' }] }).ok, md).toBe(
        true,
      );
      expect(JSON.stringify(doc)).not.toMatch(/"type":"(image|file)"/);
    }
    expect(prefillDescription(`- ![x](/files/${FILE})`, ORIGIN).doc).toBeNull();
    expect(
      JSON.stringify(prefillDescription(`1. ![x](/files/${FILE})\n2. kept`, ORIGIN).doc),
    ).toContain('kept');
  });

  it('only drops the empty paragraph the converter put before a removed file, never one the text has', () => {
    // `- ![x](…)` is a list item holding an empty paragraph and the image: both go with the file.
    expect(prefillDescription(`- ![x](/files/${FILE})`, ORIGIN).doc).toBeNull();
    // A blank bullet of its own, next to it or in a list with no file, stays (SPEC-023 E23 says
    // nothing of one, and the user typed it).
    const blank = prefillDescription(`- ![x](/files/${FILE})\n- \n- kept`, ORIGIN).doc;
    expect(JSON.stringify(blank)).toContain('kept');
    expect(JSON.stringify(blank?.content?.[0]?.content?.[0])).toBe(
      JSON.stringify({ type: 'listItem', content: [{ type: 'paragraph' }] }),
    );
    const plain = prefillDescription('- \n- kept', ORIGIN).doc;
    expect(plain?.content?.[0]?.content).toHaveLength(2);
    // A blank bullet and nothing else is not a description to keep either way; a file in another
    // item does not change that item.
    expect(prefillDescription(`keep\n\n![x](/files/${FILE})`, ORIGIN).doc?.content).toHaveLength(1);
  });

  it('removes a bullet whose only content was a file, and keeps a blank bullet that holds none (E23)', () => {
    const items = (md: string) => prefillDescription(md, ORIGIN).doc?.content?.[0]?.content ?? [];
    // A bullet of a file alone goes, the bullets around it stay.
    const removed = items(`- first\n- ![x](/files/${FILE})\n- last`);
    expect(removed).toHaveLength(2);
    expect(JSON.stringify(removed)).toContain('first');
    expect(JSON.stringify(removed)).toContain('last');
    expect(JSON.stringify(removed)).not.toMatch(/"type":"(image|file)"/);
    // A blank bullet with no file in it stays.
    const blank = items('- first\n- \n- last');
    expect(blank).toHaveLength(3);
    expect(JSON.stringify(blank[1])).toBe(
      JSON.stringify({ type: 'listItem', content: [{ type: 'paragraph' }] }),
    );
    // A list of nothing but file bullets leaves no description.
    expect(
      prefillDescription(`- ![x](/files/${FILE})\n- ![y](/files/${FILE})`, ORIGIN).doc,
    ).toBeNull();
  });

  it('a link to another site that happens to hold /files stays a link', () => {
    const { doc, files } = prefillDescription(`[x](https://example.com/files/${FILE})`, ORIGIN);
    expect(found(doc).hrefs).toEqual([`https://example.com/files/${FILE}`]);
    expect(files).toBe(0);
  });

  it('more than 50 files do not turn the whole text into plain text', () => {
    const md = `keep **this**\n\n${Array.from({ length: 60 }, (_, i) => `![x](/files/${FILE.slice(0, -2)}${String(10 + i)})`).join('\n\n')}`;
    const { doc, files } = prefillDescription(md, ORIGIN);
    expect(files).toBe(60);
    expect(JSON.stringify(doc)).toContain('"type":"bold"');
  });

  // The fallback: a text the schema refuses (more than 64 levels deep) stays as plain text.
  const textOf = (doc: DocNodeJSON | null): string =>
    JSON.stringify(doc?.content?.[0]?.content?.map((node) => node.text) ?? []);
  const U1 = '0192f0c1-7e5a-7b3c-9d4e-0000000000a1';
  const U2 = '0192f0c1-7e5a-7b3c-9d4e-0000000000a2';

  it('the plain-text fallback is really used past the depth limit, and keeps no file reference', () => {
    const deep = `${'> '.repeat(90)}![x](/files/${FILE}) text`;
    expect(validateDoc(markdownToDoc(deep)).ok).toBe(false);
    const { doc, files } = prefillDescription(deep, ORIGIN);
    // One paragraph holding the typed text, not a nest of quotes.
    expect(doc?.content).toHaveLength(1);
    expect(doc?.content?.[0]?.type).toBe('paragraph');
    expect(textOf(doc)).toContain('> > > >');
    expect(files).toBe(1);
    expect(JSON.stringify(doc)).not.toContain(FILE);
    expect(doc === null ? [] : docFileIds(doc)).toEqual([]);
  });

  it('removes a reference that only appears once another is removed, until none are left', () => {
    // "/files/" + "/files/<U1>" + "<U2>": removing the first reference leaves "/files/<U2>".
    const joined = `/files//files/${U1}${U2}`;
    expect(removeFileReferences(joined)).toEqual({ text: '', removed: 2 });
    // Deeper, and in any case.
    const nested = `${'/files/'.repeat(300)}${U1.toUpperCase().repeat(300)}`;
    expect(removeFileReferences(nested)).toEqual({ text: '', removed: 300 });
    expect(removeFileReferences(`a/FILES/${U1}b`)).toEqual({ text: 'ab', removed: 1 });
    expect(removeFileReferences(`/files/${U1.slice(1)}`).removed).toBe(0);
    // The same through the fallback.
    const deep = `${'> '.repeat(90)}${joined} end`;
    const { doc, files } = prefillDescription(deep, ORIGIN);
    expect(files).toBe(2);
    expect(JSON.stringify(doc)).not.toMatch(/\/files\/[0-9a-f]{8}-/i);
  });

  it('hostile text of a size a description can have is read in one pass', () => {
    // The most a link can carry (`PREFILL_DESCRIPTION_MAX_LENGTH`, a longer one is dropped before
    // it gets here): 3,500 prefixes (24,500 characters) and 700 ids (25,200).
    const hostile = `${'/files/'.repeat(3500)}${U1.repeat(700)}`;
    expect(hostile.length).toBeLessThanOrEqual(PREFILL_DESCRIPTION_MAX_LENGTH);
    const result = removeFileReferences(hostile);
    expect(result.removed).toBe(700);
    expect(result.text).toBe('/files/'.repeat(3500 - 700));
  });

  it('counts every kind of reference the same way: one for each image, chip and link', () => {
    const md = [
      `![a](/files/${FILE})`,
      `[b](/files/${FILE})`,
      `[c](${ORIGIN}/files/not-an-id)`,
      `[d **bold** e](${ORIGIN}/files/${FILE})`,
      `[f](${ORIGIN}/files/${FILE}) [g](${ORIGIN}/files/${FILE})`,
    ].join('\n\n');
    // image, chip, link with no valid id, one link split by bold, and two links side by side.
    expect(prefillDescription(md, ORIGIN).files).toBe(6);
    expect(prefillDescription(md, ORIGIN).doc).not.toBeNull();
  });

  it('the note says files were left out even when many other values were not applied', async () => {
    const labels = Array.from({ length: 30 }, (_, i) => `x${String(i)}`).join(',');
    await openLink(
      new ComposerApp(),
      `/new?title=t&assignee=nobody&labels=${labels}&description=${encodeURIComponent(`![n](/files/${FILE})`)}`,
    );
    const text = note() ?? '';
    expect(text).toMatch(/^Not applied from the link: 1 uploaded file, /);
    expect(text).toMatch(/ and \d+ more\.$/);
  });

  it('opening the link makes no request for a file, and Create issue claims none; the note counts them', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no requests')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const app = new ComposerApp();
      const description = encodeURIComponent(
        `Steps\n\n![secret.png](/files/${FILE})\n\n[a.pdf](/files/${FILE})`,
      );
      await openLink(app, `/team/ENG/new?title=x&description=${description}`);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(composer()?.querySelector('img')).toBeNull();
      expect(note()).toBe('Not applied from the link: 2 uploaded files.');
      expect(composer()?.textContent).not.toContain('secret');
      await click(buttonNamed('Create issue'));
      const sent = app.dispatched[0]?.input as { description?: DocNodeJSON | null };
      expect(sent.description == null ? [] : docFileIds(sent.description)).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the note is the same for a file that exists, is hidden or is made up', async () => {
    const notes: (string | undefined)[] = [];
    for (const id of [
      FILE,
      '0192f0c1-7e5a-7b3c-9d4e-0000000000ff',
      '00000000-0000-4000-8000-000000000000',
    ]) {
      await openLink(
        new ComposerApp(),
        `/team/ENG/new?title=x&description=${encodeURIComponent(`![n](/files/${id})`)}`,
      );
      notes.push(note());
      mounted?.unmount();
      mounted = undefined;
      document.body.innerHTML = '';
    }
    expect(new Set(notes)).toEqual(new Set(['Not applied from the link: 1 uploaded file.']));
  });

  it('turns an external image into a link and never keeps its address as an image', () => {
    const result = found(prefillDescription('![cat](https://example.com/cat.png)').doc);
    expect(result.images).toEqual([]);
    expect(result.hrefs).toEqual(['https://example.com/cat.png']);
  });

  it('keeps every unsafe link and image out of the document', () => {
    const unsafe = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'vbscript:x',
      'file:///etc/passwd',
      'blob:https://example.com/x',
      '//evil.example/x',
      '/relative/path',
    ];
    for (const target of unsafe) {
      for (const md of [
        `[x](${target})`,
        `![x](${target})`,
        `<${target}>`,
        `[a]: ${target}\n\n[a]`,
        `text [x](${target}) and ![y](${target})`,
      ]) {
        const result = found(prefillDescription(md).doc);
        expect(result.images).toEqual([]);
        expect(result.files).toEqual([]);
        for (const href of result.hrefs) expect(href).toMatch(/^(https?:\/\/|mailto:)/i);
      }
    }
  });

  it('an empty or blank description is no description', () => {
    expect(prefillDescription(null).doc).toBeNull();
    expect(prefillDescription('   ').doc).toBeNull();
  });
});

describe('a private team the user is in (E21, AC-17)', () => {
  const sec = (query: string) =>
    openLink(new ComposerApp({ privateTeam: true }), `/team/SEC/new?${query}`);

  it('an assignee who exists but is not in the team reads like an unknown name', async () => {
    // BOB is a workspace member but not in SEC; "nobody" does not exist.
    await sec('title=x&assignee=bob');
    expect(composer()?.querySelector('input[aria-label="Issue title"]')).not.toBeNull();
    const hidden = note();
    expect(hidden).toBe('Not applied from the link: assignee "bob".');
    const assigneePill = [...(composer()?.querySelectorAll('button') ?? [])].find((b) =>
      b.textContent?.startsWith('Assignee:'),
    );
    expect(assigneePill?.textContent).not.toContain('Bob');
  });

  it('gives the same full note for an unknown name, apart from the name itself', async () => {
    await sec('title=x&assignee=nobody');
    expect(note()).toBe('Not applied from the link: assignee "nobody".');
  });

  it('a member of the team is applied', async () => {
    await sec('title=x&assignee=ada');
    expect(note()).toBeUndefined();
  });
});

/** The whole composer as the user sees it: every control's text, the title and the note. */
const snapshot = () => ({
  controls: [...(composer()?.querySelectorAll('button') ?? [])].map((b) => b.textContent),
  title: titleInput().value,
  note: note(),
});

async function snapshotOf(app: ComposerApp, path: string) {
  await openLink(app, path);
  const shot = snapshot();
  mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  return shot;
}

const unquoted = (text: string | null | undefined) => text?.replaceAll(/"[^"]*"/g, '""');

// E21: a value the user can't see must leave the composer exactly as a value that doesn't exist
// would; the link's own text is the only difference, and only inside the note's quotes.
describe('a hidden value looks like a missing one (E21)', () => {
  const sameButFor = (
    hidden: ReturnType<typeof snapshot>,
    missing: ReturnType<typeof snapshot>,
  ) => {
    expect(hidden.controls).toEqual(missing.controls);
    expect(hidden.title).toBe(missing.title);
    expect(unquoted(hidden.note)).toBe(unquoted(missing.note));
  };
  const sec = (options: ConstructorParameters<typeof ComposerApp>[0] = {}) =>
    new ComposerApp({ privateTeam: true, ...options });

  it('team: a private team the user is not in, against a key that does not exist', async () => {
    const hidden = await snapshotOf(new ComposerApp(), '/team/SEC/new?title=x&priority=high');
    const missing = await snapshotOf(new ComposerApp(), '/team/ZZZ/new?title=x&priority=high');
    sameButFor(hidden, missing);
    expect(hidden.note).toContain('team "SEC"');
  });

  it('status: one that belongs to another team, against one that does not exist', async () => {
    const hidden = await snapshotOf(sec(), '/team/SEC/new?title=x&status=Triage');
    const missing = await snapshotOf(sec(), '/team/SEC/new?title=x&status=Nope');
    sameButFor(hidden, missing);
    expect(hidden.note).toContain('status "Triage"');
  });

  it('assignee: a workspace member outside the team, against a name that does not exist', async () => {
    const hidden = await snapshotOf(sec(), '/team/SEC/new?title=x&assignee=bob');
    const missing = await snapshotOf(sec(), '/team/SEC/new?title=x&assignee=nobody');
    sameButFor(hidden, missing);
    expect(hidden.note).toContain('assignee "bob"');
  });

  it('labels: another team label, against one that does not exist', async () => {
    const hidden = await snapshotOf(sec(), '/team/SEC/new?title=x&labels=Frontend');
    const missing = await snapshotOf(sec(), '/team/SEC/new?title=x&labels=Nope');
    sameButFor(hidden, missing);
    expect(hidden.note).toContain('label "Frontend"');
  });

  it('labels: the same name in several teams applies the one in the link team and no other', async () => {
    const app = sec({ dupLabels: true });
    await openLink(app, '/team/DES/new?title=x&labels=Dup');
    await click(buttonNamed('Create issue'));
    expect(app.dispatched[0]?.input).toMatchObject({ labels: [LABEL_DUP_DES] });
    mounted?.unmount();
    mounted = undefined;
    document.body.innerHTML = '';
    // A team with none of its own: both are other teams' labels, so it drops like a missing one.
    const hidden = await snapshotOf(sec({ dupLabels: true }), '/team/SEC/new?title=x&labels=Dup');
    const missing = await snapshotOf(sec({ dupLabels: true }), '/team/SEC/new?title=x&labels=Nope');
    sameButFor(hidden, missing);
  });
});

describe('the team key and the address', () => {
  it('/team/eng/new and /team/ENG/new open the same team and the same page underneath', async () => {
    const lower = await openLink(new ComposerApp(), '/team/eng/new?title=x');
    const pathLower = lower.path();
    expect(titleInput().value).toBe('x');
    mounted?.unmount();
    mounted = undefined;
    document.body.innerHTML = '';
    const upper = await openLink(new ComposerApp(), '/team/ENG/new?title=x');
    expect(upper.path()).toBe(pathLower);
    expect(pathLower).toBe('/team/ENG/all');
  });

  it('a key the replica does not hold falls back to the home page, with the note', async () => {
    const m = await openLink(new ComposerApp(), '/team/ZZZ/new?title=x');
    expect(m.path()).toBe('/');
    expect(note()).toBe('Not applied from the link: team "ZZZ".');
  });
});

describe('limits (plan choices)', () => {
  it('a link with thousands of labels opens at once with a short note', async () => {
    const labels = Array.from({ length: 20_000 }, (_, i) => `x${String(i)}`).join(',');
    await openLink(new ComposerApp(), `/new?title=x&labels=${labels}`);
    const text = note() ?? '';
    expect(text.startsWith('Not applied from the link: label "x0", label "x1"')).toBe(true);
    expect(text).toMatch(/ and \d+ more\.$/);
    expect(text.length).toBeLessThan(400);
  });
});

describe('signed out: the login page keeps the whole address in next', () => {
  const out = { setupComplete: true, signedIn: false } as const;

  it('sends /new?… to /login with next set to the whole address', () => {
    const path = '/team/ENG/new?title=Fix+login&priority=high';
    expect(guard('signed-in', { path }, out)).toEqual({
      kind: 'redirect',
      to: `/login?next=${encodeURIComponent(path)}`,
    });
    expect(loginFor(path)).toBe(`/login?next=${encodeURIComponent(path)}`);
  });

  it('after sign-in, goes on to the link only when next stays in this app', () => {
    const path = '/new?title=x';
    const signedIn = { setupComplete: true, signedIn: true } as const;
    expect(guard('public', { path: '/login', next: path }, signedIn)).toEqual({
      kind: 'redirect',
      to: path,
    });
    for (const bad of [
      'https://evil.example/new',
      '//evil.example/new?title=x',
      '/\\evil.example',
      'javascript:alert(1)',
      '/new?title=x\nSet-Cookie: a=b',
    ]) {
      expect(safeNext(bad)).toBeNull();
      expect(guard('public', { path: '/login', next: bad }, signedIn)).toEqual({
        kind: 'redirect',
        to: '/',
      });
    }
  });
});

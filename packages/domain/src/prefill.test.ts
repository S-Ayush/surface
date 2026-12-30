// SPEC-023 §3.9, AC-20 (parameters), E20, E21, E23 (the parser's half), E24.
import { describe, expect, it } from 'vitest';
import {
  PREFILL_MAX_LABELS_READ,
  PREFILL_NOTE_MAX_LISTED,
  parsePrefillParams,
  prefillNote,
  prefillUrl,
} from './prefill.js';
import { ME, WITH_PRIVATE, WORKSPACE } from './prefill-fixtures.js';

const parse = (search: string, key?: string) => parsePrefillParams(search, WORKSPACE, key);

describe('parsePrefillParams', () => {
  it('applies every parameter', () => {
    const r = parse(
      '?title=Fix+login&description=**bold**&status=in+progress&priority=High&assignee=me&estimate=3&labels=Bug,Customer',
    );
    expect(r).toMatchObject({
      teamId: 't-eng',
      title: 'Fix login',
      description: '**bold**',
      statusId: 's-prog',
      priority: 2,
      assigneeId: ME,
      estimate: 3,
      labelIds: ['l-bug', 'l-ws'],
      dropped: [],
    });
  });

  it('reads + and %20 as a space and %-escapes as characters', () => {
    expect(parse('title=a+b%20c%26d%2Be').title).toBe('a b c&d+e');
  });

  it('keeps a broken % escape as typed instead of failing', () => {
    expect(parse('title=100%+sure').title).toBe('100% sure');
  });

  it('takes the first of a repeated parameter and ignores empty ones', () => {
    expect(parse('title=First&title=Second').title).toBe('First');
    expect(parse('title=&status=').statusId).toBeNull();
  });

  it('cuts the title to 255 characters and makes it one line', () => {
    expect(parse(`title=${'x'.repeat(300)}`).title).toHaveLength(255);
    expect(parse('title=a%0Ab').title).toBe('a b');
  });

  it('matches names case-insensitively but takes ids exactly', () => {
    expect(parse('status=TODO').statusId).toBe('s-todo');
    expect(parse('status=s-todo').statusId).toBe('s-todo');
    expect(parse('status=S-TODO').dropped).toEqual(['status "S-TODO"']);
    expect(parse('assignee=BOB').assigneeId).toBe('u-bob');
    expect(parse('assignee=Bob Stone').assigneeId).toBe('u-bob');
    expect(parse('priority=URGENT').priority).toBe(1);
  });

  it('accepts none and the singular label parameter', () => {
    expect(parse('priority=none').priority).toBe(0);
    expect(parse('label=Bug').labelIds).toEqual(['l-bug']);
  });

  it('uses the path team and ignores a team parameter then', () => {
    expect(parsePrefillParams('team=SEC', WITH_PRIVATE, 'eng').teamId).toBe('t-eng');
    expect(parsePrefillParams('team=SEC', WITH_PRIVATE).teamId).toBe('t-sec');
    expect(parsePrefillParams('', WITH_PRIVATE, 'sec').teamId).toBe('t-sec');
  });

  it('drops what does not resolve and names it (E21)', () => {
    const r = parse('assignee=carol&status=Done&label=flaky&priority=huge&estimate=9');
    expect(r.assigneeId).toBeNull();
    expect(r.statusId).toBeNull();
    expect(r.labelIds).toEqual([]);
    expect(r.priority).toBe(0);
    expect(r.estimate).toBeNull();
    expect(r.dropped).toEqual([
      'status "Done"',
      'priority "huge"',
      'assignee "carol"',
      'estimate "9"',
      'label "flaky"',
    ]);
  });

  it('writes the note under the composer header', () => {
    expect(prefillNote(['assignee "bob"', 'label "flaky"'])).toBe(
      'Not applied from the link: assignee "bob", label "flaky".',
    );
    expect(prefillNote([])).toBeUndefined();
  });

  it('drops an inactive user, Triage, an archived label and a label group', () => {
    expect(parse('assignee=gone').assigneeId).toBeNull();
    expect(parse('status=Triage').statusId).toBeNull();
    expect(parse('labels=Old,Area').labelIds).toEqual([]);
  });

  it('does not treat object prototype names as priorities', () => {
    expect(parse('priority=constructor').dropped).toEqual(['priority "constructor"']);
  });

  it('keeps a repeated label once', () => {
    expect(parse('labels=Bug,bug,Bug').labelIds).toEqual(['l-bug']);
  });

  it('uses the default team for an unknown one and says so (E20)', () => {
    const r = parse('team=NOPE&title=x');
    expect(r.teamId).toBe('t-eng');
    expect(r.dropped).toEqual(['team "NOPE"']);
  });

  it('has no team at all when nothing is visible', () => {
    const r = parsePrefillParams('title=x', { ...WORKSPACE, defaultTeamId: undefined, teams: [] });
    expect(r.teamId).toBeUndefined();
  });

  it('hands `template` to the caller to look up (SPEC-044)', () => {
    expect(parse('template=Bug+report')).toMatchObject({ template: 'Bug report', dropped: [] });
  });

  it('ignores parameters of later milestones and names them (E24)', () => {
    const r = parse('cycle=12&links=a&title=x');
    expect(r.dropped).toEqual(['cycle', 'links']);
    expect(r.title).toBe('x');
  });

  it('drops a description that is far too long, with the note', () => {
    const r = parse(`description=${'a'.repeat(60_000)}`);
    expect(r.description).toBeNull();
    expect(r.dropped).toEqual(['description']);
  });

  it('replaces NUL and lone surrogates (which Postgres refuses) and keeps markup as plain text', () => {
    const r = parse(
      'title=%00<img src=x onerror=alert(1)>&description=%00[x](javascript:alert(1))',
    );
    expect(r.title).toBe('�<img src=x onerror=alert(1)>');
    expect(r.description).toContain('�[x](javascript:alert(1))');
    expect(r.description).not.toContain('\0');
  });

  it('keeps other control characters, so a link reads back the title it was made from', () => {
    expect(parse('title=a%01b').title).toBe('a\u0001b');
  });

  it('keeps the first of a repeated parameter, even an empty one (plan choice)', () => {
    expect(parse('title=&title=Second').title).toBe('');
    expect(parse('status=&status=todo').statusId).toBeNull();
    expect(parse('status=todo&status=').statusId).toBe('s-todo');
    expect(parse('priority=high&priority=low').priority).toBe(2);
  });
});

describe('labels in a link (plan-choice limits)', () => {
  const many = (n: number, name: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => name(i)).join(',');

  it('reads at most the first names and keeps the note short', () => {
    const r = parse(`labels=${many(60_000, (i) => `x${String(i)}`)}`);
    expect(r.labelIds).toEqual([]);
    expect(r.dropped).toHaveLength(PREFILL_MAX_LABELS_READ + 1);
    expect(r.dropped.at(-1)).toBe(`${String(60_000 - PREFILL_MAX_LABELS_READ)} more labels`);
    const note = prefillNote(r.dropped) ?? '';
    expect(note.split(', ')).toHaveLength(PREFILL_NOTE_MAX_LISTED);
    expect(note).toMatch(/ and \d+ more\.$/);
    expect(note.length).toBeLessThan(400);
  });

  it('applies at most 20 labels and drops the rest by name', () => {
    const labels = Array.from({ length: 30 }, (_, i) => ({
      id: `l${String(i)}`,
      teamId: null,
      name: `Label ${String(i)}`,
      archived: false,
      isGroup: false,
    }));
    const store = { ...WORKSPACE, labels };
    const r = parsePrefillParams(`labels=${many(30, (i) => `Label ${String(i)}`)}`, store);
    expect(r.labelIds).toHaveLength(20);
    expect(r.dropped).toEqual(
      Array.from({ length: 10 }, (_, i) => `label "Label ${String(i + 20)}"`),
    );
  });

  it('a hidden label reads exactly like an unknown one: same note, order and count, at the limits', () => {
    for (const count of [1, 7, 8, 9, PREFILL_MAX_LABELS_READ, PREFILL_MAX_LABELS_READ + 1, 500]) {
      // The non-member's replica holds none of SEC's labels; "Embargo" is SEC's, "Bug" is ENG's.
      const hidden = many(count, (i) => (i % 3 === 0 ? 'Bug' : `Embargo${String(i)}`));
      const unknown = many(count, (i) => (i % 3 === 0 ? 'Bug' : `Nothing${String(i)}`));
      const a = parse(`labels=${hidden}`);
      const b = parse(`labels=${unknown}`);
      expect(a.labelIds).toEqual(b.labelIds);
      expect(a.dropped.map((d) => d.replace('Embargo', 'Nothing'))).toEqual(b.dropped);
      // No note at all is `undefined` on both sides: `?? ''` on one side would turn it into a difference.
      expect(prefillNote(a.dropped)?.replaceAll('Embargo', 'Nothing')).toBe(prefillNote(b.dropped));
    }
  });

  it('keeps the rules for two labels with the same name: exact case wins, else only one loose match', () => {
    const store = {
      ...WORKSPACE,
      labels: [
        { id: 'a', teamId: 't-eng', name: 'Bug', archived: false, isGroup: false },
        { id: 'b', teamId: 't-eng', name: 'bug', archived: false, isGroup: false },
        { id: 'c', teamId: null, name: 'Bug', archived: false, isGroup: false },
        { id: 'd', teamId: null, name: 'Only', archived: false, isGroup: false },
        { id: 'e', teamId: null, name: 'only', archived: false, isGroup: false },
      ],
    };
    const ids = (q: string) => parsePrefillParams(`labels=${q}`, store).labelIds;
    expect(ids('Bug')).toEqual(['a']);
    expect(ids('bug')).toEqual(['b']);
    expect(ids('BUG')).toEqual([]);
    expect(ids('Only')).toEqual(['d']);
    expect(ids('ONLY')).toEqual([]);
  });
});

describe('prefillUrl leaves out what would not apply', () => {
  const issue = {
    teamId: 't-eng',
    title: 'x',
    description: null,
    statusId: null,
    priority: 0,
    assigneeId: 'u-gone',
    estimate: null,
    labelIds: ['l-old', 'l-grp'],
  };

  it('a deactivated assignee, an archived label and a label group', () => {
    const link = prefillUrl(issue, WORKSPACE, 'https://x.test');
    expect(link?.url).toBe('https://x.test/team/ENG/new?title=x');
  });

  it('an estimate that is off the team scale', () => {
    const link = prefillUrl(
      { ...issue, assigneeId: null, labelIds: [], estimate: 9 },
      WORKSPACE,
      'https://x.test',
    );
    expect(link?.url).toBe('https://x.test/team/ENG/new?title=x');
  });
});

describe('names that cannot be told apart, and text that could mislead (PLAN-023 S26)', () => {
  it('drops a label name that two of the team labels share, not falling to a workspace label', () => {
    const store = {
      ...WORKSPACE,
      labels: [
        ...WORKSPACE.labels,
        { id: 'l-a', teamId: 't-eng', name: 'Dup', archived: false, isGroup: false },
        { id: 'l-b', teamId: 't-eng', name: 'Dup', archived: false, isGroup: false },
        { id: 'l-w', teamId: null, name: 'Dup', archived: false, isGroup: false },
      ],
    };
    const r = parsePrefillParams('labels=Dup', store, 'ENG');
    expect(r.labelIds).toEqual([]);
    expect(r.dropped).toEqual(['label "Dup"']);
  });

  it('quotes link text without direction, zero-width and line-separator characters, keeping joiners', () => {
    const r = parse('assignee=a\u202Eb\u200Bc\u2028d\u2066e\uFEFFf\u200D\u200Cg');
    expect(r.dropped).toEqual(['assignee "abcdef\u200D\u200Cg"']);
  });
});

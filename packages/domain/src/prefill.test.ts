// SPEC-023 §3.9, AC-20 (parameters), E20, E21, E23 (the parser's half), E24.
import { describe, expect, it } from 'vitest';
import { parsePrefillParams, prefillNote } from './prefill.js';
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

  it('ignores parameters of later milestones and names them (E24)', () => {
    const r = parse('cycle=12&template=bug&title=x');
    expect(r.dropped).toEqual(['cycle', 'template']);
    expect(r.title).toBe('x');
  });

  it('drops a description that is far too long, with the note', () => {
    const r = parse(`description=${'a'.repeat(60_000)}`);
    expect(r.description).toBeNull();
    expect(r.dropped).toEqual(['description']);
  });

  it('strips control characters and keeps markup as plain text', () => {
    const r = parse(
      'title=%00<img src=x onerror=alert(1)>&description=%00[x](javascript:alert(1))',
    );
    expect(r.title).toBe('<img src=x onerror=alert(1)>');
    expect(r.description).toBe('[x](javascript:alert(1))');
  });
});

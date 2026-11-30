// SPEC-023 AC-17, §5.3 item 11 (leak): for a non-member, a link that names a private team, its
// status, label or member reads exactly like one that names values that don't exist.
import { describe, expect, it } from 'vitest';
import { parsePrefillParams } from './prefill.js';
import { WITH_PRIVATE, WORKSPACE } from './prefill-fixtures.js';

describe('a pre-filled link and a private team the user is not in', () => {
  // A non-member's replica never holds SEC's rows, so it is WORKSPACE. A link naming SEC's
  // values must read as it does for a team called "ZZZ" with the same kind of values.
  const links: readonly (readonly [string, string])[] = [
    ['team=SEC&title=x', 'team=ZZZ&title=x'],
    ['team=sec&title=x', 'team=ZZZ&title=x'],
    ['team=t-sec&title=x', 'team=ZZZ&title=x'],
    ['status=Investigating&title=x', 'status=Nonexistent&title=x'],
    ['labels=Embargo,Bug', 'labels=Nonexistent,Bug'],
    ['assignee=carol&team=SEC', 'assignee=carol&team=ZZZ'],
  ];

  it.each(links)('reads %s like unknown values', (link, unknown) => {
    const a = parsePrefillParams(link, WORKSPACE);
    const b = parsePrefillParams(unknown, WORKSPACE);
    // Same values; the notes differ only in the text the link itself carried.
    expect({ ...a, dropped: a.dropped.length }).toEqual({ ...b, dropped: b.dropped.length });
  });

  it('on the private team path it falls back to the default team, like an unknown key', () => {
    const named = parsePrefillParams('title=x', WORKSPACE, 'SEC');
    const unknown = parsePrefillParams('title=x', WORKSPACE, 'ZZZ');
    expect(named.teamId).toBe('t-eng');
    expect(named.dropped).toEqual(['team "SEC"']);
    expect(unknown.dropped).toEqual(['team "ZZZ"']);
    expect({ ...named, dropped: [] }).toEqual({ ...unknown, dropped: [] });
  });

  it('never resolves a private team label, status or member for someone outside it', () => {
    const r = parsePrefillParams('team=SEC&status=Investigating&labels=Embargo', WORKSPACE);
    expect(r.teamId).toBe('t-eng');
    expect(r.statusId).toBeNull();
    expect(r.labelIds).toEqual([]);
  });

  it('a member resolves them, and only members are assignable there', () => {
    const r = parsePrefillParams(
      'assignee=bob&status=Investigating&labels=Embargo',
      WITH_PRIVATE,
      'SEC',
    );
    expect(r).toMatchObject({ teamId: 't-sec', assigneeId: 'u-bob', statusId: 's-sec-x' });
    expect(r.labelIds).toEqual(['l-sec']);
    const withOutsider = {
      ...WITH_PRIVATE,
      users: [
        ...WITH_PRIVATE.users,
        { id: 'u-eve', name: 'Eve', displayName: 'eve', active: true },
      ],
    };
    expect(parsePrefillParams('assignee=eve', withOutsider, 'SEC').dropped).toEqual([
      'assignee "eve"',
    ]);
  });
});

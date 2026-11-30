// PLAN-020 S1, SPEC-020 AC-28: the tagged group keys parse at fixed positions, so a name can hold
// colons and a label called `none` never reads as the No-value key.
import { describe, expect, it } from 'vitest';
import { STATUS_CATEGORIES } from './status-category.js';
import {
  GROUP_KEY_MAX_LENGTH,
  groupingKeyOf,
  idKey,
  labelNameKey,
  namedStatusKey,
  NONE_KEY,
  parseGroupingKey,
  parseGroupKey,
  valueKey,
} from './view-state-keys.js';

const UUID = '0b0e6c7a-1d9c-4f43-8a52-6a0c1d2e3f40';

describe('parseGroupKey (AC-28)', () => {
  it('reads each tag', () => {
    expect(parseGroupKey(idKey(UUID))).toEqual({ kind: 'id', id: UUID });
    expect(parseGroupKey(namedStatusKey('started', 'In Review'))).toEqual({
      kind: 'status',
      category: 'started',
      name: 'In Review',
    });
    expect(parseGroupKey(labelNameKey('Bug'))).toEqual({ kind: 'label', name: 'Bug' });
    expect(parseGroupKey(NONE_KEY)).toEqual({ kind: 'none' });
    expect(parseGroupKey(valueKey(3))).toEqual({ kind: 'value', value: '3' });
    expect(parseGroupKey(valueKey('completed'))).toEqual({ kind: 'value', value: 'completed' });
  });

  it('reads a status named a:b as status:started:a:b, splitting at the first two colons', () => {
    expect(namedStatusKey('started', 'a:b')).toBe('status:started:a:b');
    expect(parseGroupKey('status:started:a:b')).toEqual({
      kind: 'status',
      category: 'started',
      name: 'a:b',
    });
  });

  it('reads a label named none as label:none, never as the No-value key', () => {
    expect(labelNameKey('none')).toBe('label:none');
    expect(parseGroupKey('label:none')).toEqual({ kind: 'label', name: 'none' });
    expect(parseGroupKey('label:none')).not.toEqual(parseGroupKey(NONE_KEY));
  });

  it('gives the same status name in two categories two keys', () => {
    const a = namedStatusKey('started', 'Review');
    const b = namedStatusKey('unstarted', 'Review');
    expect(a).not.toBe(b);
    expect(parseGroupKey(a)).not.toEqual(parseGroupKey(b));
  });

  it('keeps colons in a label name', () => {
    expect(parseGroupKey('label:a:b:c')).toEqual({ kind: 'label', name: 'a:b:c' });
  });

  it('reads anything else as unreadable', () => {
    const unreadable = [
      '',
      'None',
      'id:',
      'id:not-a-uuid',
      'status:started',
      'status:started:',
      'status:nope:Review',
      'status::Review',
      'label:',
      'value:',
      'x:1',
      'label:bad\u0000name',
      'label:\uD800',
      'none:',
    ];
    for (const key of unreadable) expect(parseGroupKey(key)).toEqual({ kind: 'unreadable' });
  });

  it('reads the longest legal key of 67 characters', () => {
    const key = namedStatusKey('completed', 'n'.repeat(50));
    expect(key).toHaveLength(67);
    expect(key.length).toBeLessThanOrEqual(GROUP_KEY_MAX_LENGTH);
    expect(parseGroupKey(key).kind).toBe('status');
  });

  it('reads every status category', () => {
    for (const category of STATUS_CATEGORIES) {
      expect(parseGroupKey(namedStatusKey(category, 'x'))).toEqual({
        kind: 'status',
        category,
        name: 'x',
      });
    }
  });
});

describe('groupingKeyOf and parseGroupingKey', () => {
  it('names a grouping, or labelGroup:<id>, and reads it back', () => {
    expect(groupingKeyOf('priority')).toBe('priority');
    expect(groupingKeyOf({ labelGroup: UUID })).toBe(`labelGroup:${UUID}`);
    expect(parseGroupingKey('statusType')).toEqual({ kind: 'grouping', name: 'statusType' });
    expect(parseGroupingKey(`labelGroup:${UUID}`)).toEqual({ kind: 'labelGroup', id: UUID });
  });

  it('refuses grouping none (one column), unknown names and a bad label group id', () => {
    for (const key of ['none', 'project', 'labelGroup:', 'labelGroup:x', '', 'Status']) {
      expect(parseGroupingKey(key)).toEqual({ kind: 'unreadable' });
    }
  });
});

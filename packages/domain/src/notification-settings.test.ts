// SPEC-040 AC-11 (§4.6; PLAN-040 S1): the settings' defaults and merge.
import { describe, expect, it } from 'vitest';
import { mergeNotificationSettings, readNotificationSettings } from './notification-settings.js';

describe('notification settings', () => {
  it('has everything on by default, and reads each field on its own', () => {
    const all = {
      assignments: true,
      mentions: true,
      comments: true,
      statusChanges: true,
      triage: true,
    };
    expect(readNotificationSettings({})).toEqual({
      inbox: all,
      email: { enabled: true, ...all },
    });
    expect(readNotificationSettings(null).inbox).toEqual(all);
    const odd = { notifications: { inbox: { comments: false, triage: 'no' }, email: 7 } };
    expect(readNotificationSettings(odd).inbox).toEqual({ ...all, comments: false });
    expect(readNotificationSettings(odd).email.enabled).toBe(true);
  });

  it('merges a patch and keeps every other preference', () => {
    const before = { theme: 'dark', notifications: { inbox: { comments: false }, later: 1 } };
    const after = mergeNotificationSettings(before, {
      inbox: { mentions: false, triage: undefined },
      email: { enabled: false },
    });
    expect(after).toEqual({
      theme: 'dark',
      notifications: {
        later: 1,
        inbox: { comments: false, mentions: false },
        email: { enabled: false },
      },
    });
  });
});

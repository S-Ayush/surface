/**
 * The notification settings in `UserPreferences.values.notifications` (SPEC-040 §4.6; PLAN-040 S1).
 * Each field is read on its own, like `readPreferences`: a missing or odd value is its default.
 */
export const NOTIFICATION_CATEGORIES = [
  'assignments',
  'mentions',
  'comments',
  'statusChanges',
  'triage',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export type CategorySwitches = Record<NotificationCategory, boolean>;

export interface NotificationSettings {
  readonly inbox: CategorySwitches;
  readonly email: CategorySwitches & { readonly enabled: boolean };
}

export interface NotificationSettingsPatch {
  readonly inbox?: Partial<CategorySwitches> | undefined;
  readonly email?: Partial<CategorySwitches & { enabled: boolean }> | undefined;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};

const flag = (value: unknown): boolean => (typeof value === 'boolean' ? value : true);

function switches(values: Record<string, unknown>): CategorySwitches {
  return {
    assignments: flag(values['assignments']),
    mentions: flag(values['mentions']),
    comments: flag(values['comments']),
    statusChanges: flag(values['statusChanges']),
    triage: flag(values['triage']),
  };
}

/** The settings in a preferences `values` json; everything defaults to on. */
export function readNotificationSettings(values: unknown): NotificationSettings {
  const saved = record(record(values)['notifications']);
  const email = record(saved['email']);
  return {
    inbox: switches(record(saved['inbox'])),
    email: { enabled: flag(email['enabled']), ...switches(email) },
  };
}

/** `values` with the patch applied; every other key, and unknown nested ones, are kept. */
export function mergeNotificationSettings(
  values: unknown,
  patch: NotificationSettingsPatch,
): Record<string, unknown> {
  const all = record(values);
  const saved = record(all['notifications']);
  const merged = (current: unknown, changes: object | undefined) => ({
    ...record(current),
    ...Object.fromEntries(Object.entries(changes ?? {}).filter(([, v]) => v !== undefined)),
  });
  return {
    ...all,
    notifications: {
      ...saved,
      inbox: merged(saved['inbox'], patch.inbox),
      email: merged(saved['email'], patch.email),
    },
  };
}

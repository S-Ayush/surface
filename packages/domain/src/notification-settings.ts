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

/**
 * When each email switch was last turned on (SPEC-040 §6.1): the digest sends nothing from before.
 * Kept beside the switches, `email.since.<switch>`; only the server writes it.
 */
export function emailOnSince(values: unknown, category: NotificationCategory): number {
  const since = record(record(record(record(values)['notifications'])['email'])['since']);
  const at = (key: string) => {
    const saved = since[key];
    const time = typeof saved === 'string' ? Date.parse(saved) : NaN;
    return Number.isNaN(time) ? 0 : time;
  };
  return Math.max(at('enabled'), at(category));
}

/** `after` (a merged `values`) with the time `at` noted for each email switch turned on since `before`. */
export function noteEmailTurnedOn(
  before: unknown,
  after: Record<string, unknown>,
  at: string,
): Record<string, unknown> {
  const was = readNotificationSettings(before).email;
  const is = readNotificationSettings(after).email;
  const turnedOn = (['enabled', ...NOTIFICATION_CATEGORIES] as const).filter(
    (key) => !was[key] && is[key],
  );
  if (turnedOn.length === 0) return after;
  const notifications = record(after['notifications']);
  const email = record(notifications['email']);
  const since = { ...record(email['since']), ...Object.fromEntries(turnedOn.map((k) => [k, at])) };
  return { ...after, notifications: { ...notifications, email: { ...email, since } } };
}

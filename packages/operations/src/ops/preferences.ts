/**
 * The user's own preferences (SPEC-005 §6; PLAN-005 S7): theme, font size and home view, stored
 * in the `UserPreferences` row (id = the user's id, synced only to `user:<id>`). This file owns
 * the shape of its `values` json.
 *
 * Density is deferred (SPEC-005 §2, 2026-11-07). A value this version doesn't know, like a
 * preference a newer client wrote, is kept as it is when another one changes.
 */
import { TeamRef } from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';

/** Same values as `ThemePreference` in `@surface/ui` (a web test keeps them equal). */
export const THEME_PREFERENCES = ['light', 'dark', 'system'] as const;
export type ThemePreferenceValue = (typeof THEME_PREFERENCES)[number];

/** 12, 13 and 14 px roots (design-system §3). */
export const FONT_SIZES = ['small', 'default', 'large'] as const;
export type FontSize = (typeof FONT_SIZES)[number];

export const TEAM_ORDER_MAX = 500;

/** What `/` opens (SPEC-023 §3.10). All and Active are pages of the home team. */
export const HOME_VIEWS = ['my-issues', 'all-issues', 'active-issues'] as const;
export type HomeView = (typeof HOME_VIEWS)[number];

/** The saved home view; without one, a saved home team means All issues (D33). */
export function homeViewOf(preferences: {
  readonly home?: HomeView | undefined;
  readonly homeTeamId: string | null;
}): HomeView {
  return preferences.home ?? (preferences.homeTeamId === null ? 'my-issues' : 'all-issues');
}

export const PreferencesSchema = z.object({
  theme: z.enum(THEME_PREFERENCES),
  fontSize: z.enum(FONT_SIZES),
  /** Unset until the user picks one: read it through `homeViewOf`. */
  home: z.enum(HOME_VIEWS).optional(),
  /** The team whose issues `/` opens when the home view is All or Active issues. */
  homeTeamId: z.uuid().nullable(),
  /** The user's own order of their teams (SPEC-021 §3.12); teams not listed come after, by name. */
  teamOrder: z
    .array(z.uuid())
    .max(TEAM_ORDER_MAX)
    .refine((ids) => new Set(ids).size === ids.length),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system',
  fontSize: 'default',
  homeTeamId: null,
  teamOrder: [],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The theme the user saved, or null if they never chose one (a new row): the shell then keeps
 * the theme this device chose before sign-in, and saves it (SPEC-005 §6).
 */
export function readSavedTheme(values: unknown): ThemePreferenceValue | null {
  const theme = PreferencesSchema.shape.theme.safeParse(
    isRecord(values) ? values['theme'] : undefined,
  );
  return theme.success ? theme.data : null;
}

/**
 * The preferences in a `values` json. Each field is read on its own: one missing or not valid
 * (an empty row, a value from another version) falls back to its default, not the whole set.
 */
export function readPreferences(values: unknown): Preferences {
  const record = isRecord(values) ? values : {};
  const { shape } = PreferencesSchema;
  const fontSize = shape.fontSize.safeParse(record['fontSize']);
  const homeTeamId = shape.homeTeamId.safeParse(record['homeTeamId']);
  const teamOrder = shape.teamOrder.safeParse(record['teamOrder']);
  const home = shape.home.safeParse(record['home']);
  return {
    ...(home.success && home.data !== undefined ? { home: home.data } : {}),
    theme: readSavedTheme(values) ?? DEFAULT_PREFERENCES.theme,
    fontSize: fontSize.success ? fontSize.data : DEFAULT_PREFERENCES.fontSize,
    homeTeamId: homeTeamId.success ? homeTeamId.data : DEFAULT_PREFERENCES.homeTeamId,
    teamOrder: teamOrder.success ? teamOrder.data : DEFAULT_PREFERENCES.teamOrder,
  };
}

/** `values` with `changes` applied; keys this version doesn't know are kept. */
export function mergePreferences(
  values: unknown,
  changes: Partial<Preferences>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = isRecord(values) ? { ...values } : {};
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

const idOf = (row: StoreRow | undefined): string | undefined =>
  typeof row?.['id'] === 'string' ? row['id'] : undefined;

/** The home change the store can predict: a team it doesn't know is left to the server. */
function predictedHome(
  store: OptimisticStore,
  homeTeam: string | null | undefined,
): Pick<Partial<Preferences>, 'homeTeamId'> {
  if (homeTeam === undefined) return {};
  if (homeTeam === null) return { homeTeamId: null };
  const teamId = idOf(store.get('Team', homeTeam));
  return teamId === undefined ? {} : { homeTeamId: teamId };
}

/** The order the store can predict: left to the server when it doesn't know one of the teams. */
function predictedOrder(
  store: OptimisticStore,
  teamOrder: readonly string[] | undefined,
): Pick<Partial<Preferences>, 'teamOrder'> {
  if (teamOrder === undefined) return {};
  const ids = teamOrder.map((ref) => idOf(store.get('Team', ref)));
  const known = ids.filter((id): id is string => id !== undefined);
  return known.length === ids.length ? { teamOrder: [...new Set(known)] } : {};
}

export const userUpdatePreferences = defineOperation({
  name: 'user.updatePreferences',
  kind: 'mutation',
  domain: 'user',
  summary: 'Update your preferences',
  description:
    'Changes your own theme (light, dark or system), font size (small, default or large) home view (my-issues, all-issues or active-issues) or home team: the team whose issues that view shows, by key like ENG or id. teamOrder is the order of your teams in the sidebar, as keys or ids of teams you are a member of. Only the given preferences change.',
  keywords: ['change theme', 'dark mode', 'light mode', 'font size', 'text size', 'home page'],
  input: z.object({
    theme: z.enum(THEME_PREFERENCES).optional(),
    fontSize: z.enum(FONT_SIZES).optional(),
    home: z.enum(HOME_VIEWS).optional(),
    homeTeam: TeamRef.nullable().optional(),
    teamOrder: z.array(TeamRef).max(TEAM_ORDER_MAX).optional(),
  }),
  output: PreferencesSchema,
  // Anyone signed in, for their own row only: the handler writes the actor's preferences.
  permission: (p, _refs, input) =>
    p.any() && (input.teamOrder === undefined || p.allTeamsKey('reorder teams')),
  destructive: false,
  examples: [{ theme: 'dark' }, { fontSize: 'large', homeTeam: 'ENG' }, { homeTeam: null }],
  optimistic: (store, input) => {
    const me = idOf(store.get('User', 'me'));
    if (me === undefined) return;
    const changes: Partial<Preferences> = {
      ...(input.theme === undefined ? {} : { theme: input.theme }),
      ...(input.fontSize === undefined ? {} : { fontSize: input.fontSize }),
      ...(input.home === undefined ? {} : { home: input.home }),
      ...predictedHome(store, input.homeTeam),
      ...predictedOrder(store, input.teamOrder),
    };
    const now = store.now.toISOString();
    const row = store.get('UserPreferences', me);
    const values = mergePreferences(row?.['values'], changes);
    if (row === undefined) {
      store.insert('UserPreferences', { id: me, values, createdAt: now, updatedAt: now });
    } else {
      store.patch('UserPreferences', me, { values, updatedAt: now });
    }
  },
});

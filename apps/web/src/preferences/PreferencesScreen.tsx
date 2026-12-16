// Settings → Account → Preferences (SPEC-005 §6; PLAN-005 S7): theme, font size and home view.
// Each control saves at once with `user.updatePreferences`; the change shows optimistically and
// syncs to the user's other tabs and devices (AC-10).
import {
  HOME_VIEWS,
  homeViewOf,
  type FontSize,
  type HomeView,
  type ThemePreferenceValue,
} from '@surface/operations';
import {
  Button,
  Menu,
  SegmentedControl,
  SettingsGroup,
  SettingsRow,
  Spinner,
  toast,
} from '@surface/ui';
import { ChevronDown } from 'lucide-react';
import { useCallback } from 'react';
import type { AppModel } from '../app/AppModel.js';
import { useApp, useObserved } from '../app/context.js';
import type { ScreenProps } from '../app/screens.js';
import { browserThemeEnvironment } from '../theme/toggleTheme.js';
import { chooseTheme, savePreferences, type PreferenceChange } from './save.js';
import styles from './Preferences.module.css';

const THEMES: readonly { value: ThemePreferenceValue; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

const FONT_SIZES: readonly { value: FontSize; label: string }[] = [
  { value: 'small', label: 'Small' },
  { value: 'default', label: 'Default' },
  { value: 'large', label: 'Large' },
];

const HOME_VIEW_OPTIONS: readonly { value: HomeView; label: string }[] = [
  { value: 'my-issues', label: 'My issues' },
  { value: 'all-issues', label: 'All issues' },
  { value: 'active-issues', label: 'Active issues' },
];

const WAIT = 'Your workspace is still loading. Try again in a moment.';

function save(app: AppModel, change: PreferenceChange): void {
  const store = app.readyStore;
  const problem = store === null ? WAIT : savePreferences(store, change);
  if (problem !== null) toast({ tone: 'danger', message: problem });
}

export function PreferencesScreen(_props: ScreenProps) {
  const app = useApp();
  const preferences = useObserved(useCallback(() => app.preferences(), [app]));
  const teams = useObserved(useCallback(() => app.teams(), [app]));
  // What `/` opens: the home team while it is visible, else My issues (review M1).
  const homeTeam = useObserved(useCallback(() => app.homeTeam(), [app]));
  if (preferences === undefined) {
    return (
      <div className={styles.loading}>
        <Spinner />
      </div>
    );
  }
  const home = homeViewOf(preferences);
  const homeLabel = HOME_VIEW_OPTIONS.find((option) => option.value === home)?.label ?? 'My issues';
  // Only the user's own teams are listed, so a home team they left is never named (E27).
  const chosen = teams.find((team) => team.id === homeTeam?.id);
  const teamLabel = chosen?.name ?? 'Choose a team';

  return (
    <SettingsGroup title="Appearance">
      <SettingsRow id="setting-theme" label="Theme" hint="System follows your computer’s setting.">
        <SegmentedControl
          aria-label="Theme"
          options={THEMES}
          value={preferences.theme}
          onValueChange={(theme) => {
            chooseTheme(app.readyStore, browserThemeEnvironment(), theme);
          }}
        />
      </SettingsRow>
      <SettingsRow id="setting-font-size" label="Font size" hint="Changes the size of text.">
        <SegmentedControl
          aria-label="Font size"
          options={FONT_SIZES}
          value={preferences.fontSize}
          onValueChange={(fontSize) => {
            save(app, { fontSize });
          }}
        />
      </SettingsRow>
      <SettingsRow id="setting-home-view" label="Home view" hint="The page Surface opens on.">
        <Menu
          align="end"
          trigger={
            <Button variant="secondary" aria-label={`Home view: ${homeLabel}`}>
              {homeLabel}
              <ChevronDown className={styles.chevron} aria-hidden="true" />
            </Button>
          }
          items={[
            {
              type: 'radio',
              label: 'Home view',
              value: home,
              options: [...HOME_VIEW_OPTIONS],
              onValueChange: (value) => {
                const next = HOME_VIEWS.find((view) => view === value);
                if (next !== undefined) save(app, { home: next });
              },
            },
          ]}
        />
      </SettingsRow>
      {home !== 'my-issues' && teams.length > 0 && (
        <SettingsRow id="setting-home-team" label="Home team" hint="The team whose issues open.">
          <Menu
            align="end"
            trigger={
              <Button variant="secondary" aria-label={`Home team: ${teamLabel}`}>
                {teamLabel}
                <ChevronDown className={styles.chevron} aria-hidden="true" />
              </Button>
            }
            items={[
              {
                type: 'radio',
                label: 'Home team',
                value: chosen?.id ?? '',
                options: teams.map((team) => ({ value: team.id, label: team.name })),
                onValueChange: (value) => {
                  // The view is saved with it, so an older setting stays what the page shows.
                  save(app, { home, homeTeam: value });
                },
              },
            ]}
          />
        </SettingsRow>
      )}
    </SettingsGroup>
  );
}

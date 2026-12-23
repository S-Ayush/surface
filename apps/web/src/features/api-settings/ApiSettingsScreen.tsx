// Settings → Workspace → API (SPEC-060 §3.3, §7; PLAN-060 S5), Admins only (the page is not found
// for Members, like the other Admin pages): the Member API keys switch and every active key in
// the workspace, with its owner and a Revoke. The secret is never shown. SPEC-061 adds the MCP
// switch here.
import { Button, SettingsGroup, SettingsRow, Switch } from '@surface/ui';
import { useEffect, useMemo, useState } from 'react';
import type { ScreenProps } from '../../app/screens.js';
import { KeyList } from '../security/ApiKeysSection.js';
import { useTeamKeys } from '../security/SecurityScreen.js';
import { useApiKeysApi, type WorkspaceApiKey } from '../security/api-keys-api.js';
import { KeysFlow, keysLoading, type KeysView } from '../security/api-keys.js';
import styles from '../security/security.module.css';
import {
  API_SETTINGS_LOADING,
  ApiSettingsFlow,
  MEMBER_KEYS_HINT,
  MEMBER_KEYS_LABEL,
  type ApiSettingsView,
} from './api-settings.js';

export function ApiSettingsScreen(_props: ScreenProps) {
  const api = useApiKeysApi();
  const teamKeys = useTeamKeys();
  const [settings, setSettings] = useState<ApiSettingsView>(API_SETTINGS_LOADING);
  const settingsFlow = useMemo(() => new ApiSettingsFlow(api, setSettings), [api]);
  const [view, setView] = useState<KeysView<WorkspaceApiKey>>(() => keysLoading<WorkspaceApiKey>());
  const flow = useMemo(
    () =>
      new KeysFlow<WorkspaceApiKey>(
        { load: () => api.workspaceKeys(), revoke: (keyId) => api.revoke(keyId) },
        setView,
      ),
    [api],
  );
  useEffect(() => {
    void settingsFlow.load();
    void flow.load();
  }, [settingsFlow, flow]);

  return (
    <>
      <SettingsGroup title="Member API keys">
        <SettingsRow controlId="member-api-keys" label={MEMBER_KEYS_LABEL} hint={MEMBER_KEYS_HINT}>
          <Switch
            id="member-api-keys"
            aria-label={MEMBER_KEYS_LABEL}
            checked={settings.memberKeysEnabled === true}
            disabled={settings.memberKeysEnabled === null || settings.saving}
            onCheckedChange={(checked) => void settingsFlow.setMemberKeysEnabled(checked)}
          />
        </SettingsRow>
        {settings.error !== null && (
          <p role="alert" className={styles.formError}>
            {settings.error}
          </p>
        )}
        {settings.error !== null && settings.memberKeysEnabled === null && (
          <div className={styles.actions}>
            <Button onClick={() => void settingsFlow.load()}>Try again</Button>
          </div>
        )}
      </SettingsGroup>
      <KeyList
        view={view}
        flow={flow}
        teamKeys={teamKeys}
        ownerOf={(key) => key.owner.name}
        title="API keys"
        description={<p>Every active key in the workspace. Revoke one you don’t recognise.</p>}
      />
    </>
  );
}

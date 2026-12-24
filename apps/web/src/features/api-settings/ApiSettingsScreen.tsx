// Settings → Workspace → API (SPEC-060 §3.3, §7; PLAN-060 S5), Admins only (the page is not found
// for Members, like the other Admin pages): the Member API keys switch and every active key in
// the workspace, with its owner and a Revoke. The secret is never shown. SPEC-061 §7 adds the MCP
// section: its switch, both addresses with Copy, and a Claude Code example.
import { Button, SettingsGroup, SettingsPanel, SettingsRow, Switch } from '@surface/ui';
import { useEffect, useMemo, useState } from 'react';
import type { ScreenProps } from '../../app/screens.js';
import { copyText } from '../members/reset-link.js';
import { KeyList } from '../security/ApiKeysSection.js';
import { useTeamKeys } from '../security/SecurityScreen.js';
import { useApiKeysApi, type WorkspaceApiKey } from '../security/api-keys-api.js';
import { KeysFlow, keysLoading, type KeysView } from '../security/api-keys.js';
import styles from '../security/security.module.css';
import {
  API_SETTINGS_LOADING,
  ApiSettingsFlow,
  claudeCodeExample,
  MCP_ADDRESS_HINT,
  MCP_ADDRESS_LABEL,
  MCP_HINT,
  MCP_LABEL,
  MCP_READONLY_HINT,
  MCP_READONLY_LABEL,
  MCP_UNAVAILABLE,
  mcpAddresses,
  MEMBER_KEYS_HINT,
  MEMBER_KEYS_LABEL,
  type ApiSettingsView,
} from './api-settings.js';

function CopyAddress({ label, hint, address }: { label: string; hint: string; address: string }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
  return (
    <SettingsRow label={label} hint={hint}>
      <div className={styles.address}>
        <span className={styles.addressText}>{address}</span>
        <Button
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() =>
            void copyText(address, navigator.clipboard).then((ok) =>
              setCopied(ok ? 'yes' : 'failed'),
            )
          }
        >
          Copy
        </Button>
        <span role="status" className={styles.note}>
          {copied === 'yes'
            ? 'Copied'
            : copied === 'failed'
              ? 'Copy failed. Select the address and copy it.'
              : ''}
        </span>
      </div>
    </SettingsRow>
  );
}

/** SPEC-061 §7. Without MCP in the server's configuration the switch is disabled, and says why. */
function McpSection({
  settings,
  flow,
}: {
  settings: ApiSettingsView;
  flow: Pick<ApiSettingsFlow, 'setMcpEnabled'>;
}) {
  const unavailable = settings.mcpAvailable === false;
  const addresses = mcpAddresses(window.location.origin);
  return (
    <SettingsGroup title="MCP">
      <SettingsRow
        controlId="mcp-enabled"
        label={MCP_LABEL}
        hint={unavailable ? MCP_UNAVAILABLE : MCP_HINT}
      >
        <Switch
          id="mcp-enabled"
          aria-label={MCP_LABEL}
          checked={settings.mcpEnabled === true}
          disabled={settings.mcpEnabled === null || unavailable || settings.saving}
          onCheckedChange={(checked) => void flow.setMcpEnabled(checked)}
        />
      </SettingsRow>
      {settings.mcpAvailable === true && (
        <>
          <CopyAddress label={MCP_ADDRESS_LABEL} hint={MCP_ADDRESS_HINT} address={addresses.full} />
          <CopyAddress
            label={MCP_READONLY_LABEL}
            hint={MCP_READONLY_HINT}
            address={addresses.readOnly}
          />
          <SettingsPanel>
            <p className={styles.note}>
              Claude Code, with a key in $SURFACE_API_KEY. Start with a key that only has the Read
              permission.
            </p>
            <pre
              className={styles.example}
              tabIndex={0}
              role="region"
              aria-label="Claude Code example"
            >
              {claudeCodeExample(addresses.full)}
            </pre>
          </SettingsPanel>
        </>
      )}
    </SettingsGroup>
  );
}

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
      {settings.error !== null && (
        <SettingsPanel>
          <p role="alert" className={styles.formError}>
            {settings.error}
          </p>
          {settings.memberKeysEnabled === null && (
            <div className={styles.actions}>
              <Button onClick={() => void settingsFlow.load()}>Try again</Button>
            </div>
          )}
        </SettingsPanel>
      )}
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
      </SettingsGroup>
      <McpSection settings={settings} flow={settingsFlow} />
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

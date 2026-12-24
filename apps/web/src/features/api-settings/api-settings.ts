// Settings → Workspace → API's switches (SPEC-060 §3.3, Q2, E12; SPEC-061 §3.3, §7; PLAN-060 S5,
// PLAN-061 S6), apart from React so they test without a browser. A switch applies when it is
// switched: the answer decides what shows, so a refusal never leaves a switch lying. One change at
// a time, across both switches.
import type { ApiKeysApi, ApiSettings } from '../security/api-keys-api.js';

export type ApiSettingsView = {
  readonly loading: boolean;
  /** Null until the setting is read. */
  readonly memberKeysEnabled: boolean | null;
  /** The Admin's MCP switch (`Workspace.mcpEnabled`). Null until it is read. */
  readonly mcpEnabled: boolean | null;
  /** `MCP_ENABLED`: false when the server's configuration turns MCP off. Null until it is read. */
  readonly mcpAvailable: boolean | null;
  readonly saving: boolean;
  readonly error: string | null;
};

export const API_SETTINGS_LOADING: ApiSettingsView = {
  loading: true,
  memberKeysEnabled: null,
  mcpEnabled: null,
  mcpAvailable: null,
  saving: false,
  error: null,
};

type Source = Pick<ApiKeysApi, 'settings' | 'setMemberKeysEnabled' | 'setMcpEnabled'>;

const values = (settings: ApiSettings) => ({
  memberKeysEnabled: settings.memberKeysEnabled,
  mcpEnabled: settings.mcpEnabled,
  mcpAvailable: settings.mcpAvailable,
});

export class ApiSettingsFlow {
  #view: ApiSettingsView = API_SETTINGS_LOADING;

  constructor(
    private readonly api: Source,
    private readonly onView: (view: ApiSettingsView) => void,
  ) {}

  get view(): ApiSettingsView {
    return this.#view;
  }

  async load(): Promise<void> {
    this.#show({ ...this.#view, loading: true, error: null });
    const answer = await this.api.settings();
    this.#show(
      answer.ok
        ? { ...this.#view, loading: false, ...values(answer.result) }
        : { ...this.#view, loading: false, error: answer.message },
    );
  }

  async setMemberKeysEnabled(enabled: boolean): Promise<void> {
    if (this.#view.saving || this.#view.memberKeysEnabled === enabled) return;
    await this.#save(() => this.api.setMemberKeysEnabled(enabled));
  }

  /** Does nothing while MCP is off in the server's configuration: the switch has no effect then. */
  async setMcpEnabled(enabled: boolean): Promise<void> {
    if (this.#view.saving || this.#view.mcpEnabled === enabled) return;
    if (this.#view.mcpAvailable === false) return;
    await this.#save(() => this.api.setMcpEnabled(enabled));
  }

  async #save(send: () => ReturnType<Source['settings']>): Promise<void> {
    this.#show({ ...this.#view, saving: true, error: null });
    const answer = await send();
    this.#show(
      answer.ok
        ? { ...this.#view, saving: false, ...values(answer.result) }
        : { ...this.#view, saving: false, error: answer.message },
    );
  }

  #show(view: ApiSettingsView): void {
    this.#view = view;
    this.onView(view);
  }
}

export const MEMBER_KEYS_LABEL = 'Members can create API keys';
export const MEMBER_KEYS_HINT =
  'Turning it off stops Members creating keys. Existing keys keep working until someone revokes them. It never applies to Admins.';

export const MCP_LABEL = 'MCP';
export const MCP_HINT =
  'Lets AI tools such as Claude Code connect with an API key. Turning it off leaves the API working. What a tool reads goes to that tool and its AI provider.';
/** SPEC-061 §3.3: shown instead of the hint when `MCP_ENABLED` is off, and the switch is disabled. */
export const MCP_UNAVAILABLE = 'MCP is turned off in this server’s configuration.';

export const MCP_ADDRESS_LABEL = 'Address';
export const MCP_ADDRESS_HINT = 'Can read and change what the key allows.';
export const MCP_READONLY_LABEL = 'Read-only address';
export const MCP_READONLY_HINT = 'Can never change anything, whatever the key allows.';

export type McpAddresses = { readonly full: string; readonly readOnly: string };

/** Both addresses on this server, from the origin the page is served from (SPEC-061 §3.1). */
export function mcpAddresses(origin: string): McpAddresses {
  const base = origin.replace(/\/+$/, '');
  return { full: `${base}/mcp`, readOnly: `${base}/mcp/readonly` };
}

/**
 * The Claude Code example (SPEC-061 §3.1). It names the key by `$SURFACE_API_KEY`, never a real
 * one, so the text is safe to copy into a shell history or a note.
 */
export function claudeCodeExample(address: string): string {
  return `claude mcp add --transport http surface ${address} \\\n  --header "Authorization: Bearer $SURFACE_API_KEY"`;
}

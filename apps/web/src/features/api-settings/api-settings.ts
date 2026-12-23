// Settings → Workspace → API's switch (SPEC-060 §3.3, Q2, E12; PLAN-060 S5), apart from React so
// it tests without a browser. "Members can create API keys" applies when it is switched: the
// answer decides what shows, so a refusal never leaves the switch lying. One change at a time.
import type { ApiKeysApi } from '../security/api-keys-api.js';

export type ApiSettingsView = {
  readonly loading: boolean;
  /** Null until the setting is read. */
  readonly memberKeysEnabled: boolean | null;
  readonly saving: boolean;
  readonly error: string | null;
};

export const API_SETTINGS_LOADING: ApiSettingsView = {
  loading: true,
  memberKeysEnabled: null,
  saving: false,
  error: null,
};

export class ApiSettingsFlow {
  #view: ApiSettingsView = API_SETTINGS_LOADING;

  constructor(
    private readonly api: Pick<ApiKeysApi, 'settings' | 'setMemberKeysEnabled'>,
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
        ? { ...this.#view, loading: false, memberKeysEnabled: answer.result.memberKeysEnabled }
        : { ...this.#view, loading: false, error: answer.message },
    );
  }

  async setMemberKeysEnabled(enabled: boolean): Promise<void> {
    if (this.#view.saving || this.#view.memberKeysEnabled === enabled) return;
    this.#show({ ...this.#view, saving: true, error: null });
    const answer = await this.api.setMemberKeysEnabled(enabled);
    this.#show(
      answer.ok
        ? {
            ...this.#view,
            saving: false,
            memberKeysEnabled: answer.result.memberKeysEnabled,
          }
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

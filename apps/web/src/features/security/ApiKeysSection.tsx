// Settings → Security → API keys, and the same rows on Settings → Workspace → API (SPEC-060 §3.1,
// §3.2, §3.3, §7; PLAN-060 S5): the list with a Revoke on each row that asks first, the empty,
// loading, error and offline states, and "New API key" (or the Admin's note in its place).
import {
  Button,
  Dialog,
  DialogClose,
  EmptyState,
  SettingsGroup,
  SettingsPanel,
  SettingsRow,
  Skeleton,
} from '@surface/ui';
import { CloudOff } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ApiKey } from './api-keys-api.js';
import {
  EMPTY_KEYS_TEXT,
  keyMetaText,
  MEMBER_KEYS_OFF_TEXT,
  REVOKE_WARNING,
  revokeQuestion,
  type KeysFlow,
  type KeysView,
} from './api-keys.js';
import styles from './security.module.css';

export const OFFLINE_TEXT = 'Available when online';

export type KeyListProps<K extends ApiKey> = {
  readonly view: KeysView<K>;
  readonly flow: Pick<KeysFlow<K>, 'revoke' | 'load'>;
  /** Team id → team key, for the teams you can see. */
  readonly teamKeys: ReadonlyMap<string, string>;
  /** Shown before a row's name: whose key it is (the Admin's list). */
  readonly ownerOf?: (key: K) => string | undefined;
  readonly now?: Date;
  readonly online?: boolean;
  readonly title: string;
  readonly description?: ReactNode;
  /** The "New API key" button, or the note that replaces it. */
  readonly actions?: ReactNode;
};

export function KeyList<K extends ApiKey>({
  view,
  flow,
  teamKeys,
  ownerOf,
  now = new Date(),
  online = true,
  title,
  description,
  actions,
}: KeyListProps<K>) {
  const [revoking, setRevoking] = useState<K | null>(null);
  const loading = view.loading && view.keys.length === 0 && view.error === null;
  const failed = view.error !== null && view.keys.length === 0;
  return (
    <div className={styles.stack}>
      <SettingsGroup
        title={title}
        description={
          <>
            {description}
            {view.error !== null && !failed && (
              <p role="alert" className={styles.formError}>
                {view.error}
              </p>
            )}
          </>
        }
        list={!loading && !failed && view.keys.length > 0}
        listLabel={title}
        actions={actions}
        aria-busy={loading || undefined}
      >
        {!online ? (
          <SettingsPanel>
            <EmptyState icon={<CloudOff />} title={OFFLINE_TEXT} />
          </SettingsPanel>
        ) : loading ? (
          <SettingsPanel>
            <Skeleton shape="row" />
            <Skeleton shape="row" />
          </SettingsPanel>
        ) : failed ? (
          <SettingsPanel>
            <p role="alert" className={styles.formError}>
              {view.error}
            </p>
            <div className={styles.actions}>
              <Button onClick={() => void flow.load()}>Try again</Button>
            </div>
          </SettingsPanel>
        ) : view.keys.length === 0 ? (
          <SettingsPanel>
            <p className={styles.note}>{EMPTY_KEYS_TEXT}</p>
          </SettingsPanel>
        ) : (
          view.keys.map((key) => {
            const owner = ownerOf?.(key);
            return (
              <SettingsRow
                as="li"
                key={key.id}
                id={`setting-api-key-${key.id}`}
                className={styles.keyRow}
                label={owner === undefined ? key.name : `${key.name} · ${owner}`}
                hint={keyMetaText(key, teamKeys, now)}
              >
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Revoke the API key ${key.name}`}
                  loading={view.revoking === key.id}
                  disabled={view.revoking !== null && view.revoking !== key.id}
                  onClick={() => setRevoking(key)}
                >
                  Revoke
                </Button>
              </SettingsRow>
            );
          })
        )}
      </SettingsGroup>
      {view.more && <p className={styles.note}>Showing the {view.keys.length} newest.</p>}
      <RevokeDialog
        key={revoking?.id ?? 'none'}
        target={revoking}
        onCancel={() => setRevoking(null)}
        onRevoke={(key) => {
          setRevoking(null);
          void flow.revoke(key.id);
        }}
      />
    </div>
  );
}

/** "Revoke "Deploy script"? Anything using this key will stop working." (SPEC-060 §3.2). */
function RevokeDialog<K extends ApiKey>({
  target,
  onCancel,
  onRevoke,
}: {
  readonly target: K | null;
  readonly onCancel: () => void;
  readonly onRevoke: (key: K) => void;
}) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={target === null ? 'Revoke API key?' : revokeQuestion(target.name)}
      description={REVOKE_WARNING}
      size="sm"
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button
            variant="danger"
            onClick={() => {
              if (target !== null) onRevoke(target);
            }}
          >
            Revoke
          </Button>
        </>
      }
    />
  );
}

/** What stands in for "New API key" when an Admin has turned keys off for Members. */
export function MemberKeysOffNote() {
  return <span className={styles.note}>{MEMBER_KEYS_OFF_TEXT}</span>;
}

// The fields of the Create view and Edit view dialogs (SPEC-021 §3.4; PLAN-021 S18): icon and
// colour, name, description, where it is saved, and the owner of a shared view.
import { Team, TeamMembership, User } from '@surface/domain/model';
import {
  IconButton,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  PropertyPicker,
  PropertyPill,
  Textarea,
  ViewIcon,
  ViewIconPicker,
} from '@surface/ui';
import { Layers, User as UserIcon, Users } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { loadEmojiLazy } from '../comments/editor-host.js';
import styles from './ViewDialog.module.css';

export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 255;

/** `workspace`, `personal`, or a team's id. */
export type ScopeChoice = string;

export interface ViewFormValue {
  readonly name: string;
  readonly description: string;
  readonly icon: string | null;
  readonly color: string | null;
  readonly scope: ScopeChoice;
  readonly ownerId: string | null;
}

export function scopeInput(scope: ScopeChoice): 'workspace' | 'personal' | { team: string } {
  if (scope === 'workspace') return 'workspace';
  return scope === 'personal' ? 'personal' : { team: scope };
}

interface Choices {
  readonly teams: readonly { id: string; key: string; name: string; private: boolean }[];
  readonly users: readonly { id: string; name: string; active: boolean }[];
  readonly members: readonly { teamId: string; userId: string }[];
}

function useChoices(): Choices {
  const app = useApp();
  const stored = useObserved(
    useCallback((): string => {
      const pool = app.readyStore?.pool;
      if (pool === undefined) return JSON.stringify({ teams: [], users: [], members: [] });
      return JSON.stringify({
        teams: pool
          .all(Team)
          .map((t) => ({ id: t.id, key: t.key, name: t.name, private: t.private }))
          .sort((a, b) => a.name.localeCompare(b.name, 'en')),
        users: pool
          .all(User)
          .map((u) => ({ id: u.id, name: u.name, active: u.active }))
          .sort((a, b) => a.name.localeCompare(b.name, 'en')),
        members: pool.all(TeamMembership).map((m) => ({ teamId: m.teamId, userId: m.userId })),
      });
    }, [app]),
  );
  return useMemo(() => JSON.parse(stored) as Choices, [stored]);
}

export interface ViewFieldsProps {
  readonly value: ViewFormValue;
  readonly onChange: (patch: Partial<ViewFormValue>) => void;
  readonly showOwner?: boolean;
  /** Making a shared view personal needs its owner or an Admin (§3.4 item 6). */
  readonly allowPersonal?: boolean;
  readonly nameError?: string | undefined;
  /** Why the view wasn't saved. */
  readonly error?: string | undefined;
}

export function ViewFields(props: ViewFieldsProps) {
  const { value, onChange } = props;
  const { teams, users, members } = useChoices();
  const [picker, setPicker] = useState<'icon' | 'scope' | 'owner' | null>(null);
  const openOf = (name: 'icon' | 'scope' | 'owner') => ({
    open: picker === name,
    onOpenChange: (open: boolean) => {
      setPicker(open ? name : null);
    },
  });
  const team = teams.find((t) => t.id === value.scope);
  const scopeName = team?.name ?? (value.scope === 'personal' ? 'Personal' : 'Workspace');
  const description =
    team !== undefined
      ? `Everyone who can see ${team.key} will see this view.`
      : value.scope === 'personal'
        ? 'Only you will see this view.'
        : 'Everyone in the workspace will see this view.';
  const owner = users.find((u) => u.id === value.ownerId);
  const ownerChoices = users.filter(
    (u) =>
      u.active &&
      (team?.private !== true || members.some((m) => m.teamId === team.id && m.userId === u.id)),
  );
  return (
    <div className={styles.fields}>
      <div className={styles.nameRow}>
        <Popover {...openOf('icon')}>
          <PopoverTrigger>
            <IconButton
              type="button"
              icon={<ViewIcon icon={value.icon} color={value.color} />}
              aria-label="Choose icon and colour"
              className={styles.iconButton}
            />
          </PopoverTrigger>
          <PopoverContent aria-label="Icon and colour" align="start">
            <ViewIconPicker
              icon={value.icon}
              color={value.color}
              onIconChange={(icon) => {
                onChange({ icon });
              }}
              onColorChange={(color) => {
                onChange({ color });
              }}
              loadEmoji={loadEmojiLazy}
              onClose={() => {
                setPicker(null);
              }}
            />
          </PopoverContent>
        </Popover>
        <div className={styles.name}>
          <Input
            aria-label="Name"
            placeholder="View name"
            value={value.name}
            maxLength={NAME_MAX}
            autoFocus
            className={styles.box}
            onChange={(event) => {
              onChange({ name: event.target.value });
            }}
            {...(props.nameError === undefined ? {} : { error: props.nameError })}
          />
        </div>
      </div>
      <Textarea
        aria-label="Description"
        className={styles.description}
        placeholder="Description (optional)"
        rows={2}
        value={value.description}
        maxLength={DESCRIPTION_MAX}
        onChange={(event) => {
          onChange({ description: event.target.value });
        }}
      />
      <div className={styles.pills}>
        <Popover {...openOf('scope')}>
          <PopoverTrigger>
            <PropertyPill
              property="Save to"
              value={scopeName}
              icon={value.scope === 'personal' ? <UserIcon /> : team ? <Users /> : <Layers />}
            />
          </PopoverTrigger>
          <PopoverContent aria-label="Save to" align="start">
            <PropertyPicker
              mode="single"
              label="Save to"
              value={value.scope}
              options={[
                { id: 'workspace', label: 'Workspace' },
                ...teams.map((t) => ({ id: t.id, label: t.name, keywords: t.key })),
                ...(props.allowPersonal === false ? [] : [{ id: 'personal', label: 'Personal' }]),
              ]}
              onSelect={(scope) => {
                onChange({ scope });
              }}
              onClose={() => {
                setPicker(null);
              }}
            />
          </PopoverContent>
        </Popover>
        {props.showOwner === true && value.scope !== 'personal' && (
          <Popover {...openOf('owner')}>
            <PopoverTrigger>
              <PropertyPill
                property="Owner"
                value={
                  owner === undefined
                    ? null
                    : owner.active
                      ? owner.name
                      : `${owner.name} (deactivated)`
                }
              />
            </PopoverTrigger>
            <PopoverContent aria-label="Owner" align="start">
              <PropertyPicker
                mode="single"
                label="Owner"
                value={value.ownerId}
                options={ownerChoices.map((u) => ({ id: u.id, label: u.name }))}
                onSelect={(ownerId) => {
                  onChange({ ownerId });
                }}
                onClose={() => {
                  setPicker(null);
                }}
              />
            </PopoverContent>
          </Popover>
        )}
      </div>
      <p className={styles.hint}>{description}</p>
      {props.error !== undefined && (
        <p className={styles.error} role="alert">
          {props.error}
        </p>
      )}
    </div>
  );
}

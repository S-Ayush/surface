// The Display button of a team tab (SPEC-020 §3.1; SPEC-021 §3.6; PLAN-021 S16, PLAN-020 S19):
// every change goes to the view-state sender, and the footer resets or sets the team default.
import type { BuiltInTab, ViewState } from '@surface/domain';
import { Label } from '@surface/domain/model';
import { useSyncStore } from '@surface/sync-react';
import { DisplayOptions, ViewToolbar } from '@surface/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { registerDisplay } from './active-display.js';
import { useApp, useObserved } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { displayControls, type LabelGroupChoice } from './display-options-model.js';
import { useGroupCount } from './use-group-count.js';
import { viewStateSenderFor, type ViewStateTarget } from './view-state-sender.js';

export interface TeamDisplayToolbarProps {
  /** Null on My issues, which spans teams and has no shared default. */
  readonly teamId: string | null;
  readonly tab: BuiltInTab;
  /** Where changes are saved: the tab, or the open saved view. */
  readonly target: ViewStateTarget;
  readonly state: ViewState;
  /** Whether the user has a display of their own for this tab: Reset is offered then. */
  readonly personal: boolean;
  readonly narrow: boolean;
  /**
   * A page with nothing stored yet (`/views/new`): changes stay in the page until it is saved, so
   * there is no team default to set.
   */
  readonly draft?: { readonly change: (next: ViewState) => void; readonly reset: () => void };
}

export function TeamDisplayToolbar(props: TeamDisplayToolbarProps) {
  const { teamId, tab, target, state, personal, narrow } = props;
  const app = useApp();
  const sender = viewStateSenderFor(useSyncStore());
  const [open, setOpen] = useState(false);
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return '[]';
      return JSON.stringify(
        store.pool
          .all(Label)
          .filter((label) => label.isGroup && (label.teamId === null || label.teamId === teamId))
          .map((label) => ({ id: label.id, name: label.name }))
          .sort((a, b) => a.name.localeCompare(b.name, 'en')),
      );
    }, [app, teamId]),
  );
  const groups = useMemo(() => JSON.parse(stored) as LabelGroupChoice[], [stored]);
  const { draft } = props;
  const change = (next: ViewState) => {
    if (draft === undefined) sender.setViewState(target, next);
    else draft.change(next);
  };
  const count = useGroupCount(teamId, target, state);
  const reset = () => {
    if (draft === undefined) void sender.resetViewState(target);
    else draft.reset();
    setOpen(false);
  };
  const setDefault = () => {
    void sender.setViewStateDefault(target, state);
    setOpen(false);
  };
  // A view not saved yet has nothing to set a default on.
  const canSetDefault = draft === undefined && (teamId !== null || 'view' in target);
  const controls = {
    ...displayControls(state, tab, groups, change),
    ...(count === undefined
      ? {}
      : { groupCount: { estimate: count.mode === 'estimate', toggle: count.toggle } }),
    ...(personal ? { reset } : {}),
    ...(canSetDefault ? { setDefault } : {}),
  };
  const latest = useRef(controls);
  useEffect(() => {
    latest.current = controls;
  });
  useEffect(() => registerDisplay(() => latest.current), []);
  // Below 768 px a saved board shows as a list and stays saved (SPEC-020 E16).
  const layout = narrow ? 'list' : state.layout;
  const onLayoutChange = (next: ViewState['layout']) => {
    change({ ...state, layout: next });
  };
  useCommand(
    'view:toggle-layout',
    () => {
      onLayoutChange(state.layout === 'board' ? 'list' : 'board');
    },
    { when: () => !narrow },
  );
  useCommand('view:display-options', () => {
    setOpen(true);
  });
  useCommand(
    'view:reverse-order',
    () => {
      controls.onReversedChange(!state.ordering.reversed);
    },
    { when: () => state.ordering.field !== 'manual' },
  );
  useCommand(
    'view:toggle-empty-groups',
    () => {
      controls.showEmpty?.onCheckedChange(!state.showEmptyGroups[state.layout]);
    },
    { when: () => controls.showEmpty !== undefined },
  );
  return (
    <ViewToolbar
      layout={layout}
      onLayoutChange={onLayoutChange}
      narrow={narrow}
      // As Linear: List and Board are chosen inside Display options (and with Mod+B).
      layoutToggle={false}
      displayOpen={open}
      onDisplayOpenChange={setOpen}
      displayOptions={
        <DisplayOptions
          {...controls}
          layout={layout}
          onLayoutChange={onLayoutChange}
          narrow={narrow}
          showReset={personal}
          onReset={reset}
          showSetDefault={canSetDefault}
          onSetDefault={setDefault}
        />
      }
    />
  );
}

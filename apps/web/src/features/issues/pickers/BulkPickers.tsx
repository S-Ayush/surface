// The property pickers for a selection of issues (SPEC-022 §3.2; PLAN-022 S15): the same
// `PropertyPicker` as the single-issue ones, fed by `bulkPickerSpec` and sending one
// `issue.bulkUpdate` through `dispatchBulk`. A value the issues don't share has no check; a label
// on only some of them shows a dash. The outcome is one toast (S14).
import { parseDueDate } from '@surface/domain';
import { DatePicker, PropertyPicker, toast, type PropertyPickerOption } from '@surface/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp, useObserved } from '../../../app/context.js';
import { Issue } from '@surface/domain/model';
import { AVAILABLE_WHEN_ONLINE, bulkAvailability } from '../bulk-availability.js';
import type { BulkPatch } from '../bulk-dispatch.js';
import {
  bulkDueDate,
  bulkLabelChoice,
  bulkPickerSpec,
  bulkProjectMilestone,
  bulkSingleChoice,
  MIXED_LABEL,
  type BulkPickerKind,
  type BulkPickerSpec,
} from '../bulk-pickers.js';
import { noteUnheld, sendBulk } from '../bulk-send.js';
import { readComposerWorld } from '../composer-world.js';
import { readIssueFacts, type IssueFacts } from '../issue-pickers.js';
import { NONE } from '../picker-options.js';
import { readPlanningChoices } from '../planning-choices.js';
import { ProjectSteps } from '../ProjectSteps.js';
import { milestoneOptions } from '../../planning/planning-data.js';
import { localToday } from '../useIssueRows.js';
import { withPickerIcons } from './BoundPickers.js';

export interface BulkPickerProps {
  readonly kind: BulkPickerKind;
  readonly issueIds: readonly string[];
  readonly onClose: () => void;
  readonly onBack?: () => void;
  readonly onQueryChange?: (query: string) => void;
}

function readFacts(
  pool: Parameters<typeof readIssueFacts>[0],
  ids: readonly string[],
): IssueFacts[] {
  return ids.flatMap((id) => {
    const facts = readIssueFacts(pool, id);
    return facts === undefined ? [] : [facts];
  });
}

/** The selection as the replica holds it now, with the world and the picker for `kind`. */
function useBulkSpec(kind: BulkPickerKind, issueIds: readonly string[]) {
  const app = useApp();
  const read = useCallback(() => {
    const store = app.readyStore;
    const me = app.session?.userId;
    if (store === null || me === undefined) return undefined;
    const facts = readFacts(store.pool, issueIds);
    if (facts.length === 0) return undefined;
    const world = readComposerWorld(store.pool, me, null, []);
    return {
      world,
      facts,
      spec: bulkPickerSpec(kind, world, facts, readPlanningChoices(store.pool)),
      teams: new Set(facts.map((f) => f.teamId)).size,
    };
  }, [app, kind, issueIds]);
  const current = useObserved(read);
  /** Patches are built from what the replica holds when the choice is made, not when it opened. */
  const send = (build: (facts: IssueFacts[], teams: number) => BulkPatch[]) => {
    const store = app.readyStore;
    if (store === null) return;
    const { available, hint } = bulkAvailability(issueIds, {
      isHeld: (id) => store.pool.get(Issue, id) !== undefined,
      online: store.connection === 'online',
    });
    if (!available) {
      toast({ tone: 'danger', message: hint ?? AVAILABLE_WHEN_ONLINE });
      return;
    }
    const facts = readFacts(store.pool, issueIds);
    const teams = new Set(facts.map((f) => f.teamId)).size;
    sendBulk(store, build(facts, teams));
    noteUnheld(issueIds.length, facts.length);
  };
  const planning = () => {
    const store = app.readyStore;
    return store === null ? undefined : readPlanningChoices(store.pool);
  };
  return { current, send, planning };
}

/** The picker closes when the selection left the replica (SPEC-012 E3). */
function useCloseWhenGone(gone: boolean, onClose: () => void): void {
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
}

export function BulkPicker({ kind, issueIds, onClose, onBack, onQueryChange }: BulkPickerProps) {
  const { current, send, planning } = useBulkSpec(kind, issueIds);
  useCloseWhenGone(current === undefined, onClose);
  // What the labels picker opened with: the toggles are measured against it (like the single one).
  const [opened] = useState<readonly string[]>(() => {
    const spec = current?.spec;
    return spec?.kind === 'labels'
      ? Object.entries(spec.states).flatMap(([id, state]) => (state === 'all' ? [id] : []))
      : [];
  });
  if (current === undefined) return null;
  const { world, spec } = current;
  const common = {
    onClose,
    ...(onBack === undefined ? {} : { onBack }),
    ...(onQueryChange === undefined ? {} : { onQueryChange }),
  };
  return (
    <BulkBody
      spec={spec}
      world={world}
      opened={opened}
      send={send}
      planning={planning}
      {...common}
    />
  );
}

function BulkBody({
  spec,
  world,
  opened,
  send,
  planning,
  onClose,
  onBack,
  onQueryChange,
}: {
  readonly spec: BulkPickerSpec;
  readonly world: Parameters<typeof withPickerIcons>[1];
  readonly opened: readonly string[];
  readonly send: ReturnType<typeof useBulkSpec>['send'];
  readonly planning: ReturnType<typeof useBulkSpec>['planning'];
  readonly onClose: () => void;
  readonly onBack?: () => void;
  readonly onQueryChange?: (query: string) => void;
}) {
  const frame = {
    onClose,
    ...(onBack === undefined ? {} : { onBack }),
    ...(onQueryChange === undefined ? {} : { onQueryChange }),
  };
  if (spec.kind === 'unavailable') {
    // Nothing to choose: the reason takes the list's place.
    return (
      <PropertyPicker
        mode="single"
        label="Change issues"
        value={null}
        options={[]}
        emptyText={spec.message}
        onSelect={() => undefined}
        {...frame}
      />
    );
  }
  if (spec.kind === 'project') return <BulkProject spec={spec} send={send} {...frame} />;
  if (spec.mode === 'single') {
    const single = spec;
    return (
      <PropertyPicker
        mode="single"
        label={single.label}
        {...(single.mixed ? { placeholder: `${MIXED_LABEL}. Search…` } : {})}
        value={single.value}
        options={withPickerIcons(
          {
            kind: single.kind,
            mode: 'single',
            label: single.label,
            value: single.value,
            options: single.options,
          },
          world,
        )}
        onSelect={(id) => {
          send((facts, teams) => {
            const choices = planning();
            return bulkSingleChoice(single.kind, facts, id, {
              byName: single.kind === 'status' && teams > 1,
              ...(choices === undefined ? {} : { planning: choices }),
            });
          });
        }}
        {...frame}
      />
    );
  }
  if (spec.mode === 'multi') {
    const labels: readonly PropertyPickerOption[] = spec.options.map((option) => ({
      ...option,
      ...(spec.states[option.id] === 'some' ? { mixed: true } : {}),
    }));
    return (
      <PropertyPicker
        mode="multi"
        label={spec.label}
        values={opened}
        options={labels}
        onApply={(ids, resolved) => {
          send((facts) => bulkLabelChoice(facts, opened, ids, resolved));
        }}
        {...frame}
      />
    );
  }
  const today = localToday();
  return (
    <DatePicker
      value={null}
      today={today}
      {...(spec.mixed ? { placeholder: `${MIXED_LABEL}. Type a date…` } : {})}
      parse={(text) => parseDueDate(text, today)}
      onChange={(date) => {
        send((facts) => bulkDueDate(facts, date));
      }}
      onClose={onClose}
    />
  );
}

/**
 * Project, then milestone, for a selection. The project waits for the second step, so both are one
 * change and one undo entry; leaving the step sends the project alone.
 */
function BulkProject({
  spec,
  send,
  onClose,
  onBack,
  onQueryChange,
}: {
  readonly spec: Extract<BulkPickerSpec, { mode: 'single' }>;
  readonly send: ReturnType<typeof useBulkSpec>['send'];
  readonly onClose: () => void;
  readonly onBack?: () => void;
  readonly onQueryChange?: (query: string) => void;
}) {
  const app = useApp();
  const waiting = useRef<string | null>(null);
  const flush = useRef(() => undefined as void);
  // Kept current for the unmount below, which runs after the last render's values are gone.
  useEffect(() => {
    flush.current = () => {
      const project = waiting.current;
      waiting.current = null;
      if (project !== null) send((facts) => bulkSingleChoice('project', facts, project));
    };
  });
  useEffect(
    () => () => {
      flush.current();
    },
    [],
  );
  const milestonesOf = (id: string) => {
    const pool = app.readyStore?.pool;
    return pool === undefined ? [] : milestoneOptions(pool, id);
  };
  return (
    <ProjectSteps
      projects={spec.options.filter((option) => option.id !== NONE)}
      value={spec.value === NONE ? null : spec.value}
      mixed={spec.mixed}
      milestonesOf={milestonesOf}
      onProject={(id) => {
        if (id !== null && id !== spec.value && milestonesOf(id).length > 0) waiting.current = id;
        else send((facts) => bulkSingleChoice('project', facts, id ?? NONE));
      }}
      onMilestone={(milestone) => {
        const project = waiting.current;
        waiting.current = null;
        if (project !== null) {
          send((facts) => bulkProjectMilestone(facts, project, milestone));
        }
      }}
      onClose={() => {
        flush.current();
        onClose();
      }}
      {...(onBack === undefined ? {} : { onBack })}
      {...(onQueryChange === undefined ? {} : { onQueryChange })}
    />
  );
}

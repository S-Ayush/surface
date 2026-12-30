// The composer dialog (SPEC-012 §3.1): team chip, title, the description editor, the property pills
// and the footer. Controlled: `IssuesHost` owns the state, the drafts and what creating does. Pills
// are reached with `Tab` and opened with `Enter` or `Space`; there are no single-letter keys here,
// so typing never triggers one (D13). An open picker takes `Esc` before the dialog does.
import {
  EMPTY_DOC,
  PRIORITIES,
  parseDueDate,
  type DocNodeJSON,
  type Priority,
} from '@surface/domain';
import type { RichTextEditorHandle } from '@surface/editor';
import {
  Avatar,
  Button,
  DatePicker,
  Dialog,
  Input,
  PriorityIcon,
  PropertyPicker,
  StatusIcon,
  Switch,
  toast,
  Tooltip,
  VisuallyHidden,
  type PropertyPickerOption,
} from '@surface/ui';
import {
  Box,
  CalendarDays,
  Diamond,
  FileText,
  Gauge,
  RefreshCw,
  Tag,
  UserRound,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { CommentEditor as LazyEditor } from '../comments/editor-host.js';
import {
  changeTeam,
  composerDescription,
  droppedNote,
  type ComposerState,
  type ComposerWorld,
} from './composer-model.js';
import styles from './composer.module.css';
import {
  assigneeOptions,
  estimateOptions,
  labelOptions,
  NONE,
  priorityOptions,
  statusOptions,
} from './picker-options.js';
import { PickerPill } from './PickerPill.js';
import { ProjectSteps } from './ProjectSteps.js';
import { readPlanningChoices } from './planning-choices.js';
import { milestoneOptions } from '../planning/planning-data.js';
import { useApp, useObserved } from '../../app/context.js';
import { formatEstimate } from '@surface/domain';
import { localToday } from './useIssueRows.js';

export const TITLE_REQUIRED = 'Title is required.';
export const ADD_A_TITLE = 'Add a title to create the issue';

export interface ComposerProps {
  readonly open: boolean;
  readonly world: ComposerWorld;
  readonly state: ComposerState;
  readonly onChange: (state: ComposerState) => void;
  /** "Dropped: …" under the header, from a team change or a restore. */
  readonly note: string | undefined;
  readonly onNote: (note: string | undefined) => void;
  /** "Draft restored · Discard" shows while true. */
  readonly restored: boolean;
  readonly onDiscardDraft: () => void;
  readonly titleError: string | undefined;
  readonly createMore: boolean;
  readonly onCreateMoreChange: (on: boolean) => void;
  readonly onSubmit: () => void;
  /** Any way of closing (Esc, the close button, a click outside): the host asks about the draft. */
  readonly onRequestClose: () => void;
  readonly onClosed: () => void;
  /** Bumped by the host to move focus back to the title ("Create more", an empty submit). */
  readonly focusTitle: number;
  /** The template the composer was filled from, if any. */
  readonly templateId?: string | undefined;
  /** Picks a template of the team, or none (null). */
  readonly onTemplate: (templateId: string | null) => void;
}

export function Composer(props: ComposerProps) {
  const { open, world, state, titleError, createMore } = props;
  const formId = useId();
  const hintId = useId();
  const team = world.teams.find((t) => t.id === state.teamId);
  const empty = state.title.trim() === '';
  const [tip, setTip] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) props.onRequestClose();
      }}
      title="New issue"
      size="lg"
      fullScreenOnSmall
      onClosed={props.onClosed}
      footer={
        <div className={styles.footer}>
          <Switch
            label="Create more"
            checked={createMore}
            onCheckedChange={(on) => {
              props.onCreateMoreChange(on);
            }}
          />
          <Tooltip
            content={ADD_A_TITLE}
            // Controlled throughout: shown on hover or focus only while the title is empty.
            open={empty && tip}
            onOpenChange={setTip}
          >
            <Button
              type="submit"
              form={formId}
              variant="primary"
              shortcut="Mod+Enter"
              // aria-disabled, not disabled: it stays focusable and `dialog.submit` still reaches
              // the form, which then says what is missing (§3.1 item 7).
              aria-disabled={empty || undefined}
              aria-describedby={empty ? hintId : undefined}
            >
              Create issue
            </Button>
          </Tooltip>
          <VisuallyHidden id={hintId}>{ADD_A_TITLE}</VisuallyHidden>
        </div>
      }
    >
      {open && team !== undefined && (
        <ComposerForm {...props} formId={formId} titleError={titleError} />
      )}
    </Dialog>
  );
}

function ComposerForm({
  formId,
  world,
  state,
  onChange,
  note,
  onNote,
  restored,
  onDiscardDraft,
  titleError,
  onSubmit,
  focusTitle,
  templateId,
  onTemplate,
}: ComposerProps & { readonly formId: string }) {
  const titleRef = useRef<HTMLInputElement>(null);
  const pillsRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<RichTextEditorHandle>(null);
  // The editor's own document. The state keeps null for an empty one (`composerDescription`), so
  // the editor shows this while the state is null and the document is empty: blank lines the user
  // typed stay, and a reset from outside (Create more, a restore) still replaces the text.
  const [typed, setTyped] = useState<DocNodeJSON>(state.description ?? EMPTY_DOC);
  const description =
    state.description ?? (composerDescription(typed) === null ? typed : EMPTY_DOC);
  // Focus starts in the title (§3.1 item 1). The child's effect runs before the dialog's focus
  // scope, which then leaves focus where it is.
  useEffect(() => {
    titleRef.current?.focus();
  }, [focusTitle]);
  const team = world.teams.find((t) => t.id === state.teamId);
  if (team === undefined) return null;
  const templates = (world.templates ?? []).filter((t) => t.teamId === team.id);
  const set = (patch: Partial<ComposerState>) => {
    onChange({ ...state, ...patch });
  };

  const onTitleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) {
      return;
    }
    // `Enter` moves on to the description, never submits (§3.1 item 5). The editor loads on
    // demand: until it has, the pills are next.
    event.preventDefault();
    if (editorRef.current !== null) editorRef.current.focus();
    else pillsRef.current?.querySelector('button')?.focus();
  };

  return (
    <form
      id={formId}
      className={styles.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className={styles.teamRow}>
        <PickerPill
          property="Team"
          value={team.key}
          label="Change team"
          picker={(close) => (
            <PropertyPicker
              mode="single"
              label="Change team"
              value={team.id}
              options={[...world.teams]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((t) => ({ id: t.id, label: t.name, keywords: t.key }))}
              onSelect={(id) => {
                const changed = changeTeam(world, state, id);
                onChange(changed.state);
                onNote(droppedNote(changed.dropped));
              }}
              onClose={close}
            />
          )}
        />
        <span aria-hidden="true">›</span>
        <span>New issue</span>
        {templates.length > 0 && (
          <PickerPill
            property="Template"
            value={templates.find((t) => t.id === templateId)?.name ?? null}
            icon={<FileText size={16} aria-hidden="true" />}
            label="Use a template"
            picker={(close) => (
              <PropertyPicker
                mode="single"
                label="Use a template"
                value={templateId ?? NONE}
                options={[
                  { id: NONE, label: 'No template' },
                  ...templates.map((t) => ({
                    id: t.id,
                    label: t.name,
                    keywords: t.note,
                    ...(t.note === '' ? {} : { detail: t.note }),
                  })),
                ]}
                onSelect={(id) => {
                  onTemplate(id === NONE ? null : id);
                }}
                onClose={close}
              />
            )}
          />
        )}
      </div>
      {restored && (
        <p className={styles.restored}>
          Draft restored ·{' '}
          <Button size="sm" variant="ghost" onClick={onDiscardDraft}>
            Discard
          </Button>
        </p>
      )}
      {note !== undefined && (
        <p className={styles.note} role="status">
          {note}
        </p>
      )}
      <Input
        ref={titleRef}
        aria-label="Issue title"
        placeholder="Issue title"
        size="lg"
        value={state.title}
        error={titleError}
        onKeyDown={onTitleKey}
        onChange={(event) => {
          set({ title: event.target.value });
        }}
      />
      <div className={styles.description}>
        <LazyEditor
          ref={editorRef}
          mode="description"
          value={description}
          onChange={(doc) => {
            setTyped(doc);
            set({ description: composerDescription(doc) });
          }}
          placeholder="Add description…"
          ariaLabel="Description"
          {...(state.teamId === null ? {} : { mentionScope: { teamId: state.teamId } })}
          onError={(message) => {
            toast({ tone: 'danger', message });
          }}
        />
      </div>
      <div className={styles.pills} ref={pillsRef}>
        <Pills world={world} state={state} set={set} />
      </div>
    </form>
  );
}

/** The property pills, for the composer and for a template's editor (SPEC-044 §3.1). */
export function Pills({
  world,
  state,
  set,
  template,
}: {
  world: ComposerWorld;
  state: ComposerState;
  set: (patch: Partial<ComposerState>) => void;
  /**
   * A template's editor: an unset status stays unset, there is no milestone, cycle or due date,
   * and only the projects a template of this team may hold are offered.
   */
  template?: { readonly projectAllowed: (projectId: string) => boolean };
}) {
  const app = useApp();
  const planning = useObserved(
    useCallback(
      () =>
        app.readyStore === null
          ? { projects: [], cycles: [] }
          : readPlanningChoices(app.readyStore.pool),
      [app],
    ),
  );
  const milestonesOf = (id: string) =>
    app.readyStore === null ? [] : milestoneOptions(app.readyStore.pool, id);
  const team = world.teams.find((t) => t.id === state.teamId);
  if (team === undefined) return null;
  const isTemplate = template !== undefined;
  const statusId = state.statusId ?? (isTemplate ? NONE : team.defaultStatusId);
  const status = world.statuses.find((s) => s.id === statusId);
  const priority: Priority = PRIORITIES.find((p) => p.value === state.priority)?.value ?? 0;
  const assignee = world.users.find((u) => u.id === state.assigneeId);
  const labels = state.labelIds
    .map((id) => world.labels.find((l) => l.id === id))
    .filter((l) => l !== undefined);
  const estimates = estimateOptions(team.estimate);
  const today = localToday();
  const cycles = planning.cycles.filter((c) => c.teamId === team.id);
  const projects = isTemplate
    ? planning.projects.filter((p) => template.projectAllowed(p.id))
    : planning.projects;
  const project = planning.projects.find((p) => p.id === state.projectId);
  const cycle = cycles.find((c) => c.option.id === state.cycleId)?.option;
  const milestones = isTemplate || project === undefined ? [] : milestonesOf(project.id);
  const milestone = milestones.find((m) => m.id === state.milestoneId);
  return (
    <>
      <PickerPill
        property="Status"
        value={status?.name ?? null}
        icon={status && <StatusIcon category={status.category} color={status.color} />}
        label="Change status"
        picker={(close) => (
          <PropertyPicker
            mode="single"
            label="Change status"
            value={statusId}
            options={[
              ...(isTemplate ? [{ id: NONE, label: 'Team’s default status' }] : []),
              ...withIcons(statusOptions(world.statuses, team.id), (id) => {
                const s = world.statuses.find((x) => x.id === id);
                return s && <StatusIcon category={s.category} color={s.color} />;
              }),
            ]}
            onSelect={(id) => {
              set({ statusId: id === NONE ? null : id });
            }}
            onClose={close}
          />
        )}
      />
      <PickerPill
        property="Priority"
        value={priority === 0 ? null : (PRIORITIES[priority]?.label ?? null)}
        icon={<PriorityIcon priority={priority} />}
        label="Change priority"
        picker={(close) => (
          <PropertyPicker
            mode="single"
            label="Change priority"
            value={String(priority)}
            options={priorityOptions()}
            onSelect={(id) => {
              set({ priority: Number(id) });
            }}
            onClose={close}
          />
        )}
      />
      <PickerPill
        property="Assignee"
        value={assignee?.name ?? null}
        icon={
          assignee ? (
            <Avatar name={assignee.name} size={16} />
          ) : (
            <UserRound size={16} aria-hidden="true" />
          )
        }
        label="Assign to"
        picker={(close) => (
          <PropertyPicker
            mode="single"
            label="Assign to"
            value={state.assigneeId ?? NONE}
            options={assigneeOptions(world.users, team, world.members[team.id] ?? [], world.me)}
            onSelect={(id) => {
              set({ assigneeId: id === NONE ? null : id });
            }}
            onClose={close}
          />
        )}
      />
      <PickerPill
        property="Labels"
        value={
          labels.length === 0
            ? null
            : labels.length <= 2
              ? labels.map((l) => l.name).join(', ')
              : `${String(labels.length)} labels`
        }
        icon={<Tag size={16} aria-hidden="true" />}
        label="Change labels"
        picker={(close) => (
          <PropertyPicker
            mode="multi"
            label="Change labels"
            values={state.labelIds}
            options={labelOptions(world.labels, team.id, state.labelIds)}
            onApply={(ids) => {
              set({ labelIds: [...ids] });
            }}
            onClose={close}
          />
        )}
      />
      {estimates.length > 0 && (
        <PickerPill
          property="Estimate"
          value={state.estimate === null ? null : formatEstimate(team.estimate, state.estimate)}
          icon={<Gauge size={16} aria-hidden="true" />}
          label="Change estimate"
          picker={(close) => (
            <PropertyPicker
              mode="single"
              label="Change estimate"
              value={state.estimate === null ? NONE : String(state.estimate)}
              options={estimates}
              onSelect={(id) => {
                set({ estimate: id === NONE ? null : Number(id) });
              }}
              onClose={close}
            />
          )}
        />
      )}
      <PickerPill
        property="Project"
        value={project?.label ?? null}
        icon={<Box size={16} aria-hidden="true" />}
        label="Add to project"
        picker={(close) => (
          <ProjectSteps
            projects={projects}
            value={state.projectId ?? null}
            milestonesOf={isTemplate ? () => [] : milestonesOf}
            onProject={(id) => {
              set({ projectId: id, milestoneId: null });
            }}
            onMilestone={(id) => {
              set({ milestoneId: id });
            }}
            onClose={close}
          />
        )}
      />
      {milestones.length > 0 && (
        <PickerPill
          property="Milestone"
          value={milestone?.label ?? null}
          icon={<Diamond size={16} aria-hidden="true" />}
          label="Set milestone"
          picker={(close) => (
            <PropertyPicker
              mode="single"
              label="Set milestone"
              value={state.milestoneId ?? NONE}
              options={[{ id: NONE, label: 'No milestone' }, ...milestones]}
              onSelect={(id) => {
                set({ milestoneId: id === NONE ? null : id });
              }}
              onClose={close}
            />
          )}
        />
      )}
      {!isTemplate && (cycles.length > 0 || cycle !== undefined) && (
        <PickerPill
          property="Cycle"
          value={cycle?.label ?? null}
          icon={<RefreshCw size={16} aria-hidden="true" />}
          label="Add to cycle"
          picker={(close) => (
            <PropertyPicker
              mode="single"
              label="Add to cycle"
              value={state.cycleId ?? NONE}
              options={[{ id: NONE, label: 'No cycle' }, ...cycles.map((c) => c.option)]}
              onSelect={(id) => {
                set({ cycleId: id === NONE ? null : id });
              }}
              onClose={close}
            />
          )}
        />
      )}
      {!isTemplate && (
        <PickerPill
          property="Due date"
          value={state.dueDate}
          icon={<CalendarDays size={16} aria-hidden="true" />}
          label="Change due date"
          picker={(close) => (
            <DatePicker
              value={state.dueDate}
              today={today}
              parse={(text) => parseDueDate(text, today)}
              onChange={(date) => {
                set({ dueDate: date });
              }}
              onClose={close}
            />
          )}
        />
      )}
    </>
  );
}

function withIcons(
  options: readonly PropertyPickerOption[],
  icon: (id: string) => ReactNode,
): PropertyPickerOption[] {
  return options.map((option) => ({ ...option, icon: icon(option.id) }));
}

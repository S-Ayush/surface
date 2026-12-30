// The sub-issues section under the description (SPEC-030 §3, §7): a collapsible header with a
// progress ring, flat rows, and an inline composer that stays open after each create. Pasting
// several lines offers to create them all (`issue.bulkCreate`).
import { issueBulkCreate, issueCreate } from '@surface/operations';
import { blockedIssueIds, PRIORITIES, uuidv7 } from '@surface/domain';
import { Issue, IssueRelation } from '@surface/domain/model';
import {
  Avatar,
  Button,
  Dialog,
  IconButton,
  LabelChip,
  PriorityIcon,
  PropertyPicker,
  StatusIcon,
  Textarea,
  VisuallyHidden,
} from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { Ban, Box, ChevronRight, Plus, RefreshCw, UserRound } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { readComposerWorld } from '../issues/composer-world.js';
import { PickerPill } from '../issues/PickerPill.js';
import { assigneeOptions, NONE, priorityOptions, statusOptions } from '../issues/picker-options.js';
import { readPlanningChoices } from '../issues/planning-choices.js';
import { submitMutation, toastIfFailed, useShowsRejection } from '../teams/submit.js';
import { subIssueRow, type SubIssueRow } from './issue-side.js';
import { subIssues } from './planning-data.js';
import { pastedTitles } from './planning-helpers.js';
import { planningRequests } from './planning-request.js';
import styles from './sub-issues.module.css';

export function SubIssues({ issueId, teamId }: { issueId: string; teamId: string }) {
  const app = useApp();
  const rows = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      if (pool?.get(Issue, issueId) === undefined) return null;
      const blocked = blockedIssueIds(pool.all(IssueRelation));
      return subIssues(pool, issueId).flatMap(
        (child) => subIssueRow(pool, child.id, blocked) ?? [],
      );
    }, [app, issueId]),
  );
  const [open, setOpen] = useState(true);
  const [adding, setAdding] = useState(false);
  // `Mod+Shift+O` and the header menu land here (SPEC-030 §3).
  const request = useSyncExternalStore(
    planningRequests.subscribe,
    planningRequests.snapshot,
    planningRequests.snapshot,
  );
  const [focusAt, setFocusAt] = useState(0);
  // Kept while the page is open, so `Esc` never throws typed text away.
  const [title, setTitle] = useState('');
  const [draft, setDraft] = useState<Draft>({});
  // The button that opened the composer takes focus back when it closes.
  const opener = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (adding || !restoreFocus.current) return;
    restoreFocus.current = false;
    opener.current?.focus();
  }, [adding]);
  useEffect(() => {
    if (request?.kind !== 'subIssue') return;
    if (planningRequests.take('subIssue', issueId) === undefined) return;
    // A hand-over from an external store (the request).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAdding(true);
    setOpen(true);
    setFocusAt((n) => n + 1);
  }, [request, issueId]);
  if (rows === null) return null;
  const done = rows.filter((row) => row.done).length;
  const add = () => {
    setAdding(true);
    setOpen(true);
    setFocusAt((n) => n + 1);
  };
  const composer = adding && (
    <SubIssueComposer
      issueId={issueId}
      teamId={teamId}
      focusAt={focusAt}
      title={title}
      setTitle={setTitle}
      draft={draft}
      setDraft={setDraft}
      onClose={() => {
        restoreFocus.current = true;
        setAdding(false);
      }}
    />
  );
  return (
    <section className={styles.section} aria-label="Sub-issues">
      {rows.length === 0 ? (
        !adding && (
          <Button ref={opener} variant="ghost" size="sm" className={styles.empty} onClick={add}>
            <span className={styles.emptyLabel}>
              <Plus aria-hidden="true" />
              Add sub-issues
            </span>
          </Button>
        )
      ) : (
        <div className={styles.header}>
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open}
            onClick={() => {
              setOpen((value) => !value);
            }}
          >
            <ChevronRight aria-hidden="true" className={open ? styles.turned : undefined} />
            Sub-issues
          </button>
          <span className={styles.progress}>
            <Ring done={done} total={rows.length} />
            <VisuallyHidden>{`${String(done)} of ${String(rows.length)} done`}</VisuallyHidden>
            <span aria-hidden="true">{`${String(done)}/${String(rows.length)}`}</span>
          </span>
          <IconButton
            ref={opener}
            size="sm"
            className={styles.add}
            aria-label="Add sub-issue"
            icon={<Plus />}
            onClick={add}
          />
        </div>
      )}
      {open && rows.length > 0 && (
        <ul className={styles.list}>
          {rows.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
      )}
      {composer}
    </section>
  );
}

function Ring({ done, total }: { done: number; total: number }) {
  return (
    <svg className={styles.ring} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" className={styles.ringTrack} />
      <circle
        cx="8"
        cy="8"
        r="6"
        pathLength={100}
        strokeDasharray={`${String(total === 0 ? 0 : (done / total) * 100)} 100`}
        className={styles.ringValue}
      />
    </svg>
  );
}

function Row({ row }: { row: SubIssueRow }) {
  return (
    <li>
      <Link to="/issue/$ref" params={{ ref: row.identifier }} className={styles.row}>
        <span role="img" aria-label={row.status.name} className={styles.icon}>
          <StatusIcon category={row.status.category} color={row.status.color} />
        </span>
        <VisuallyHidden>{row.identifier}</VisuallyHidden>
        <span className={styles.title}>{row.title}</span>
        {row.blocked && (
          <span role="img" aria-label="Blocked" title="Blocked" className={styles.blocked}>
            <Ban aria-hidden="true" />
          </span>
        )}
        <span className={styles.meta}>
          {row.labels.map((label) => (
            <LabelChip key={label.id} name={label.name} color={label.color} />
          ))}
          {row.assignee !== null && (
            <span role="img" aria-label={`Assigned to ${row.assignee}`}>
              <Avatar name={row.assignee} size={16} />
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

interface Draft {
  readonly statusId?: string;
  readonly priority?: number;
  readonly assigneeId?: string | null;
  readonly projectId?: string | null;
  readonly cycleId?: string | null;
}

function SubIssueComposer({
  issueId,
  teamId,
  focusAt,
  title,
  setTitle,
  draft,
  setDraft,
  onClose,
}: {
  issueId: string;
  teamId: string;
  focusAt: number;
  title: string;
  setTitle: Dispatch<SetStateAction<string>>;
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
  onClose: () => void;
}) {
  const app = useApp();
  const me = app.session?.userId ?? '';
  const data = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      if (pool === undefined) return null;
      const parent = pool.get(Issue, issueId);
      if (parent === undefined) return null;
      return {
        world: readComposerWorld(pool, me, null, []),
        planning: readPlanningChoices(pool),
        parentPriority: parent.priority,
        parentProjectId: parent.projectId,
      };
    }, [app, issueId, me]),
  );
  // The pasted text, as typed, until the server takes it; and why it didn't.
  const [pasted, setPasted] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string>();
  const [sending, setSending] = useState(false);
  const showsRejection = useShowsRejection();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, [focusAt]);
  const team = data?.world.teams.find((t) => t.id === teamId);
  if (data === null || team === undefined) return null;
  const { world, planning } = data;
  const set = (patch: Draft) => {
    setDraft((value) => ({ ...value, ...patch }));
  };
  const statusId = draft.statusId ?? team.defaultStatusId;
  const status = world.statuses.find((s) => s.id === statusId);
  const priority = draft.priority ?? data.parentPriority;
  const assignee = world.users.find((u) => u.id === draft.assigneeId);
  const projectId = draft.projectId === undefined ? data.parentProjectId : draft.projectId;
  const project = planning.projects.find((p) => p.id === projectId);
  const cycles = planning.cycles.filter((c) => c.teamId === teamId);
  const cycle = cycles.find((c) => c.option.id === draft.cycleId)?.option;

  // What every new sub-issue gets. `null` says "none, not the parent's" (SPEC-030 AC-1).
  const chosen = {
    parent: issueId,
    priority,
    ...(draft.statusId === undefined ? {} : { status: draft.statusId }),
    ...(draft.assigneeId ? { assignee: draft.assigneeId } : {}),
    ...(draft.projectId === undefined ? {} : { project: draft.projectId }),
    ...(draft.cycleId === undefined ? {} : { cycle: draft.cycleId }),
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = title.trim();
    if (store === null || value === '') return;
    setTitle('');
    void submitMutation(store, issueCreate, { team: teamId, title: value, ...chosen }).then(
      (result) => {
        toastIfFailed(result);
        if (result.kind === 'rejected' || result.kind === 'failed') {
          setTitle((now) => (now === '' ? value : now));
        }
      },
    );
  };
  const bulk = { team: teamId, titles: pastedTitles(pasted ?? ''), ...chosen };
  const problem =
    pasted === null ? undefined : issueBulkCreate.input.safeParse(bulk).error?.issues[0]?.message;
  const closePaste = () => {
    setPasted(null);
    setRefusal(undefined);
    field.current?.focus();
  };
  const createAll = async () => {
    const store = app.store;
    if (store === null || problem !== undefined || sending) return;
    setSending(true);
    setRefusal(undefined);
    // Named here so one undo can delete them all (SPEC-030 §6).
    const ids = bulk.titles.map(() => uuidv7());
    const result = await submitMutation(
      store,
      issueBulkCreate,
      { ...bulk, ids },
      { showsRejection },
    );
    setSending(false);
    if (result.kind === 'rejected' || result.kind === 'failed') setRefusal(result.message);
    else closePaste();
  };

  return (
    <>
      <form
        className={styles.composer}
        aria-label="New sub-issue"
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        <input
          ref={field}
          className={styles.input}
          value={title}
          aria-label="New sub-issue title"
          placeholder="Sub-issue title"
          onPaste={(event) => {
            const text = event.clipboardData.getData('text/plain');
            if (pastedTitles(text).length < 2) return;
            event.preventDefault();
            setPasted(text);
          }}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
        <div className={styles.pills}>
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
                options={statusOptions(world.statuses, teamId)}
                onSelect={(id) => {
                  set({ statusId: id });
                }}
                onClose={close}
              />
            )}
          />
          <PickerPill
            property="Priority"
            value={priority === 0 ? null : (PRIORITIES[priority]?.label ?? null)}
            icon={<PriorityIcon priority={PRIORITIES[priority]?.value ?? 0} />}
            label="Set priority"
            picker={(close) => (
              <PropertyPicker
                mode="single"
                label="Set priority"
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
                value={draft.assigneeId ?? NONE}
                options={assigneeOptions(world.users, team, world.members[teamId] ?? [], me)}
                onSelect={(id) => {
                  set({ assigneeId: id === NONE ? null : id });
                }}
                onClose={close}
              />
            )}
          />
          {planning.projects.length > 0 && (
            <PickerPill
              property="Project"
              value={project?.label ?? null}
              icon={<Box size={16} aria-hidden="true" />}
              label="Add to project"
              picker={(close) => (
                <PropertyPicker
                  mode="single"
                  label="Add to project"
                  value={projectId ?? NONE}
                  options={[{ id: NONE, label: 'No project' }, ...planning.projects]}
                  onSelect={(id) => {
                    set({ projectId: id === NONE ? null : id });
                  }}
                  onClose={close}
                />
              )}
            />
          )}
          {cycles.length > 0 && (
            <PickerPill
              property="Cycle"
              value={cycle?.label ?? null}
              icon={<RefreshCw size={16} aria-hidden="true" />}
              label="Add to cycle"
              picker={(close) => (
                <PropertyPicker
                  mode="single"
                  label="Add to cycle"
                  value={draft.cycleId ?? NONE}
                  options={[{ id: NONE, label: 'No cycle' }, ...cycles.map((c) => c.option)]}
                  onSelect={(id) => {
                    set({ cycleId: id === NONE ? null : id });
                  }}
                  onClose={close}
                />
              )}
            />
          )}
          <span className={styles.actions}>
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" type="submit" variant="primary">
              Create
            </Button>
          </span>
        </div>
      </form>
      {pasted !== null && (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) closePaste();
          }}
          title={`Create ${String(bulk.titles.length)} sub-issues?`}
        >
          <Textarea
            label="One sub-issue per line"
            rows={8}
            value={pasted}
            error={problem ?? refusal}
            onChange={(event) => {
              setPasted(event.target.value);
              setRefusal(undefined);
            }}
          />
          <div className={styles.actions}>
            <Button
              variant="primary"
              aria-disabled={problem !== undefined || sending || undefined}
              onClick={() => void createAll()}
            >
              Create sub-issues
            </Button>
            <Button variant="ghost" onClick={closePaste}>
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

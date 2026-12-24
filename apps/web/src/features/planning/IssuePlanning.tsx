// Cycle, project, milestone, parent, sub-issues and relations on the issue page (SPEC-030 §7,
// SPEC-032 §7, SPEC-033 §7). Reads the replica; every change is an operation through the store.
import { Button, Dialog, IconButton } from '@surface/ui';
import {
  issueBulkCreate,
  issueCreate,
  issueUpdate,
  relationCreate,
  relationDelete,
  type InputOf,
} from '@surface/operations';
import { Issue, WorkflowStatus } from '@surface/domain/model';
import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { MoveToTeam } from './MoveToTeam.js';
import {
  cycleOptions,
  findIssueId,
  issueLink,
  milestoneOptions,
  projectOptions,
  relationsOf,
  subIssues,
  type IssueLink,
  type Option,
  type RelationKind,
} from './planning-data.js';
import { pastedTitles } from './planning-helpers.js';
import { planningRequests } from './planning-request.js';
import styles from './planning.module.css';

const RELATION_LABELS: Readonly<Record<RelationKind, string>> = {
  blocks: 'Blocks',
  blocked_by: 'Blocked by',
  related: 'Related to',
  duplicate: 'Duplicate of',
};
const RELATION_KINDS = ['blocked_by', 'blocks', 'related', 'duplicate'] as const;

type Update = Omit<InputOf<typeof issueUpdate>, 'issue'>;

export function IssuePlanning({
  issueId,
  teamId,
}: {
  readonly issueId: string;
  readonly teamId: string;
}) {
  const app = useApp();
  const data = useObserved(
    useCallback(() => {
      const store = app.readyStore;
      if (store === null) return null;
      const { pool } = store;
      const issue = pool.get(Issue, issueId);
      if (issue === undefined) return null;
      const children = subIssues(pool, issueId);
      const done = new Set(
        pool
          .all(WorkflowStatus)
          .filter((s) => s.category === 'completed')
          .map((s) => s.id),
      );
      return {
        cycleId: issue.cycleId,
        projectId: issue.projectId,
        milestoneId: issue.projectMilestoneId,
        parent: issue.parentId === null ? undefined : issueLink(pool, issue.parentId),
        cycles: cycleOptions(pool, teamId, issue.cycleId),
        projects: projectOptions(pool),
        milestones: issue.projectId === null ? [] : milestoneOptions(pool, issue.projectId),
        children,
        doneCount: children.filter((c) => done.has(pool.get(Issue, c.id)?.statusId ?? '')).length,
        relations: relationsOf(pool, issueId),
        teams: app
          .teams()
          .filter((team) => team.id !== teamId)
          .map((team) => ({ id: team.id, label: team.name })),
      };
    }, [app, issueId, teamId]),
  );
  if (data === null) return null;

  const update = async (change: Update) => {
    const store = app.store;
    if (store === null) return;
    toastIfFailed(await submitMutation(store, issueUpdate, { issue: issueId, ...change }));
  };

  return (
    <section className={styles.section} aria-label="Planning">
      <div className={styles.fields}>
        {(data.cycles.length > 0 || data.cycleId !== null) && (
          <Choice
            label="Cycle"
            none="No cycle"
            value={data.cycleId}
            options={data.cycles}
            onChange={(cycle) => void update({ cycle })}
          />
        )}
        <Choice
          label="Project"
          none="No project"
          value={data.projectId}
          options={data.projects}
          onChange={(project) => void update({ project })}
        />
        {data.projectId !== null && (data.milestones.length > 0 || data.milestoneId !== null) && (
          <Choice
            label="Milestone"
            none="No milestone"
            value={data.milestoneId}
            options={data.milestones}
            onChange={(milestone) => void update({ milestone })}
          />
        )}
        <MoveToTeam issueId={issueId} teams={data.teams} />
      </div>
      <Parent parent={data.parent} onChange={(parent) => void update({ parent })} />
      <SubIssues issueId={issueId} teamId={teamId} items={data.children} done={data.doneCount} />
      <Relations issueId={issueId} items={data.relations} />
    </section>
  );
}

function Choice({
  label,
  none,
  value,
  options,
  onChange,
}: {
  label: string;
  none: string;
  value: string | null;
  options: readonly Option[];
  onChange: (id: string | null) => void;
}) {
  return (
    <label className={styles.field}>
      {label}
      <select
        className={styles.control}
        aria-label={label}
        value={value ?? ''}
        onChange={(event) => {
          onChange(event.target.value === '' ? null : event.target.value);
        }}
      >
        <option value="">{none}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function IssueLinkRow({ issue }: { issue: IssueLink }) {
  return (
    <Link to="/issue/$ref" params={{ ref: issue.identifier }} className={styles.link}>
      <span className={styles.muted}>{issue.identifier}</span>
      <span className={styles.name}>{issue.title}</span>
      <span className={styles.muted}>{issue.status}</span>
    </Link>
  );
}

function Parent({
  parent,
  onChange,
}: {
  parent: IssueLink | undefined;
  onChange: (parent: string | null) => void;
}) {
  const app = useApp();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const pool = app.readyStore?.pool;
    if (pool === undefined || text.trim() === '') return;
    const id = findIssueId(pool, text);
    if (id === undefined) {
      setProblem('No issue with that identifier. Use one like ENG-42');
      return;
    }
    setProblem(undefined);
    setText('');
    onChange(id);
  };
  if (parent !== undefined) {
    return (
      <div className={styles.section}>
        <h3 className={styles.heading}>Sub-issue of</h3>
        <div className={styles.item}>
          <IssueLinkRow issue={parent} />
          <IconButton
            aria-label="Remove parent"
            size="sm"
            icon={<X />}
            onClick={() => {
              onChange(null);
            }}
          />
        </div>
      </div>
    );
  }
  return (
    <form className={styles.section} onSubmit={submit}>
      <label className={styles.field}>
        Parent issue
        <span className={styles.row}>
          <input
            className={`${styles.control} ${styles.grow}`}
            value={text}
            placeholder="ENG-42"
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
          <Button type="submit" size="sm">
            Set parent
          </Button>
        </span>
      </label>
      {problem !== undefined && (
        <p className={styles.muted} role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

function SubIssues({
  issueId,
  teamId,
  items,
  done,
}: {
  issueId: string;
  teamId: string;
  items: readonly IssueLink[];
  done: number;
}) {
  const app = useApp();
  const [title, setTitle] = useState('');
  const [pasted, setPasted] = useState<readonly string[] | null>(null);
  // `Mod+Shift+O` lands here: the title field takes focus (SPEC-030 §3).
  const field = useRef<HTMLInputElement>(null);
  const request = useSyncExternalStore(
    planningRequests.subscribe,
    planningRequests.snapshot,
    planningRequests.snapshot,
  );
  useEffect(() => {
    if (request?.kind !== 'subIssue') return;
    if (planningRequests.take('subIssue', issueId) !== undefined) field.current?.focus();
  }, [request, issueId]);
  const createAll = () => {
    const store = app.store;
    if (store === null || pasted === null) return;
    setPasted(null);
    void submitMutation(store, issueBulkCreate, {
      team: teamId,
      parent: issueId,
      titles: [...pasted],
    }).then(toastIfFailed);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = title.trim();
    if (store === null || value === '') return;
    setTitle('');
    void submitMutation(store, issueCreate, { team: teamId, title: value, parent: issueId }).then(
      toastIfFailed,
    );
  };
  return (
    <div className={styles.section}>
      <h3 className={styles.heading}>
        {items.length === 0 ? 'Sub-issues' : `Sub-issues ${String(done)}/${String(items.length)}`}
      </h3>
      {items.length > 0 && (
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.id} className={styles.item}>
              <IssueLinkRow issue={item} />
            </li>
          ))}
        </ul>
      )}
      <form className={styles.row} onSubmit={submit}>
        <input
          ref={field}
          className={`${styles.control} ${styles.grow}`}
          value={title}
          aria-label="New sub-issue title"
          placeholder="New sub-issue"
          onPaste={(event) => {
            const titles = pastedTitles(event.clipboardData.getData('text/plain'));
            if (titles.length < 2) return;
            event.preventDefault();
            setPasted(titles);
          }}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
        <Button type="submit" size="sm">
          Add sub-issue
        </Button>
      </form>
      {pasted !== null && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPasted(null);
          }}
          title={`Create ${String(pasted.length)} sub-issues?`}
        >
          <ul className={styles.list}>
            {pasted.map((line, index) => (
              <li key={index} className={styles.name}>
                {line}
              </li>
            ))}
          </ul>
          <div className={styles.row}>
            <Button onClick={createAll}>Create sub-issues</Button>
            <Button
              variant="ghost"
              onClick={() => {
                setPasted(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Relations({
  issueId,
  items,
}: {
  issueId: string;
  items: readonly { id: string; kind: RelationKind; other: IssueLink }[];
}) {
  const app = useApp();
  const [kind, setKind] = useState<RelationKind>('blocked_by');
  const [text, setText] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = text.trim();
    if (store === null || value === '') return;
    const pool = app.readyStore?.pool;
    const target = (pool && findIssueId(pool, value)) ?? value;
    setText('');
    void submitMutation(store, relationCreate, { issue: issueId, type: kind, target }).then(
      toastIfFailed,
    );
  };
  return (
    <div className={styles.section}>
      <h3 className={styles.heading}>Relations</h3>
      {items.length > 0 && (
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.id} className={styles.item}>
              <span className={styles.muted}>{RELATION_LABELS[item.kind]}</span>
              <IssueLinkRow issue={item.other} />
              <IconButton
                aria-label={`Remove relation with ${item.other.identifier}`}
                size="sm"
                icon={<X />}
                onClick={() => {
                  const store = app.store;
                  if (store === null) return;
                  void submitMutation(store, relationDelete, {
                    issue: issueId,
                    type: item.kind,
                    target: item.other.id,
                  }).then(toastIfFailed);
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <form className={styles.row} onSubmit={submit}>
        <select
          className={styles.control}
          aria-label="Relation type"
          value={kind}
          onChange={(event) => {
            const next = RELATION_KINDS.find((k) => k === event.target.value);
            if (next !== undefined) setKind(next);
          }}
        >
          {RELATION_KINDS.map((k) => (
            <option key={k} value={k}>
              {RELATION_LABELS[k]}
            </option>
          ))}
        </select>
        <input
          className={`${styles.control} ${styles.grow}`}
          value={text}
          aria-label="Related issue identifier"
          placeholder="ENG-42"
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <Button type="submit" size="sm">
          Add relation
        </Button>
      </form>
    </div>
  );
}

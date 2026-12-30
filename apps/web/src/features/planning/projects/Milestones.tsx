// A project's milestones (SPEC-033 §7, AC-7): add, rename, describe, date, reorder and delete.
// Reorder by dragging, from the row's menu, or with `Alt+↑` / `Alt+↓` on the focused row.
import { uuidv7 } from '@surface/domain';
import {
  milestoneCreate,
  milestoneDelete,
  milestoneUpdate,
  type InputOf,
} from '@surface/operations';
import { IconButton, Menu, ProgressBar } from '@surface/ui';
import { Diamond, MoreHorizontal, Plus } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { useApp } from '../../../app/context.js';
import { useCommand } from '../../../shortcuts/ShortcutProvider.js';
import { submitMutation, toastIfFailed } from '../../teams/submit.js';
import { milestoneProgress } from './format.js';
import { afterFor } from './milestone-order.js';
import { DatePill } from './pills.js';
import styles from './projects.module.css';
import type { MilestoneFacts } from './types.js';

type Change = Omit<InputOf<typeof milestoneUpdate>, 'milestone'>;

export function Milestones({
  projectId,
  milestones,
}: {
  projectId: string;
  milestones: readonly MilestoneFacts[];
}) {
  const app = useApp();
  const list = useRef<HTMLUListElement>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [dragged, setDragged] = useState<string | null>(null);
  const ids = milestones.map((m) => m.id);

  const update = (milestone: string, change: Change) => {
    const store = app.store;
    if (store === null) return;
    void submitMutation(store, milestoneUpdate, { milestone, ...change }).then(toastIfFailed);
  };
  const move = (id: string, to: number) => {
    const after = afterFor(ids, id, to);
    if (after !== undefined) update(id, { after });
  };
  const remove = (milestone: string) => {
    const store = app.store;
    if (store === null) return;
    void submitMutation(store, milestoneDelete, { milestone }).then(toastIfFailed);
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = name.trim();
    if (store === null || value === '') return;
    setName('');
    void submitMutation(store, milestoneCreate, {
      id: uuidv7(),
      project: projectId,
      name: value,
    }).then(toastIfFailed);
  };

  /** The milestone whose row holds focus. */
  const focused = () =>
    list.current?.contains(document.activeElement) === true
      ? document.activeElement?.closest<HTMLElement>('[data-milestone]')?.dataset['milestone']
      : undefined;
  const when = () => focused() !== undefined;
  const step = (by: number) => {
    const id = focused();
    if (id !== undefined) move(id, ids.indexOf(id) + by);
  };
  useCommand('settings-row:move-up', () => step(-1), { when });
  useCommand('settings-row:move-down', () => step(1), { when });
  useCommand(
    'settings-row:delete',
    () => {
      const id = focused();
      if (id !== undefined) remove(id);
    },
    { when },
  );

  return (
    <section className={styles.block} aria-label="Milestones">
      {milestones.length > 0 && <h2 className={styles.blockTitle}>Milestones</h2>}
      <ul ref={list} className={styles.milestones}>
        {milestones.map((m, index) => (
          <li
            key={m.id}
            className={styles.milestone}
            data-milestone={m.id}
            data-shortcut-scope="settings-row"
            tabIndex={0}
            aria-label={m.name}
            onDragOver={(event) => {
              if (dragged !== null) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragged !== null) move(dragged, index);
              setDragged(null);
            }}
          >
            <span
              className={styles.grip}
              aria-hidden="true"
              draggable
              onDragStart={(event) => {
                setDragged(m.id);
                event.dataTransfer.setData('text/plain', m.name);
              }}
              onDragEnd={() => {
                setDragged(null);
              }}
            >
              <Diamond />
            </span>
            <div className={styles.milestoneText}>
              <input
                key={`name:${m.name}`}
                className={styles.milestoneName}
                aria-label={`Name of milestone ${m.name}`}
                maxLength={120}
                defaultValue={m.name}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (value !== '' && value !== m.name) update(m.id, { name: value });
                  else event.target.value = m.name;
                }}
              />
              <textarea
                key={`description:${m.description}`}
                className={styles.milestoneDescription}
                aria-label={`Description of milestone ${m.name}`}
                placeholder="Add a description…"
                maxLength={2000}
                rows={1}
                defaultValue={m.description}
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (value !== m.description) update(m.id, { description: value });
                }}
              />
            </div>
            <DatePill
              property="Target date"
              value={m.targetDate}
              onChange={(targetDate) => {
                update(m.id, { targetDate });
              }}
            />
            <span className={styles.milestoneProgress}>
              <ProgressBar value={m.percent} aria-label={`${m.name} completed`} />
              <span className={styles.muted}>{milestoneProgress(m)}</span>
            </span>
            <Menu
              align="end"
              trigger={
                <IconButton
                  size="sm"
                  aria-label={`Actions for milestone ${m.name}`}
                  icon={<MoreHorizontal />}
                />
              }
              items={[
                {
                  type: 'item',
                  label: 'Move up',
                  disabled: index === 0,
                  onSelect: () => move(m.id, index - 1),
                },
                {
                  type: 'item',
                  label: 'Move down',
                  disabled: index === milestones.length - 1,
                  onSelect: () => move(m.id, index + 1),
                },
                { type: 'separator' },
                { type: 'item', label: 'Delete milestone', onSelect: () => remove(m.id) },
              ]}
            />
          </li>
        ))}
      </ul>
      {adding ? (
        <form className={styles.addForm} onSubmit={add}>
          <input
            className={styles.milestoneName}
            aria-label="New milestone name"
            placeholder="Milestone name"
            maxLength={120}
            autoFocus
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setName('');
                setAdding(false);
              }
            }}
            onBlur={() => {
              if (name.trim() === '') setAdding(false);
            }}
          />
        </form>
      ) : (
        <button
          type="button"
          className={styles.addButton}
          onClick={() => {
            setAdding(true);
          }}
        >
          <Plus aria-hidden="true" />
          Milestone
        </button>
      )}
    </section>
  );
}

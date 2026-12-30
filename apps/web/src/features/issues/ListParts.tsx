// Pieces both list pages show: the delayed skeleton and the Create issue button.
import { Button, EmptyState, Skeleton, VisuallyHidden } from '@surface/ui';
import { ListTree, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useObserved } from '../../app/context.js';
import { useCommandRegistry } from '../../shortcuts/ShortcutProvider.js';
import styles from './ListParts.module.css';

/** Shows a skeleton only if the wait outlasts `ms` (design-system §4: nothing flashes). */
export function useAfter(ms: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setElapsed(true);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [ms]);
  return elapsed;
}

export function ListSkeleton() {
  const show = useAfter(150);
  return (
    <div className={styles.skeleton}>
      <VisuallyHidden>
        <p role="status">Loading…</p>
      </VisuallyHidden>
      {show &&
        [0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Skeleton key={i} shape="row" aria-hidden="true" />)}
    </div>
  );
}

/**
 * "Create issue" opens the composer (`issue:create`), prefilled from the route's team like `C`;
 * hidden while the command has no handler.
 */
export function CreateIssueButton() {
  const commands = useCommandRegistry();
  const available = useObserved(
    useCallback(() => commands.isAvailable('issue:create'), [commands]),
  );
  if (!available) return undefined;
  return (
    <Button
      variant="primary"
      shortcut="C"
      onClick={() => {
        commands.run('issue:create');
      }}
    >
      Create issue
    </Button>
  );
}

/** The header's "+ New issue", as Linear's; hidden while the command has no handler. */
export function NewIssueButton() {
  const commands = useCommandRegistry();
  const available = useObserved(
    useCallback(() => commands.isAvailable('issue:create'), [commands]),
  );
  if (!available) return undefined;
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={<Plus />}
      onClick={() => {
        commands.run('issue:create');
      }}
    >
      New issue
    </Button>
  );
}

/** A list that is empty only because its sub-issues are switched off says so (SPEC-030 §3). */
export function HiddenSubIssues({ count, onShow }: { count: number; onShow: () => void }) {
  return (
    <div className={styles.hidden}>
      <EmptyState
        icon={<ListTree />}
        title="Sub-issues are hidden"
        description={`${String(count)} ${count === 1 ? 'sub-issue is' : 'sub-issues are'} not shown here.`}
        action={<Button onClick={onShow}>Show sub-issues</Button>}
      />
    </div>
  );
}

/**
 * Whether the list is coming back after "nothing matches" on the same page (`key`). That is not an
 * arrival, so it takes no focus: the filter bar places it, or the person keeps it (SPEC-021 §3.2).
 */
export function useListReturns(key: string, unmatched: boolean): boolean {
  const [emptied, setEmptied] = useState<string | null>(null);
  if (unmatched && emptied !== key) setEmptied(key);
  return emptied === key;
}

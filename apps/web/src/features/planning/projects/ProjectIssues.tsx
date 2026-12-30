// The Issues tab: the issue list with the team lists' filter bar and display options
// (SPEC-033 §3). The display is kept while the page is open; saved views don't cover a project.
import { DEFAULT_VIEW_STATE, type ViewState } from '@surface/domain';
import { Label } from '@surface/domain/model';
import {
  DisplayOptions,
  EmptyState,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@surface/ui';
import { FolderKanban, SlidersHorizontal } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { useApp, useObserved } from '../../../app/context.js';
import { useCommand } from '../../../shortcuts/ShortcutProvider.js';
import { useFilterControls } from '../../filters/FilterBarHost.js';
import { useFilterBar } from '../../filters/filter-state.js';
import { useFilterLookups } from '../../filters/use-filter-lookups.js';
import { useNarrow } from '../../filters/use-narrow.js';
import { IssueList } from '../../issues/IssueList.js';
import { isDefaultViewState } from '../../issues/view-groups.js';
import { displayControls, type LabelGroupChoice } from '../../views/display-options-model.js';
import styles from './projects.module.css';
import { useProjectRows } from './use-project-rows.js';

export function ProjectIssues({
  projectId,
  projectName,
  teamIds,
  tabs,
  trailing,
}: {
  projectId: string;
  projectName: string;
  teamIds: readonly string[];
  tabs: ReactNode;
  trailing: ReactNode;
}) {
  const app = useApp();
  const lookups = useFilterLookups();
  const narrow = useNarrow();
  const filterBar = useFilterBar({ me: app.session?.userId ?? null, lookups, teamIds });
  const [state, setState] = useState<ViewState>(DEFAULT_VIEW_STATE);
  const [open, setOpen] = useState(false);
  const rows = useProjectRows(projectId, filterBar.passes, state);
  const count = rows.groups.reduce((sum, group) => sum + group.rows.length, 0);
  const filter = useFilterControls({ bar: filterBar, lookups, teamIds, count, narrow });
  const stored = useObserved(
    useCallback(
      (): string =>
        JSON.stringify(
          (app.readyStore?.pool.all(Label) ?? [])
            .filter((l) => l.isGroup && (l.teamId === null || teamIds.includes(l.teamId)))
            .map((l) => ({ id: l.id, name: l.name })),
        ),
      [app, teamIds],
    ),
  );
  const controls = displayControls(
    state,
    'all',
    JSON.parse(stored) as LabelGroupChoice[],
    setState,
  );
  useCommand('view:display-options', () => {
    setOpen(true);
  });
  const custom = !isDefaultViewState(state);

  return (
    <>
      <div className={styles.bar}>
        {tabs}
        <div className={styles.barActions}>
          {filter.button}
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger>
              <IconButton
                size="sm"
                className={styles.round}
                aria-label="Display options"
                icon={<SlidersHorizontal />}
              />
            </PopoverTrigger>
            <PopoverContent aria-label="Display options" align="end">
              <DisplayOptions
                {...controls}
                layout="list"
                layoutToggle={false}
                onLayoutChange={() => undefined}
                narrow={narrow}
              />
            </PopoverContent>
          </Popover>
          {trailing}
        </div>
      </div>
      {filter.bar}
      {rows.groups.length === 0 ? (
        <EmptyState
          icon={<FolderKanban />}
          title={rows.filtered ? 'No issues match these filters' : 'No issues in this project'}
          description={
            rows.filtered
              ? 'Change or clear the filters to see more.'
              : 'Set an issue’s project to see it here.'
          }
        />
      ) : (
        <IssueList
          key={JSON.stringify([state.grouping, state.subGrouping])}
          ariaLabel={`Issues in ${projectName}`}
          listKey={`project:${projectId}`}
          href={`/project/${projectId}/issues`}
          groups={rows.groups}
          {...(custom ? { columns: state.properties } : {})}
        />
      )}
    </>
  );
}

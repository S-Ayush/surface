// The issue page's `planning` slot: the sub-issues under the description (SPEC-030 §7). Cycle,
// project, milestone and the relations are in the sidebar (`PropertiesPanel`, `RelationSections`);
// parent and move to team are in the page header and its menu.
import { SubIssues } from './SubIssues.js';

export function IssuePlanning({
  issueId,
  teamId,
}: {
  readonly issueId: string;
  readonly teamId: string;
}) {
  return <SubIssues issueId={issueId} teamId={teamId} />;
}

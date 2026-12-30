// Feature components the shell mounts (shared, append-only: docs/07-plans/sessions/README.md §7).
// A feature keeps its components in `features/<feature>/` and adds one line here, so the shell
// doesn't need to change for each feature.
import { SearchHost } from '../search/SearchHost.js';
import { UndoHost } from './undo/UndoHost.js';
import type { ComponentType } from 'react';
import { AnnouncerHost } from './issues/AnnouncerHost.js';
import { IssueDeleteHost } from './issues/IssueDeleteHost.js';
import { IssueNavHost } from './issues/IssueNavHost.js';
import { IssuesHost } from './issues/IssuesHost.js';
import { IssuePickersHost } from './issues/pickers/IssuePickersHost.js';
import { TeamMenu } from './teams/TeamMenu.js';
import { TeamsHost } from './teams/TeamsHost.js';
import { ContentPrefetchHost } from './issues/ContentPrefetchHost.js';
import { ArchiveHost } from './archive/ArchiveHost.js';
import { PlanningRequestHost } from './planning/PlanningRequestHost.js';
import { InboxHost } from './inbox/InboxHost.js';

/** The team a team ⋯ menu acts on. */
export type TeamRef = { readonly id: string; readonly key: string; readonly name: string };

/**
 * Mounted once while the shell is open, on every page: dialogs and the commands that open them
 * (`useCommand`, e.g. `form:create-team`). They mount before the replica is ready, so a command
 * that needs the store says so in its `when`.
 */
export const SHELL_HOSTS: readonly ComponentType[] = [
  TeamsHost,
  AnnouncerHost,
  IssueNavHost,
  IssuesHost,
  IssuePickersHost,
  IssueDeleteHost,
  ContentPrefetchHost,
  ArchiveHost,
  PlanningRequestHost,
  UndoHost,
  SearchHost,
  InboxHost,
];

/**
 * The team ⋯ menu in the team page header (SPEC-001 §3.7: Join team / Leave team). One menu, so
 * not a list: the teams feature sets it (null until then).
 */
export const TEAM_MENU: ComponentType<{ readonly team: TeamRef }> | null = TeamMenu;

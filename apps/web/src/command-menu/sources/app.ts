// The app's own commands in the menu (command-menu.md §2 "Toggles"): the shortcut catalog's
// commands that make sense as menu rows. Each is offered while its handler is registered
// (useCommand), so a command appears exactly when its shortcut works, also while the menu is open.
import { commandTitle, type CommandId } from '../../commands/catalog.js';
import type { CommandRegistry } from '../../commands/registry.js';
import type { Command, CommandContext, CommandSource } from '../model.js';
import { shortcutsFor } from './shortcuts.js';

const MENU_COMMANDS: readonly {
  id: CommandId;
  section: Command['section'];
  keywords: readonly string[];
  /** Acts on the focused or open issue: offered only with an issue as the target (SPEC-012 §3.8). */
  issue?: true;
  /** Also works on a selection (SPEC-022 §3.5 item 6). */
  selection?: true;
  /** Works on a selection only. */
  selectionOnly?: true;
  /** Acts on the focused comment (SPEC-013 §7): offered only with a comment as the target. */
  comment?: true;
  /** Acts on the focused attachment row (SPEC-014 §7): only with an attachment as the target. */
  attachment?: true;
}[] = [
  { id: 'toggle:theme', section: 'settings', keywords: ['dark mode', 'light mode', 'appearance'] },
  { id: 'toggle:sidebar', section: 'settings', keywords: ['hide sidebar', 'show sidebar'] },
  { id: 'help:shortcuts', section: 'help', keywords: ['keyboard', 'keys', 'hotkeys'] },
  // The list context (PLAN-021 S13, SPEC-021 §3.10): offered while the filter bar's page is open.
  { id: 'filter:open', section: 'settings', keywords: ['filter', 'add filter', 'narrow'] },
  { id: 'filter:remove-all', section: 'settings', keywords: ['clear filters', 'reset filters'] },
  // The display of a list or board page (PLAN-020 S22): offered while its toolbar is mounted.
  { id: 'view:display-options', section: 'settings', keywords: ['display', 'view options'] },
  { id: 'view:save-as', section: 'settings', keywords: ['create view', 'save filters'] },
  { id: 'view:toggle-layout', section: 'settings', keywords: ['board', 'list', 'kanban'] },
  { id: 'view:reverse-order', section: 'settings', keywords: ['order', 'sort', 'ascending'] },
  { id: 'view:toggle-empty-groups', section: 'settings', keywords: ['empty columns', 'groups'] },
  // The issue commands of PLAN-012 S6. Their handlers come from the issue list or the issue page.
  { id: 'issue:rename', section: 'settings', keywords: ['title', 'edit title'], issue: true },
  { id: 'issue:favorite', section: 'settings', keywords: ['star', 'unfavorite'], issue: true },
  {
    id: 'issue:copy-id',
    section: 'settings',
    keywords: ['identifier', 'clipboard'],
    issue: true,
    selection: true,
  },
  {
    id: 'issue:copy-url',
    section: 'settings',
    keywords: ['link', 'clipboard'],
    issue: true,
    selection: true,
  },
  {
    id: 'issue:copy-create-url',
    section: 'settings',
    keywords: ['link', 'new issue', 'template', 'clipboard'],
    issue: true,
  },
  {
    id: 'issue:copy-title',
    section: 'settings',
    keywords: ['name', 'clipboard'],
    issue: true,
    selection: true,
  },
  {
    id: 'issue:copy-title-link',
    section: 'settings',
    keywords: ['markdown link'],
    issue: true,
    selection: true,
  },
  {
    id: 'issue:copy-markdown',
    section: 'settings',
    keywords: ['clipboard', 'description'],
    issue: true,
    selection: true,
  },
  {
    id: 'issue:copy-branch',
    section: 'settings',
    keywords: ['git', 'branch name', 'clipboard'],
    issue: true,
    selection: true,
  },
  {
    id: 'issue:copy-everything',
    section: 'settings',
    keywords: ['clipboard', 'description'],
    selectionOnly: true,
  },
  // Relations and moving, one issue at a time (SPEC-022 §3.11 "Gaps in the command sources").
  { id: 'issue:add-sub-issue', section: 'settings', keywords: ['child'], issue: true },
  { id: 'issue:set-parent', section: 'settings', keywords: ['sub-issue of'], issue: true },
  { id: 'issue:mark-blocking', section: 'settings', keywords: ['relation'], issue: true },
  { id: 'issue:mark-related', section: 'settings', keywords: ['relation'], issue: true },
  { id: 'issue:mark-duplicate', section: 'settings', keywords: ['relation'], issue: true },
  { id: 'issue:move-team', section: 'settings', keywords: ['team'], issue: true },
  // The comment context (SPEC-013 §7, PLAN-013 S5). Their handlers come from the comment timeline.
  { id: 'comment:copy-link', section: 'settings', keywords: ['url', 'clipboard'], comment: true },
  {
    id: 'comment:copy-markdown',
    section: 'settings',
    keywords: ['clipboard', 'text'],
    comment: true,
  },
  {
    id: 'comment:new-issue',
    section: 'settings',
    keywords: ['create issue', 'turn into issue'],
    comment: true,
  },
  // The attachment context (command-menu.md §3.3, PLAN-014 S5); Rename and Remove are operations.
  { id: 'attachment:open', section: 'settings', keywords: ['view', 'preview'], attachment: true },
  {
    id: 'attachment:download',
    section: 'settings',
    keywords: ['save file', 'file'],
    attachment: true,
  },
  {
    id: 'attachment:copy-link',
    section: 'settings',
    keywords: ['url', 'clipboard'],
    attachment: true,
  },
];

export function appSource(commands: CommandRegistry): CommandSource {
  return () =>
    MENU_COMMANDS.map(
      ({ id, section, keywords, issue, selection, selectionOnly, comment, attachment }) => {
        const kinds: readonly CommandContext['target']['kind'][] = [
          ...(issue === true ? (['issue'] as const) : []),
          ...(selection === true || selectionOnly === true ? (['issues'] as const) : []),
          ...(comment === true ? (['comment'] as const) : []),
          ...(attachment === true ? (['attachment'] as const) : []),
        ];
        const applies = (ctx: CommandContext) =>
          kinds.length === 0 || kinds.includes(ctx.target.kind);
        return {
          id,
          title: commandTitle(id),
          section,
          keywords,
          shortcuts: shortcutsFor(id),
          when: (ctx: CommandContext) => commands.isAvailable(id) && applies(ctx),
          ...(kinds.length === 0 ? {} : { appliesTo: applies }),
          run: () => commands.invoke(id),
        };
      },
    );
}

// The app's own commands in the menu (command-menu.md §2 "Toggles"): the shortcut catalog's
// commands that make sense as menu rows. Each is offered while its handler is registered
// (useCommand), so a command appears exactly when its shortcut works, also while the menu is open.
import { commandTitle, type CommandId } from '../../commands/catalog.js';
import type { CommandRegistry } from '../../commands/registry.js';
import { undoController } from '../../features/undo/runtime.js';
import type { Command, CommandContext, CommandSource } from '../model.js';
import { shortcutsFor } from './shortcuts.js';

const MENU_COMMANDS: readonly {
  id: CommandId;
  section: Command['section'];
  keywords: readonly string[];
  /** Acts on the focused or open issue: offered only with an issue as the target (SPEC-012 §3.8). */
  issue?: true;
  /** Also offered on a selection, with this title there (SPEC-022 §3.5 item 6). */
  many?: string;
  /** Offered on a selection only. */
  manyOnly?: true;
  /** Acts on the focused comment (SPEC-013 §7): offered only with a comment as the target. */
  comment?: true;
  /** Acts on the focused attachment row (SPEC-014 §7): only with an attachment as the target. */
  attachment?: true;
}[] = [
  // The undo stack: titled with the entry it would take back (SPEC-022 §3.6 item 1).
  { id: 'undo:undo', section: 'settings', keywords: ['revert', 'take back'] },
  { id: 'undo:redo', section: 'settings', keywords: ['again'] },
  // While a conflict banner is up (SPEC-045 §7).
  { id: 'content:review-merge', section: 'settings', keywords: ['conflict', 'resolve'] },
  { id: 'toggle:theme', section: 'settings', keywords: ['dark mode', 'light mode', 'appearance'] },
  { id: 'toggle:sidebar', section: 'settings', keywords: ['hide sidebar', 'show sidebar'] },
  { id: 'help:shortcuts', section: 'help', keywords: ['keyboard', 'keys', 'hotkeys'] },
  // The Inbox (SPEC-040 §7): offered while its page is open, on the focused or open row.
  { id: 'inbox:toggle-read', section: 'settings', keywords: ['inbox', 'unread', 'mark'] },
  { id: 'inbox:snooze', section: 'settings', keywords: ['inbox', 'remind later'] },
  { id: 'inbox:delete', section: 'settings', keywords: ['inbox', 'dismiss', 'remove'] },
  { id: 'inbox:read-all', section: 'settings', keywords: ['inbox', 'clear'] },
  { id: 'inbox:delete-read', section: 'settings', keywords: ['inbox', 'clean up'] },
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
  { id: 'issue:move-up', section: 'settings', keywords: ['reorder'], issue: true },
  { id: 'issue:move-down', section: 'settings', keywords: ['reorder'], issue: true },
  { id: 'issue:move-top', section: 'settings', keywords: ['reorder'], issue: true },
  { id: 'issue:move-bottom', section: 'settings', keywords: ['reorder'], issue: true },
  {
    id: 'board:move-left',
    section: 'settings',
    keywords: ['move card'],
    many: 'Move to previous column',
    issue: true,
  },
  {
    id: 'board:move-right',
    section: 'settings',
    keywords: ['move card'],
    many: 'Move to next column',
    issue: true,
  },
  { id: 'issue:rename', section: 'settings', keywords: ['title', 'edit title'], issue: true },
  { id: 'issue:favorite', section: 'settings', keywords: ['star', 'unfavorite'], issue: true },
  {
    id: 'issue:copy-id',
    section: 'settings',
    keywords: ['identifier', 'clipboard'],
    many: 'Copy IDs',
    issue: true,
  },
  {
    id: 'issue:copy-url',
    section: 'settings',
    keywords: ['link', 'clipboard'],
    many: 'Copy URLs',
    issue: true,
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
    many: 'Copy titles',
    issue: true,
  },
  {
    id: 'issue:copy-title-link',
    section: 'settings',
    keywords: ['markdown link'],
    many: 'Copy titles as links',
    issue: true,
  },
  {
    id: 'issue:copy-markdown',
    section: 'settings',
    keywords: ['clipboard', 'description'],
    many: 'Copy issues as Markdown',
    issue: true,
  },
  {
    id: 'issue:copy-branch',
    section: 'settings',
    keywords: ['git', 'branch name', 'clipboard'],
    many: 'Copy git branch names',
    issue: true,
  },
  {
    id: 'issue:copy-everything',
    section: 'settings',
    keywords: ['clipboard', 'description'],
    manyOnly: true,
  },
  // The one "Create related" command with no property command (link-commands.ts has the others).
  { id: 'issue:add-sub-issue', section: 'settings', keywords: ['child'], issue: true },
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

/** "Undo set priority of ENG-42 to High" for the undo commands; the catalog's title otherwise. */
function entryTitle(id: CommandId): string {
  const entry =
    id === 'undo:undo'
      ? undoController.nextUndo()
      : id === 'undo:redo'
        ? undoController.nextRedo()
        : undefined;
  return entry === undefined ? commandTitle(id) : `${commandTitle(id)} ${entry.label}`;
}

export function appSource(commands: CommandRegistry): CommandSource {
  return (current) =>
    MENU_COMMANDS.map(({ id, section, keywords, issue, comment, attachment, many, manyOnly }) => {
      const kind =
        issue === true
          ? 'issue'
          : comment === true
            ? 'comment'
            : attachment === true
              ? 'attachment'
              : undefined;
      const onSelection = many !== undefined || manyOnly === true;
      const fits = (ctx: CommandContext) =>
        manyOnly === true
          ? ctx.target.kind === 'issues'
          : kind === undefined ||
            ctx.target.kind === kind ||
            (onSelection && ctx.target.kind === 'issues');
      return {
        id,
        title: many !== undefined && current.target.kind === 'issues' ? many : entryTitle(id),
        section,
        keywords,
        shortcuts: shortcutsFor(id),
        when: (ctx: CommandContext) => commands.isAvailable(id) && fits(ctx),
        ...(kind === undefined && manyOnly !== true ? {} : { appliesTo: fits }),
        run: () => commands.invoke(id),
      };
    });
}

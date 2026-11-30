// Commands that shortcuts trigger (SPEC-005 §5 "Bindings are commands", shortcuts.md rule 6). Ids
// follow SPEC-005 §4.1 ("nav:…", "toggle:…"). The command menu (PLAN-005 S6) lists the same ids;
// whoever implements a command registers its handler (commands/registry.ts), and until then its
// shortcut is a no-op with a "not available here" hint.
export const COMMANDS = {
  'ui:command-menu': { title: 'Open command menu' },
  'help:shortcuts': { title: 'Keyboard shortcuts' },
  'toggle:sidebar': { title: 'Toggle sidebar' },
  'nav:settings': { title: 'Go to settings' },
  'toggle:theme': { title: 'Toggle light and dark theme' },
  'ui:escape': { title: 'Close, or clear the selection' },
  'ui:focus-notifications': { title: 'Focus notifications' },
  'nav:open-team': { title: 'Open team…' },
  'ui:submit-dialog': { title: 'Submit the dialog' },
  // The M1 key map (SPEC-012 §3.6). A command with no handler yet is simply unavailable.
  'issue:create': { title: 'Create issue' },
  'nav:team-issues': { title: 'Go to team issues' },
  'nav:my-issues': { title: 'Go to my issues' },
  'nav:drafts': { title: 'Go to drafts' },
  'nav:team-archive': { title: 'Go to team archive' },
  'nav:team-1': { title: 'Go to issues of team 1' },
  'nav:team-2': { title: 'Go to issues of team 2' },
  'nav:team-3': { title: 'Go to issues of team 3' },
  'nav:team-4': { title: 'Go to issues of team 4' },
  'nav:team-5': { title: 'Go to issues of team 5' },
  'nav:team-6': { title: 'Go to issues of team 6' },
  'nav:team-7': { title: 'Go to issues of team 7' },
  'nav:team-8': { title: 'Go to issues of team 8' },
  'nav:team-9': { title: 'Go to issues of team 9' },
  'issue:restore-last-deleted': { title: 'Restore the issue you just deleted' },
  'list:next': { title: 'Next issue' },
  'list:previous': { title: 'Previous issue' },
  'list:open': { title: 'Open issue' },
  'list:toggle-group': { title: 'Collapse or expand group' },
  'list:toggle-all-groups': { title: 'Collapse or expand all groups' },
  'issue:status': { title: 'Change status…' },
  'issue:priority': { title: 'Set priority…' },
  'issue:assignee': { title: 'Assign…' },
  'issue:labels': { title: 'Labels…' },
  'issue:estimate': { title: 'Set estimate…' },
  'issue:due-date': { title: 'Set due date…' },
  'issue:remove-due-date': { title: 'Remove due date' },
  'issue:assign-to-me': { title: 'Assign to me' },
  'issue:rename': { title: 'Rename issue' },
  'issue:copy-id': { title: 'Copy ID' },
  'issue:copy-url': { title: 'Copy URL' },
  'issue:copy-branch': { title: 'Copy git branch name' },
  'issue:copy-title': { title: 'Copy title' },
  'issue:copy-title-link': { title: 'Copy title as link' },
  'issue:copy-markdown': { title: 'Copy issue as Markdown' },
  // SPEC-023 §3.9 item 6: `Mod+K` only, no key.
  'issue:copy-create-url': { title: 'Copy pre-filled create issue URL' },
  'issue:delete': { title: 'Delete issue' },
  'issue:restore': { title: 'Restore issue' },
  // The Permanently delete confirm (SPEC-015 §3.4, D14); PLAN-015 S4 registers its handler.
  'issue:purge': { title: 'Permanently delete…' },
  'issue-page:next': { title: 'Next issue in the list' },
  'issue-page:previous': { title: 'Previous issue in the list' },
  'issue-page:save-description': { title: 'Save description now' },
  'issue-page:comment': { title: 'Comment on issue' },
  'issue-page:focus-description': { title: 'Focus description' },
  'issue-page:attach-file': { title: 'Attach file' },
  'issue-page:link-url': { title: 'Link any URL to issue…' },
  'comment:reply': { title: 'Reply to comment' },
  'comment:send': { title: 'Send comment' },
  // The comment-context operations' menu entries (SPEC-013 §6.1); their handlers are PLAN-013 S5's.
  'comment:edit': { title: 'Edit comment' },
  'comment:delete': { title: 'Delete comment' },
  'comment:resolve': { title: 'Resolve thread' },
  'comment:reopen': { title: 'Reopen thread' },
  // The rest of the `comment` context's menu (SPEC-013 §7): copies of the focused comment.
  'comment:copy-link': { title: 'Copy link to comment' },
  'comment:copy-markdown': { title: 'Copy content as Markdown' },
  // SPEC-013 §3.3: the composer with the focused comment's body (PLAN-011 S6).
  'comment:new-issue': { title: 'New issue from comment…' },
  // PLAN-013 S4: "Add reaction…" (contexts comment and issue); S5 registers the handler.
  'reaction:add': { title: 'Add reaction…' },
  // The `attachment` context (SPEC-014 §7, command-menu.md §3.3; PLAN-014 S5): the focused row.
  'attachment:open': { title: 'Open attachment' },
  'attachment:download': { title: 'Download attachment' },
  'attachment:copy-link': { title: 'Copy link to attachment' },
  'attachment:rename': { title: 'Rename attachment…' },
  'attachment:remove': { title: 'Remove attachment' },
  // The image viewer (SPEC-014 §7): ← and → between the issue's image attachments.
  'viewer:previous': { title: 'Previous image' },
  'viewer:next': { title: 'Next image' },
  'editor:bold': { title: 'Bold' },
  'editor:italic': { title: 'Italic' },
  'editor:underline': { title: 'Underline' },
  'editor:code': { title: 'Inline code' },
  'editor:strikethrough': { title: 'Strikethrough' },
  'editor:link': { title: 'Add or edit link' },
  'editor:blockquote': { title: 'Blockquote' },
  'editor:paragraph': { title: 'Regular text' },
  'editor:heading-1': { title: 'Heading 1' },
  'editor:heading-2': { title: 'Heading 2' },
  'editor:heading-3': { title: 'Heading 3' },
  'editor:heading-4': { title: 'Heading 4' },
  'editor:checklist': { title: 'Checklist' },
  'editor:bulleted-list': { title: 'Bulleted list' },
  'editor:numbered-list': { title: 'Numbered list' },
  'editor:toggle-checklist-item': { title: 'Toggle checklist item' },
  'editor:code-block': { title: 'Code block' },
  'editor:move-block-up': { title: 'Move block up' },
  'editor:move-block-down': { title: 'Move block down' },
  'editor:undo': { title: 'Undo' },
  'editor:redo': { title: 'Redo' },
  'settings-row:edit': { title: 'Edit row' },
  'settings-row:edit-name': { title: 'Edit row name' },
  'settings-row:move-up': { title: 'Move row up' },
  'settings-row:move-down': { title: 'Move row down' },
  'settings-row:delete': { title: 'Delete row' },
  // Implemented by the teams feature's host (features/hosts.ts); the sidebar "+" runs it too.
  'form:create-team': { title: 'Create team…' },
  // PLAN-021 S13: the filter menu and the filter bar's keys (SPEC-021 §3.9, §3.10).
  'filter:open': { title: 'Filter…' },
  'filter:remove-all': { title: 'Remove all filters' },
  'filter-bar:previous': { title: 'Previous filter part' },
  'filter-bar:next': { title: 'Next filter part' },
  'filter-bar:first': { title: 'First filter part' },
  'filter-bar:last': { title: 'Last filter part' },
  'filter-bar:open': { title: 'Open filter part' },
  'filter-bar:remove': { title: 'Remove focused filter' },
} as const satisfies Record<string, { readonly title: string }>;

export type CommandId = keyof typeof COMMANDS;

/** Narrows a string to a command id (for tests and tools that walk the catalog). */
export const isCommandId = (value: string): value is CommandId =>
  Object.prototype.hasOwnProperty.call(COMMANDS, value);

export function commandTitle(id: CommandId): string {
  return COMMANDS[id].title;
}

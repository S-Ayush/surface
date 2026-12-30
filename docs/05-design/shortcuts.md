# Surface: Keyboard Shortcut Map & Registry

> _2026-12-16:_ the M3 shortcuts below are specified in [SPEC-030](../06-specs/SPEC-030-sub-issues-relations.md) to [SPEC-034](../06-specs/SPEC-034-project-views-planning-navigation.md). Built: `G` `C`, `G` `P` and `O` `P` (SPEC-034 §3), and `Shift+P` / `Shift+C` for the project and cycle pickers (SPEC-034 §7). The issue-level M3 keys `Mod+Shift+P` (set parent), `Mod+Shift+O` (add sub-issue), `M` then `B` / `R` / `D` (blocking, related, duplicate of) and `Mod+Shift+M` (move to team) are built (SPEC-030 §3, SPEC-031 §3), for one issue at a time; on a selection they are not built.

Status: **Draft v0.1** · Date: 2026-11-06 · M1 keys changed 2026-11-12 (M1 gate, SPEC-012 §3.6) · M2 keys changed 2026-11-30 (M2 gate, SPEC-020 to SPEC-023) · Implements: FR-NAV-03, NFR-18 · Engine: [SPEC-005 §5](../06-specs/SPEC-005-app-shell-command-menu-shortcuts.md)

---

## 1. Registry model

Every shortcut is declared **once**, in `apps/web/src/shortcuts/registry.ts`:

```ts
shortcut({
  id: 'issue.setPriority',
  keys: ['P'], // single key, "Mod+K", or sequence ["G","I"]
  scope: 'issue', // where it is active (see §2)
  command: 'issue.setPriority', // command-menu command it triggers
  group: 'Issue actions', // for the ? help overlay
  milestone: 'M1',
});
```

**Rules**

1. **`Mod`** = ⌘ on macOS, Ctrl on Windows and Linux. Never hard-code Cmd or Ctrl. _Added (SPEC-012 §4.2):_ a chord may say **`Ctrl`**, the literal Control key on every platform, for the few Linear keys that use it (`Ctrl+Shift+1…9`, `Ctrl+M`, `Ctrl+Shift+I`, `Ctrl+L`). A binding may be limited to one platform (`platform: 'mac'`), and the registry and the `?` overlay show it only there.
2. **Inside text inputs and the editor,** only `Mod+…` combinations and `Esc` fire. Single-letter shortcuts are disabled while typing, except bindings marked `whileTyping: false`, which never fire while typing (`Mod+Backspace`, `Mod+Z` and the other text-editing chords: the registry refuses to load if one of them lacks the flag). The same applies to `global` bindings while an overlay is open (SPEC-005 §5, added 2026-11-07). _Changed (SPEC-012 §4.2)._
3. **Sequences** (`G` then `I`) must be completed within 1 s. The first key shows a small hint toast ("G… I: Inbox, M: My issues…").
4. **Scope resolution:** the most specific active scope wins (modal, then picker, then focused component scope, then page scope, then global).
5. **Conflicts:** a CI test fails if two shortcuts in overlapping scopes share keys, or if one's keys begin another's (`G` against `G S`). A binding that deliberately overrides one in a less specific scope names it in `shadows` (E1: the editor's `Mod+K`; M2: `Mod+/` in the command menu over the global help, SPEC-023 §3.1 item 7). The browser and OS reserved list (`Mod+T`, `Mod+W`, `Mod+N`, `Mod+Q`, `Mod+L`, `Mod+R`, `Mod+Shift+T`, `Mod+Tab`, `F5`, `F11`, `F12`) is blocked.
6. **Every shortcut maps to a command-menu command,** so everything a shortcut does is also discoverable through `Cmd+K`.
7. **Not user-rebindable in v1.** The registry design allows it later.

## 2. Scopes

| Scope              | Active when                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `global`           | Always (except while typing, per rule 2)                                                                                 |
| `list`             | An issue list or board has focus. _M2:_ also the Search page's results and a profile's issue lists (SPEC-023 §3.2, §3.7) |
| `issue`            | An issue is focused or selected in a list, open on its page, or in peek                                                  |
| `inbox`            | The Inbox is the current page                                                                                            |
| `triage`           | The Triage page, or a triage issue is focused                                                                            |
| `editor`           | The rich-text editor has focus                                                                                           |
| `issue-page`       | The issue page is the current page (page scope; M1, SPEC-012)                                                            |
| `comment`          | A comment card, or something inside it, has focus (component scope; M1, SPEC-012, SPEC-013)                              |
| `settings-row`     | A row of a settings list (statuses, labels) has focus (component scope; M1, SPEC-010, SPEC-012)                          |
| `filter-bar`       | Focus is inside a filter bar's toolbar (component scope; _M2_, SPEC-021 §3.2 item 5)                                     |
| `search-query`     | The Search page's query field has focus (component scope; _M2_, SPEC-023 §3.2)                                           |
| `modal` / `picker` | An overlay is open (captures navigation keys)                                                                            |

**Order, most specific first:** overlays (`modal`, `picker`), then `editor`, `comment`, `settings-row`, `filter-bar` and `search-query`, then `list` and `issue`, then page scopes (`issue-page`, `inbox`, `triage`), then `global`. The conflict test's overlap and specificity tables gain `issue-page` with `issue`, `editor` and `comment`, and `comment` with `issue` and `editor`. _Added (M4, SPEC-040):_ `issue-page` and `inbox` are active together when an issue is open beside the Inbox list. _Added (M2, SPEC-021, SPEC-023):_ `filter-bar` and `search-query` are component scopes like `comment`. A `search-query` binding runs before the global `Esc` chain (§3.11), and the conflict test's tables gain `filter-bar` in the specificity table only: the bar sits beside the list, never inside its element, so the two scopes are never active together and `F` (in `list`) and the bar's arrows, Home, End, Enter, Backspace and Delete cannot meet (_as built, PLAN-021 S13_). `search-query` gains `list` and `global` in the overlap table. There are no `trash` or `archive` scopes: the rows of the team archive and Recently deleted pages set `list` and `issue` like any issue row, and commands that don't apply to an archived or deleted issue are unavailable (SPEC-012 §3.8, SPEC-015).

## 3. Shortcut map

The **M** column is the milestone in which a shortcut ships. Shortcuts arrive with their feature.

### 3.1 Global

| Keys                        | Action                                                                                                                                                                                                                                                                | M       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `Mod+K`                     | Open command menu                                                                                                                                                                                                                                                     | M0      |
| `/`                         | Search page (`/search`; SPEC-023 §3.2). Not while typing: in the editor, `/` at the start of a line keeps opening the slash menu                                                                                                                                      | M2      |
| `C`                         | Create issue (context-prefilled)                                                                                                                                                                                                                                      | M1      |
| `Alt+C`                     | Create issue from template                                                                                                                                                                                                                                            | M4      |
| `?` / `Mod+/`               | Keyboard shortcut help (`Mod+/` is Linear's second key). `Mod+/` is help only when the command menu is closed                                                                                                                                                         | M0 / M1 |
| `Mod+/` (command menu open) | Advanced search: open the Search page with the menu's query. Shadows the global help `Mod+/` while the menu is open (SPEC-023 §3.1 item 7)                                                                                                                            | M2      |
| `[`                         | Toggle sidebar                                                                                                                                                                                                                                                        | M0      |
| `Mod+Z` / `Mod+Shift+Z`     | Undo / redo the newest entry of this tab's undo stack (SPEC-022 §3.6). Not while typing: in a text field or the editor the keys undo text. _In M1 `Mod+Z` only restored the last deleted issue; a delete is now an ordinary entry of the stack._ `Mod+Y` is not bound | M2      |
| `Mod+,`                     | Settings                                                                                                                                                                                                                                                              | M0      |
| `Alt+Shift+T`               | Toggle light/dark theme                                                                                                                                                                                                                                               | M0      |
| `Esc`                       | Close, step back or clear: the first step of the chain in §3.11 that applies (overlay, then in M2 peek, selection and the page's step)                                                                                                                                | M0 / M2 |
| `F8`                        | Focus notifications (the toast region; handled by the component, listed in help). Added 2026-11-07, PLAN-005 S3/S5                                                                                                                                                    | M0      |

### 3.2 Navigation (`G` then …)

| Keys             | Go to                                                                                                                                                                                                         | M   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `G` `I`          | Inbox                                                                                                                                                                                                         | M4  |
| `G` `M`          | My issues (opens Assigned)                                                                                                                                                                                    | M1  |
| `G` `D`          | Drafts (also "Go to Drafts" in `Mod+K`, command-menu §2)                                                                                                                                                      | M1  |
| `G` `T`          | Team triage                                                                                                                                                                                                   | M4  |
| `G` `A`          | Team active issues (`/team/:key/active`; the current team, by the `G` `E` rule; SPEC-021 §3.1)                                                                                                                | M2  |
| `G` `B`          | Team backlog (`/team/:key/backlog`; same team rule)                                                                                                                                                           | M2  |
| `G` `E`          | All issues of the current team (route team, else home team, else first member team)                                                                                                                           | M1  |
| `G` `C`          | Current cycle                                                                                                                                                                                                 | M3  |
| `G` `P`          | Projects                                                                                                                                                                                                      | M3  |
| `G` `U`          | Views (the workspace Views page, `/views`; SPEC-021 D7). `G` `V` stays reserved for Linear's current cycle (§3.9)                                                                                             | M2  |
| `G` `N`          | Initiatives                                                                                                                                                                                                   | M5  |
| `G` `S`          | Settings                                                                                                                                                                                                      | M0  |
| `G` `X`          | Team archive of the current team (same team rule as `G` `E`; Recently deleted is inside it)                                                                                                                   | M1  |
| `O` `F`          | Open favorite…                                                                                                                                                                                                | M2  |
| `O` `V`          | Open view…                                                                                                                                                                                                    | M2  |
| `O` `I`          | Open issue…: the command menu in issue mode (`i `), recent issues first (SPEC-023 §3.11)                                                                                                                      | M2  |
| `O` `U`          | Open user…: the command menu in people mode (`u `)                                                                                                                                                            | M2  |
| `O` `T`          | Open team…                                                                                                                                                                                                    | M0  |
| `O` `P`          | Open project…                                                                                                                                                                                                 | M3  |
| `Ctrl+Shift+1…9` | Issues of team 1–9 in the user's own team order in the sidebar (SPEC-021 §3.12; literal Control on every platform; matched on `Digit1`…`Digit9`. It replaced `Alt+1…9`, which Firefox on Linux uses for tabs) | M1  |

### 3.3 Lists & boards (`list` scope)

| Keys                                                   | Action                                                                                                                                  | M                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `J` / `↓`, `K` / `↑`                                   | Next / previous row. On a board: within the column                                                                                      | M1                              |
| `←` / `→` (board)                                      | Focus the nearest card in the previous / next visible column (SPEC-020 §3.5 item 7)                                                     | M2                              |
| `Enter`                                                | Open the focused issue                                                                                                                  | M1                              |
| `Space`                                                | Peek (SPEC-022 §3.8): toggle; hold for temporary. Focus moves to the hovered row first                                                  | M2                              |
| `X`                                                    | Toggle selection of the focused row                                                                                                     | M2                              |
| `Shift+X`                                              | Select from the anchor to the focused row                                                                                               | M2                              |
| `Shift+J` / `Shift+K`, `Shift+↓` / `Shift+↑`           | Extend the selection down / up                                                                                                          | M2                              |
| `Mod+A`                                                | Select all in view. Not while typing                                                                                                    | M2                              |
| `Mod+Alt+A`                                            | Select the focused row's group (matched on `KeyA`). Not while typing                                                                    | M2                              |
| `Mod+B`                                                | Toggle list / board. Not while typing (`whileTyping: false`: in the editor `Mod+B` is bold). Not offered below 768 px                   | M2                              |
| `Shift+V`                                              | Display options                                                                                                                         | M2                              |
| `F`                                                    | Open the filter menu                                                                                                                    | M2                              |
| `Alt+V`                                                | Save as view (needs at least one filter chip)                                                                                           | M2                              |
| `T` (on a focused group, sub-group or swimlane header) | Collapse or expand it                                                                                                                   | M1 (sub-group and swimlane: M2) |
| `Alt+T`                                                | Collapse or expand all groups                                                                                                           | M1                              |
| `Alt+↑` / `Alt+↓`                                      | Move the issue up / down one position in its group (manual order; one issue, never a selection)                                         | M2                              |
| `Alt+Shift+↑` / `Alt+Shift+↓`                          | Move the issue to the top / bottom of its group (manual order; one issue)                                                               | M2                              |
| `Alt+←` / `Alt+→` (board)                              | Move the card, or the selection as a block, to the previous / next visible column. _Changed (SPEC-020 §3.11): was `Mod+Shift+←` / `→`._ | M2                              |

_M2 (SPEC-020 §3.11, SPEC-022 §3.10):_ the `Alt` chords and `Mod+B`, `Mod+A` and `Mod+Alt+A` are `whileTyping: false`, and the `Alt` chords match on `event.code`, so macOS Option never changes them. With several issues selected, `Alt+↑` / `Alt+↓` and `Alt+Shift+↑` / `Alt+Shift+↓` are unavailable ("Move one issue at a time."). `Alt+↑` / `Alt+↓` are also bound in the `editor` scope, which is more specific and lists the `list` ids in its `shadows`, and in the `settings-row` scope, which is never active with `list`.

### 3.4 Issue actions (`issue` scope: focused, selected, or open)

| Keys                     | Action                                                                                                                                                           | M   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `S`                      | Set status                                                                                                                                                       | M1  |
| `P`                      | Set priority (then `0–4` inside the picker)                                                                                                                      | M1  |
| `A`                      | Assign…                                                                                                                                                          | M1  |
| `I`                      | Assign to me                                                                                                                                                     | M1  |
| `L`                      | Labels                                                                                                                                                           | M1  |
| `Shift+E`                | Estimate                                                                                                                                                         | M1  |
| `Shift+D`                | Due date                                                                                                                                                         | M1  |
| `Mod+Shift+D`            | Remove the due date                                                                                                                                              | M1  |
| `Shift+P`                | Project                                                                                                                                                          | M3  |
| `Shift+C`                | Cycle                                                                                                                                                            | M3  |
| `Mod+Shift+P`            | Set parent                                                                                                                                                       | M3  |
| `Mod+Shift+O`            | Create sub-issues                                                                                                                                                | M3  |
| `M` then `B` / `R` / `D` | Mark as blocking / related / duplicate of…                                                                                                                       | M3  |
| `Mod+Shift+M`            | Move to team…                                                                                                                                                    | M3  |
| `Mod+.`                  | Copy ID                                                                                                                                                          | M1  |
| `Mod+Shift+,`            | Copy URL (matched on `Comma`)                                                                                                                                    | M1  |
| `Mod+Shift+.`            | Copy git branch name (matched on `Period`)                                                                                                                       | M1  |
| `Mod+Shift+'`            | Copy title (matched on `Quote`)                                                                                                                                  | M1  |
| `Mod+Alt+C`              | Copy issue as Markdown (matched on `KeyC`)                                                                                                                       | M1  |
| `Shift+R`                | Rename (focus the title; on a list, open the issue with the title in edit mode)                                                                                  | M1  |
| `Mod+Backspace`          | Delete: opens a confirm dialog. Not while typing                                                                                                                 | M1  |
| `#`                      | Restore the issue. Only on an archived issue, or a deleted one before its `purgeAfter` (SPEC-015 §3.4); on an archive row or an archived or deleted issue's page | M1  |
| `Shift+S`                | Subscribe / unsubscribe                                                                                                                                          | M4  |
| `Alt+F`                  | Add or remove the focused or open issue as a favorite. Never the selection (SPEC-021 §3.7 item 2)                                                                | M2  |

### 3.4a Issue page (`issue-page` scope)

| Keys           | Action                                                                                                                                                                  | M   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `J` / `K`      | Next / previous issue of the source list                                                                                                                                | M1  |
| `Mod+Enter`    | Save the description now                                                                                                                                                | M1  |
| `Ctrl+M`       | Comment on the issue: focus the comment box, saving the description first (macOS only)                                                                                  | M1  |
| `Ctrl+Shift+I` | Focus the description (macOS only)                                                                                                                                      | M1  |
| `Mod+Shift+U`  | Attach file                                                                                                                                                             | M1  |
| `Ctrl+L`       | Link any URL to the issue (macOS only: on Windows and Linux `Ctrl+L` is the browser's address bar, so it is unbound there; the command stays in the ⋯ menu and `Mod+K`) | M1  |

`Ctrl+M` and `Ctrl+Shift+I` are macOS only because the browser owns them elsewhere (Firefox mute tab, DevTools). `Esc` on the issue page goes back to the source list as the page's step of the `Esc` chain (§3.11).

### 3.4b Comments (`comment` scope)

| Keys                  | Action                                                                                                      | M   |
| --------------------- | ----------------------------------------------------------------------------------------------------------- | --- |
| `R`                   | Reply to the focused comment                                                                                | M1  |
| `Enter` / `Mod+Enter` | Send the comment, reply or edit in this box (`Shift+Enter` is a new line; shadows `issue-page` `Mod+Enter`) | M1  |

_As built (PLAN-013 S5, 2026-11-16; SPEC-013 D28):_ the `Enter` binding is `quiet`, so `Enter` on a link, a checklist box or a button inside a comment keeps its own action, and only a text field sends. When its command is unavailable, a quiet binding lets the key through to the page and shows no "not available here" hint.

Linear lists no keys to move through comments, edit or delete one, so Surface has none: those run from the comment menu.

### 3.4c Settings lists (`settings-row` scope)

| Keys              | Action                                                           | M   |
| ----------------- | ---------------------------------------------------------------- | --- |
| `Enter`           | Edit the focused row                                             | M1  |
| `E`               | Edit the label name (labels page)                                | M1  |
| `Alt+↑` / `Alt+↓` | Reorder: move one position (statuses; never leaves the category) | M1  |
| `Mod+Backspace`   | Delete (opens a confirm dialog). Not while typing                | M1  |

### 3.4d Search page query (`search-query` scope, M2)

| Keys  | Action                                                                                                                  | M   |
| ----- | ----------------------------------------------------------------------------------------------------------------------- | --- |
| `↓`   | From the query field, focus the first result (works while typing)                                                       | M2  |
| `Esc` | With text in the query: clear it. In an empty query it does nothing more, and the page never goes back on `Esc` (§3.11) | M2  |

### 3.4e Filter bar (`filter-bar` scope, M2)

| Keys                   | Action                           | M   |
| ---------------------- | -------------------------------- | --- |
| `←` / `→`              | Move between the parts of a chip | M2  |
| `Home` / `End`         | First / last part                | M2  |
| `Enter`                | Open the focused part            | M2  |
| `Backspace` / `Delete` | Remove the focused chip          | M2  |

`F` (§3.3) adds a filter, and `Tab` moves into the bar (SPEC-021 §3.2 item 5).

### 3.5 Inbox (`inbox` scope)

| Keys              | Action                       | M   |
| ----------------- | ---------------------------- | --- |
| `J` / `K`         | Next / previous notification | M4  |
| `U`               | Mark read / unread           | M4  |
| `Alt+U`           | Mark all read                | M4  |
| `H`               | Snooze…                      | M4  |
| `Backspace`       | Delete notification          | M4  |
| `Shift+Backspace` | Delete all read              | M4  |
| `Enter`           | Open the issue page          | M4  |

Beside the list, the open issue keeps the `issue` keys and the issue page's `Mod+Enter`, `Ctrl+M`, `Ctrl+Shift+I`, `Mod+Shift+U` and `Ctrl+L`. `J` and `K` move in the list: they are more specific than the page's own, which have nowhere to step there.

### 3.6 Triage (`triage` scope)

| Keys | Action             | M   |
| ---- | ------------------ | --- |
| `1`  | Accept             | M4  |
| `2`  | Decline            | M4  |
| `3`  | Mark as duplicate… | M4  |
| `H`  | Snooze…            | M4  |

### 3.7 Editor (`editor` scope)

| Keys                                  | Action                                                                                     | M   |
| ------------------------------------- | ------------------------------------------------------------------------------------------ | --- |
| `Mod+B` / `Mod+I` / `Mod+U` / `Mod+E` | Bold / italic / underline / inline code (the editor handles them)                          | M1  |
| `Mod+Shift+X`                         | Strikethrough                                                                              | M1  |
| `Mod+Alt+0` / `Mod+Alt+1…4`           | Regular text / heading 1–4 (matched on `Digit`)                                            | M1  |
| `Mod+Shift+7` / `8` / `9`             | Checklist / bulleted list / numbered list (matched on `Digit7`…`9`)                        | M1  |
| `Alt+Shift+.`                         | Blockquote (matched on `Period`)                                                           | M1  |
| `Mod+Shift+\`                         | Code block (matched on `Backslash`)                                                        | M1  |
| `Mod+Enter`                           | In a checklist item only: toggle it. Elsewhere it falls through to `issue-page` or `modal` | M1  |
| `Alt+↑` / `Alt+↓`                     | Move the block up / down (the editor handles it)                                           | M1  |
| `Mod+Z` / `Mod+Shift+Z`               | Undo / redo text (the editor handles them; the global `Mod+Z` doesn't fire here)           | M1  |
| `Mod+K` (with a selection)            | Add or edit a link. (Without a selection, the command menu opens: the E1 shadow.)          | M1  |
| `/` (at line start)                   | Slash commands                                                                             | M1  |
| `@`                                   | Mention a person                                                                           | M4  |
| `Alt+Enter` (beside a chip)           | Open what the chip names, in a description (the editor handles it)                         | M4  |
| `Esc`                                 | Leave the editor (focus returns to the page)                                               | M1  |

`Mod+Shift+U` is one `issue-page` binding (§3.4a): with focus in the description or a comment box it inserts the file inline; elsewhere it adds an attachment. Shortcuts that include `Alt`, a digit, or `Shift` with a non-letter match on the physical key (`event.code`; SPEC-005 E3).

### 3.8 Pickers & modals

| Keys        | Action                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------- |
| `↑` / `↓`   | Move                                                                                        |
| `Enter`     | Choose / apply                                                                              |
| `Space`     | Toggle (multi-select)                                                                       |
| `0–9`       | Quick choose (where shown)                                                                  |
| `Mod+Enter` | Submit the modal (create issue, save)                                                       |
| `Esc`       | Close (asks before discarding dirty content)                                                |
| `←` / `→`   | Previous / next image, in the image viewer (the issue's image attachments, SPEC-014 §7; M1) |

_M2:_ the Advanced filter builder has its own keys while it is open (rows, parts, `Space` for All of / Any of, `Mod+Enter` to apply, `Esc` to cancel; SPEC-021 §3.11 item 7). They belong to that popover, not to the registry's page scopes.

### 3.9 Reserved keys

Linear's keys for commands Surface doesn't have yet. Nothing else is bound to them, so they are free when the command arrives (SPEC-012 §3.6). _M2 (2026-11-30):_ the keys of SPEC-020 to SPEC-023 left this list and are bound in §3.1 to §3.4e. Where a row above gives a different key for the same command, the reserved key below is the one to use when the command arrives, and that row changes with it.

- **Navigation:** `G` `T` triage (M4), `G` `C` cycles, `G` `V` current cycle, `G` `W` upcoming cycle, `G` `P` projects, `G` `N` initiatives, `G` `R` reviews, `O` `T` open team, `O` `P`, `O` `C`, `O` `D`, `O` `N`, `O` `W` switch workspace, `]` right sidebar, `Mod+Alt+O` open the link from the last toast, `Mod+Alt+X` dismiss all toasts, `Alt+Shift+Q` log out.
- **Issues:** `V` new issue full screen, `Alt+C` new from template, `Ctrl+Alt+Shift+T` apply template, `Shift+H` remind, `Mod+Shift+S` manage subscribers, `M` `X` / `M` `M` relations, `Mod+Alt+P` copy as prompt, `Shift+M` milestone, `Mod+Shift+↑` open parent, `Mod+Shift+↓` open sub-issue, `Ctrl+Shift+L` toggle links.
- **Lists:** `Mod+Shift+C` copy page URL, `Alt+Shift+F`, `Shift+F`.
- **Editor:** `Mod+Shift+6` collapsible, `Mod+Shift+Enter` toggle nested checklist, `Alt+F10`, `Shift+F10`. `Shift+F10` is otherwise the browser's context-menu key, which fires a `contextmenu` event that Surface handles like a right-click (SPEC-022 §3.5): it is never bound.

### 3.10 Not bound in M1, on purpose

- `Enter` on a group header: `T` toggles it.
- `Mod+Z` in a text field or the editor: it undoes text. Outside text it undoes the newest entry of the undo stack (M2, SPEC-022 §3.6; in M1 it restored only the last issue you deleted). `Mod+Y` (Windows redo) is not bound: Linear documents `Mod+Shift+Z` only, and `Mod+Y` is a browser key in some browsers.
- Permanent delete: no chord. It runs only from a deleted issue's page (its ⋯ menu) or "Permanently delete…" in `Mod+K`, for Admins, in a confirm dialog (SPEC-015 §3.4). The archive page's rows have Copy › and Restore only. There is also no archive, unarchive or purge binding.
- `Ctrl+L`, `Ctrl+M` and `Ctrl+Shift+I` on Windows and Linux, where the browser owns them. Their commands run from the ⋯ menu and `Mod+K`.
- `Mod+Shift+D` is also a browser key ("Bookmark all tabs"). The binding calls `preventDefault`, and "Remove due date" stays in `Mod+K` if the browser wins.
- Linear's comment keys (`↑` / `↓` through comments, `E` to edit, `Mod+Backspace` to delete a comment): its panel doesn't list them. Edit and delete run from the comment menu.

### 3.11 The `Esc` chain (M2)

One rule, owned by SPEC-022 §3.9 (SPEC-012 §4.2 item 5 for the M1 steps). Each `Esc` does the first step that applies, and only that one:

1. Close the top overlay: a menu, picker, dialog, the context menu or the command menu.
2. Close an editor popover (slash menu, mention list, link bubble).
3. Leave the text field or the editor (focus returns to the page).
4. _M2:_ close peek.
5. _M2:_ clear the selection.
6. The page's own step: on the issue page, back to the source list; on the Search page, move focus from a result to the query field (SPEC-023 §3.2 item 12).

One exception to step 3: on the Search page, in the query field, the `search-query` binding (§3.4d) runs before the chain. A query with text is cleared first. In an empty query field `Esc` does nothing more, and the Search page never goes back on `Esc`.

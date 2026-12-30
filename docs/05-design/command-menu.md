# Surface: Command Menu (`Mod+K`)

> *2026-12-16:* the M3 parts (projects section, `p ` prefix, project and cycle actions) are specified in [SPEC-034](../06-specs/SPEC-034-project-views-planning-navigation.md) §7. Not built yet.

Status: **Draft v0.2** · Date: 2026-11-25 (v0.1: 2026-11-06; M2 gate changes: 2026-11-30, SPEC-020 to SPEC-023) · Implements: FR-NAV-02, FR-NAV-04 (search mode, M2) · Engine: [SPEC-005 §4](../06-specs/SPEC-005-app-shell-command-menu-shortcuts.md)

The command menu is Surface's **universal entry point**. Every action, navigation target, and (from M2) search result is reachable here. If something can be done in Surface, it can be done from `Mod+K`.

> *2026-12-30:* the M2 search parts are built (PLAN-023 S12 to S16, S20). Where this page says **Advanced search**, the item reads **Search for “…”** (SPEC-023 §3.2).

---

## 1. Anatomy

```
┌──────────────────────────────────────────────────────────────┐
│ [ENG-142 · Fix login redirect]  ← context chip (what acts on) │
│ ▸ Type a command or search…                                  │
├──────────────────────────────────────────────────────────────┤
│ SUGGESTED                                                    │
│   ◔  Change status…                                     S    │
│   ⇡  Set priority…                                      P    │
│   @  Assign to me                                       I    │
│ NAVIGATION                                                   │
│   ⌂  Go to My issues                                  G M    │
│ QUICK RESULTS FOR "login"      (typed query, M2)             │
│   ENG-87  Login page flickers on Safari          In Progress │
├──────────────────────────────────────────────────────────────┤
│ ↑↓ navigate   ↵ select   ⌫ back   esc close                  │
└──────────────────────────────────────────────────────────────┘
```

- **Size and position:** about 720 px wide (`--command-menu-width`), at most 60% of the viewport tall, anchored to the top of the window (about 87 px down; `--command-menu-top`) so it does not move as the list grows or shrinks. `--bg-elevated`, `--radius-lg`, a `--hairline` border, elevation `e2`.
- **No backdrop.** The page behind stays visible and is not dimmed, so the user keeps the context they are acting on. Focus is still trapped in the menu, the page behind is inert, and `Esc` or a click outside closes it. *Changed 2026-11-25 (PLAN-016, D-d; [design-system §8](design-system.md)): was 640 px, centred in the top third, over a 0.6 black backdrop.*
- **Input and options:** the input is `text-md` (15 px) and draws no focus ring (the caret is the cue). Options are 40 px high. The active option is a neutral `--bg-active` fill, as in the pickers. Teal is kept for meaning, not for the cursor. The footer of key hints stays.
- **Context chip:** shows what commands apply to: the focused issue, "12 selected issues", the current project, or nothing. `Backspace` on an empty input removes it (§4), so commands apply globally.
- **Mode chip** *(M2, SPEC-023 §3.1 item 8)*: a typed prefix (`i `, `u `, `t ` or `l `) becomes a chip in the input ("Issues"), placed **after** the context chip, so both can show at once. In a mode the menu lists only that kind of result, no commands.
- **Suggested order** *(changed 2026-11-26, PLAN-016 visual pass)*: Create issue, then actions for the focused issue, then navigation. With an empty query a command that opts out (`suggest: false`, team administration) or is destructive stays in its own section. Typing still ranks it first when it matches, with the ×2 context boost.
- **Sections** (in this order, hidden when empty): Suggested (context actions), **Recent** (empty query only; *M2*), Navigation, Create, then, **for a typed query only**, *Quick results for "…"* (issues), People, Teams, Views and Labels (*M2*; Projects join in M3 and Docs in M4), then Settings, Help, and the **Advanced search** action (`Mod+/`, *M2*). When nothing matches, the menu says "No results found" with **Go to advanced search**. Entity sections come after Create and before Settings, and the order of Suggested is unchanged (Create issue first).
- **Footer** shows key hints.

## 2. Sources

| Source | Content | Since |
|---|---|---|
| **Operations** | Every registry operation with `ui` metadata whose `contexts` match the current context ([SPEC-003 §3](../06-specs/SPEC-003-operation-registry-executor.md)). Filtered by permission: no Admin commands for Members. | M0 |
| **Navigation** | Pages: Inbox, My issues, each team's pages, Settings sections, Views, Projects. *As built in M1:* Go to My issues, Go to Drafts, and per team Go to ENG issues, Go to archived issues in ENG and Go to recently deleted issues in ENG. *M2 (SPEC-021 §3.10, SPEC-023 §3.7):* Go to views, Go to ENG views, Go to ENG active issues, Go to ENG backlog, Go to members, Open view… (`O` `V`) and Open favorite… (`O` `F`). **Context menus leave this source out** (§3.3) | M0 |
| **Toggles** | Theme, sidebar, and in the `list` context the display commands of SPEC-020 §3.12 (*M2*): Show display options, Switch to board layout / list layout, Group by…, Sub-group by…, Order by…, Reverse order, Show / Hide empty groups, Show estimate totals / Show issue counts, Completed issues…, Show / Hide property…, and the move commands (Move to top, Move to bottom, Move up, Move down, Move to previous / next column) that act on the focused issue. Density: Later, SPEC-005 §2 | M0 |
| **Local search** | Issues, people, teams, views and labels that the device holds, in a **MiniSearch** worker (projects: M3; documents: M4). Never waits for the network and works offline (SPEC-023 §3.1) | M2 |
| **Recent** | The last 10 opened items (issues and profiles) and the last 5 commands run, on any of the user's devices, shown when the query is empty (SPEC-023 §3.5) | M2 |

**Server full-text is not in `Mod+K`** *(SPEC-023 D5)*: descriptions, comments and issues the device doesn't hold are searched on the Search page, which **Advanced search** (`Mod+/`) opens. `Mod+K` makes no server request.

## 3. Behaviour

### 3.1 Query handling
1. **Identifier fast path** (M1, with issues; noted 2026-11-07, PLAN-005 S6, see SPEC-005 §4.3): input that matches `^[A-Za-z]{2,5}-\d+$` (e.g. `eng-87`) puts **Open ENG-87** first. `Enter` opens it immediately. *Added (SPEC-023 §3.1 item 2, M2):* `eng87`, without the hyphen, is the same, and the issue opens even when the device doesn't hold it (the page reads it with `issue.get`).
2. **Command matching:** fuzzy match on the title, keywords, and aliases (from the operation's `keywords`). Ranking = fuzzy score × context boost (×2 if the command applies to the current context) × frecency boost (recently and frequently used). *Added (SPEC-012, SPEC-015):* a destructive command (Delete, and so on) never ranks first for a query it matches only by keyword, so typing a keyword and pressing `Enter` can't delete anything. *As built (PLAN-012 S6, 2026-11-16):* every operation command carries the operation's `destructive` flag. A destructive command ranks first only when its **title** matches the query better than every other command. Otherwise it leaves Suggested for its own section and ranks just under the best other match, so `deleted` never puts "Delete issue" under the cursor (SPEC-012 AC-16).
3. **Search** (M2, SPEC-023 §3.1): with a typed query, entity results come from the local index only. Quick results: at most 8 issue rows (status icon, identifier, title with the match highlighted, assignee), ranked by SPEC-023 §3.4. People, Teams, Views and Labels: at most 5 each. While the index is still being built, Quick results shows one row, "Indexing issues…". There is no debounce and no server request. Commands keep their typed-query ranking from item 2 (×2 context boost, the destructive rule). With an **empty** query there are no entity sections and no prefix modes: Suggested leads, then Recent.
4. **Prefix modes** (M2, typed queries only): a query that starts with `i `, `u `, `t ` or `l ` (a letter, then a space) limits the menu to issues, people, teams or labels, and the prefix becomes the mode chip (§1). Projects (`p `) and documents (`d `) arrive with M3 and M4.
5. **Advanced search** (M2): when the query has 2 or more characters, the last item is **Advanced search**, which opens the Search page with the query (`Mod+/`, §4).

### 3.2 Nested pages
Commands that need a value open a **sub-page** in the same menu, using the shared Property picker list:
`Change status…` → list of the team's statuses → `Enter` applies to the context → the menu closes. *Changed (M2, SPEC-022 D7):* a change to one issue shows no toast, and `Mod+Z` undoes it; a change to a selection shows "Updated N issues" with **Undo**.
`Backspace` on an empty query goes back one level. The breadcrumb shows the path: `ENG-142 › Change status`.

### 3.5 Property pages from the keyboard

*Added 2026-11-25 (PLAN-016, D-e).* A property shortcut pressed on an issue (`S` status, `P` priority, `A` assignee, `L` labels, and the other property keys of [shortcuts.md](shortcuts.md)) opens the menu **directly on that property's sub-page** instead of an anchored popover. The same page opens from the command ("Change status…"). Mouse clicks on a property pill still open the Property picker as a popover anchored to the pill.

```
┌──────────────────────────────────────────────────────────────┐
│ [ENG-142 · Fix login redirect]  ← issue context chip         │
│ ▸ Change status…                                             │
├──────────────────────────────────────────────────────────────┤
│   ○  Backlog                                            1    │
│   ◔  In Progress                                      ✓ 2    │
│   ●  Done                                               3    │
├──────────────────────────────────────────────────────────────┤
│ ↑↓ navigate   ↵ select   1–9 pick   ⌫ back   esc close       │
└──────────────────────────────────────────────────────────────┘
```

- **Context chip:** the issue identifier and title (the target of the change), so it is never ambiguous which issue a key press will change. *M2 (SPEC-022 §3.2 item 1):* on a selection the chip reads "12 selected issues". It follows §1 (`Backspace` on an empty input removes it, but on a property page `Backspace` first goes back).
- **Options:** the list of SPEC-012 §3.5 for that property, in the same component as the anchored picker. Each option shows its icon, its name, the **number key cap** for the quick keys (empty query only: `1`–`9` by position, priority `0`–`4`) and a **check on the current value**. *M2:* on a selection, a **mixed** value (the issues differ) shows **no check** on any option.
- **Keys:** `Enter` or a number key applies the change as one `issue.update` (on a selection, as one `issue.bulkUpdate` for every selected issue: M2, SPEC-022 §3.2). The menu closes and focus returns to the row or issue page it came from, at once. `Esc` closes the whole menu. `Backspace` on an empty query goes back to the home page. A multi-select picker (labels) keeps its `Space` toggle and `Enter` apply rules (SPEC-012 D28).
- **Pickers that don't fit a list page** (the due-date calendar) still close the menu and open anchored to the issue, as SPEC-012 D28 says.
- *As built (PLAN-016 S5):* the page is a component page (`CommandPage.body`): the Property picker's own search field replaces the menu input, and the chip reads "ENG-142 · title". The footer adds "1 to 9 pick".
- **Same behaviour as the pointer picker:** search, options, empty state and the "No X" entry. Only the frame differs, so there is one component to test.

### 3.3 Context rules
| Context | Example suggested commands |
|---|---|
| One issue (focused or open) | Change status, priority, assignee, labels, estimate, project, cycle, add reaction, add to favorites or remove favorite (*M2*), copy ID or link, delete. On a live issue's page also Attach file… and Link any URL to issue… (SPEC-014; they open the file chooser and the link form) |
| One archived or deleted issue | Restore issue, Copy ID, URL, title, title as link, issue as Markdown, git branch name. The editing commands are unavailable (`ui.available`, SPEC-012 §3.8, SPEC-015) |
| One comment (focused) | Edit comment, Delete comment, Add reaction…, Resolve thread or Reopen thread, Copy link to comment, Copy content as Markdown, New issue from comment… (SPEC-013). Reply is the `R` key only |
| One attachment (focused row) | Open attachment, Download attachment, Copy link to attachment, Rename attachment…, Remove attachment (SPEC-014). Rename and Remove show only to the creator, a team member or an Admin, and not on a read-only page |
| Multiple selected issues | *M2 (SPEC-022 §3.2, §3.5):* the same as above, applied in bulk, with titles that end "… of N issues" ("Change status of 12 issues…"), Delete N issues…, Restore N issues (on the archive page), the seven Copy items (Copy IDs, Copy URLs, Copy titles, Copy titles as links, Copy issues as Markdown, Copy everything as Markdown, Copy git branch name), plus Clear selection. Favorites are not a bulk action: Add to favorites is not offered |
| List or board page (`list`, *M2*) | Filter…, Advanced filter…, Remove all filters and Save as view… (both only with filter chips), and the display commands of SPEC-020 §3.12 (§2, Toggles). Create view… and Open view… are global |
| Custom view (`view`, *M2*) | Edit view…, Save view (with a temporary filter), Duplicate view…, Copy view URL, Add to favorites or Remove favorite, Set display as default for everyone, Reset display to default, Delete view… |
| Built-in team tab (`teamTab`, *M2*) | Add to favorites or Remove favorite, Set display as default for everyone, Reset display to default |
| Favorite (`favorite`, *M2*) | Copy URL, Remove favorite. Nothing else |
| Group, column or swimlane header (`group`, *M2*) | Create issue in this group, Select all in group, Collapse or Expand group, Collapse or Expand all groups, and on a board column Hide column or Show column |
| Label, member, draft, status row (`label`, `member`, `draft`, `status`, *M2*) | The commands of that row (SPEC-022 §3.11): for a label Edit label name…, Move to workspace…, View labeled issues, Add to favorites or Remove favorite, Archive…, Delete label…; for a member Open profile, Add to favorites or Remove favorite, and in Settings Change role… and Remove member…; for a draft Open draft, Discard draft; for a status Edit status…, Make default, Delete status… |
| Project page | Edit project, post update, add milestone, add issues |
| Team page (no issue focused) | Create issue, then the team's views (Go to ENG issues, Go to ENG active issues, Go to ENG backlog and Go to ENG views, *M2*), then archived and recently deleted. Rename, Leave, Remove member and the other team administration are not suggested: type to find them. *Changed 2026-11-26 (PLAN-016 visual pass): copies Linear, which leads with issue work and never pre-suggests administration or destructive commands. The `suggest: false` and destructive rules are unchanged in M2.* |
| Nothing | Create issue, Create team, Go to…, Search. *M2 (SPEC-021 §3.10):* also Create view…, Open view…, Open favorite… and, one pair per team, Add ENG to favorites or Remove ENG favorite |

Navigation also gains **Go to archive** and **Go to recently deleted** (M1, SPEC-012 §3.8, SPEC-015). *As built (PLAN-015 S4):* their titles are "Go to archived issues in ENG" and "Go to recently deleted issues in ENG", one pair per team. The context chip for an attachment reads "Attachment: design.pdf".

**Context menus** *(M2, SPEC-022 §3.11, FR-NAV-11)*: the right-click menu of an item lists the same commands as `Mod+K` for that item's context, **outside the Navigation source and the `global` context**. No menu has an item of its own. The contexts are `issue`, `issues` (a selection), `team` (a sidebar team), `favorite`, `view`, `teamTab`, `group` (a list group, board column or swimlane), `comment`, `attachment`, `draft`, `status`, `label` and `member`, plus `list` for a list or board page (SPEC-020 §3.12). Destructive commands come last. The other sidebar items (pages) have no commands, so they show the browser's own menu.

### 3.4 Execution
- *M4 (SPEC-044 §7):* **Create issue from template…** (`Alt+C`) opens a page of templates, the current team's first and then the user's other teams', each with its team key; in a team's context **New template** opens the editor.
- A selected command calls `dispatch(op, input)` (the same path as any UI control), then closes the menu. *Changed (M2, SPEC-022 D7, Q6):* a change to one issue shows no toast, and a bulk change shows a toast with **Undo** ("Updated 12 issues"). **Undo** and **Redo** are commands titled with the entry ("Undo set status of ENG-42 to Todo"), unavailable when the stack is empty; their toast reads "Undo set status of ENG-42 to Todo." (`Mod+Z`, shortcuts §3.1).
- Commands that open a UI (e.g. "Create issue") close the menu and open that UI.
- Errors show as a toast. The menu does not reopen.
  > **Note (2026-11-06, PLAN-005 S3):** toasts raised while an overlay is open wait until it closes (so `Esc` keeps reaching the overlay). When the menu stays open (`Mod+Enter`), show the error inline in the menu instead.

## 4. Keyboard

| Key | Action |
|---|---|
| `Mod+K` | Open, or close if already open |
| `↑` / `↓`, `Ctrl+N` / `Ctrl+P` (macOS only: elsewhere the browser keeps `Ctrl+N` and `Ctrl+P`) | Move |
| `Enter` | Run or select |
| `Mod+Enter` | Run and keep the menu open (for chaining several actions) |
| `Backspace` (empty query) | The first that applies: go back a page; else remove the mode chip (the typed prefix is not restored); else remove the context chip |
| `Mod+/` | *M2:* run **Advanced search** (query of 2 or more characters): open the Search page with the query. Shadows the global help `Mod+/` while the menu is open |
| `Esc` | Close |
| `Tab` | Jump to the next section |

## 5. Performance & accessibility

- The menu opens in **< 50 ms**. Filtering ~300 commands plus local results takes **< 16 ms** per keystroke (main thread budget). Search runs in a worker.
- The list is virtualised when it exceeds 50 items.
- **ARIA combobox pattern:** `role="combobox"` input with `aria-activedescendant` over a `role="listbox"`. Section headers are `role="presentation"`; each option names its section through `aria-describedby` (a group element would not survive virtualisation). Result counts are announced via a live region.
- Focus returns to the element that was focused before opening.

## 6. Acceptance (summarised in SPEC-005)
Every M0 operation with `ui` metadata appears. Context and permission filtering is correct. Nested picker pages work, and a property shortcut opens its page with the context chip (§3.5). The identifier fast path works (from M1). The keyboard table above is fully implemented. The axe audit passes.

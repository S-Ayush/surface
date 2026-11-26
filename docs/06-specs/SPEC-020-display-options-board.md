# SPEC-020: Display options and board

Status: **Draft** · Milestone: **M2** · Date: 2026-11-25 · Revised 2026-11-26 (review findings, the user's decisions D14–D18, PLAN-016 §7 notes)
Implements: FR-VIEW-02 (board layout, `Mod+B`; the list shipped in M1), FR-VIEW-03 (grouping, sub-grouping and swimlanes), FR-VIEW-04 (ordering, with a manual order shared by everyone), FR-VIEW-05 (drag between groups changes the property, drag within a group reorders), FR-VIEW-06 (display properties), FR-VIEW-07 (toggles: sub-issues, empty groups, completed issues), FR-VIEW-14 (10k+ issues at 60 fps) · NFR-01, NFR-04, NFR-19, NFR-20
Depends on: SPEC-012 (the list, IssueRow, GroupHeader, VirtualList, the list focus model, the property pickers, the M1 shortcut map), SPEC-011 (Issue, `sortOrder`, `issue.update`, partial issue loading §5.7), SPEC-010 (statuses, labels and label groups, estimate scales), SPEC-005 (shortcut engine, command menu), SPEC-021 (where view state is stored, filters, and which issues a view holds)
Related: SPEC-022 (multi-select, moving a selection, undo and redo, context menu, peek) · SPEC-023 (My issues tabs) · [design-system §5.3](../05-design/design-system.md) · [shortcuts §3.3](../05-design/shortcuts.md) · [command-menu §2](../05-design/command-menu.md)

---

## 1. Problem & goal

M1's issue list has one fixed shape: grouped by status, ordered by priority, with fixed columns. Teams plan in different shapes. A lead wants a board of status columns to drag work across; an engineer wants their team's issues grouped by assignee; someone triaging wants the newest first. This spec adds Linear's **display options**: list or board layout (`Mod+B`), grouping and sub-grouping (board swimlanes), ordering (including a **manual order that everyone shares**), which properties show on rows and cards, and the toggles for empty groups and completed issues. Dragging a card to another column changes the property behind the column; dragging it within a column reorders it. Every option works by keyboard, and a view of 10,000 issues scrolls at 60 fps in both layouts.

This spec **owns the shape of view state** (§4.1): the layout and display options of one view. SPEC-021 stores it (personal overrides, "Set as default", custom views) and decides which issues a view holds (filters, partial loading).

## 2. Scope

**In scope**

- The **view state** (§4.1): its fields, defaults, validation and versioning, shared by every issue list and board.
- The **Display options** popover (`Shift+V`, §3.1) and its command-menu commands (§3.12).
- **Board layout** (§3.5): columns, swimlanes, cards, the column menu (hide a column), create in a column, horizontal and vertical virtualisation.
- **Grouping and sub-grouping** (§3.3) in both layouts: none, status, status type, assignee, priority, label, a label group, and team.
- **Ordering** (§3.4): manual, title, status, priority, assignee, estimate, last updated, last created, due date; reverse.
- **Manual order** (§4.3): the `position` input on `issue.update`, its server rules and its optimistic update.
- **Card height** (§4.5): a pure function from the card's data, so cards vary in height without measuring.
- **Drag and drop** (§3.6) with the mouse, and the same moves by keyboard (§3.7).
- **Display properties** (§3.8) and the group count (issues or estimate sum).
- **Toggles** (§3.9): show empty groups ("Show empty columns" on a board), completed issues (all, past day, past week, past month, none). Show sub-issues is reserved for M3.
- Generalising SPEC-012's list (grouping, nested sub-group headers, visible columns) and its focus model to two dimensions on the board.
- **My issues** tabs (D18): they get this spec's display options and the board, as a **personal display only** (no "Set as default"), stored through SPEC-021's `{myIssues: tab}` target. SPEC-023 specifies the page itself.

**Out of scope**

- Filters, the filter bar, filters in the URL, custom views, the built-in team views (All issues, Active, Backlog), personal overrides versus "Set as default", favorites, and where a view's issues come from: **SPEC-021**.
- Multi-select, moving or dragging a selection, bulk edit, the undo stack, the right-click menu on a card, peek (`Space`): **SPEC-022**. This spec defines what one issue's move does and its inverse (§4.3 item 11); SPEC-022 applies it to a selection (one `issue.bulkUpdate` with a patch per issue) and puts it on the undo stack.
- The My issues page, its tabs and the filter bar on it: **SPEC-023** (D18 above says which of this spec's options it takes).
- Grouping by project, cycle or parent issue; the project, cycle and milestone display properties; the **Show sub-issues** toggle; nested sub-issues in lists: **M3**, when those fields exist (§3.10).
- Linear options for features Surface doesn't have or won't build: customer, release, SLA status, link count, time in status, pull requests, Sentry (integrations are out of scope, CLAUDE.md). Checked against Linear's web app on 2026-11-25, its ordering options are Manual, Title, Status, Priority, Assignee, Estimate, Updated, Created, Due date, Link count and Time in status, plus an Agent option that is left out (built-in AI is out of scope); its grouping options are No grouping, Status, Status type, Assignee, Project, Priority and Label. Of those, this spec leaves out Link count and Time in status (no data behind them in M2) and Project (M3). Timeline layout (FR-VIEW-13, M5). Focus grouping of My issues (SPEC-023 may take it). List density (Later, SPEC-005 §2).
- Sidebar team reordering by drag (SPEC-005 §7 mentions it for M2; it isn't in this spec's requirements).

## 3. User flows

Every flow below applies to any issue view that SPEC-021 renders (a team's All issues, Active and Backlog, custom views and label pages) and to the My issues tabs (SPEC-023; personal display only, D18). Copying Linear's documented behaviour, cited as [Linear: Display options](https://linear.app/docs/display-options) and [Linear: Board layout](https://linear.app/docs/board-layout).

### 3.1 Display options (`Shift+V`)

1. `Shift+V` (list scope), the **Display** button in the view header (ViewToolbar, design-system §5.3; its place in the header is design-system §3), or "Show display options" in `Mod+K` opens the Display options popover, anchored to the button. The popover uses the v0.2 popover craft (PLAN-016 S2): `--radius-lg`, `--shadow-e1`, `--bg-elevated`, no backdrop. Focus goes to its first control. Linear uses the same key and command ([Linear: Display options](https://linear.app/docs/display-options), "Keyboard").
2. The popover holds, top to bottom:
   - **Layout:** a SegmentedControl, List · Board (`Mod+B` does the same, §3.2).
   - **Grouping** and **Sub-grouping:** two selects (§3.3). On a board Linear labels them **Columns** and **Rows**, and so does Surface; in a list they stay Grouping and Sub-grouping.
   - **Ordering:** a select and a reverse button (↑↓) beside it (§3.4). The reverse button is disabled for Manual, with the tooltip "Manual order can't be reversed."
   - **Completed issues:** a select, All · Past day · Past week · Past month · None (§3.9). Hidden on views that hold no completed issues (SPEC-021: Active, Backlog).
   - **Show empty groups:** a Switch (§3.9), named **Show empty columns** on a board. Hidden while grouping is None.
   - **Display properties:** a wrap of toggle chips, one per property (§3.8).
   - A footer, owned by SPEC-021 §3.6: **Reset to default** (shown when the user's view state differs from the default) and **Set as default** (shown when it differs from the default, for users allowed to set it). Linear's panel words these "Reset" and "Set default for everyone" (checked 2026-11-25); SPEC-021 §3.6 owns the wording. On a My issues tab the footer has **Reset to default** only: a personal page has no default for everyone (D18).
3. Every change applies at once to the open view and is kept as the user's personal view state for that view (SPEC-021 §3.6: Linear's "To update for your view only, simply modify the display options"). There is no Apply button. `Esc` or a click outside closes the popover and returns focus to the Display button, or to the focused row when it was opened with `Shift+V`.
4. Controls that don't apply right now are hidden, not disabled (Sub-grouping and Show empty groups while Grouping is None, Completed issues on Active and Backlog). The one exception is the reverse button, which stays visible and disabled for Manual, with its reason.

### 3.2 Layout: list or board (`Mod+B`)

1. `Mod+B` (list scope, not while typing) toggles between list and board, as in Linear ([Linear: Board layout](https://linear.app/docs/board-layout), "Configure"). So do the Layout control in Display options and "Switch to board layout" / "Switch to list layout" in `Mod+K`.
2. Grouping, sub-grouping, ordering, properties and toggles are **shared** by both layouts: "Board views and List view cannot be ordered independently" ([Linear: Board layout](https://linear.app/docs/board-layout), "Feature parity"). The two exceptions are **Show empty groups** ("Show empty columns" on a board) and **hidden columns**, kept per layout (§4.1; D2).
3. The focused issue stays focused across the switch, and is scrolled into view.
4. A board with grouping None has one column, named after the view ("All issues", the custom view's name).
5. **Below 768 px** the board isn't offered: the view renders as a list, and the Layout control and `Mod+B` are hidden (NFR-20: the small layout is for reading, commenting and changing properties). The stored layout is kept and returns at a wider width.

### 3.3 Grouping and sub-grouping

**Options** (Linear's list, cut to the fields Surface has in M2; [Linear: Display options](https://linear.app/docs/display-options), "Grouping"):

| Grouping | Groups | Group order | Header shows |
|---|---|---|---|
| None | one | — | no header in a list; one column on a board |
| Status | a team view: the team's statuses in workflow order (SPEC-010: category order, then position), Triage and Duplicate left out (M2 has neither); a view over several teams: **named status groups**, one per status name and category, in category order, then the lowest status position, then name, exactly as SPEC-012 §3.9 item 3's My issues | as listed | StatusIcon, name, count, `+` |
| Status type | the status categories (Backlog, Unstarted, Started, Completed, Canceled), in workflow order; Triage is left out (M2 has none) | as listed | StatusIcon of the category, name, count, `+` |
| Assignee | users by display name, case-insensitive and alphabetical, then No assignee last (D3) | as listed | Avatar, name, count, `+` |
| Priority | Urgent, High, Medium, Low, No priority last (D3) | as listed | PriorityIcon, name, count, `+` |
| Label | one group per label applied to an issue in the view, by name (a team label and a workspace label with the same name are one group, as in Linear's multi-team views, [Linear: Labels](https://linear.app/docs/labels), "Filtering and views"), then No label | as listed | LabelChip, count, `+` |
| *Label group* (one entry per label group the view's teams can use, by name, e.g. "Type") | one group per label of that group, by name, then "No Type" | as listed | LabelChip, count, `+` |
| Team | the teams in the view, in the user's sidebar order: `sidebarTeams(the view's teams, teamOrder)` (SPEC-021 §3.12, §4.6), so the order follows their team drag and then names. Offered only on views that can hold more than one team (SPEC-021) | as listed | team icon and key, count, `+` |

- **An issue appears once per group its value selects.** For Label, an issue with two labels appears in both groups, and in No label only when it has none. For a multi-select label group (SPEC-010), an issue with two of its labels appears in both; for an exclusive group, in at most one (INV-07). Counts count rows, so the groups' counts can sum to more than the view's issue count, as with `issue.groupBy` by label (SPEC-011 §6.1).
- **Rows and cards are keyed by (group path, issue id)**, never by the issue id alone, because one issue can show in several groups. The group path is the group's key, plus the sub-group's key when sub-grouped (`label:<id>/assignee:<id>`). React keys, the virtual window, the focus model (SPEC-012's `focus-model.ts`, whose focus ids today are issue ids or header ids) and the drag source all use this row key, so focus sits on one copy and `J`/`K` visit every copy in view order. Anything that acts on an issue (property keys, `Enter`, the row menu, a move) acts on the row's issue id, and every copy repaints. A range over rows (SPEC-022 §3.1) selects the issue ids of the rows it covers, so an issue counts once however many copies the range crosses; a selected issue shows as selected on every copy. A drag starts from one copy: its group is the "source group" of §3.6.
- **Group count:** each header shows the number of issues in the group, or the sum of their estimates. Clicking the count toggles between the two for the view (`groupCount`, §4.1), as in Linear ("You can click this to toggle between either option"). The estimate sum adds the stored estimate values (SPEC-010 §4.3), skipping issues with none, and shows "12 pts". The toggle isn't shown on a view whose teams all have estimates off.
- **Sub-grouping** offers the same options except the current grouping. In a list it is a second level of headers under each group; on a board it is **swimlanes**: horizontal lanes across every column ([Linear: Display options](https://linear.app/docs/display-options), "Sub-grouping": "available in lists and boards (as rows)"). Changing Grouping to the current sub-grouping clears the sub-grouping.
- **Collapsing:** `T` on a focused group header, sub-group header or swimlane header collapses or expands it; a click on its chevron does the same; `Alt+T` collapses or expands all groups (SPEC-012 §3.3 item 7; [Linear: Board layout](https://linear.app/docs/board-layout), "T to toggle the collapse or expansion of a swimlane"). The mouse does the same on a header, as in Linear's web app (checked 2026-11-25): a Shift-click collapses or expands that group, and an Alt-click collapses or expands all groups. Board columns don't collapse; they can be hidden (§3.5 item 4). Collapse state stays in `localStorage` per device, keyed by view and grouping (SPEC-012 §3.3 item 3), not in the view state. Completed and Canceled status groups start collapsed in a list (SPEC-012 D16).
- **Empty groups** are hidden unless Show empty groups is on (§3.9). It is off by default in both layouts (D2).
- **Status type** puts the issues of every status of one category together, whatever the status's name. A drop into one sets the issue's status to the first status (by position) of that category in the issue's own team, and is refused when the team has none (§3.6).
- **`+` on a header** opens the composer with that group's value set (status, assignee, priority, label, team), and the sub-group's value too when it is in a swimlane or sub-group (SPEC-012 §3.1 generalised). A named status group sets the status of that name in the composer's team when the team has one, else leaves the team's default. "No assignee", "No priority" and "No label" set nothing.

### 3.4 Ordering

**Options** ([Linear: Display options](https://linear.app/docs/display-options), "Ordering", and the options Linear's web app shows, §2: Manual, Title, Status, Priority, Assignee, Estimate, Updated, Created, Due date; Link count and Time in status are left out, §2):

| Ordering | Order within a group (not reversed) | Ties |
|---|---|---|
| Manual | `sortOrder` ascending, then id (SPEC-011 §4.5): the order everyone shares | — |
| Title | title A to Z, case-insensitive (the direction is an assumption: Linear's wasn't checked) | manual order |
| Status | Started, Unstarted, Backlog, then Completed, Canceled ("closest to done → farthest from done, followed by completed and canceled", Linear); within a category by status position | manual order |
| Assignee | the assignee's display name A to Z, case-insensitive (as the Assignee groups, D3); no assignee last (the direction is an assumption: Linear's wasn't checked) | manual order |
| Priority | Urgent → Low, No priority last | SPEC-012 D17: `updatedAt` newest first, then number highest first, then id (Q5) |
| Last created | `createdAt` newest first | manual order |
| Last updated | `updatedAt` newest first | manual order |
| Due date | `dueDate` soonest first; no due date last | manual order |
| Estimate | `estimate` largest first; no estimate last (Q4: Linear lists the option, but its direction wasn't observable) | manual order |

- **Reverse** (↑↓ in Display options, "Reverse order" in `Mod+K`) reverses the primary key only. Issues without a value (no due date, no estimate, no assignee) stay last either way, and ties keep their order. Manual can't be reversed, as in Linear ("You can also reverse the sort order of your issues, except when sorting manually").
- On a board grouped by Status, ordering by Status orders nothing new within a column; it is still allowed.
- Every ordering is total (the last key is the id), so equal values never swap between renders (SPEC-012 AC-4's property, extended to every ordering).
- **Manual order is shared by everyone.** Moving an issue in manual order changes its `sortOrder` for every user and every view, as in Linear ("Manual ordering is unique in that it will update the manual order for everyone in the workspace"). There is one global order (SPEC-011 §4.5); a view shows its issues in that order. A new issue goes first (SPEC-011 Q7), so it appears at the top of its group.

### 3.5 Board

1. **Columns** are the groups of §3.3, left to right, each a fixed width (`--board-column-width`, proposed 320 px, a design-system token change, §12). A column is a `--bg-group` surface with `--radius-md` and no rules between cards (v0.2 tokens, PLAN-016 §7); a card is `--bg-panel` with `--radius-md` and the hairline edge (`--border-hairline`), never a 1 px rule. Selected and focused cards take the v0.2 row states (design-system §4; SPEC-022 §3.1). A column header shows the group's icon, name and count (or estimate sum), a `+` that opens the composer with the column's value, and a ⋯ menu.
2. **Cards** are the column's issues in the view's ordering. A card shows the identifier, the title (at most two lines, clamped with an ellipsis) and a row of the chosen display properties (§3.8), with the assignee's avatar at the right end. The description is never shown ([Linear: Board layout](https://linear.app/docs/board-layout), FAQ). Card heights **vary, as in Linear** ([Linear: Board layout](https://linear.app/docs/board-layout); D9), but each height is **computed from the card's data**, never measured from the DOM (§4.5). The card has the title's line count (1 or 2, from a characters-per-line rule), plus a property row only when the issue has something to show in it (up to 2 rows when the chips wrap). The card is rendered at exactly the computed height (the title is clamped to the computed lines), so an estimate that is a little off costs a slightly early ellipsis or a little slack, never an overlap. The minimum height is 72 px (design-system §2.5) and the maximum 132 px (§4.5).
3. **Scrolling.** Without swimlanes, each column scrolls vertically on its own, and the board scrolls horizontally (trackpad, `Shift`+wheel, or dragging an empty area of the board, as Linear). With swimlanes, the whole board scrolls vertically as one, the column headers stay sticky at the top and the lane headers stay sticky at the left. Both axes are virtualised (§4.4): only the columns and cards in view, plus a fixed overscan, are mounted.
4. **Hide a column:** the column's ⋯ menu has **Hide column**. Hidden columns collapse into a narrow last column, "Hidden columns", listing each with its count; choosing one shows it again (**Show column**). An issue can be dropped onto a hidden column's entry without showing it. This copies Linear ([Linear: Board layout](https://linear.app/docs/board-layout), "Hide columns"). Hidden columns are part of the view state, kept per grouping (§4.1). A list has no hidden groups: filters do that (SPEC-021), as in Linear.
5. **Swimlanes** (sub-grouping, §3.3) are lanes across every column. A lane header shows the sub-group's icon, name and count, and a chevron. `T` on a focused lane header, or a click on the chevron, collapses or expands the lane. Empty lanes follow Show empty groups ("Show empty columns" on a board).
6. **Empty columns** (when shown) display "No issues" and accept drops.
7. **Focus and keys on a board** (list scope; §3.11): one focused card, with SPEC-012's focus rules (focus survives live re-sorts, follows a moved card, moves to a neighbour when its card leaves, and is restored on return). `J` / `↓` and `K` / `↑` move within the column (and on into the next or previous lane's part of the same column); `←` and `→` move to the nearest card, by index, in the previous or next visible column (skipping empty ones); `Enter` opens the focused issue; `T` on a lane header collapses it. Property shortcuts (SPEC-012 §3.6) act on the focused card.
8. **Live updates:** a card whose issue changes column (someone changed its status) moves at once; a focused card keeps focus and scrolls into view (SPEC-012 E1). Reordering is not animated (design-system §2.6).

### 3.6 Drag and drop (FR-VIEW-05)

In both layouts the mouse can drag an issue row or card. The pointer must move 4 px before a drag starts, so a click still opens the issue. While dragging, the source shows a placeholder, the target column or group is highlighted, and, when the view is ordered manually, a line shows where the issue will land. Near an edge the board or list scrolls (autoscroll). `Esc` cancels; a drop outside any group cancels.

1. **Into another group:** the issue takes the group's value: "You can drag and drop issues between each grouping and it will automatically adopt the properties of that grouping" ([Linear: Display options](https://linear.app/docs/display-options), "Sub-grouping"). The change is one `issue.update` with the patch of the table below, optimistic like every edit (SPEC-011 §6.2). In a swimlane, a drop that changes both the column and the lane sends both changes in the same `issue.update`.
2. **With manual ordering**, the drop also sets the issue's position between the two issues around the drop line (`position`, §4.3), in the same `issue.update`. With any other ordering, the issue lands where the ordering puts it, and there is no drop line.
3. **Within its own group:** only with manual ordering. It sends `issue.update {issue, position}` and nothing else. With another ordering, dropping in the same group does nothing, and a hint says "Order by Manual to move issues within a group." (Q7).
4. **Refused drops.** The client checks a drop before sending anything, with the rules the pickers use (SPEC-012 §3.5). A refused drop snaps back, sends nothing, and shows a toast with the reason. The server's own refusal rolls back the overlay and shows its message (NFR-08).

| Grouping | Drop into group G sends | Refused when (toast) |
|---|---|---|
| Status (a team view) | `status: G` | never (Triage and Duplicate are not columns in M2) |
| Status (named groups) | `status:` the issue's own team's status named G | the issue's team has no status of that name: "DES has no status named In Review." |
| Status type | `status:` the first status (by position) of category G in the issue's own team | the issue's team has no status in that category: "DES has no Started status." |
| Assignee | `assignee: G`, or `null` for No assignee | the issue's team is private and G isn't a member: "Ada isn't a member of DES, so they can't be assigned DES issues." (SPEC-011: the assignee must see the team) |
| Priority | `priority: G` | never |
| Label | G is a label: `addLabels: [G]`, plus `removeLabels: [source label]` when the source column is a label (not No label). G is **No label**: `removeLabels:` every label the issue has, so it lands in No label where it was dropped (D17) | G is a team label of another team: "Frontend is an ENG label, so it can't go on DES-12."; G is archived (an archived label is a group only while some issue has it, and SPEC-010 refuses to add it): "Frontend is archived. Unarchive it in settings to add it." |
| Label group | G is a label of the group: as Label, with the group's labels (for an exclusive group the add alone replaces the other, INV-07). G is **No <group>** ("No Type"): `removeLabels:` every label of that group the issue has; its other labels stay (D17) | as Label |
| Team | — | always: "Moving issues between teams arrives with M3." (moving teams is M3, SPEC-011 §4.1) |
| None | only reorders (item 3) | — |

   A label group whose name matches several labels across teams (a multi-team view) adds the label of that name that the issue's team can use: its own team's label first, else the workspace label (SPEC-003 §4 `LabelRef` order). When neither exists the drop is refused with "DES has no label named Frontend."

5. **Dropping on a hidden column's entry** (§3.5 item 4) applies that column's patch. With manual ordering the issue goes to the top of that group.
6. **Moving a selection** (several selected issues dragged together) is SPEC-022's (§3.4 there): `dropPatch` runs for each issue with **its own** source group, so the patches can differ (each issue's own source label is removed; a Status type drop picks the first status of that category in each issue's own team), and they go in **one** `issue.bulkUpdate` with a patch per issue (SPEC-022 §6.1). With manual ordering the selection lands as a block at the drop line, keeping its relative order: the first issue gets the drop line's `position`, each next one `{after: <the previous selected issue>, before: <the issue below the drop line>}`.

### 3.7 Moving by keyboard

The same moves without a mouse (list scope, the focused issue; SPEC-022 extends them to a selection). The keys are those reserved for these commands in shortcuts §3.9, Linear's own.

| Keys | Layout | Action | Available when |
|---|---|---|---|
| `Alt+↑` / `Alt+↓` | both | Move the issue one position up or down within its group | ordering is Manual |
| `Alt+Shift+↑` / `Alt+Shift+↓` | both | Move the issue to the top or bottom of its group ([Linear: Board layout](https://linear.app/docs/board-layout), "Move to top or bottom") | ordering is Manual |
| `Alt+←` / `Alt+→` | board | Move the card to the previous or next visible column: the drop patch of §3.6 for that column. With manual ordering it goes to the top of the column | grouping isn't None or Team |

- When a command isn't available, the key shows the engine's hint, with a specific reason: "Order by Manual to move issues.", "Group the board to move cards between columns." or "Move one issue at a time."
- A move at a group's edge (`Alt+↑` on the first issue) does nothing. `Alt+↓` never crosses into the next group.
- "Move to top" and "Move to bottom" are also in `Mod+K`, and in the card or row menu, which SPEC-022 owns.
- **Changing the grouped property any other way on a manually ordered board** (the `S` status picker on a status board, the command menu, `Alt+←`/`→`) also moves the issue to the top of its new column: "when you move issues to a new column on a board, it will go to the top if you make the change with the keyboard shortcut S or command menu and to wherever you placed it if you used the mouse" ([Linear: Board layout](https://linear.app/docs/board-layout), "Move to top or bottom"). The client adds `position: {before: <the first issue of the new column in this view>}` to that `issue.update`. A list, or a board ordered any other way, sends no position, and no toast is shown (D4). This added `position` is part of the edit, so its undo puts the issue back between its old neighbours too (§4.3 item 11).
- **With several issues selected** (D16; SPEC-022 §3.4): `Alt+←`/`Alt+→`, and a property change of the grouped property by key, picker or command on a manually ordered board, move the **selection as a block to the top of the new column**, keeping its relative order: one `issue.bulkUpdate` whose first patch has `position: {before: <the first issue of the new column>}` and each next one `{after: <the previous selected issue>, before: <that same first issue>}`. `Alt+↑`/`Alt+↓` and `Alt+Shift+↑`/`Alt+Shift+↓` are unavailable with several issues selected, with the hint "Move one issue at a time."

### 3.8 Display properties (FR-VIEW-06)

Display options lists the properties as toggle chips; each shows or hides that property on every row and card of the view. Title is always shown. Filters choose which issues show; display properties choose what each shows ([Linear: Display options](https://linear.app/docs/display-options), "Display properties").

| Property | List column (M1 position kept) | Card | Default |
|---|---|---|---|
| Priority | before the identifier | property row | on |
| ID | identifier column | above the title | on |
| Status | before the title | property row | on |
| Labels | after the title | property row (up to 3 chips, then "+2") | on |
| Estimate | after labels (only on teams that use estimates) | property row | on |
| Due date | after estimate | property row | on |
| Assignee | after due date | avatar, right end | on |
| Created | last column | property row | on |
| Updated | after created ("2h ago", the full time in a tooltip) | property row | off |

- The defaults reproduce the M1 list (SPEC-012 §3.3 item 5, D2), so nothing changes for a user until they change it.
- M3 adds Project, Cycle and Milestone (and Linear's sub-issue count) as chips when the fields exist; they are not shown before (§3.10).
- Hiding a property hides its column; the title column takes the space. Hidden properties are still editable with their shortcuts and the row menu.

### 3.9 Toggles (FR-VIEW-07)

- **Completed issues:** All · Past day · Past week · Past month · None, Linear's five choices (D1). It applies to issues in the Completed and Canceled categories: All shows them; Past day shows those whose `completedAt` or `canceledAt` is within the last 24 hours; Past week shows those whose `completedAt` or `canceledAt` is within the last 7 days; Past month within the last 30 days; None hides them. Other issues always show. The window is computed against the device clock and recomputed every minute and when the view opens, so an issue leaves the window without a delta. It is evaluated on the client and never stored in a filter (SPEC-021's filters are separate). Linear documents the same choice for completed projects ("show projects that have completed in the last week, month, or year … or no completed projects"); Linear's web app offers the five choices above for issues, and they are used here (D1).
- **Show empty groups** ("Show empty columns" on a board): off by default in both layouts, with a separate switch per layout, as in Linear (D2). When on, it shows every possible group of the grouping (and sub-grouping), not only those with issues: for Status every status of the view's teams (named groups across teams), for Status type all five categories, for Assignee the members of the view's team (for a multi-team view, every active user) plus No assignee, for Priority all five, for Label every non-archived label the view's teams can use plus No label, for a label group its non-archived labels plus "No <group>", for Team the view's teams. Kept per layout (§4.1). With it off, an empty status column isn't on the board, so it isn't a drop target until the switch is turned on.
- **Show sub-issues:** reserved for M3 (§3.10).

### 3.10 What M2 does with M3 fields

| M3 feature | In M2 |
|---|---|
| Group or sub-group by Project, Cycle, Parent issue | Not offered. The view state schema doesn't accept them until M3 extends it (§4.1). |
| Display properties Project, Cycle, Milestone, sub-issue count | Not offered. |
| **Show sub-issues** toggle | Not shown: every issue is top-level until parents exist. The view state keeps `showSubIssues` (default on) so M3 needs no migration. |
| Ordering by sub-issue order | M3's `subIssueSortOrder` (domain-model §4.6); not part of this spec. |
| Dragging into a Project or Cycle column | Arrives with those groupings in M3; the drop patch table (§3.6) gains rows. |

### 3.11 Shortcut map (M2 keys of this spec)

Every key is in Linear's panel and reserved for this command in shortcuts §3.9. All are registry entries with a command (shortcuts §1 rule 6), show in `?`, and pass the conflict test. "Typing": whether the binding fires while focus is in a text field or the editor (SPEC-012 §4.2).

| Keys | Scope | Action | Typing |
|---|---|---|---|
| `Mod+B` | list | Toggle list / board | no (`whileTyping: false`: in the editor `Mod+B` is bold) |
| `Shift+V` | list | Open Display options | no |
| `Alt+↑` / `Alt+↓` | list | Move the issue up / down one position (manual; one issue, not a selection) | no |
| `Alt+Shift+↑` / `Alt+Shift+↓` | list | Move the issue to the top / bottom of its group (manual; one issue) | no |
| `Alt+←` / `Alt+→` | list (board only) | Move the card, or the selection as a block, to the previous / next column | no |
| `←` / `→` | list (board only) | Focus the previous / next column | no |
| `T` | list | Collapse or expand the focused group, sub-group or swimlane (extends SPEC-012's `T`) | no |

- The `Alt` chords match on `event.code` (SPEC-012 §4.2 item 2), so macOS Option never changes them.
- **Overlaps with other scopes.** `Alt+↑` / `Alt+↓` are already bound in the `editor` scope (`editor.moveUp` / `moveDown`, move a block, `apps/web/src/shortcuts/registry.ts:767`) and the `settings-row` scope (`settingsRow.moveUp` / `moveDown`, `registry.ts:824`). Those scopes are more specific than `list`, so where the conflict test reports an overlap the more specific binding lists the new list-scope ids in its `shadows` (as `editor.undo` shadows `issue.restoreLastDeleted`); the list bindings are `whileTyping: false`, so they never fire inside the editor.
- `Mod+Shift+←` / `Mod+Shift+→` in design-system §5.3 (BoardColumn) become `Alt+←` / `Alt+→`, Linear's keys, as shortcuts §3.9 already says ("the reserved key below is the one to use when the command arrives").

### 3.12 Command menu

In the `list` command context (a list or board page: team tabs, custom views, label pages, My issues; the context SPEC-022 §12 adds to `UI_CONTEXTS` and SPEC-005 §4), copying Linear's "Show display options" and its board command. The move commands also need a focused issue (or a selection, §3.7):

| Command | Effect |
|---|---|
| Show display options | §3.1 |
| Switch to board layout / Switch to list layout | §3.2 (one is shown, by the current layout) |
| Group by… / Sub-group by… | a sub-page with §3.3's options; picking one sets it |
| Order by… | a sub-page with §3.4's options |
| Reverse order | flips `ordering.reversed`; unavailable for Manual |
| Show empty groups / Hide empty groups ("empty columns" on a board) | flips the toggle for the current layout |
| Completed issues… | a sub-page: All, Past day, Past week, Past month, None |
| Show property… / Hide property… | a sub-page of the properties to toggle |
| Move to top / Move to bottom / Move up / Move down | §3.7; on the focused issue; unavailable with several selected ("Move one issue at a time.") |
| Move to previous column / Move to next column | §3.7; board only; a selection moves as a block |

These are web-app commands, like SPEC-012's property commands. Each changes the user's personal view state through SPEC-021's `viewPreference.set` (or a move through `issue.update`, or `issue.bulkUpdate` for a selection); none is a new registry `ui` entry. A view-state change is not on the undo stack (SPEC-022 §2); a move is.

## 4. Domain & client changes

No new synced model. One new input on `issue.update` (`position`, §4.3). The view state is a JSON value with a Zod schema in `packages/domain`, stored by SPEC-021's models.

### 4.1 View state

`ViewState` (`packages/domain/src/view-state.ts`). SPEC-021 stores it in `CustomView.display`, `ViewDefault.display` and `ViewPreference.display`.

| Field | Type | Default (built-in views, §4.1.1) | Rule |
|---|---|---|---|
| `version` | `1` | `1` | Raised only by an incompatible change |
| `layout` | `list` \| `board` | `list` | |
| `grouping` | `none` \| `status` \| `statusType` \| `assignee` \| `priority` \| `label` \| `team` \| `{labelGroup: uuid}` | `status` | M3 adds `project`, `cycle`, `parent` |
| `subGrouping` | the same, or `none` | `none` | Never equal to `grouping` (except `none`); a value equal to it reads as `none` |
| `ordering` | `{field: 'manual' \| 'title' \| 'status' \| 'priority' \| 'assignee' \| 'createdAt' \| 'updatedAt' \| 'dueDate' \| 'estimate', reversed: boolean}` | `{field: 'priority', reversed: false}` | `reversed` is ignored for `manual` |
| `completedIssues` | `all` \| `pastDay` \| `pastWeek` \| `pastMonth` \| `none` | `all` | |
| `showEmptyGroups` | `{list: boolean, board: boolean}` | `{list: false, board: false}` (D2) | |
| `showSubIssues` | boolean | `true` | Reserved; no effect until M3 |
| `groupCount` | `issues` \| `estimate` | `issues` | |
| `properties` | array of `priority` \| `id` \| `status` \| `labels` \| `estimate` \| `dueDate` \| `assignee` \| `createdAt` \| `updatedAt`, no duplicates | the "on" set of §3.8 | Order in the array is ignored: rows and cards use §3.8's order |
| `hiddenColumns` | `{[groupingKey]: string[]}` (`groupingKey` is the grouping's name or `labelGroup:<id>`; each value is a group key: a status id, a status category name, a user id, a priority number as text, a team id, `none` for the No-value group, and two **names**: a status name for named status groups, and a label name for a Label or label-group column that merges same-name labels across teams, §3.3) | `{}` | At most **64** group keys in all, each at most 100 characters |

- **Reading never fails.** `readViewState(json)` reads each field on its own and falls back to that field's default when it is missing or invalid (the pattern of `readPreferences`, `packages/operations/src/ops/preferences.ts`), and drops unknown fields. So a value written by a newer client, or an M3 value read by an M2 client, degrades field by field, and a corrupt row still renders. `ViewStateSchema` (strict) validates what an operation **writes** (SPEC-021 §6), so the server never stores a malformed value. `readViewState` checks shape only: it has no lookups, so it never knows whether a label group still exists.
- **Resolving against the replica** is the job of the **view-state resolver** (`apps/web/src/features/views/`, SPEC-021 §3.6 item 4), which has the lookups. It maps a `{labelGroup}` grouping or sub-grouping whose group no longer resolves (deleted, moved to the workspace, or in a team the user can no longer see) to the default grouping (Status) and shows the note of E12 once; it drops `hiddenColumns` keys that name nothing. The stored value is left as it is until the user changes the display.
- **Ids and names in the view state** (`{labelGroup}`, and every `hiddenColumns` key and value, ids **and names**) are checked by SPEC-021's scope check (§4.4 there) for a shared view or default, exactly as ids in filters: a workspace view must not name a private team's label group, status or label, **by id or by name**. A status or label name passes only when a status or label of that name exists in a team the whole scope can see (or, for labels, in the workspace labels); a name that only a private team has is refused like a private id. Without this, hiding a column named after a private team's label would publish that name to everyone (§5).
- **Size:** at most 4 KB as JSON. The bounds above keep it there: 64 keys of at most 100 characters are 6.4 KB only in the absurd worst case, so `ViewStateSchema` also checks the 4 KB total.

#### 4.1.1 Built-in default

`DEFAULT_VIEW_STATE` is the default above: list, grouped by status, ordered by priority, every completed issue, empty groups hidden in both layouts, the M1 columns. It reproduces M1's list exactly (SPEC-012 §3.3), so the M2 release changes nothing until a user changes something. SPEC-021 defines when a view uses a stored default instead.

It must also reproduce **M1's My issues** (SPEC-012 §3.9 items 3–4), because SPEC-023 §3.8 makes it the My issues tabs' default and their **Reset to default**: on a My issues tab the same `DEFAULT_VIEW_STATE` renders the named status groups of §3.3 (one per status name and category, in category order, then the lowest status position, then name), ordered by priority, the identifier showing the team key, empty groups hidden, with Completed and Canceled starting collapsed (SPEC-012 D16; collapse is the device's state, not a view-state field). No My issues-specific default exists: the Status grouping on a multi-team view gives this by itself (§3.3).

### 4.2 Pure functions in `packages/domain` (unit and property tested)

Extending SPEC-012 §4.1's `compareIssuesInGroup` and `statusGroups` (`packages/domain/src/issue-order.ts`):

- `compareIssues(ordering, lookups)`: the comparator of §3.4 for each ordering, total (ends with id).
- `groupIssues(issues, state, lookups, now)`: the groups (and sub-groups) of §3.3, each with its ordered issues, its count and its estimate sum, with the completed window (§3.9) and Show empty groups applied. Lookups give statuses, labels, label groups, users, team memberships and teams. Pure: no store access.
- `completedWindowIncludes(issue, window, now)`.
- `dropPatch(issue, grouping, fromKey, toKey, lookups)`: `{ok: true, input}` with the `issue.update` fields of §3.6's table, or `{ok: false, message}` with the toast text. Used by drag, `Alt+←`/`→` and SPEC-022's selection moves, once per issue with that issue's own `fromKey`.
- `positionFor(neighbours)`: the `position` input for a drop between two rows or a keyboard move (§3.7), as issue ids; `blockPositions(ids, neighbours)`: the positions of a selection placed as a block (§3.6 item 6, §3.7).
- `positionInverse(issueId, heldOrder)`: the `position` that puts an issue back between its current neighbours in the order of the issues the store holds (§4.3 item 11).
- **The key functions already exist** in `packages/domain/src/order-key.ts` (SPEC-011 §4.5): `keyBetween(lo, hi, jitter)` (either bound may be null) is the key for a move, on the server and in the optimistic update; nothing new is added for one key. Re-spacing adds `keysBetween(lo, hi, n, random)` (§4.3 item 6): `n` keys strictly between the bounds, in ascending order, with **random gaps**. Property tests: every key is strictly between its bounds and a valid fractional key; `keysBetween`'s keys ascend, are distinct and each at most the limit when the bounds allow it; the gaps are not even (a run's keys don't depend on how many invisible rows the run holds).
- `readViewState(json)`, `ViewStateSchema`, `DEFAULT_VIEW_STATE` (§4.1).

### 4.3 Manual order: `position` on `issue.update`

The order key already exists: Issue `sortOrder`, one global fractional key with jitter, server-computed, read as `(sortOrder, id)` (SPEC-011 §4.5, domain-model §4.6). M2 adds the one thing missing, a way for a person to move an issue in it. This is an architecture decision (the shape of the operation, the key rules, the key-length limit and its re-spacing), so it needs an ADR on acceptance (§12, ADR-0027 "Shared manual order of issues"). Design (D5, completed by D14):

1. **Input.** `issue.update` gains `position?: {after?: IssueRef | null, before?: IssueRef | null}`, with at least one non-null. "After A, before B" means the issue's new key is strictly between A's and B's. It can be combined with any other field of `issue.update` (one drop is one operation, so SPEC-022's undo reverts it in one step). Each patch of `issue.bulkUpdate` takes the same `position` (SPEC-022 §6.1). Naming the issue itself as `after` or `before` is `INVALID_INPUT` ("An issue can't be placed next to itself.").
2. **A neighbour that doesn't resolve is absent.** `position.after` and `position.before` are `IssueRef`s declared **absent when unresolved** (`orAbsent`, the single-reference form of SPEC-022 §6.2's lenient references, allowed only on these two fields of `issue.update` and `issue.bulkUpdate`; SPEC-003 §4, ADR-0027). A neighbour that doesn't resolve for the actor, whether it is unknown, purged, in a private team the actor isn't in, or outside an API key's `teamIds`, is treated as **absent**, the same way in every case, and the rest of the edit applies:
   - one neighbour left: the move is "after A" or "before B" alone (item 3);
   - both absent: `position` is ignored. A position-only update then writes nothing (a no-op, SPEC-011 E12); a combined edit applies its property change.

   Refusing instead would make a queued drop into another column lose its property change because a neighbour was purged meanwhile (E21), and the answer for an invisible neighbour must be identical to an unknown one (rule 4), which "absent" gives by construction: nothing in the answer or the stored key depends on which case it was (AC-14). A neighbour may be in another team (multi-team views share the one order). A neighbour that is archived or deleted, in a team the actor can see, still resolves and its key is used: the client's view was correct when it sent the move.
3. **Locks, then bounds** (SPEC-011 §4.8, extended in §12):
   1. **The order lock** first: `LOCKS.issueOrder`, a new transaction-scoped advisory lock in `apps/server/src/db/locks.ts`. Every writer of `sortOrder` takes it before any row lock: a move (`issue.update` or `issue.bulkUpdate` with a `position`) and `issue.create` take it **shared** (`pg_advisory_xact_lock_shared`); a re-space takes it **exclusive** (item 6). Without it, a move under READ COMMITTED could read the old keys of rows that an uncommitted re-space has already rewritten, and place the issue between stale bounds.
   2. The status and label key locks the edit newly sets, in id order, then the moved issue `FOR UPDATE` (a bulk chunk: all its issues, ascending id). Neighbours are read, not locked.
   3. Then the server reads `lo` = `after.sortOrder` and `hi` = `before.sortOrder`:
      - Only `after`: `hi` = the smallest key above `lo` among the issues **the actor can see** (`sync_groups && visibleGroups(actor)`, after API key `teamIds` narrowing, live, the moved issue left out), or none. So "after A" places the issue directly after A, not at the end.
      - Only `before`: `lo` = the largest key below `hi`, the same way.
      - Both, but `lo ≥ hi` (someone moved one of them meanwhile): `hi` is recomputed as for "only `after`": the issue goes directly after A.
      - Counting only visible issues keeps the result from depending on a private issue's key, so it reveals nothing about invisible issues (§5, AC-14).
4. **Key.** `keyBetween(lo, hi, jitter)` (`order-key.ts`). The jitter comes from the executor context (`ctx.orderJitter()`: `jitterFrom` of a `crypto` random integer in production; tests inject a fixed source), so tests can compare keys exactly (AC-14). When the key fits the limit (item 6), a combined edit writes `sortOrder` with its other fields through `repo.update` (rule 2), and a position-only change is written as item 5 says. The `U` delta reaches every client holding the issue.
5. **A position-only change** writes no IssueHistory entry, emits no `issue.updated` event, and doesn't move `updatedAt` (reordering is not a property edit, and "Last updated" ordering must not jump; D10). Combined with a property change, the property change records history and moves `updatedAt` as usual. What this means for the code:
   - **Server:** a position-only change must not use `repo.update`, which always sets `updatedAt` (`change()` in `apps/server/src/sync/repo.ts`). It writes `repo.updateWhere('Issue', [id], {sortOrder}, {touchUpdatedAt: false})`, which locks the row and logs one `U` with the stored groups in the same transaction.
   - **Client:** `issue.update`'s `optimistic` patches `sortOrder` alone, without `updatedAt`, when `position` is the only change. Today it always adds `updatedAt` to its patch (`packages/operations/src/ops/issue.ts`, the `store.patch('Issue', id, { ...changes, updatedAt: at })` line), which would make "Last updated" jump until the server's row arrives.
6. **Key length and re-spacing.** Keys grow when issues are inserted again and again at the same spot.
   - **The limit** is `ORDER_KEY_MAX_LENGTH`, **128 characters**. It is an executor dependency with that default, not configuration (operators can't change it), so tests inject a small limit (12) and reach re-spacing within a few dozen moves: the unit tests, the real-server tests and the sync property suite (AC-13, AC-15).
   - **Choosing the lock mode.** Before taking the order lock, the handler reads the two neighbours' keys without locks and computes the key. Over the limit: it takes the order lock **exclusive** (re-space mode). Otherwise **shared**. If, under the shared lock, the re-read after the row locks gives a key over the limit (the bounds moved in between), the handler can neither upgrade the lock (two holders upgrading would deadlock) nor add row locks out of order. It throws `RespaceNeeded`, a typed error: the executor rolls the transaction back and runs the operation once more in re-space mode, exclusive from the start. This is an **executor-level rerun**, like the 40001 and 40P01 reruns of `apps/server/src/executor/transaction.ts`, and counts toward the same retry budget; the handler itself never retries (`.claude/rules/operations.md`). It can't happen twice: re-space mode always places the key.
   - **Re-space mode**, in this order:
     1. the order lock, exclusive (no other `sortOrder` writer can run until commit);
     2. the edit's status and label key locks (when it also changes a property);
     3. an ordinary read finds the **run**: up to 50 issue rows on each side of the insertion point in the global order (every row: any team, visible or not, any lifecycle state), and the keys just outside it, `L` and `R` (null at an end of the order);
     4. the run's rows and the moved issue `FOR UPDATE`, in ascending id;
     5. a re-read of the range between `L` and `R` after locking. Under the exclusive lock only a purge (which takes no order lock) can have changed it, by removing rows; the server uses the rows still there;
     6. the run plus the moved issue (at its insertion point, out of its old place) get the keys of `keysBetween(L, R, n, random)`, in their order: short keys with **random gaps** (D14), never even spacing;
     7. the writes go through a new repo method, `repo.updateEach('Issue', [{id, patch}], {touchUpdatedAt: false})`: one patch per row (here each row's new `sortOrder`), the rows locked in ascending id, one `U` per row with its stored groups in `sync_log`, in the same transaction (rule 2). `repo.updateWhere` can't do this: it takes one patch for every id (`apps/server/src/sync/bulk.ts`, `updateWhereStatements`). No history, no events, no `updatedAt`. The moved issue's other fields, if the edit has any, are written with `repo.update` as usual.
   - **Growing the run.** When `L` and `R` are too close for `n` keys within the limit, the run doubles on each side (up to 100, 200, … rows) until they fit, up to **1,000 rows** in all. Steps 3 to 5 repeat for the larger run; nothing else can move keys meanwhile.
   - **At the cap.** If 1,000 rows still don't fit, the server uses the shortest key length that fits them between `L` and `R`, even over the limit. The move succeeds and the run's order is kept; the server logs one `warn` line, "issue order keys over the limit", with the run size and the key length (no ids or titles). The next move near those rows tries again. This is the only way a key can pass the limit (AC-15).
   - **Relative order** of every rewritten row is unchanged, and every client holding one of them gets its `U`.
   - **Why random gaps** (D14): with even spacing, a non-member who holds some of the run's rows could count the invisible rows between two of them from the size of the gap. Random gaps carry no count. What remains visible is that a re-space happened and which of the user's rows it rewrote, which gives a rough idea of the run's size. That rough signal is an **accepted exception**, recorded in permissions.md §5 like SPEC-001 D2's team keys (§5, §12). A re-space never sends a non-member the id, title or any other field of an invisible issue (AC-25).
7. **Optimistic update.** `issue.update`'s `optimistic` predicts the key with `keyBetween` over the store's rows (the successor or predecessor among the issues the client holds), with jitter from `jitterFromId(issueId)` (SPEC-011 §6.2), so rebuilding the overlay gives the same key. `sortOrder` stays a server-computed field (SPEC-003 §8): the server's key replaces the prediction. A neighbour the store doesn't hold is treated as absent, as the server does (item 2). A predicted re-space is not attempted: past the limit the prediction may be long and is corrected by the deltas.
8. **Concurrency.** Two users moving different issues into the same gap get different keys (random jitter) and a stable order. Two users moving the same issue: the last write wins. A move and a re-space never interleave (the order lock). A move is intent-level (neighbours, not a key), so it replays correctly after offline queuing: the issue lands next to the named neighbours wherever they are by then.
9. **Lifecycle.** Moving an archived or deleted issue is `CONFLICT` like any edit (SPEC-011 §6.1).
10. **Permissions:** those of `issue.update` (any user who can see the team; API keys need `read_write`).
11. **Undo** (SPEC-022 §4.3). The inverse of an edit with `position` carries `position: {after: <pre-predecessor>, before: <pre-successor>}`: the issue's neighbours in the global order of the issues the store held **before** the dispatch (`positionInverse`, §4.2), `null` at an end, and no `position` when the store held no other issue. Combined with a property change, the property's pre-value goes in the same inverse call. The same holds for D4's automatic move to the top (§3.7) and for each patch of a bulk move. The "changed since" check for the order (SPEC-022 §3.6 item 4) compares **neighbours, never keys**: the move counts as changed since when, in the store's current order, the issue no longer has the neighbour the move named directly before it (its `after`), or, for a move that named only `before`, directly after it. It never compares the predicted key, which the server's random jitter replaces, nor stored keys, which a re-space rewrites without changing the order.

### 4.4 Components (`packages/ui`) and features (`apps/web`)

| Where | What |
|---|---|
| `packages/ui` (presentational, stories with axe and visual baselines) | **DisplayOptions** (the popover body), **BoardColumn**, **BoardCard**, **SwimlaneHeader**, **HiddenColumns**, **VirtualGrid** (two-axis window over computed sizes), `cardHeight` (§4.5), **DropIndicator**; IssueRow gains visible-columns props and nested header levels; GroupHeader gains the estimate-sum toggle and a level. All on the v0.2 tokens (PLAN-016): rows 44 px (36 px with the compact density preference), group and sub-group headers 36 px on `--bg-group`, inset by `--row-inset`, no row separators, no 1 px rules, no raw backdrop dimming, layered (not single-blur) shadows |
| `apps/web/src/features/views/` (new; bound to the store and `dispatch`, unit tested) | the view-state resolver (SPEC-021), the board page, the drag controller (pointer events, autoscroll, drop resolution), the board focus model, the move commands, the display-options commands |
| `apps/web/src/features/issues/` | the list generalised to `groupIssues` and the view state; the list focus model gains nested headers |

- **Drag and drop is built in-house** on pointer events, without a library (Q11): the window is arithmetic (computed sizes, §4.5), so the drop target is computed from the pointer position without measuring, and HTML5 drag-and-drop doesn't work with virtualised targets or autoscroll. About as much code as `VirtualList` was.
- **Virtualisation:** `VirtualGrid` generalises `VirtualList` (SPEC-012 §4.4) to columns × rows and lanes, with a fixed column width and header heights (the 44 / 36 px rows and the 36 px group header of design-system §2.5 in a list), and a per-column table of cumulative card offsets built from `cardHeight` (§4.5; a binary search finds the window). The focused card stays mounted while scrolled out of view (SPEC-012 §3.3 item 9).
- **No new dependencies.**

### 4.5 Card height (D9)

Linear's cards vary in height. Surface does the same without measuring: a card's height is a **pure function of its data**, so `VirtualGrid` knows every card's offset before anything renders.

**Where it lives:** `packages/ui/src/board-card-height.ts`, exported as `cardHeight`. It is a layout concern (it uses `--board-column-width`, the card padding and line heights, which are design tokens), and its inputs are plain strings and numbers, so it needs no DOM and no domain types. `packages/domain` would have to know pixel sizes; `apps/web` can't share it with Storybook. `packages/ui` owns BoardCard, so the card and its height can't drift: BoardCard sets its own `height` from the same function.

```ts
cardHeight({
  title: string,            // the issue title
  chips: readonly ChipSpec[], // one per property the card shows that has a value, in order (§3.8); a label is {kind: 'label', name}, others {kind: 'status' | 'priority' | 'estimate' | 'due' | 'created' | 'updated'}
}): number                  // px, an integer
```

The avatar is at the right end of the title block and takes no row. Its width is **always reserved** from the title's width, whether or not the issue has an assignee (and when Assignee is hidden too), so `CARD_TITLE_CHARS_PER_LINE` is one constant and an assignee change never changes a height. A property with no value shows **no chip**, so it takes no width: "No priority", no estimate, no due date. Status always has a value. The rule (the constants are proposed and settled in the slice against the real font; the shape is the spec):

1. `titleLines = min(2, wrapLines(title, CARD_TITLE_CHARS_PER_LINE))`. `wrapLines` is a greedy word wrap over code points: a word longer than a line is broken at the limit, and an empty title counts as one line. `CARD_TITLE_CHARS_PER_LINE` is a constant derived from the inner card width less the avatar's reserved width (proposed 36 at 320 px).
2. `chipRows`: 0 when `chips` is empty. Otherwise `min(2, ceil(sum(chipWidth) / CARD_INNER_WIDTH))`, where `chipWidth` is a fixed estimate per kind and, for a label, `min(120, 12 + 7 * name length)`; a card shows at most 3 label chips and a "+n" chip (§3.8), so the sum is bounded.
3. `height = max(72, 24 + 16 + 4 + 20 * titleLines + (chipRows > 0 ? 8 + 20 * chipRows : 0))` (padding, identifier line, gap, title lines, property rows). The result is in `[72, 132]`: two title lines and two chip rows give 24 + 16 + 4 + 40 + 8 + 40 = 132. (When ID is hidden, the identifier line stays reserved, so the bounds don't move.)

**What changes a height:** the issue's title, its labels (when Labels is shown), whether other chips have a value (an issue with no due date or estimate shows no chip for it), and the view's display properties. The grid caches one height per issue and rebuilds a column's offsets only when one of those changes for an issue in that column. A live edit that changes a height above the viewport keeps the visible cards in place (scroll anchoring by the first visible card's offset).

**Why not measure:** measuring needs the card in the DOM, so the window couldn't be computed for 10,000 issues and a scroll would reflow. It also breaks design-system §5.4 ("no measuring on render").

## 5. Sync & permissions

- **No new model and no new sync group.** View state lives in SPEC-021's models; this spec reads it.
- **Rows come from the view's source** (SPEC-021 §5.4): grouping, counts, sums, ordering, the completed window and empty groups are computed on the client over the rows the view holds. Group counts on a view whose teams are all loaded are exact; while a team is still loading, they grow (SPEC-021 §5.4).
- **Edits** are `issue.update` (SPEC-011): optimistic, queued offline, rolled back on refusal. Drags and keyboard moves work offline on held issues and replay in order.
- **Manual order** travels as `sortOrder` on Issue `U` deltas, in the issue's own groups: everyone holding the issue sees the move. No group changes. A re-space (§4.3 item 6) sends each rewritten row's `U` only to that row's own groups.
- **Leak rules** (permissions.md §5 gains them, §12):
  - `position.after` / `position.before` naming an issue the actor can't see is treated as absent, exactly like an unknown or purged id (§4.3 item 2): same answer, same stored key, nothing about it in the result.
  - The key computed for a move is the same whether or not invisible issues lie between the neighbours (§4.3 item 3; AC-14).
  - A re-space rewrites invisible rows too, but a non-member receives only the `U`s of rows they can see, with keys whose random gaps don't count the invisible rows between them. It never receives an id, title or other field of an invisible issue (AC-25). The remaining signal, that a re-space touched their rows and so roughly how large the run was, is an **accepted exception** (D14), recorded in permissions.md §5 beside SPEC-001 D2.
  - Group headers and empty groups list only statuses, labels, users and teams the replica holds, so a private team's statuses or labels never appear as groups to a non-member.
  - A shared view's display names no private status, label or label group, by id or by name (§4.1; SPEC-021 §4.4).

## 6. API

- **`issue.update`** gains `position?: {after?: IssueRef | null, before?: IssueRef | null}` (§4.3), its neighbours absent when unresolved. Its description (including "a neighbour that doesn't exist or that you can't see is ignored"), keywords ("reorder issue", "move issue to top") and an example (`{issue: 'ENG-2', position: {after: 'ENG-1'}}`) are updated; `pnpm registry:lint` passes. API and MCP callers get the same manual order as the app. `issue.bulkUpdate` takes the same `position` per patch (SPEC-022 §6.1).
- **`issue.list` `orderBy`** gains `estimate` (nulls last), **for API and MCP callers**, so they can read the orders of §3.4 that have a column (manual is `sortOrder`, already there). **Views don't need it.** Past the replica budget, a view's server part (SPEC-021 §5.4 items 7–8) reads `issue.list` ordered by `updatedAt` desc and orders the union of server and replica rows on the client with `compareIssues`, every ordering of §3.4 included (manual and status too). That is why `IssueSummary` gains `sortOrder` and `canceledAt` (SPEC-021 §6). So no view asks `issue.list` for a new `orderBy`; Status ordering stays client-only (it depends on workflow positions).
- No other operation. Display options are view state, written through SPEC-021's operations.

## 7. UI

### 7.1 Screens

| Screen | Components |
|---|---|
| Any issue view (SPEC-021 routes, My issues tabs), list layout | PageHeader, ViewToolbar (design-system §5.3; filter: SPEC-021; Display button; layout toggle), GroupHeader (two levels), IssueRow (visible columns), VirtualList |
| The same, board layout | ViewToolbar, BoardColumn, BoardCard, SwimlaneHeader, HiddenColumns, VirtualGrid, DropIndicator |
| Display options | Popover (`--radius-lg`, `--shadow-e1`, PLAN-016 S2) with DisplayOptions: SegmentedControl, selects (Menu), Switch, toggle chips, the SPEC-021 footer |

The header's right side (design-system §3 "Header", which gains the layout toggle, §12) shows, in order: the filter button (SPEC-021), the layout toggle (two IconButtons, List and Board, with `Mod+B` in their tooltips, as Linear's "board and list icons next to Display options"), and the Display button (with `Shift+V`).

### 7.2 States

| State | Shown |
|---|---|
| View loading (a team still loading, SPEC-021 §5.4) | The rows held so far, and the header's loading indicator (SPEC-021) |
| No issues in the view | SPEC-021's empty state; a board shows its columns only when Show empty columns is on, else the empty state |
| Every group hidden on a board | "All columns are hidden." with **Show all columns** |
| A drop refused | The card snaps back; a toast with the reason (§3.6) |
| A move rejected by the server | Rolled back; a toast with the server's message |
| Offline | Moves and edits queue (SPEC-005 §8's banner shows the count) |

### 7.3 Small screens (NFR-20)

- **768–1279 px:** the board works as at full width; the sidebar is a drawer below 1024 px (SPEC-005).
- **< 768 px:** list only (§3.2 item 5); **narrow rows** (SPEC-012 §7.3's small-screen row, renamed so it doesn't clash with the 36 px **compact** density preference of design-system §2.5) show priority, identifier, title, status and assignee whatever the display properties, so the row fits at 375 px. Display options keeps Grouping, Ordering and the toggles, and hides Layout and Display properties.

### 7.4 Accessibility (NFR-19)

- **List:** the `treegrid` of SPEC-012 §7.4 (D22), with sub-group headers at `aria-level` 2 and issue rows at level 3 when sub-grouped. Header names include the count: "In Progress, 12 issues, collapsed".
- **Board:** a region named "<view name> board". Each column (each lane's part of a column, with swimlanes) is a **`listbox`** named "Todo, 12 issues", with `aria-multiselectable="true"` (SPEC-022 selection), holding its cards as **`option`s** with `aria-selected`, `aria-setsize` and `aria-posinset`, so virtualisation keeps positions and selection is valid ARIA on every card (a `listitem` can't carry `aria-selected`). This one structure serves both specs; SPEC-022 §7.3 uses it. A card is one focusable option (roving `tabindex` over the whole board, one tab stop) named "ENG-42, Fix login, Todo, Urgent, assigned to Ada"; it holds no interactive children (its pills are pointer targets only, the keys reach every action). Lanes are `group`s named "Ada, 5 issues", whose header is a button with `aria-expanded`. Column headers are outside the listboxes, as buttons for their ⋯ and `+`. The focused card stays mounted.
- **Moves are announced** in the polite live region: "Moved ENG-42 to In Progress", "Moved ENG-42 to position 3 of 12", "ENG-42 can't move there: <reason>". Every drag has a keyboard equivalent (§3.7).
- Display options: a dialog-less popover with labelled controls; the toggle chips are `aria-pressed` buttons ("Show Labels"). The disabled reverse button is `aria-disabled` with its reason in `aria-describedby`.
- Every new `packages/ui` component has stories in light and dark that pass axe.

## 8. Edge cases

| # | Case | Behaviour |
|---|---|---|
| E1 | The focused card's issue moves to another column by someone else | The card moves; focus follows it and scrolls it into view (SPEC-012 E1). |
| E2 | An issue is dropped while its own `issue.update` from another tab is in flight | Both are queued intents; the server applies them in order; the last value wins. |
| E3 | Two users move different issues into the same gap at the same time | Both land between the neighbours, in the order of their random jitter; every client shows the same order after the deltas (§4.3 item 8). |
| E4 | A user moves an issue after A while someone else moves A elsewhere | The server places it directly after A's current position (`lo ≥ hi` rule, §4.3 item 3). |
| E5 | A move names a neighbour that was deleted or archived since | Its key is still used; the move succeeds (§4.3 item 2). |
| E6 | A move names a neighbour in a private team the actor can't see (a crafted request) | The neighbour is treated as absent, exactly as an unknown id (§4.3 item 2): the move uses the other neighbour, or is ignored when there is none; any other field of the edit applies. The answer and the stored key are the same as for an unknown id. |
| E7 | Repeated inserts at the same spot reach the key limit | The server re-spaces up to 50 issues on each side with random gaps (§4.3 item 6); their order doesn't change; every client holding them gets `U` deltas. |
| E8 | A drop into a named status group whose name the issue's team lacks | Refused before sending: "DES has no status named In Review." (§3.6). |
| E9 | A drop onto an assignee column of a user who can't see the issue's private team | Refused before sending (§3.6); the server refuses it too if the client's data was stale. |
| E10 | An issue with labels Bug and Frontend is dragged from the Bug column to Backend | `removeLabels: [Bug], addLabels: [Backend]`: it keeps Frontend and shows in Frontend and Backend. |
| E11 | Dragging from No label to a label of an exclusive group the issue already has another label of | `addLabels` replaces the group's other label (INV-07). |
| E12 | Grouping by a label group that is then deleted, moved to the workspace (SPEC-010), or in a team the user can no longer see | The view-state resolver (§4.1), not `readViewState`, can't resolve the group and uses the default grouping (Status); the stored value is left until the user changes the display; the toolbar shows "This view was grouped by a label group that no longer exists." once. |
| E13 | Ordering by Estimate on a view mixing teams with different scales | Ordered by the stored number (SPEC-010 §4.3); off-scale values sort by their number. |
| E14 | `Alt+↑` with ordering other than Manual | Nothing moves; the hint "Order by Manual to move issues." (§3.7). |
| E15 | `Mod+B` while focus is in a text field on a list page (the filter bar's field, SPEC-021) | The layout doesn't change (`whileTyping: false` on the list binding); in a rich-text editor (the composer) the editor's bold wins, its scope being more specific. Peek has no editor: it is read-only (SPEC-022 §3.8). |
| E16 | The window narrows below 768 px on a board | The view renders as a list; the stored layout stays `board` and returns when the window widens (§3.2 item 5). |
| E17 | A view grouped by Team on a team view (one team) | The Team grouping isn't offered there; a stored `team` grouping reads as None. |
| E18 | Every column hidden | "All columns are hidden." with Show all columns (§7.2). |
| E19 | The completed window moves past an issue while the view is open | It leaves the view at the next minute tick; a focused row moves focus to its neighbour (SPEC-012 E2). |
| E20 | A dragged issue is deleted by someone else mid-drag | The drag cancels when the row leaves the view; nothing is sent; the announcement of SPEC-012 E2 runs. |
| E21 | A move is queued offline and its neighbour is purged (or its team becomes invisible) before it is sent | The neighbour is absent (§4.3 item 2): the issue lands next to the other neighbour, or keeps its key when both are gone; a property change in the same edit applies. No toast. |
| E22 | A view state written by a newer client (an unknown grouping, a property M2 doesn't know) | Read field by field: unknown values fall back to their defaults; unknown properties are dropped (§4.1). |
| E23 | A drop changes the column and the lane, and the lane's change is refused (e.g. the assignee can't see the team) | Nothing is sent; the whole drop is refused with the lane's reason. |
| E24 | A view holds 10,000 issues in one status column | The column is a virtual list; only visible cards plus overscan are mounted (AC-17). |
| E25 | Someone edits a title or labels so a card above the viewport changes height | The column's offsets are rebuilt and the visible cards stay where they are (§4.5). |
| E26 | A title is longer than two lines, or has one very long word | It is clamped at two lines with an ellipsis; the card height stays at the two-line value (AC-24). |
| E27 | Grouped by Label, an issue with Bug and Frontend shows in both columns; the user focuses its Bug card and presses `J` | Focus moves to the next row of the Bug column; the Frontend copy is a separate row (keyed by group path and id, §3.3) that `J`/`K` reach in its own column. A property key changes the issue, and both copies repaint. |
| E28 | An issue with Bug and Frontend is dropped from Bug onto No label | `removeLabels: [Bug, Frontend]`: it leaves both label columns and lands in No label (D17). |
| E29 | Grouped by the "Type" label group, an issue with Type/Bug and Area/Web is dropped onto "No Type" | `removeLabels: [Type/Bug]`; Area/Web stays (D17). |
| E30 | Three selected cards from different columns are dropped into Done on a manually ordered board | One `issue.bulkUpdate` with three patches; each issue's own source label (Label grouping) or its own team's status (Status type) is used; they land as a block at the drop line in their relative order (§3.6 item 6). |
| E31 | `Alt+↑` with two issues selected | Nothing moves; the hint "Move one issue at a time." (D16). |
| E32 | `Alt+→` with five selected cards on a manually ordered board | They move to the next column as a block at its top, in their relative order, in one `issue.bulkUpdate` and one undo entry (D16). |
| E33 | Undo of a drop that moved ENG-42 to Done between ENG-1 and ENG-2 | One inverse `issue.update`: the old status and `position: {after: <its old predecessor>, before: <its old successor>}`. If someone has since put another issue directly before ENG-42, the order part counts as changed since and is left alone; the status part is still undone when it is unchanged (§4.3 item 11). |
| E34 | A move needs a re-space while another user moves an issue nearby | The re-space holds the order lock exclusively; the other move waits for it, then reads the new keys (§4.3 item 3). No stale bounds, no deadlock. |
| E35 | A move finds, after its row locks, that the key no longer fits (the neighbours moved in between) | `RespaceNeeded`: the executor reruns the operation once in re-space mode (§4.3 item 6). The user sees one ordinary move. |
| E36 | A 1,000-row run still can't fit keys within the limit | The keys go over the limit, the move succeeds, one `warn` line is logged (§4.3 item 6). |
| E37 | Display options on a My issues tab | Every option of §3.1 works and is kept as the user's personal display for that tab; the footer has Reset to default and no Set as default (D18). |

## 9. Acceptance criteria

> **Held:** tests that need a browser, a running stack or Postgres are not written for now ([plans README §6](../07-plans/README.md#6-testing-hold-e2e-smoke-and-integration)); they are marked ⏸ and checked by hand. Leak tests and the sync property suite are still written (Postgres allowed). **Exception granted by the user on 2026-11-26 (D15):** the real-server concurrent re-spacing test of AC-15 (`order-respace.int.test.ts`, real executor and Postgres) is written now. Story tests (axe, keyboard) are the UI slices' local Definition of Done, as in PLAN-005 and PLAN-012.

| AC | Criterion | Test |
|---|---|---|
| AC-1 | `readViewState` returns a valid `ViewState` for any JSON input (never throws), keeps every valid field, replaces each invalid or missing field with its default, drops unknown fields, and reads a `subGrouping` equal to `grouping` as `none`. `ViewStateSchema` refuses what `readViewState` would repair. `DEFAULT_VIEW_STATE` renders the M1 list unchanged (grouping, order, columns, collapsed groups). | unit + property |
| AC-2 | `groupIssues` puts each issue in exactly the groups its value selects (once per label for Label grouping, once per label of a multi-select group), in the group order of §3.3, with the right counts and estimate sums; Show empty groups adds exactly the groups of §3.9; Assignee groups are alphabetical by display name (case-insensitive) with No assignee last; the completed window (past day, week, month) keeps exactly the closed issues within it. | unit + property |
| AC-3 | Each ordering of §3.4 orders as specified, puts missing values last in both directions, reverses only the primary key, ignores `reversed` for Manual, and is total (no two distinct issues compare equal). | unit + property |
| AC-4 | `Shift+V` and the Display button open Display options; each control changes the view at once and dispatches the personal view state (SPEC-021); `Esc` returns focus where it was; hidden controls follow §3.1 item 4. | unit (commands, popover model) + story |
| AC-5 | `Mod+B`, the layout buttons and the command switch layouts, keep the focused issue focused, and keep grouping, ordering and properties; Show empty groups and hidden columns are kept per layout. Below 768 px only the list renders and the stored layout is kept. | unit |
| AC-6 | The board renders the groups as columns with header, count or estimate sum (click toggles), `+` and ⋯; `+` opens the composer with the column's (and lane's) value; Hide column moves it to Hidden columns, and Show column brings it back. | unit + story |
| AC-7 | Sub-grouping renders nested headers in a list and swimlanes on a board; `T` and the chevron collapse a lane or group; `Alt+T` collapses or expands all; collapse state survives a reload on the device. | unit + story |
| AC-8 | `dropPatch` returns the `issue.update` input of §3.6's table for every grouping (status, named status, status type, assignee, priority, label, label group, None) and the refusal text for every refused case; a drop changing column and lane is one input; a drop into No label removes every label, and into "No <group>" every label of that group (D17). | unit + property (a drop to the source group is a no-op patch; after applying the patch, the issue is in the target group) |
| AC-9 | Drag and drop: a drag starts after 4 px; a drop into another group dispatches `dropPatch`'s input (plus `position` when manual); a drop in the same group dispatches only `position` when manual and nothing otherwise, with the hint; `Esc` and a drop outside cancel; a refused drop sends nothing and shows the toast. | unit (drag controller with synthetic pointer events, fake dispatcher) + e2e ⏸ |
| AC-10 | Keyboard moves: `Alt+↑`/`↓`, `Alt+Shift+↑`/`↓` and `Alt+←`/`→` dispatch the moves of §3.7 with the right `position`; they are unavailable with the reasons of §3.7; a move at a group's edge does nothing; changing the grouped property on a manually ordered board adds `position: {before: first}`. With several selected: `Alt+←`/`→` and a grouped-property change dispatch one `issue.bulkUpdate` placing the selection as a block at the top in its relative order; `Alt+↑`/`↓` and `Alt+Shift+↑`/`↓` are unavailable with "Move one issue at a time." (D16). | unit (commands, availability, `blockPositions`) |
| AC-11 | `position`: the server places the issue strictly between the named neighbours; with only `after` directly after it (no visible issue between); with only `before` directly before; with `lo ≥ hi` directly after `after`; a neighbour that is unknown, purged or invisible is absent, the other one is used, and with both absent `position` is ignored while the rest of the edit applies (§4.3 item 2); naming itself is `INVALID_INPUT`; an archived or deleted moved issue is `CONFLICT`; an archived or deleted visible neighbour still works. | unit (key functions, handler with a fake repo) + integration ⏸ |
| AC-12 | A position-only update writes no history, emits no `issue.updated`, and leaves `updatedAt` unchanged, on the server (written through `repo.updateWhere` with `touchUpdatedAt: false`, never `repo.update`) and in the optimistic overlay (no `updatedAt` in its patch); combined with a property change it records the change as usual. | unit (handler with a fake repo; `optimistic` over a fake store) + integration ⏸ |
| AC-13 | The optimistic `position` predicts the same key on every overlay rebuild (jitter from the issue id), and the server's key replaces it; concurrent moves and re-spaces from several clients converge to the server's order. The suite runs with the key limit injected at 12, so its generated move sequences reach re-spacing. | unit + **sync property suite** (moves join the generator, fake hub and real server; not held) |
| AC-14 | **Leak:** `position.after` / `before` naming a private team's issue is treated as absent for a non-member and for an API key outside the team, and the answer and the stored key are identical to those for an unknown id (with the jitter source injected, keys compare exactly); nothing about the invisible issue is written or logged; the key computed for "after A" is the same whether or not a private issue the actor can't see lies between A and its visible successor. | leak test (Postgres allowed) |
| AC-15 | **Re-spacing**, with the key limit injected (12): past the limit the server re-spaces the run with random gaps (`keysBetween`), keeps every issue's relative order, logs one `U` per re-spaced row through `repo.updateEach` with no history, no events and no `updatedAt` change; it takes the order lock exclusively and then its row locks in SPEC-011 §4.8's order; a move that finds the key too long under the shared lock is rerun once by the executor (`RespaceNeeded`), never retried by the handler; the run doubles up to 1,000 rows and, at the cap, writes over-limit keys and logs one `warn`; no key passes the limit otherwise. **Concurrent:** moves, re-spaces and creates from several sessions at once on overlapping runs end in a total order equal to some serial order, with no deadlock surfacing as `CONFLICT` and no key between stale bounds. | unit (`keysBetween`, handler with a fake repo) + property (order preserved, gaps uneven) + **integration, not held** (`order-respace.int.test.ts`, real executor and Postgres, D15) |
| AC-16 | Display properties show and hide exactly their columns and card fields; the defaults equal M1's columns; Title is always shown; < 768 px narrow rows show their fixed set (§7.3). | unit + story |
| AC-17 | `VirtualGrid` mounts only the columns and cards in view plus a fixed overscan for any board size, keeps the focused card mounted, and computes positions from `cardHeight` (§4.5) without measuring. **Gate proxy:** for 10,000 issues (one column, and spread over 10 columns with 5 lanes) and any scroll position, the number of mounted cards and rows stays under a fixed bound (the viewport's capacity plus overscan, plus the focused card). **60 fps:** measured with a Chrome performance trace during a scripted scroll through the same boards in both layouts, on the reference laptop: p95 frame time ≤ 16.7 ms. | unit (window arithmetic, mounted-node bound) + perf ⏸ (trace, checked by hand) |
| AC-18 | Board focus: `J`/`K`/`↑`/`↓` move within a column and across lanes, `←`/`→` to the nearest card of the next visible column, `Enter` opens; focus survives live moves and returns on revisit (SPEC-012 AC-5 extended to two dimensions). | unit (board focus model) |
| AC-19 | Every binding of §3.11 is registered with a command, shows in `?`, matches Linear's panel, passes the conflict and reserved-keys tests (`Mod+B` doesn't steal the editor's bold), and the `Alt` chords match on `event.code`. | unit (registry, conflicts) |
| AC-20 | The commands of §3.12 appear in the list context only, apply their change, and are unavailable where §3.7 says. | unit (command sources) |
| AC-21 | Accessibility: the list exposes the levels of §7.4; the board exposes one `listbox` per column (per lane with swimlanes) with `aria-multiselectable`, `option` cards with `aria-selected`, `aria-setsize` and `aria-posinset`, named cards and lanes; moves and refusals are announced; every new component passes axe in light and dark. | unit (announcer) + story (axe) |
| AC-22 | `issue.list` accepts `orderBy: estimate` (nulls last) and its order matches `compareIssues` for Estimate over the same rows. | unit (list model) + integration ⏸ |
| AC-23 | Group-by and order-by on a view mixing teams: named status groups merge same-name statuses in category order; label groups merge same-name labels; a drop into a named group sets the issue's own team's status (or refuses, E8). | unit |
| AC-24 | `cardHeight` is a pure function: the same input gives the same height; the height is a positive integer in [72, 132]; a longer title never gives a smaller height; adding a chip never gives a smaller height; an empty title and a title of 10,000 characters both stay in bounds; no input throws. The rendered BoardCard has exactly that height. | unit + property (fast-check over titles and chip lists) + story (rendered height equals `cardHeight`) |
| AC-25 | **Leak (re-spacing):** a re-space whose run holds a private team's issues sends a non-member only the `U`s of rows they can see, never an id, title or other field of an invisible issue, over the socket, catch-up and the operation's answer; the visible rows' new keys come from `keysBetween` with random gaps (its unit property: the keys are a sorted random sample of the key range, so the gap between two rows is not a function of how many rows lie between them). The accepted exception of permissions.md §5 (D14) is the only signal left. | leak test (`order-respace-leak.int.test.ts`, Postgres allowed) |
| AC-26 | Rows and cards are keyed by (group path, issue id): with Label grouping an issue with two labels renders two rows with distinct keys, focus sits on one copy, `J`/`K` visit both in view order, and an edit repaints both. | unit (focus model, `groupIssues` row keys) |
| AC-27 | **Undo of a move:** `positionInverse` gives the pre-dispatch neighbours from the store (`null` at an end; none when the store held no other issue); applying a move's optimistic and then its inverse's optimistic restores the issue's predecessor and successor among the held issues, for a single move, D4's automatic top move and a block move of a selection; the "changed since" check compares neighbours, never keys, so server jitter and a re-space don't count as a change. | unit + property (`packages/domain`, `packages/operations`; SPEC-022 AC-20 includes the order) |
| AC-28 | `hiddenColumns` holds at most 64 group keys of at most 100 characters and 4 KB in all; `ViewStateSchema` refuses more; the view-state resolver maps an unresolvable `{labelGroup}` grouping to Status with the note of E12 and drops unresolvable hidden keys, while `readViewState` only checks shape. | unit + property |
| AC-29 | My issues tabs offer every display option of §3.1 and the board, kept per tab as the user's personal display (`{myIssues: tab}` target, SPEC-021), with Reset to default and no Set as default (D18). `DEFAULT_VIEW_STATE` on a My issues tab gives exactly M1's My issues (SPEC-012 §3.9 items 3–4: named status groups in category, lowest-position, name order; priority order; the team key in the identifier; Completed and Canceled collapsed at first), checked against M1's fixtures. Team grouping orders teams by `sidebarTeams`. | unit (display commands, footer model) |

## 10. Metrics & performance

- A view of 10,000 issues: first paint < 200 ms from the replica in either layout; 60 fps scrolling (NFR-04, FR-VIEW-14), measured as p95 frame time ≤ 16.7 ms in a Chrome performance trace of a scripted scroll (AC-17; held, by hand), with the mounted-node bound as its gate proxy. `groupIssues` over 10,000 issues with grouping and sub-grouping < 50 ms on the reference laptop (perf ⏸).
- `cardHeight` over 10,000 issues < 20 ms; rebuilding one column's offsets after a single change < 1 ms for 1,000 cards (perf ⏸).
- A property change by drop or key paints in < 16 ms (NFR-01); a reorder paints in < 16 ms.
- Re-spacing (§4.3 item 6) usually writes 101 rows, and never more than 1,001. It holds the order lock exclusively for its transaction, so moves and creates wait for it; it is rare (keys reach 128 characters only after many inserts at one spot).
- One new log line: the `warn` "issue order keys over the limit" of §4.3 item 6 (run size, key length; no ids). No new events.

## 11. Open questions

| # | Question | Proposed default |
|---|---|---|
| Q1 | **Decided, see D5 and D14.** **Manual order design** (needs an ADR, §12): add `position {after, before}` to `issue.update`, or a separate `issue.move` operation? And how to keep keys short: re-space up to 50 issues on each side when a key passes 128 characters (§4.3 item 6), or something else (a nightly re-key, no limit)? | `position` on `issue.update` (a drop that changes a property and the position is one operation and one undo step); the 128-character limit with neighbourhood re-spacing, retried with all locks in id order. Recorded in a new ADR, ADR-0027 "Shared manual order of issues". |
| Q2 | **Decided, see D1.** Completed issues choices: the PRD's All · Past week · Past month · None, or more (past day, past 3 months)? | All · Past day · Past week · Past month · None; "past month" is the last 30 days (filter durations have no months, SPEC-003 §7.4). |
| Q3 | **Decided, see D2.** Show empty groups: one setting for both layouts, or one per layout? | One per layout, off in both (§4.1). |
| Q4 | **Decided, see D6.** Ordering by Estimate (the PRD's; Linear's ordering list has it too): largest or smallest first? Direction not observable in Linear (the team checked has no estimates). | Largest first, no estimate last. |
| Q5 | **Decided, see D7.** Priority ordering ties: keep M1's tie-break (most recently updated, then number, SPEC-012 D17) or use manual order like every other ordering? | Keep D17, so the M1 list doesn't change. |
| Q6 | **Decided, see D3.** Group order for Assignee and Priority: where do "No assignee" and "No priority" go? | Users by display name, then No assignee last; priority Urgent → Low, then No priority last. |
| Q7 | **Decided, see D8.** Dragging within a group when ordering isn't Manual: do nothing with a hint, or switch the view to Manual? | Do nothing, with the hint "Order by Manual to move issues within a group." |
| Q8 | **Decided, see D9.** Card height: fixed per view (two title lines reserved, so short titles leave space), or measured per card? Observed in Linear's web app on 2026-11-25: its cards vary in height with their labels and projects. Measuring conflicts with design-system §5.4 ("no measuring on render") and the 60 fps budget. | Varies, as in Linear: computed from the card's data by a pure function (§4.5), never measured (D9). |
| Q9 | **Decided, see D4.** Copy Linear's "a keyboard or command-menu change of the grouped property on a manually ordered board moves the issue to the top of its new column" (§3.7)? It changes the shared order for everyone. | Copy it, on boards ordered manually only. |
| Q10 | **Decided, see D10.** Does a position-only move change `updatedAt`, write history or emit `issue.updated` (webhooks, M6)? | None of the three. |
| Q11 | **Decided, see D11.** Drag and drop in-house on pointer events, or a library (for example dnd-kit)? | In-house; no new dependency. |
| Q12 | **Decided, see D12.** Offer Team grouping (Linear has it; the PRD's list doesn't) on multi-team views? | Yes, on views that can hold several teams; not droppable until M3. |
| Q13 | **Decided, see D13.** Offer grouping by a specific label group in addition to Label (Linear's board offers both "Label" and "Label group")? | Yes, one entry per label group. |

## Decisions

| # | Question | Decision |
|---|---|---|
| D1 | Q2: completed issues choices | **Decided by the user on 2026-11-25** ("we want same as Linear"): All, Past day, Past week, Past month, None (Past day is the last 24 hours, Past month the last 30 days). Checked in Linear's web app on 2026-11-25. |
| D2 | Q3: show empty groups, one setting or one per layout | **Decided by the user on 2026-11-25** ("we want same as Linear"): off by default in both layouts, with a separate toggle per layout; the board calls it "Show empty columns", the list "Show empty groups". An empty column is therefore a drop target only while its toggle is on. Checked in Linear's web app on 2026-11-25. |
| D3 | Q6: group order for Assignee and Priority | **Decided by the user on 2026-11-25** ("we want same as Linear"): grouped by assignee, members are alphabetical by display name (case-insensitive) and "No assignee" is last; "No priority" is last. Checked in Linear's web app on 2026-11-25. |
| D4 | Q9: keyboard change of the grouped property on a manually ordered board | **Decided by the user on 2026-11-25** ("we want same as Linear"): the issue lands at the top of the new column, with no toast. This is the spec's default (§3.7). Checked in Linear's web app on 2026-11-25. |
| D5 | Q1: manual order design | **Decided by the user on 2026-11-25:** accepted the proposed default: `position` on `issue.update` (one operation and one undo step for a drop that changes a property and the position), with the 128-character key limit and neighbourhood re-spacing retried with all locks in id order, recorded in a new ADR, "Shared manual order of issues" (ADR-0027). *Completed 2026-11-26 after review:* the retry is an executor-level rerun under a new order advisory lock, the writes use a new `repo.updateEach`, and the keys use random gaps (D14; §4.3 items 3 and 6). |
| D6 | Q4: ordering by Estimate direction | **Decided by the user on 2026-11-25:** accepted the proposed default: largest first, no estimate last. |
| D7 | Q5: Priority ordering ties | **Decided by the user on 2026-11-25:** accepted the proposed default: keep SPEC-012 D17, so the M1 list doesn't change. |
| D8 | Q7: dragging within a group when ordering isn't Manual | **Decided by the user on 2026-11-25:** accepted the proposed default: do nothing, with the hint "Order by Manual to move issues within a group." |
| D9 | Q8: card height | **Decided by the user on 2026-11-25:** cards vary in height like Linear's, computed from data, not measured. The height is a pure function of the title and the chips (§4.5), so virtualization stays smooth at 10k+ issues and design-system §5.4's "no measuring on render" holds. This replaces the proposed fixed 72 px. |
| D10 | Q10: position-only move and `updatedAt`, history, `issue.updated` | **Decided by the user on 2026-11-25:** accepted the proposed default: a position-only move changes none of the three. |
| D11 | Q11: drag and drop, in-house or a library | **Decided by the user on 2026-11-25:** accepted the proposed default: in-house on pointer events, no new dependency. |
| D12 | Q12: Team grouping on multi-team views | **Decided by the user on 2026-11-25:** accepted the proposed default: offered on views that can hold several teams, not droppable until M3. |
| D13 | Q13: grouping by a specific label group | **Decided by the user on 2026-11-25:** accepted the proposed default: one entry per label group, in addition to Label. |
| D14 | Re-spacing and private issues (review finding B4) | **Decided by the user on 2026-11-26:** re-spaced keys use **random gaps**, not even spacing, so a gap never counts the invisible issues inside it. The rough signal that remains (a re-space touched the user's rows, so roughly how big the run was) is an **accepted exception recorded in permissions.md §5**, like SPEC-001 D2's team keys. A leak test checks that a re-space never exposes the id, title or any field of an invisible issue (AC-25). §4.3 item 6, §5, §12. |
| D15 | Testing hold for re-spacing (review finding B5) | **Decided by the user on 2026-11-26:** an exception to the testing hold (plans README §6): the real-server concurrent re-spacing test of AC-15 (`order-respace.int.test.ts`, real executor and Postgres) is written now, with SPEC-022's `bulk-real-server.int.test.ts`. §12 records it in plans README §6. |
| D16 | Keyboard moves on a selection (review finding B3) | **Decided by the user on 2026-11-26:** `Alt+←`/`Alt+→`, or a bulk change of the grouped property on a manually ordered board, moves the selection **as a block to the top of the new column**, keeping its relative order. `Alt+↑`/`Alt+↓` and `Alt+Shift+↑`/`Alt+Shift+↓` with several issues selected are unavailable, with the hint "Move one issue at a time." §3.7, SPEC-022 §3.4. |
| D17 | Dropping into "No label" or "No <label group>" | **Decided by the user on 2026-11-26:** a drop into **No label** removes all the issue's labels, and a drop into **No <group>** removes all its labels of that group, so the issue lands where it was dropped. §3.6. |
| D18 | Display options on My issues (was "SPEC-023 decides") | **Decided by the user on 2026-11-26:** the My issues tabs get the filter bar, this spec's display options and the board, as a **personal display only** (no "Set as default"), stored through SPEC-021's `{myIssues: tab}` target. SPEC-023 specifies the page. §2, §3.1. |

## 12. Changes to accepted docs on acceptance

| Doc | Section | Exact change | Superseding ADR? |
|---|---|---|---|
| ADR-0027 (new) | — | **"Shared manual order of issues"**: one global `sortOrder` moved by `issue.update {position}` (and per patch of `issue.bulkUpdate`) with neighbour refs that are absent when unresolved; bounds computed over visible issues only; the order advisory lock (shared for moves and creates, exclusive for a re-space); the 128-character limit (an injectable executor dependency) and neighbourhood re-spacing with random gaps through `repo.updateEach`, reached by an executor-level rerun (`RespaceNeeded`), never a handler retry; the 1,000-row cap and its over-limit fallback; the accepted rough-count signal (D14); no history or `updatedAt` for a position-only change; the inverse by pre-dispatch neighbours (Q1, Q10, D14). Add it to `adr/README.md`. | New ADR (doesn't supersede one) |
| SPEC-011 | §6.1 `issue.update` | Add `position?: {after?: IssueRef \| null, before?: IssueRef \| null}` and §4.3's rules (absent neighbours, position-only writes); `issue.list` `orderBy` gains `estimate` for API callers. Dated "Changed (SPEC-020)". | No (the ADR above) |
| SPEC-011 | §4.5 Sort key, §6.2 | A person can now move an issue (SPEC-020 §4.3); keys are at most 128 characters except at the re-space cap; the optimistic `position` uses `keyBetween` and `jitterFromId`, and a position-only change predicts no `updatedAt`; `issue.create` takes the order lock shared before its team row. Q7's "until M2 adds manual ordering controls" is fulfilled. | No |
| SPEC-011 | §4.8 lock order and table | The global order starts with the **order lock** (`LOCKS.issueOrder`): order lock → workspace row → team row → status and label rows → issue rows → thread root. `issue.create` and edits with `position` take it shared, first; add the re-space writer: order lock exclusive → status and label key locks of the edit → the run and the moved issue `FOR UPDATE` in ascending id (SPEC-020 §4.3 item 6). Writers that don't touch `sortOrder` (cascades, auto-archive, purge) don't take it. | No (ADR-0027) |
| SPEC-011 | §5.1 repo bulk writes | Add `repo.updateEach(model, rows: {id, patch}[], {touchUpdatedAt})`: one patch per row, rows locked in ascending id, one `U` per row with its stored groups, the same refusals as `updateWhere` (no group fields). Used by re-spacing (SPEC-020) and `issue.bulkUpdate` (SPEC-022). | No |
| SPEC-003 | §4 references, §6 executor | Single references may be declared **absent when unresolved** (`orAbsent`), only on `issue.update`'s and `issue.bulkUpdate`'s `position.after` and `position.before` (pinned with SPEC-022's `LENIENT_REF_OPERATIONS` lint test). The executor reruns an operation once in a fresh transaction on a typed `RespaceNeeded`, within its retry budget; the handler context gains `orderJitter()`; the executor takes `orderKeyMaxLength` (default 128) as a dependency. | No (ADR-0027) |
| apps/server `src/db/locks.ts` (code, recorded here) | `LOCKS` | Add `issueOrder` (SPEC-020 §4.3 item 3). | — |
| SPEC-012 | §3.3 items 2–5, §4.1, §7.4, D17 | The list follows the view state (SPEC-020 §4.1); M1's fixed grouping, order and columns become `DEFAULT_VIEW_STATE`; the treegrid gains level 3 rows when sub-grouped. D17 stays the Priority ordering's tie-break (Q5). | No |
| SPEC-003 | §8 server-computed fields | `sortOrder` stays server-computed; `issue.update`'s `optimistic` may predict it for `position`. | No |
| domain-model.md | §4.6 Issue `sortOrder`; §4.15 | `sortOrder` "moved by `issue.update {position}`; at most 128 characters". §4.15: `display` is a `ViewState` (SPEC-020 §4.1). | No |
| domain-model.md | §7 issue domain | No new operation (the `position` input is on `issue.update`). | No |
| events.md | `issue.updated` row | A position-only update and a re-space emit no event (no `issue.updated` for the moved issue or any re-spaced row). | No |
| permissions.md | §5 leak checklist | Add: "`issue.update` `position` neighbours that are invisible are treated as absent, exactly like unknown ids, and the key computed for a move doesn't depend on invisible issues (SPEC-020 AC-14). A re-space never sends a non-member an id or field of an invisible issue (SPEC-020 AC-25)." | No |
| permissions.md | §5, after the SPEC-001 D2 exception | Add an **accepted exception (SPEC-020 D14, 2026-11-26):** "A re-space of the manual order rewrites the keys of up to 1,001 issues around an insertion point, private ones included. A non-member sees which of their own issues were rewritten and so has a rough idea of the run's size; the new keys use random gaps, so they don't count the invisible issues between two visible ones, and nothing else about an invisible issue is sent (`order-respace-leak.int.test.ts`)." | No |
| docs/07-plans/README.md | §6 testing hold, "Not held" | Add the exceptions the user granted on 2026-11-26: the real-server concurrent re-spacing test `order-respace.int.test.ts` (SPEC-020 AC-15, D15) and the bulk real-server suite `bulk-real-server.int.test.ts` (SPEC-022 AC-8, AC-9, AC-14). | No |
| sync-protocol.md | §10 | Manual-order moves, block moves and re-spaces join the convergence property generator, with the key limit injected at 12 so runs reach re-spacing (SPEC-020 AC-13). | No |
| SPEC-012 | §3.3 item 4 (focus), §7.3 | The focus model's ids for issue rows become row keys, (group path, issue id), because Label grouping shows an issue in several groups (SPEC-020 §3.3). §7.3's "compact rows" below 768 px are renamed **narrow rows**, so they don't clash with the 36 px compact density (design-system §2.5). Dated "Changed (SPEC-020)". | No |
| glossary.md | terms | Add **Display options** (a view's layout, grouping, ordering, properties and toggles; SPEC-020), **Manual order** (the one `sortOrder` everyone shares, moved by drag or `Alt` keys), **Swimlane** (a board's sub-group row across every column). | No |
| SPEC-021 | §4.4 scope check (coordination: a Draft another session owns) | The check covers **names** in `display`, not only ids: a status or label name in `hiddenColumns` (named status groups, merged label columns) must exist in a team the whole scope can see, or among workspace labels for a label; a name only a private team has is refused like a private id (SPEC-020 §4.1). | No |
| SPEC-023 | My issues (coordination: a Draft another session owns) | My issues tabs get the filter bar, SPEC-020's display options and the board, personal display only, stored as `{myIssues: tab}` (SPEC-020 D18). | No |
| shortcuts.md | §3.3 | Mark M2 keys live: `Mod+B` (`whileTyping: false`), `Shift+V`, `Alt+↑`/`↓`, `Alt+Shift+↑`/`↓`, `Alt+←`/`→` (board), `←`/`→` (board focus), `T` also on sub-group and lane headers. Replace the row "`Mod+Shift+←` / `→` (board)" with `Alt+←` / `Alt+→` (§3.9's reserved keys). Remove these keys from §3.9's reserved list. | No |
| design-system.md | §5.3 BoardColumn · BoardCard | "`Mod+Shift+←/→` moves the focused card between columns" → "`Alt+←/→`"; add the column ⋯ menu (Hide column), Hidden columns, swimlanes, card height computed from data (§4.5). Add DisplayOptions, SwimlaneHeader, HiddenColumns, VirtualGrid, DropIndicator to the inventory. | No |
| design-system.md | §2.5 | Add `--board-column-width` (320) and the lane header height (36, the group header's). Board card height is "minimum 72, maximum 132, computed from the card's data (SPEC-020 §4.5)". Columns are `--bg-group` with `--radius-md`; cards `--bg-panel`, `--radius-md`, hairline edge; no 1 px rules. | No |
| design-system.md | §3 Header, §5.3 ViewToolbar | Header: the right-side actions are filter, the **layout toggle** (List and Board icon buttons), display options, view ⋯. ViewToolbar gains the layout toggle and opens Display options (SPEC-020 §3.1, §7.1). | No |
| command-menu.md | §2 Toggles | Add the display commands of SPEC-020 §3.12 (list context). | No |
| SPEC-005 | §3 "URL state" | "filters and display (M2) are encoded in query params" → "filters (M2, SPEC-021) are encoded in the URL; display options are not (as Linear)". | No |
| PRD | FR-VIEW-03, 04 | FR-VIEW-03: add Team and label-group grouping (Q12, Q13); project and cycle grouping arrive with M3. FR-VIEW-04: ordering names follow Linear (Last created, Last updated), and Title and Assignee are added to the options (Linear's web app, 2026-11-25); FR-VIEW-03 also gains Status type grouping. | No |
| PRD | FR-VIEW-07 | "show sub-issues" arrives with M3 (sub-issues); M2 ships empty groups (off by default in both layouts, D2) and completed issues (All, Past day, Past week, Past month, None, D1). | No |

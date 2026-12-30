# SPEC-052: Timeline

Status: **Draft** · Milestone: **M5** · Date: 2026-12-30 · Covers: FR-VIEW-13 · Plan: [PLAN-052](../07-plans/PLAN-052-timeline.md)

## 1. Problem & goal

A list of dates doesn't show what overlaps or what is late. The timeline draws projects as bars on a calendar, from weeks to years, and lets people plan by dragging them.

## 2. Scope / non-scope

In: a Timeline layout for every projects list (workspace, team, saved project views, an initiative's projects), four zoom levels, bars, milestones and today, moving and resizing by mouse and keyboard, a timeline of initiatives, and the project view state for health and initiatives (filter, group, property), so that one slice owns that file.

Out: issues on the timeline (Linear doesn't have them either), dependencies (FR-PROJ-09, v2), date precision (FR-PROJ-08, v2), cycle overlays, drawing milestones by dragging, export, layouts below 768 px.

## 3. User flows

- **Open.** Display options → Layout: List or Timeline. The choice is part of the view state, so it is saved, shared and restored like grouping.
- **Look.** The timeline opens with today a third of the way in. Scroll sideways, or pick Week, Month, Quarter or Year. "Today" goes back.
- **Plan.** Drag a bar to move both dates, or an edge to move one. A tooltip shows the new dates. `Esc` cancels.
- **Add dates.** On a row with no dates, drag across the empty lane.
- **Keyboard.** `J`/`K` move between rows and `Enter` opens. `←`/`→` pan. `Alt+←`/`Alt+→` move the project by one step, and `Alt+Shift+←`/`Alt+Shift+→` move its target date.

## 4. Domain changes

No table and no migration: view states are JSON (`CustomView.display`).

`ProjectViewState` (`packages/domain/src/project-view.ts`), still `version: 1`:

| Field | Change |
|---|---|
| layout | `list` \| `timeline` (was `list`) |
| zoom | New: `week` \| `month` \| `quarter` \| `year`, default `quarter`. Optional on write |
| grouping | Adds `health` and `initiative` |
| properties | Adds `health` and `milestones` (the diamonds; timeline only). Both on by default |

`PROJECT_FILTER_FIELDS` adds `health` (enum, with none), `initiative` (refs, with none) and `healthAt` (`instant`, when the latest update was posted). `ProjectViewRow` adds `health`, `healthAt` and `initiativeIds`. `readProjectViewState` already falls back field by field, so an older client shows a timeline view as a list.

- Grouping by initiative puts a project under each of its initiatives, as Label grouping does for issues (SPEC-020 §3.3). Row keys are (group, project id). "No initiative" is last.
- Grouping by health: Off track, At risk, On track, No update.
- The scope check (`project-view-scope.ts`) treats `initiative` as a reference. Every initiative is visible to the workspace, so any scope may name one.

**Geometry** is one pure module, `timeline-scale`: calendar days ↔ pixels, ticks, bar and drag results. It uses calendar dates only, with no timezone except for "today" (the viewer's).

| Zoom | Pixels per day | Header rows | Step |
|---|---|---|---|
| Week | 40 | Month · day | 1 day |
| Month | 12 | Month · week start | 1 day |
| Quarter | 4 | Quarter · month | 1 week |
| Year | 1.5 | Year · quarter | 1 week |

## 5. Sync & permissions

The timeline draws rows that the replica already holds and adds no query, except progress as the list has it. What a viewer can't see isn't drawn: no gap, count or range hints at it. The scroll range comes from visible rows only. Editing dates is `project.update` (anyone who can see the project). Offline it all works, and edits queue.

## 6. API

- `view.create` and `view.update` accept the new view state. `initiative` filter values are checked like other references.
- `project.update` gains an `inverse` for `startDate` and `targetDate` if it has none, so a drag undoes with `Mod+Z`. One drag is one operation with both changed dates.
- No new operation or event.

## 7. UI

- **Frame:** a fixed 260 px left column (icon and name) and the calendar. The header and group headers stay in place. Rows are virtualized with `VirtualList`, and only bars and ticks in the visible range are drawn. Bars are HTML elements and the grid is one SVG. No new dependency.
- **Bar:** project color at low strength, a completed part from its progress, the name inside or beside it when it doesn't fit, then the chosen properties (health, lead, status).
- **Dates:** both ends are inclusive.

| Dates | Drawn as |
|---|---|
| Start and target | A full bar |
| Start only | A 28-day bar whose right end fades |
| Target only | A 28-day bar ending there whose left end fades |
| Neither | An empty lane with "No dates" by the name |

- **Milestones** with a target date are diamonds on the bar's row, filled when complete, with name and date on hover and focus. They can lie outside the bar.
- **Today** is an accent line. Weekends are shaded in Week zoom. An open project past its target has the due-date warning color at its right end.
- **Range:** from the earliest to the latest visible date and today, plus one screen each side, at most 10 years around today. A bar outside the screen shows an arrow by its name that scrolls to it.
- **Dragging** snaps to whole days in Week and Month, and to days with a guide at week starts in Quarter and Year. Moving keeps the length. An edge can't cross the other. The drag shows at once and is saved on drop. Moving a one-date bar moves that date; dragging its faded end sets the missing one.
- **Keyboard and screen readers:** a grid with one row per project, whose label reads "Launch, March 1 to April 15, On track, 40% complete". `Alt` moves announce the new dates. In the registry the timeline is a `timeline` component scope over `list`, and its `Alt` chords match on `event.code` and are off while typing. Zoom, Today, and set start or target date are commands in `Mod+K`.
- **Reduced motion:** no smooth scrolling.
- **Below 768 px** the layout falls back to the list and says so in Display options, as the board does.
- **Initiatives timeline:** `/initiatives` has a List / Timeline switch, kept in the URL (`?layout=timeline&zoom=quarter`). One row per initiative. The bar runs from the earliest start date of its **visible** projects to its target date, or as a one-date bar when one of them is missing. Only the target date can be dragged. Expanding a row shows its visible projects as ordinary bars.
- **Empty:** the list's own empty state. With rows and no dates at all: "No project here has dates. Drag across a row to add them."

## 8. Edge cases

- **E-1** A drag would put the start after the target: the edge stops at the other date, so a bar is at least one day long.
- **E-2** Someone else changes the dates during a drag: on drop, only the dates this drag moved are written, and the last write wins per field. If the project disappears, the drag ends and nothing is sent.
- **E-3** The server refuses the change: the bar goes back and a toast says why.
- **E-4** A drag that ends where it began sends nothing.
- **E-5** Dates more than 10 years from today are clipped at the edge with the arrow. Dragging doesn't change a clipped end.
- **E-6** A clock change or leap day: bars never shift, because only calendar days are used.
- **E-7** The day changes while the page is open: the today line moves at midnight local time.
- **E-8** A saved view filters by an initiative that is later purged: it matches nothing, and the chip reads "Unknown initiative".
- **E-9** A project is in two initiatives while grouped by initiative: both rows show the change of a drag on either.

## 9. Acceptance criteria

- **AC-1** Every projects list can switch to Timeline and back, and a saved view keeps its layout and zoom.
- **AC-2** Bars, fading ends, milestones and today are at the right days for every zoom (property test: day → pixel → day is the identity).
- **AC-3** Moving and resizing by mouse change exactly the dates of §7, in one operation, and one `Mod+Z` restores them.
- **AC-4** The keyboard can do everything the mouse can: move, change either date, add missing dates, pan, zoom and go to today.
- **AC-5** Filters, grouping and ordering give the same projects in the same order as the list.
- **AC-6** Health and initiative work as filter, group and property, on the client and in saved views.
- **AC-7** The initiatives timeline draws the bars of §7 from visible projects only.
- **AC-8** A non-member's timeline (bars, groups, range, counts) is identical with and without a private project in the data.
- **AC-9** Screen readers get each project's name, dates, health and progress as text.
- **AC-10** An older or malformed view state renders as a valid view and never fails.

## 10. Metrics / perf budget

500 projects with 2,000 milestones: first paint < 100 ms, and scrolling, zooming and dragging at 60 fps. The timeline is its own lazy chunk of < 25 KB gzipped.

## 11. Changes to other docs (not applied)

| Doc | Change |
|---|---|
| SPEC-034 §2, §4 | "List layout only in M3" → the state of §4; health and initiative fields |
| shortcuts §2, §3 | Scope `timeline`; `←`/`→` pan, `Alt+←`/`→` move, `Alt+Shift+←`/`→` target date (M5) |
| design-system §4 | A Timeline component entry: zoom scale, bar, diamond, today line |
| glossary | **Timeline:** a layout of projects or initiatives as bars on a calendar |

## 12. Open questions

None for the user. Linear's docs don't describe dragging, one-date bars or keys, so §7 is our reading. Check it against the live app at the acceptance gate if a browser session is available.

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-30 | (Draft) The layout is part of the project view state, so views share it with no migration |
| D2 | 2026-12-30 | (Draft) An initiative's bar is derived on the client from visible projects. Nothing is stored, so nothing can leak |

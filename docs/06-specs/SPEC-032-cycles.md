# SPEC-032: Cycles

Status: **Accepted** (M3 gate, 2026-12-16) · Milestone: **M3** · Date: 2026-12-16 · Covers: FR-CYC-01…07, FR-INS-01 (cycle graph) · Plan: [PLAN-032](../07-plans/PLAN-032-cycles.md)

## 1. Problem & goal

A team wants to plan two weeks of work, see how it is going, and have unfinished work carry over by itself. Cycles are created and closed by the server on the team's calendar; nobody has to remember to do it.

## 2. Scope / non-scope

In: per-team cycle settings, automatic creation and numbering, rollover, cooldown, auto-add, the cycle property on issues with filter and grouping, current / upcoming / past cycle pages, the burn-up graph with a frozen snapshot, editing a future cycle's dates, `cycle: "current"` for API and MCP.

Out: capacity estimate (FR-CYC-08, v2; see D1), start a cycle early (FR-CYC-09, v2), ICS feed (Later), favorites and sidebar entries for cycles (SPEC-034).

## 3. User flows

- **Turn on.** Team settings → Cycles: on/off, length 1–8 weeks (default 2), start day (default Monday), cooldown 0–2 weeks (default 0), upcoming cycles 1–15 (default 2), auto-add started and completed (both off).
- **Plan.** `Shift+C` on an issue or selection opens the cycle picker: Current, Next, later upcoming cycles, No cycle. Completed cycles aren't offered. The composer has the same field.
- **Work.** `G` `C` opens the current cycle of the active team. The page is a normal issue view (list or board, filters, display options) with a progress header: scope, started, completed, days left, and the graph.
- **Roll over.** At the end of a cycle, unfinished issues appear in the next one, each with "Moved from Cycle 12 to Cycle 13" in its activity.

## 4. Domain changes

### 4.1 Cycle (eager, team scope)

`id`, `teamId`, `number` (unique per team, consecutive), `name?`, `description?`, `startsAt`, `endsAt`, `state` (`upcoming` | `active` | `closing` | `completed`), `completedAt?`, `snapshot?` (json, set once). Display name is `name` or "Cycle N". At most one `active` or `closing` cycle per team (partial unique index). Cycles of a team don't overlap (INV-15).

Team gains the settings columns already listed in domain-model §4. Issue gains `cycleId?` (`ON DELETE SET NULL`).

### 4.2 Calendar

Boundaries are 00:00 in `Team.timezone`, computed on calendar dates and then converted to an instant, never by adding 24-hour multiples, so a DST change doesn't shift a cycle by an hour. Where 00:00 doesn't exist, the first instant of that date is used. `nextCycleBounds(settings, previousEnd, timezone)` is a pure function in `packages/domain`.

### 4.3 The tick

Queue `cycles-tick`, every 5 minutes, one team per transaction step:

1. **Close.** For an `active` cycle with `endsAt ≤ now`: lock the team row, lock the cycle row `FOR UPDATE`, write `snapshot`, set `closing`. Commit.
2. **Roll.** In batches of 500, each its own transaction: issues with this `cycleId` in Unstarted or Started get the next cycle's id and a `rolled_over` history entry. Backlog and closed issues stay. The query is its own cursor, so a crash resumes and nothing rolls twice.
3. **Finish.** When a batch finds nothing: set `completed` and `completedAt`.
4. **Activate** the upcoming cycle with `startsAt ≤ now`, only if no cycle of the team is `active` or `closing`.
5. **Generate** upcoming cycles up to the configured count.

A server that was down for several cycles closes them one at a time, oldest first. Each step checks state under the lock, so two workers are harmless.

### 4.4 Rules

- An edit that sets `cycleId` takes `FOR SHARE` on the cycle row (before the issue row) and refuses `closing` and `completed`. `FOR KEY SHARE` would not do: it doesn't conflict with the closing update, so an issue could slip in after the roll passed.
- Adding a Backlog issue to a cycle moves it to the team's first Unstarted status. Removing never changes status.
- Reopening an issue that sits in a completed cycle moves it to the active cycle, or clears the cycle if there is none (INV-13).
- Auto-add: an issue entering Started or Completed with no cycle joins the active cycle; during a cooldown, the next one for Started and the previous one for Completed.
- Settings changes regenerate only upcoming cycles with no issues. The settings page says which cycles keep their dates.
- Turning cycles off completes the active cycle without rollover, clears `cycleId` from its open issues and from issues in upcoming cycles, deletes the upcoming cycles, keeps completed ones.

### 4.5 Progress and graph

Points are estimates; with estimates off, every issue is 1; unestimated issues count 1 when the team setting says so (SPEC-010). Daily values are **derived on read** from issue timestamps and `IssueHistory` cycle changes by `cycle.progress`, and frozen into `Cycle.snapshot` at step 1. There is no daily snapshot job. The snapshot holds numbers only, never issue ids or titles.

## 5. Sync & permissions

Cycle rows follow statuses: a public team's cycles are in `workspace`, a private team's in `team:<id>`. An issue's cycle is always its own team's, so `cycleId` reveals nothing new. Any person who can see the team can read cycles; editing settings and cycles needs team membership or Admin. Setting an issue's cycle needs the same right as any issue edit. The header numbers and graph need the server; offline, the page shows the issue list and "Progress is available online".

## 6. API

| Operation | Notes |
|---|---|
| `cycle.list`, `cycle.get`, `cycle.current`, `cycle.progress` | Queries. *Changed 2026-12-30:* `cycle.list` is a `*.list` of SPEC-003 §7.1 (`nodes`, `pageInfo`, 25 by default; number order; filter by number, name, state and dates) |
| `cycle.update` | Name, description; dates only while `upcoming` and not overlapping (FR-CYC-07) |
| `team.updateCycleSettings` | Includes on/off |
| `issue.create`, `issue.update`, `issue.bulkUpdate` | New field `cycle: CycleRef \| null`; `CycleRef` is a uuid, a number, or `current` / `next` / `previous`, resolved against the issue's team on the server. Inverse restores the previous cycle **and** the status if the Backlog rule changed it |
| `cycle.tick` | System-only |

Filter engine: `cycle` (ref, `current`, `next`, `previous`, none). The words are not read by the engine itself: a caller rewrites them into cycle ids first (`expandCycleWords`, `packages/domain/src/cycle-filter.ts`), one cycle per team (`currentCycle`, `nextCycle`, `previousCycle`), so a view of several teams matches each team's own current cycle; a word no team has a cycle for matches nothing (its negation matches everything). *Built 2026-12-24.* Grouping: cycle. History: `cycle` in `updated`, kind `rolled_over`. Events: `cycle.started`, `cycle.completed`, `cycle.rolled_over`.

_Added 2026-12-30:_ `cycle: null` on `issue.create` and `issue.bulkCreate` means the new issue does not take its parent's cycle (SPEC-030 AC-1).

## 7. UI

Routes: `/team/:key/cycles` (Current, Upcoming, Past), `/team/:key/cycles/:number`. Empty states: "Cycles are off for this team" with a link to settings; "No issues in this cycle yet. Press Shift+C on an issue to add one". The graph is SVG drawn in the app with no new dependency, and has a text table for screen readers. *Changed 2026-12-30 (user: copy Linear):* the list splits into Current, Upcoming (soonest first) and Past, each row with dates, days left and progress. The cycle page has a header with the name (editable, `cycle.update`), state, dates (editable while upcoming; the picker shows the cycle's last day), days left and progress; the burn-up graph with axes, a legend, a today marker and a data table; then the issue list with filters and display options. Those filters and options are not saved, and a cycle has no board yet. Every day and date on these pages is read in the team's time zone, and the data table has one row a day. Editing is offered to team members and admins only.

## 8. Edge cases

- **E-1** DST starts or ends inside a cycle, or on its first day: boundaries stay at local midnight.
- **E-2** The server is off for five weeks on a two-week cycle: on start it closes and rolls each missed cycle in order.
- **E-3** The process dies between two roll batches: the next tick finishes, and no issue has two `rolled_over` entries for one close.
- **E-4** Someone adds an issue to the cycle while it is closing: `CONFLICT` "Cycle 12 has ended. Pick Cycle 13".
- **E-5** An issue is completed during the roll: whichever commits first wins; a closed issue is not rolled.
- **E-6** The team timezone changes: existing cycles keep their instants; newly generated ones use the new zone.
- **E-7** An offline client sets `cycle: current` and reconnects after the cycle ended: the client sends the cycle id it showed, so it gets E-4, not a silent move to another cycle.
- **E-8** No upcoming cycle exists at roll time (count was lowered): the roll generates one first.

## 9. Acceptance criteria

- **AC-1** Enabling cycles creates the configured number of numbered, non-overlapping cycles starting on the start weekday at local midnight.
- **AC-2** For any settings and IANA timezone, generated cycles are consecutive, non-overlapping and start at local midnight (property test).
- **AC-3** At cycle end, Unstarted and Started issues move to the next cycle with history; Backlog and closed issues stay.
- **AC-4** Interrupting the tick at any step and rerunning it gives the same final state as an uninterrupted run (property test).
- **AC-5** No issue can be assigned to a closing or completed cycle, including concurrently with the close.
- **AC-6** Auto-add follows §4.4 for started and completed, in and out of cooldown.
- **AC-7** Adding a Backlog issue to a cycle moves it to the first Unstarted status, and one undo restores both.
- **AC-8** The snapshot equals `cycle.progress` computed just before the close and never changes afterwards.
- **AC-9** A future cycle's dates can be changed; an overlapping change or a change to a started cycle is refused.
- **AC-10** Turning cycles off follows §4.4.
- **AC-11** The cycle filter and grouping give the same result on client and server, including `current`.
- **AC-12** A non-member of a private team receives none of its cycles, snapshots or progress numbers by any path.
- **AC-13** An MCP client can move an issue into the current cycle with `issue.update { cycle: "current" }` (unblocks SPEC-061 AC-22).

## 10. Metrics / perf budget

`cycle.progress` for a cycle with 500 issues < 150 ms server time. A roll batch holds the sync lock < 500 ms.

## 11. Open questions

None. Resolved questions are in Decisions.

## 12. Changes to accepted docs on acceptance

| Doc | Change | ADR |
|---|---|---|
| state-machines §4 | Add the `closing` state and the batched roll | No |
| ADR-0024 queue list | Add `cycles-tick` (and SPEC-030's `issue-automations`, SPEC-033's purge step) | Yes: ADR-0037, M3 job queues |
| SPEC-011 §4.8 | Cycle row `FOR SHARE` before the issue row | No |
| SPEC-020, 021, 022 | Cycle grouping, filter field, bulk field and inverse | No |
| METHODOLOGY M3 row | Drop "capacity" | No |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-16 | Capacity is not in M3. It stays v2, as the PRD has it (FR-CYC-08; was Q1, decided by the user) |

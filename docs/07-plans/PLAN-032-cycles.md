# PLAN-032: Cycles

Implements: [SPEC-032](../06-specs/SPEC-032-cycles.md) · Status: **Ready** (slices start on the user's go-ahead) · Date: 2026-12-16 · Milestone: **M3** · About 28 ideal days

Prerequisites on main: PLAN-020 (grouping), PLAN-021 (filters, views), PLAN-022 (bulk, undo). Independent of PLAN-030 and PLAN-033, so it can start first. The testing hold applies.

## Slices

### S1: Cycle calendar in the domain · M · ✅ Done 2026-12-16
`nextCycleBounds`, state rules, progress maths. Property tests over IANA zones. Needs: nothing.

> **As built (2026-12-16).** `cycle-calendar.ts` (`firstCycleBounds` for enabling, `nextCycleBounds` after that), `cycle-rules.ts`, `progress.ts` (shared with projects). `endsAt` is exclusive. The table and `Cycle` model came with migration `0021_m3_planning` (see PLAN-030 S1), so S2 adds no migration. INV-15 (no overlap) has no database constraint: writers check it under the team row's lock.

### S2: Model, settings and property · L
Migration (`cycles`, `issues.cycle_id`, team columns), Cycle sync model, `team.updateCycleSettings` with generate and disable, `cycle` on issue operations with the `FOR SHARE` rule, Backlog promotion, inverse, history. Needs: S1.

> **As built (2026-12-30).** `issue.bulkUpdate` takes `cycle` (SPEC-032 §6) with `issue.update`’s rules through `planIssueWrite`/`applyIssuePlan`: a refused element is skipped, parents are re-checked just before each write (no loop inside one call, each sub-issue its own place), a project’s team is added once and only when an element is applied, and a status change also refreshes `sourceOpen` and queues the automations (bulk did neither before). The prediction now moves a Backlog issue put in a cycle to the first unstarted status, so undo restores it. Unit tests pass; `bulk-planning.int.test.ts` not run. No web UI.

### S3: The tick · L
`cycles-tick` job: close, batched roll, finish, activate, generate. Fake-clock and fault-injection tests. Needs: S2.

### S4: Auto-add and reopen · M
Hooks into the status side-effect function. Needs: S2.

### S5: Progress and snapshot · M
`cycle.progress` from timestamps and history, snapshot write in the close step, `cycle.update`. Needs: S3.

### S6: Filter, grouping, picker · M
Filter field (client and SQL), cycle grouping, `Shift+C` picker, composer field, bulk bar entry, row display property. Needs: S2.

### S7: Cycle pages and settings UI · L
Routes, current / upcoming / past, progress header, settings screen, `G C`. Needs: S5, S6.

### S8: Burn-up graph · M
SVG graph with table fallback, live and frozen. Needs: S7.

### S9: Leak, sim and MCP check · M
Leak matrix, cycles in the sim generators, `cycle: "current"` through MCP. Needs: S3, S5.

## Migration & rollback

One table and additive columns; cycles are off for every team after the migration. Rolling back the image stops the tick and leaves the data.

## Test plan

| AC / E | Test |
|---|---|
| AC-1 | `cycle-settings.test.ts` |
| AC-2, E-1, E-6 | `cycle-bounds.prop.test.ts` |
| AC-3, E-5, E-8 | `cycles-tick.test.ts` |
| AC-4, E-2, E-3 | `cycles-tick.prop.test.ts` |
| AC-5, E-4, E-7 | `issue-cycle.test.ts`; race in ⏸ `cycle-close-races.int.test.ts` |
| AC-6 | `cycle-auto-add.test.ts` |
| AC-7 | `issue-cycle-undo.test.ts` |
| AC-8 | `cycle-progress.test.ts` |
| AC-9 | `cycle-update.test.ts` |
| AC-10 | `cycle-disable.test.ts` |
| AC-11 | `cycle-filter.prop.test.ts`; SQL side in the existing filter conformance run |
| AC-12 | `cycle-leak.int.test.ts` |
| AC-13 | `mcp-cycle.test.ts`; live demo ⏸ by hand |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| A large roll stalls sync for everyone | 500-issue batches, each its own transaction |
| Clock or timezone bugs show up once a year | Bounds are a pure function with property tests on real DST transitions |

## As built (2026-12-16)

Built on branch `m3-build`, 2026-12-16.

- **Done:** domain rules, storage, cycle operations, the `cycles-tick` job, team cycle settings, cycle list and cycle page, cycle on the issue page.
- **Also done:** the `cycle` filter by id (no `current` / `next` / `previous` values, not in the filter menu), a command menu entry for a team's cycles.
- **Not built:** `Shift+C` and other shortcuts, bulk set cycle, undo inverses, sim generators.
- **Not verified:** a rollover over a real cycle boundary on Postgres (the job's steps have unit coverage and one integration call).

**As built (2026-12-30), UI follow-up:** the cycle list and cycle page follow SPEC-032 §7 as changed 2026-12-30. Built: sections, editable name and upcoming dates, burn-up graph (`ProgressPanel`, shared with projects), filters and display options. Not built: board layout on a cycle; saved display options. Not run: e2e.

**As built (2026-12-30), review fixes:** graph days, labels and the data table use the team's time zone, one row a day; past cycles load progress when in view; editing is offered to members and admins only; Display options use menus, not browser selects. A list that comes back after "nothing matches" takes no focus (`useListReturns`, SPEC-021 §3.2); `selectIssues` and purge tests fix "now".

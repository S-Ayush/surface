# PLAN-020: Display options and board

Implements: [SPEC-020](../06-specs/SPEC-020-display-options-board.md) · Status: **Draft** (the coordinator sets Ready) · Order: **M2, a shared-foundation plan**. S1 (view state) merges first because PLAN-021 S2, S5 and S12 build on it. The domain, `packages/ui` and most server slices (§0.3) start at once. S5 waits for PLAN-022 S2 (the retry counter), S19 for PLAN-021 S2, S5 and S16, and S22 for PLAN-022 S3 · Depends on: M1 on `main` (PLAN-010 to PLAN-016, PLAN-011 S4 issue operations and the lock order, PLAN-012 S3 list and S1 shortcut engine, PLAN-016 v0.2 tokens and popover craft). Other M2 plans, by slice: **PLAN-022 S2** (the executor retry counter), **PLAN-022 S3** (`UI_CONTEXTS` with `list`), **PLAN-021 S2** (`resolveDisplay`, `sidebarTeams`), **PLAN-021 S5** (`viewPreference.set` and `.reset`), **PLAN-021 S16** (the view-state resolver and the pages that host the list and board), see §0.2. Later plans that depend on this one: PLAN-021 S2, S5, S12 and S16 (S1, S17), PLAN-022 S19 to S22 (S3, S4, S9, S10, S11) and PLAN-023 S24 (S19). Coordination notes for M2 are in `sessions/m2-coordination.md` (written by the coordinator).

> **Foundations this plan owns:** the view-state domain types and pure functions (`ViewState`, `readViewState`, `ViewStateSchema`, `DEFAULT_VIEW_STATE`, grouping, ordering, `completedWindowIncludes` and `completedWindowFilter`, the hidden-column keys) as S1 and S2; `position` on `issue.update`; `orAbsent` and the first `LENIENT_REF_OPERATIONS` list with its lint test; `LOCKS.issueOrder`; `ctx.order`; `RespaceNeeded`, its executor rerun and `recordable()`; `repo.updateEach`; re-spacing; display options; the board, swimlanes and drag and drop.
>
> **Branches:** `p020-s<n>-<topic>`, for example `p020-s1-view-state`.
>
> **Testing hold (README §6):** no new e2e, perf, smoke or Postgres tests, except what the user granted and what is never held. **Not held and written in this plan:** the leak tests `order-position-leak.int.test.ts` (AC-14) and `order-respace-leak.int.test.ts` (AC-25), the sync property suite file `issues-order-real-server.int.test.ts` (AC-13), and the one new real-Postgres exception of this spec, `order-respace.int.test.ts` (AC-15, AC-34; granted 2026-11-26, SPEC-020 D15). Leak and permission properties use `propertyParameters(…, { full: true })`; every other property states its full case count and fixed seed through `propertyParameters` (`@surface/config/properties`). **Held (⏸), not written:** `e2e/board-drag.spec.ts` (AC-9), the integration halves of AC-11, AC-12 and AC-22, and the perf traces of AC-17, the `groupIssues` budget and the `cardHeight` budget (SPEC-020 §10). Their unit parts are written now. Story tests (`pnpm --filter @surface/ui test:storybook`) need Chromium and are not in `pnpm check`: they are the UI slices' local Definition of Done, as in PLAN-005.
>
> **Linear is checked in Chrome by the coordinator or with the user, never with the Linear connector.** A difference from the spec is a dated spec change the user approves; no slice changes behaviour on its own.

---

## 0. Scope, boundaries and coverage

### 0.1 Slices at a glance

| Slice | Concern | Size | Needs (this plan) | Needs (other plans) | Migration |
|---|---|---|---|---|---|
| S1 | View state, completed window, hidden-column keys (domain) | M | none | none | none |
| S2 | Orderings and `groupIssues` (domain) | L | S1 | none | none |
| S3 | Order keys and move helpers (domain) | L | none | none | none |
| S4 | `dropPatch` (domain) | M | S2 | none | none |
| S5 | Executor: order lock, `ctx.order`, `RespaceNeeded` rerun | M | none | PLAN-022 S2: the retry counter | none |
| S6 | `repo.updateEach` | M | none | none | none |
| S7 | `orAbsent` and `LENIENT_REF_OPERATIONS` | M | none | none | none |
| S8 | `issue.list` `orderBy: estimate` | S | none | none | none |
| S9 | `position` on `issue.update`, normal mode | L | S5, S7 | none | none |
| S10 | Optimistic `position` and the store's ordered neighbour read | M | S9 | none | none |
| S11 | Re-spacing | L | S3, S5, S6, S9 | none | none |
| S12 | Re-space integration, leak and sync property tests | M | S10, S11 | PLAN-022 S2: the retry counter (read through S5) | none |
| S13 | `packages/ui` list: visible columns, nested headers, count toggle | M | none | none | none |
| S14 | The list on view state: keyed rows, sub-groups, columns | L | S1, S2, S13 | none | none |
| S15 | `cardHeight`, `BoardCard`, board tokens | M | none | none | none |
| S16 | `VirtualGrid`, `BoardColumn`, swimlanes, hidden columns | L | S15 | none | none |
| S17 | `DisplayOptions` and the toolbar buttons (`packages/ui`) | M | none | none | none |
| S18 | Board page: model, focus, create in column, hide column | L | S2, S14, S16 | none | none |
| S19 | Display options in the app: keys, persistence, My issues | L | S14, S17, S18 | PLAN-021 S2 (`resolveDisplay`, `sidebarTeams`), S5 (`viewPreference.*`), S16 (the resolver and the pages that host the list and board) | none |
| S20 | Drag and drop | L | S3, S4, S9, S10, S18 | none | none |
| S21 | Keyboard moves and the automatic top move | M | S3, S4, S9, S10, S18, S19 | none | none |
| S22 | Command-menu commands for display and moves | M | S19, S21 | PLAN-022 S3: `UI_CONTEXTS` | none |
| S23 | Accessibility, small screens, announcements, scale proxies | M | S18 to S22 | none | none |

**No slice needs a migration.** `sortOrder` exists since M1, view state is stored by PLAN-021's models, and the plan adds no model, no column and no sync group. Total about **70 ideal days** in 23 slices.

### 0.2 Cross-plan dependencies, by name

- **PLAN-021 S2: `resolveDisplay` and `sidebarTeams`** (Team grouping order). **PLAN-021 S5: `viewPreference.set` and `.reset`**. **PLAN-021 S16: the view-state resolver** (`apps/web/src/features/views/`, SPEC-021 §3.6 item 4: the E12 fall-back for a missing label group) **and the pages that host the list and board** (team tabs, built-in views). S19 is the only slice that needs them merged. S1 to S18 and S20 to S21 are written against the `ViewState` value and a `setViewState` callback, so they don't wait. The reverse direction, for the coordinator's graph: PLAN-021 S2, S5 and S12 need S1 (view-state types, `parseGroupKey`, `completedWindowFilter`), and PLAN-021 S16 needs S17 (the Display popover's footer slot and Reset). **PLAN-021 S2 also lists its own `hiddenColumns` key parser; S1 already exports `parseGroupKey`, so PLAN-021 should call it instead of writing a second one** (reported).
- **PLAN-022 S3: new `UI_CONTEXTS`** (the `list` command context). Only S22 needs it.
- **PLAN-022 S2: the `surface_executor_retries_total{cause}` counter.** PLAN-022 S2 owns it and declares the causes `serialization`, `deadlock` and `respace`. S5 only calls the `respace` count from the rerun; S12 reads the counter for its "no deadlock" assertion. S5 therefore needs PLAN-022 S2.
- **PLAN-022: `FOR NO KEY UPDATE` on team rows** (the §12 code row for `handlers/labels/access.ts`, `handlers/statuses/access.ts`, `handlers/teams/set-estimates.ts`, `handlers/teams/update-automations.ts`, starting with the failing deadlock test of SPEC-022 AC-14; PLAN-022 S1). Not scheduled here, and no slice here waits for it. S5 documents the order lock as first in the lock order and does not touch team-row lock modes.
- **Ownership of the pure move helpers.** S3 owns `keysBetween`, `positionFor`, `blockPositions`, `resolveSkippedAnchors`, `preOrderRuns`, `positionInverses` and `placedNeighbours`, and S4 owns `dropPatch`. PLAN-022 S19 to S23 use them and do not rebuild them. **PLAN-022 owns, on top of them** (the line is the boundary of `packages/domain`): `issue.bulkUpdate` and its handler (`eachOrSkip`, `elementFail`, element-scoped refs, `ctx.skips`; PLAN-022 S4 to S10); the `inverse` hook and the undo stack (PLAN-022 S20 to S23, which call `preOrderRuns`, `positionInverses` and `placedNeighbours`); selection; dispatching a selection move as chunks (PLAN-022 S19, which calls `blockPositions` and `dropPatch` per issue); the queue's `localKey`, `revise`, `onResult` and `withdrawn`. This plan owns the pure functions, the single-issue paths (`issue.update` with `position`, one drag, one keyboard move, one undo input) and the placement engine (S11), which `issue.bulkUpdate` calls with the applied elements and the skip set. **PLAN-022 S21 also lists building the ordered neighbour read `read.neighbour`; S10 builds it here (the ordered index and `neighbour`), so PLAN-022 S21 should only use it** (reported). Every test that needs the bulk handler or the undo stack is in PLAN-022's plan.
- **My issues and filters.** S19 owns display options and the board on My issues. PLAN-023 S24 adds the filter bar there afterwards and depends on S19.
- **New operations and M6 key rules.** S9 and S8 change inputs of existing operations only. If PLAN-060 S1 is on `main` when an operation slice starts or rebases, it follows that slice's key-permission rules. `sessions/m2-coordination.md` (written by the coordinator) says where that stands; M6's drafts are not copied here.

### 0.3 What can run in parallel

- **Domain:** S1 → S2 → S4, and S3 beside them.
- **Server:** S6, S7 and S8 start at once, and S5 as soon as PLAN-022 S2 (a small slice with no dependencies) is on `main`. S9 follows S5 and S7. S10 follows S9. S11 follows S3, S5, S6 and S9. S12 closes the server track.
- **`packages/ui`:** S13, S15 and S17 start at once. S16 follows S15.
- **Web:** S14 follows S1, S2 and S13. S18 follows S14 and S16. S19 needs PLAN-021 S2, S5 and S16. S20 and S21 need S9, S10 and S18. S22 needs PLAN-022 S3. S23 closes the plan.
- The three tracks don't share files except `packages/domain/src/index.ts` (one export line each) and `apps/web/src/shortcuts/registry.ts` (S19 only).

### 0.4 Edge cases, by slice

| Edge case | Slice | Edge case | Slice |
|---|---|---|---|
| E1 | S14, S18 | E24 | S16 |
| E2 | S9 (last write wins) | E25 | S16 |
| E3 | S9, S12 | E26 | S15 |
| E4 | S9 | E27 | S14, S18 |
| E5 | S9 | E28 | S4 |
| E6 | S7, S9 | E29 | S4 |
| E7 | S11 | E30 | S4 (per issue); the one `issue.bulkUpdate` is PLAN-022 |
| E8 | S4 | E31 | S21 (availability); selection is PLAN-022 |
| E9 | S4 (client check only; no server check in M2) | E32 | S3 (`blockPositions`), S21 (single path); the bulk dispatch is PLAN-022 |
| E10 | S4 | E33 | S3 (pure inverse); the stack is PLAN-022 |
| E11 | S4 | E34 | S11, S12 |
| E12 | S19 (the note); the resolver is PLAN-021 S16 | E35 | S5, S9 |
| E13 | S2 | E36 | S11 |
| E14 | S21 | E37 | S19 |
| E15 | S19 | E38 | S3 |
| E16 | S18, S19 | E39 | S3 |
| E17 | S2 (`groupIssues`), S19 (options offered) | E40 | S3 (skip rule); the bulk handler is PLAN-022 |
| E18 | S18 | E41 | S3 (`blockPositions`); the bulk handler is PLAN-022 |
| E19 | S14, S18 | E42 | S3 (`positionInverses` narrowing); the stack is PLAN-022 |
| E20 | S20 | E43 | S12 |
| E21 | S9, S10 | E44 | S3; the stack is PLAN-022 |
| E22 | S1 | E45 | S11 |
| E23 | S4 | | |

### 0.5 §12 code rows and the rules-file row, by slice

| §12 row (code, or a doc row a slice must make true) | Slice |
|---|---|
| `apps/server/src/db/locks.ts`: add `issueOrder` | S5 |
| SPEC-003 §6 and E5: `RespaceNeeded` rerun on `execute` and `executeSynced`, `recordable()`, one rate token, `ctx.order` replacing a per-handler jitter source (there is no `orderJitter()` in the code today: `issues/numbering.ts` calls `randomInt` itself), `orderKeyMaxLength` and the random sources as executor dependencies | S5 |
| SPEC-011 §4.5 and §6.2: `issue.create` takes the order lock shared before its team row | S5 |
| `.claude/rules/database.md`, retries line, third cause (`RespaceNeeded`) | Already on `main` (approved by the user, 2026-11-30); not slice work. The current text is the "Transactions" bullet of `.claude/rules/database.md`. S5 only makes the code match it |
| SPEC-011 §5.1 and sync-protocol §7: `repo.updateEach` (only `sortOrder`, one `U` per row) | S6 |
| SPEC-003 §4: `orAbsent` and the `LENIENT_REF_OPERATIONS` lint test | S7 |
| SPEC-011 §6.1: `issue.list` `orderBy` gains `estimate` | S8 |
| SPEC-011 §6.1, SPEC-003 registry rules: `position` input, description, keywords, example; position-only write through `repo.updateWhere(…, {touchUpdatedAt: false})` | S9 |
| SPEC-011 §4.8 lock order: order lock first, statuses then labels | S5 (the lock), S9 (the new writer, `issue-lock-order.test.ts`) |
| SPEC-003 §8: `issue.update`'s `optimistic` may predict `sortOrder`; no `updatedAt` for a position-only change | S10 |
| SPEC-011 §4.8 and SPEC-022 §5: `FOR NO KEY UPDATE` on team rows | PLAN-022, not this plan |
| design-system §2.5 and §5.3: `--board-column-width` (320), lane header height (36); BoardColumn, BoardCard, DisplayOptions, SwimlaneHeader, HiddenColumns, VirtualGrid, DropIndicator in the inventory | S15, S16, S17 |
| shortcuts.md §3.3: M2 keys live; the `Mod+Shift+←/→` row replaced by `Alt+←/→` | S19 (registry), S21 (handlers) |
| command-menu.md §2: the display commands | S22 |
| SPEC-012 §3.3 item 4 and §7.3: row keys in the focus model, "narrow rows", the treegrid level 3 | S14, S23 |
| domain-model, events.md, permissions.md, glossary, PRD, SPEC-005 §3 URL state | Applied at the gate (commit `5cbb106`); each slice re-reads the line it touches and fixes drift in its own PR |

### 0.6 Linear checks (Chrome, coordinator or user)

Each is a check of behaviour the spec marks as an assumption or as not observable. A difference is a dated spec change the user approves; nothing changes before that.

| Check | Slice | What to look at |
|---|---|---|
| LC-1 Title ordering direction (SPEC-020 §3.4: "the direction is an assumption: Linear's wasn't checked") | S2 | Order a Linear team's issues by Title: A to Z or Z to A, and whether the reverse button flips it |
| LC-2 Assignee ordering direction (same note) | S2 | Order by Assignee: A to Z by name, and where issues with no assignee go |
| LC-3 Estimate ordering direction (SPEC-020 Q4 and D6: decided by the user as largest first, but Linear's direction "wasn't observable") | S2, S8 | Needs a Linear team with estimates on. Only a check: D6 stays the user's decision |

---

## 1. Slices

### S1: View state, completed window, hidden-column keys · M
The first slice, because PLAN-021 builds on it: its models store a `ViewState` (S5), its scope check reads the hidden-column keys (S2), and its server part sends `completedWindowFilter` (S12). Pure `packages/domain`, no store, no DOM.
- **`packages/domain/src/view-state.ts`** (new): the `ViewState` type and strict `ViewStateSchema` (zod) of SPEC-020 §4.1: `version`, `layout`, `grouping`, `subGrouping` (never equal to `grouping`), `ordering`, `completedIssues`, `showEmptyGroups: {list, board}`, `showSubIssues`, `groupCount`, `properties` (no duplicates), `hiddenColumns` (at most 64 tagged keys of at most 100 characters, 4 KB as JSON in all). `DEFAULT_VIEW_STATE` (list, status, priority, all completed, empty groups off in both layouts, the M1 property set of §3.8). `readViewState(json)`: reads each field on its own, falls back to that field's default when it is missing or invalid, drops unknown fields, reads a `subGrouping` equal to `grouping` as `none`, never throws (the pattern of `readPreferences`, `packages/operations/src/ops/preferences.ts`). An over-size `hiddenColumns` reads as `{}`: this is a **plan choice**. The spec says only "that field's default" and does not say whether to truncate or drop the field.
- **`packages/domain/src/view-state-keys.ts`** (new): the tagged group keys of §4.1: `idKey`, `namedStatusKey(category, name)`, `labelNameKey(name)`, `NONE_KEY`, `valueKey(v)`, `groupingKeyOf(grouping)` (`labelGroup:<id>`), and `parseGroupKey(key)` that splits `status:<category>:<name>` at the first two colons only and the other tags at the first colon, returning `{kind: 'id' | 'status' | 'label' | 'none' | 'value' | 'unreadable', …}`. PLAN-021 S2's scope check calls it (instead of a parser of its own), so it is exported from `packages/domain/src/index.ts`.
- **`packages/domain/src/completed-window.ts`** (new): `COMPLETED_WINDOWS`, `completedWindowIncludes(issue, window, now)` (strict `>` against `now − 24 h, 7 d, 30 d`; a closed issue with neither date is outside; other issues always inside) and `completedWindowFilter(window, now)` (SPEC-021 §4.6's exact filter over the existing `Filter` tree of `packages/domain/src/filter/ast.ts`, which already nests `and` and `or`; absolute instants; never stored).
- Migration: none. Operations: none.
- **Tests (domain, colocated):** `view-state.test.ts` (valid input kept, each invalid or missing field repaired alone, unknown fields dropped, a newer client's unknown grouping and unknown property degrade, sub-grouping equal to grouping reads as none, strict schema refuses what `readViewState` repairs, the default's values), `view-state.prop.test.ts` (`readViewState` of any JSON never throws and always passes `ViewStateSchema`; reading is idempotent; a valid state reads as itself), `view-state-keys.test.ts` and `view-state-keys.prop.test.ts` (round trip of every tag; a status named `a:b` is `status:started:a:b`; a label named `none` is `label:none`, never `none`; the same status name in two categories gives two keys; 64 keys, 100 characters and 4 KB limits; the longest legal key of 67 characters passes), `completed-window.test.ts` and `completed-window.prop.test.ts` (`completedWindowFilter` over `filterIssues` agrees with `completedWindowIncludes` for a fixed `now`, with dates at `T`, `T ± 1 ms` and `null`).
- **Done when:** PLAN-021 S2, S5 and S12 can import `ViewState`, `readViewState`, `ViewStateSchema`, `DEFAULT_VIEW_STATE`, `parseGroupKey` and `completedWindowFilter` from `@surface/domain`, and `pnpm check` is green.
- **Covers:** AC-1 (the schema and reading; the rendering half is S14), AC-28 (schema, keys and sizes; the resolver half is PLAN-021 S16), AC-2 (the completed-window part), E22.
- **Docs:** none beyond the slice's "As built" note.

### S2: Orderings and `groupIssues` · L
All ordering and grouping logic as pure functions, extending `packages/domain/src/issue-order.ts` (which keeps `compareIssuesInGroup`, `statusGroups` and `namedStatusGroups` for the archive pages until S14 switches the list).
- **`packages/domain/src/issue-compare.ts`** (new): `compareIssues(ordering, lookups)` for the nine orderings of §3.4, each total (the last key is the id, byte order). Missing values (no assignee, due date or estimate) stay last in both directions; `reversed` flips the primary key only and is ignored for Manual; Priority keeps SPEC-012 D17's tie-break; Status orders Started, Unstarted, Backlog, Completed, Canceled, then status position; Title and Assignee compare case-insensitively; Estimate is largest first by the stored number (E13).
- **`packages/domain/src/issue-groups.ts`** (new): `groupIssues(issues, state, lookups, now)`. Groupings: none, status (a team view: statuses in workflow order, Triage and Duplicate left out; several teams: named status groups in category, lowest-position, name order as `namedStatusGroups`), status type, assignee (display name case-insensitive, No assignee last), priority, label (a team label and a workspace label with the same name are one group; an issue appears once per label; No label last), label group (one group per label of the group; a multi-select group lists an issue in each of its labels, an exclusive group in at most one; "No <group>" last), team (the lookups carry the teams already in sidebar order, so this slice does not need `sidebarTeams`; a single-team lookup reads a stored `team` grouping as none, E17). Sub-grouping builds a second level with the same options. Returns groups with `key` (the tagged key of S1), `path`, `count`, `estimateSum` (stored values, issues with none skipped, "N pts" text is the caller's), ordered issues, and **row keys `(group path, issue id)`** (`rowKey = path + '#' + issueId`; an issue with two labels has two rows). The completed window (S1) and Show empty groups (the exact groups of §3.9 per grouping) are applied here. Never touches the store.
- **Lookups** (`GroupLookups`): statuses, labels, label groups, users, team memberships, teams in order.
- Migration: none. Operations: none.
- **Tests:** `issue-compare.test.ts` (each ordering, ties, missing values last both ways, reverse, Manual ignores `reversed`, mixed estimate scales E13), `issue-compare.prop.test.ts` (total order: no two distinct issues compare equal; antisymmetry and transitivity; equals SPEC-012's `compareIssuesInGroup` for Priority), `issue-groups.test.ts` (every grouping, group order, counts, estimate sums, Show empty groups per grouping, label and label-group multiplicity, named status groups across teams AC-23, Team grouping order from the lookup and E17, completed window per window), `issue-groups.prop.test.ts` (each issue is in exactly the groups its value selects; counts sum correctly; row keys are unique; the output is stable under input order), `issue-groups-default.prop.test.ts` (`DEFAULT_VIEW_STATE` gives the same groups and row order as `statusGroups` for a team and `namedStatusGroups` for several teams: M1's list and My issues are unchanged).
- **Linear checks:** LC-1 (Title), LC-2 (Assignee), LC-3 (Estimate), §0.6.
- **Done when:** the unit and property tests pass, and the two M1 grouping functions are untouched.
- **Covers:** AC-2, AC-3, AC-23 (grouping half), AC-26 (row keys), AC-32 (Team grouping order and reading as none), E13, E17.
- **Docs:** none.

### S3: Order keys and move helpers · L
The pure position math that the server, the client and PLAN-022 S19 to S23 share. All in `packages/domain`. This slice and S4 own every pure move helper PLAN-022 uses (listed in §0.2).
- **`order-key.ts`**: `keysBetween(lo, hi, n, limit, random)` as SPEC-020 §4.2: the shortest length `ℓ ≤ limit` with at least `4n` valid keys between the bounds, else the shortest with at least `n`, else the shortest with at least `n` over the limit; Floyd's algorithm over `random(bound)` for distinct indices, sorted, mapped to keys. `random` is injected (`crypto.randomInt` in production, a scripted source in tests).
- **`move-anchors.ts`** (new): `positionFor(rows, line, moved)` (the nearest row above and below the line whose issue id is not in `moved`, as ids or `null`) and `blockPositions(ids, anchors, chunkSize)` with the three cases of §3.6 item 6 (a `down` anchor; only `up`; neither), the chunk dispatch order (view order, or reverse for cases (b) and (c)), first patches `{before: down}` or `{after: up}` or no position for the block's first issue, and no patch that names an issue of another chunk.
- **`move-skips.ts`** (new): `resolveSkippedAnchors(patches, skippedIndexes)`: the rule of §4.3 item 2 (an anchor naming a skipped element is replaced by that element's own `after` or `before`, along the chain; a loop or an unresolved end is absent). PLAN-022's `issue.bulkUpdate` handler calls it, and S11's placement engine uses it.
- **`move-undo.ts`** (new): `preOrderRuns(moved, read)`, `positionInverses(runs, moved)` (ascending pre-dispatch order, `after` the immediate predecessor, `before` the next unmoved element, a later chunk's first patch `{before}` alone when `before` is not null), and `placedNeighbours(issueId, moved, read)` (§4.2, §4.3 item 11), over `read.neighbour(id, 'prev' | 'next', skip)`. PLAN-022's `inverse` hook and undo stack call them; this plan's S10 supplies the store read.
- Migration: none. Operations: none.
- **Tests:** `order-key.test.ts` (extended: `keysBetween` bounds, lengths, the scripted source gives scripted keys, the cap fallback), `order-key.prop.test.ts` (new: every key strictly between its bounds and a valid fractional key; ascending and distinct; at most `ℓ` characters and `ℓ ≤ limit` when the bounds allow; the same source gives the same keys; no input but the arguments), `move-anchors.test.ts` (anchors skip every moved issue, another copy of the dragged issue (E38) and selected rows; an empty column gives the first issue no position and each next `{after: previous}` (E39); the three cases and the chunk orders of §3.6 item 6; the 600-issue block of AC-33 with `H` and `Z` rows, in all four skip and reject patterns, for `down`, `up` and empty-column anchors, as a simulation over a fake ordered list), `move-anchors.prop.test.ts` (any skip or rejection pattern: the applied issues keep the selection's order and stay together directly above the anchor; no patch names an issue of an earlier chunk), `move-skips.test.ts` and `move-skips.prop.test.ts` (first, middle, last and invisible skipped elements, loops, E40), `move-undo.test.ts` (the five traces of AC-27, each a test, including the three-chunk trace and the rejected chunk 2 of E44, and narrowing), `move-undo.prop.test.ts` (a move then its inverse restores each moved issue's predecessor and successor among the held issues; "changed since" by recorded neighbours is unchanged after a re-space, after the server's key replaces the prediction, and after another team's issues load: AC-30's pure half).
- **Done when:** properties pass at the gate's share and the helpers are exported for S9 to S11, S20, S21 and PLAN-022.
- **Covers:** AC-27 (pure half; the stack's use is PLAN-022's SPEC-022 AC-20), AC-30 (pure half; the stack with a fake store is PLAN-022's SPEC-022 AC-43), AC-31, AC-33 (pure half; the bulk handler half is PLAN-022's), E32, E33, E38, E39, E40, E41, E42, E44.
- **Docs:** none.

### S4: `dropPatch` · M
The `issue.update` input a drop or `Alt+←/→` sends, and the refusal text. Pure.
- **`packages/domain/src/drop-patch.ts`** (new): `dropPatch(issue, grouping, fromKey, toKey, lookups)` returns `{ok: true, input}` or `{ok: false, message}` for every row of the §3.6 table: Status (a team view), named status (the issue's own team's status of that name, else "DES has no status named In Review."), Status type (the first status by position of that category in the issue's own team, else "DES has no Started status."), Assignee (a private team's non-member refused: "Ada isn't a member of DES, so they can't be assigned DES issues."; this is a client check only, E9), Priority, Label (add the target, remove the source label, a drop to No label removes every label, D17; other-team and archived labels refused), Label group (as Label with the group's labels; "No <group>" removes only that group's labels; a same-name label across teams resolves to the issue's team's label first, else the workspace label, else "DES has no label named Frontend."), Team (always "Moving issues between teams arrives with M3."), None (reorder only). A drop that changes the column and the lane is one input, and the whole drop is refused with the lane's reason when either is refused (E23). A drop to the source group is a no-op patch.
- Migration: none. Operations: none.
- **Tests:** `drop-patch.test.ts` (every grouping and every refusal text; E8, E9, E10, E11, E23, E28, E29), `drop-patch.prop.test.ts` (a drop to the source group is a no-op; after applying the patch the issue is in the target group, checked with `groupIssues` from S2).
- **Done when:** AC-8's table is covered line by line.
- **Covers:** AC-8, AC-23 (the drop half), AC-32 (a Team drop is refused), E8, E9, E10, E11, E23, E28, E29, E30 (per issue; the one `issue.bulkUpdate` is PLAN-022).
- **Docs:** none.

### S5: Executor: the order lock, `ctx.order`, the `RespaceNeeded` rerun · M
The executor and context changes that every later server slice relies on. Nothing calls `RespaceNeeded` yet.
- **`apps/server/src/db/locks.ts`**: `LOCKS.issueOrder`, a new advisory key (shared by moves and creates, exclusive for a re-space; transaction-scoped).
- **`apps/server/src/executor/errors.ts`**: `RespaceNeeded`, a plain `Error` subclass, never a `SurfaceError`.
- **`apps/server/src/executor/transaction.ts`**: `inTransaction` takes `RespaceNeeded` for both `run` and `runSynced`: roll back, then run `fn` again at once with `{respace: true}`, no backoff and outside the `retries` budget of 40001 and 40P01, at most once per call; a second one in re-space mode is `INTERNAL`. `fn` receives the attempt's mode.
- **`apps/server/src/executor/execute.ts`**: `ExecutorDeps` gains `orderKeyMaxLength` (default 128, not configuration), `orderJitter` and `orderRandom` (`jitterFrom` of a `crypto` random integer and `crypto.randomInt` in production, injected in tests); `apply` builds `ctx.order = {respace, maxKeyLength, jitter(), random(bound)}` per attempt; `recordable()` returns `false` for `RespaceNeeded`, so `executeSynced` rethrows it out of its savepoint block; the rate token is taken once per call (the `rated` flag of `runSynced`, and `run`'s `beforeInput`), never by the rerun.
- **`apps/server/src/executor/context.ts`**: `HandlerContext.order`.
- **`apps/server/src/executor/metrics.ts`**: the rerun calls PLAN-022 S2's counter with the cause `respace` (S5 adds no other cause and does not declare the counter).
- **`apps/server/src/issues/numbering.ts` and `handlers/issues/create.ts`**: `issue.create` takes the order lock shared before its team row and takes its jitter from `ctx.order.jitter()` instead of calling `randomInt` itself. This keeps one source of order-key randomness the tests can inject.
- **Rules file:** nothing to edit. The user approved the `.claude/rules/database.md` change on 2026-11-30 and it is on `main` (the "Transactions" bullet already names the `RespaceNeeded` rerun). S5 makes the code match it.
- Migration: none. Operations: none.
- **Tests:** `executor-respace.test.ts` (new: a handler that throws `RespaceNeeded` once is rerun once with `respace: true` through `execute` and through `executeSynced`; no backoff; outside the deadlock retry budget, so a call that used its retries can still re-space; one rate token; never stored as an `INTERNAL` rejection; a second throw in re-space mode is `INTERNAL`; the counter counts `respace`), `executor-context.test.ts` (extended: `ctx.order` fields and injection), `issue-numbering.test.ts` (extended: the injected jitter is used), `issue-lock-order.test.ts` (extended: `issue.create` takes the order lock shared first).
- **Needs:** PLAN-022 S2 (the counter).
- **Done when:** the rerun is proven on both entry points with a stub handler, `issue.create` behaves as before, and `pnpm check` is green.
- **Covers:** AC-15 (the executor half), E35 (the rerun), the §12 rows for `locks.ts`, SPEC-003 §6 and E5, and `issue.create`'s lock.
- **Docs:** SPEC-003 §6 and E5 and the SPEC-011 lock-order table were updated at the gate; this slice checks them against the code.

### S6: `repo.updateEach` · M
The repo method re-spacing writes through (CLAUDE.md rule 2: only the repo layer writes synced tables).
- **`apps/server/src/sync/bulk.ts`**: `updateEachProblem(model, rows)` (refuses every field but `sortOrder`, refuses group fields, duplicate ids, empty patches) and `updateEachStatements(...)`: rows locked in ascending id (`ascendingIds`), one patch per row, one `U` per row with its stored groups.
- **`apps/server/src/sync/repo.ts`**: `repo.updateEach(model, rows, {touchUpdatedAt})`, logged through the normal buffer and flush; no `updatedAt` when `touchUpdatedAt` is false. The bulk-only import rule (`bulk-only-from-repo`, `.dependency-cruiser.cjs`) is unchanged.
- Migration: none. Operations: none.
- **Tests:** `sync-repo-bulk.test.ts` (extended: statements per row, ascending ids, refusals of any other field, `U` rows with stored groups, no `updatedAt`), `repo-guard.int.test.ts` (existing, unchanged, must stay green).
- **Done when:** `updateEach` is unit-tested without Postgres like `updateWhere`.
- **Covers:** AC-15 (the repo half), the §12 row for SPEC-011 §5.1 and sync-protocol §7.
- **Docs:** sync-protocol §7 was updated at the gate; check it.

### S7: `orAbsent` and `LENIENT_REF_OPERATIONS` · M
The single-reference form of lenient references and the lint that pins where it may be used. PLAN-022 adds `eachOrSkip` and `elementFail` to the same list.
- **`packages/domain/src/refs.ts`**: an `orAbsent(refSchema)` helper that adds an `x-surface-ref-or-absent` marker beside `x-surface-ref`.
- **`apps/server/src/executor/refs/plan.ts`** and **`resolve.ts`**: the plan reads the marker (`RefLocation.orAbsent`); a location marked `orAbsent` that does not resolve (unknown, purged, invisible, or outside an API key's `teamIds`) is left out of `ctx.refs`, the same way in every case, instead of failing the call. `execute.ts`'s key-narrowing backstop (`refOutsideKeyTeams`) treats such a location as absent too, never as `NOT_FOUND`.
- **`packages/operations/src/lint.ts`**: `LENIENT_REF_OPERATIONS`, pinned like `OPAQUE_ID_OPERATIONS`: the entries are `{operation, path, form}`, here only `issue.update` `position.after` and `position.before` with form `orAbsent`. The lint refuses `orAbsent` on any other operation or path (SPEC-003 §11, a new rule that SPEC-022 §11's rule 9 extends).
- Migration: none. Operations: none changed yet (S9 uses it). A test-only operation in `packages/operations/test/lint-fixtures/` covers the plan and resolver.
- **Tests:** `packages/operations/test/lint.test.ts` (extended: the list equals the two entries; `orAbsent` anywhere else fails the lint), `apps/server/test/ref-or-absent.test.ts` (new: unknown, purged, invisible-team and key-narrowed refs are all absent with the same result; a visible ref resolves; a required ref still fails), `refs.test.ts` in `packages/domain/src` (the marker round trips through the JSON Schema).
- **Done when:** an or-absent ref is absent in every unresolved case and the lint pins the list.
- **Covers:** AC-11 (the or-absent half, with S9), AC-14 (the answer is identical for unknown and invisible, with S9), E6, SPEC-022 AC-13's single-reference part.
- **Docs:** SPEC-003 §4 and §11 were updated at the gate; check them.

### S8: `issue.list` `orderBy: estimate` · S
For API and MCP callers only; views don't use it (SPEC-020 §6).
- **`packages/operations/src/ops/issue.ts`**: the `orderBy` enum of `issue.list` gains `estimate`. **`apps/server/src/handlers/issues/list-model.ts`**: `estimate` is an orderable field, largest first by default, nulls last, `id` as the last key. `apps/server/src/executor/list.ts` already writes `NULLS LAST` and the `(key, id)` keyset, so only the model changes.
- Migration: none. Operations: `issue.list` input is additive (no breaking change; the catalog snapshot is not touched by hand).
- **Tests:** `apps/server/test/issue-list-estimate.test.ts` (new: the compiled order is `estimate DESC NULLS LAST, id`; the cursor round trips across a null boundary), `packages/operations/src/ops/issue.test.ts` (extended: the input accepts `estimate`), ⏸ `issue-list-estimate.int.test.ts` (held: the order matches `compareIssues` for Estimate over the same rows).
- **Linear check:** LC-3 (Estimate direction), §0.6.
- **Covers:** AC-22 (unit half; the integration half is held).
- **Docs:** none.

### S9: `position` on `issue.update`, normal mode · L
The operation, the handler's normal path and the first leak test. Keys over the limit are written over the limit with the `warn` line until S11 replaces that with the rerun, so this slice is safe to merge alone.
- **Operation** (`packages/operations/src/ops/issue.ts`): `issueUpdate.input` gains `position?: {after?: IssueRef \| null, before?: IssueRef \| null}` with at least one non-null (`orAbsent` on both, S7), the description ("a neighbour that doesn't exist or that you can't see is ignored"), the keywords "reorder issue" and "move issue to top", and the example `{issue: 'ENG-2', position: {after: 'ENG-1'}}`. `pnpm registry:lint` passes. `issue.update`'s `optimistic` is S10's.
- **Handler** (`apps/server/src/handlers/issues/update.ts`, new `order.ts`, `core.ts` `updateIssue`, `access.ts`): the order lock shared first (S5), the status then label key locks, the moved issue `FOR UPDATE`; neighbours read, not locked. The bounds `lo` and `hi` as §4.3 item 3: only `after` takes the smallest visible key above it, only `before` the largest below it, `lo ≥ hi` recomputes `hi`, counting only the issues the actor can see (`visibleTo`, the same SQL filter as `queryHelpers`, after API key `teamIds`, live, the moved issue left out). A neighbour that is archived or deleted in a visible team still resolves (E5). Both neighbours absent: `position` is ignored (a position-only update writes nothing). Naming the issue itself by any ref form is `INVALID_INPUT` ("An issue can't be placed next to itself."). An archived or deleted moved issue is `CONFLICT`. The key is `keyBetween(lo, hi, ctx.order.jitter())`. A **position-only** change writes `repo.updateWhere('Issue', [id], {sortOrder}, {touchUpdatedAt: false})`, no history, no `issue.updated`, no `updatedAt`; a **combined** edit writes `sortOrder` with its other fields through `repo.update` and records history as usual. Over the limit: the key is written as is and one `warn` "issue order keys over the limit" is logged (no ids or titles); S11 changes this to the rerun.
- Migration: none.
- **Tests:** `apps/server/test/issue-position.test.ts` (new, handler with a fake repo and access: strictly between; only after; only before; `lo ≥ hi`; unknown, purged and invisible neighbours are absent and the other is used; both absent ignores `position` and applies the rest; self-reference; archived and deleted moved issue; archived and deleted visible neighbour; position-only writes through `updateWhere` with `touchUpdatedAt: false`, never `update`, with no history and no event; a combined edit records history; last write wins, E2), `issue-position.prop.test.ts` (the placed key is always strictly between its bounds and a valid key; the answer for an invisible neighbour equals the answer for an unknown id, with injected jitter), `issue-lock-order.test.ts` (extended: the order lock comes first, before the workspace and team rows, for `issue.update` with `position`), `order-position-leak.int.test.ts` (**leak, not held; Postgres**: a private team's issue as `after` or `before` for a non-member and for an API key outside the team gives the answer and stored key of an unknown id; nothing about the invisible issue is written or logged; the key for "after A" is the same whether or not an invisible issue lies between A and its visible successor; `propertyParameters(…, { full: true })`), ⏸ `issue-position.int.test.ts` (held: the integration halves of AC-11 and AC-12).
- **Done when:** a move by API works end to end in the unit harness, the leak test is green, and the registry lint is green.
- **Covers:** AC-11, AC-12 (server half), AC-14 (normal mode), E2, E3, E4, E5, E6, E21 (server half), E35.
- **Docs:** the §12 SPEC-011 rows were applied at the gate.

### S10: Optimistic `position` and the store's ordered neighbour read · M
The client prediction of a move.
- **`packages/operations/src/optimistic.ts`**: `OptimisticStore` gains an ordered neighbour read for Issue rows by `(sortOrder, id)`: `neighbour(model, id, 'prev' | 'next', skip)` (the nearest held row before or after, skipping a set of ids). This is the `read.neighbour` that SPEC-020 §4.2's undo helpers take; PLAN-022 S21 uses it. **SPEC-020 says it is "answered from the store's `sortOrder` index", but no such index exists**: `packages/sync-client/src/indexes.ts` holds hash indexes by value, so this slice builds an ordered index.
- **`packages/sync-client/src/overlay.ts`** and **`indexes.ts`**: an ordered `(sortOrder, id)` index over base plus overlay for Issue, kept up to date on every view change like `FieldIndex`, with a `neighbour` lookup in O(log n). No change for any other model.
- **`packages/operations/src/ops/issue.ts`** `issueUpdate.optimistic`: with `position`, predicts `sortOrder = keyBetween(lo, hi, jitterFromId(issueId))` over the held neighbours (a neighbour the store doesn't hold is absent, as on the server, E21); a position-only change patches `sortOrder` alone and leaves out `updatedAt` (today the patch always adds it: the `store.patch('Issue', id, { ...changes, updatedAt: at })` line); a combined edit predicts as before plus the key. No prediction of a re-space. `sortOrder` stays server-computed (SPEC-003 §8): the server's key replaces the prediction.
- Migration: none. Operations: no new operation.
- **Tests (gate):** `packages/operations/src/ops/issue-position.test.ts` (new: the same key on every overlay rebuild; position-only has no `updatedAt`; a neighbour the store lacks is absent; a combined edit; a refusal case predicts nothing), `packages/sync-client/test/overlay-order.test.ts` (new: `neighbour` equals a sort of the rows, with skips, after inserts, patches and removals in base and overlay; `overlay-order.prop.test.ts` for the same as a property), `overlay-scale.test.ts` (extended: a neighbour read at 10,000 issues touches a bounded number of rows, as a behaviour check with no clock).
- **Measurement and budget (deep tier, not the gate):** `packages/sync-client/test/overlay-order.perf.test.ts` (new) runs the ordered lookup with **10,000 issues**, including inserts, patches that change `sortOrder`, removals and overlay rebuilds with pending moves. The budget is the one the spec gives: a reorder paints in under 16 ms (SPEC-020 §10, NFR-01), which bounds the optimistic step of one move; the existing `overlay.perf.test.ts` budget stays as it is. I do not invent a separate budget. The slice records the measured numbers in "As built". If the measurement does not fit 16 ms, the slice stops and reports it, because that would break an NFR.
- **Done when:** applying a move's optimistic twice (an overlay rebuild) gives the same key, the measurement above is recorded and within 16 ms, and `overlay.perf.test.ts` (existing) is not slower.
- **Covers:** AC-12 (client half), AC-13 (the optimistic half), E21 (client half).
- **Docs:** SPEC-003 §8 was updated at the gate.

### S11: Re-spacing · L
The rerun target: what the handler does in re-space mode, and the placement engine PLAN-022's bulk handler calls.
- **`apps/server/src/handlers/issues/order.ts`** (extends S9): in normal mode, after its row locks, the handler computes the call's keys in memory, in input order; any key over `ctx.order.maxKeyLength` throws `RespaceNeeded` before any write. The S9 over-limit write moves to the cap and the out-of-plan fallback.
- **`apps/server/src/handlers/issues/respace.ts`** (new): re-space mode in the order of §4.3 item 6: the order lock exclusive; the call's status and label key locks; **plan** the runs with unlocked reads (the insertion point is where the over-limit key would sort among every row, hidden rows and any lifecycle state included; up to 50 rows each side, doubling until `keysBetween` fits, at most 1,000 run rows for the whole call, overlapping runs merged; a placement whose `after` is another placement of the call shares that gap, `after` wins over `before`); lock every row the plan names `FOR UPDATE` **in one ascending-id statement**, never grown afterwards; re-read the plan under the locks; run the per-element checks and the skip rule (`resolveSkippedAnchors`, S3) for a bulk call; assign `keysBetween(L, R, size, ctx.order.maxKeyLength, ctx.order.random)` to each gap's sequence; write the run through `repo.updateEach` (S6, only `sortOrder`, no history, no events, no `updatedAt`) and the call's own issues as in normal mode. At the cap, the shortest key that fits is used over the limit and one `warn` is logged. An **out-of-plan** placement (a skip moved its anchor outside the planned gaps) is written last, in input order, with `keyBetween` over the final keys of its neighbours (the keys this call re-spaced and the placements already written, the stored keys of every other row), over the limit if need be, with the same `warn` and no extra lock.
- **The engine API**: `placeIssues(ctx, placements, {skipped})` is the one entry that `issue.update` calls with one placement and `issue.bulkUpdate` (PLAN-022) calls with the applied elements of a chunk.
- Migration: none. Operations: none.
- **Tests:** `apps/server/test/order-respace.test.ts` (new, a fake repo and access that record lock statements and writes, with the key limit at 12: the rerun happens; every run is planned and grown with unlocked reads, then locked **once in one ascending-id statement** (a recorded statement list shows no second lock statement and ascending ids); overlapping bulk runs merge; each gap's sequence is written together; the run doubles up to 1,000 rows and, at the cap, writes over-limit keys and logs one `warn`; no key passes the limit otherwise; E7), `order-respace.prop.test.ts` (relative order of every rewritten row is unchanged; a call locks at most its own issues plus 1,000 run rows; the keys are the sorted draw of the injected random source; an unresolved or invisible neighbour gives the same writes as an unknown one in re-space mode), `order-respace-skips.test.ts` (AC-34: (1) a skipped `before` replaced outside the planned gaps gives an out-of-plan placement from `keyBetween` over the final keys, no lock statement, no `RespaceNeeded`, the `warn` line, a correct position; (2) a placement whose `before` is another placement is planned in that gap, directly before it, and `after` wins when both name placements; (3) a skipped middle element leaves the rest in plan; (4) the final order is right and the lock statements are the planned ones), `executor-respace.test.ts` (extended: `issue.update` with a long-key fixture is rerun and succeeds, through both entry points).
- **Done when:** with the limit at 12 a few dozen moves at one spot re-space, order is preserved, and no lock statement follows a write.
- **Covers:** AC-15 (unit and property halves), AC-34 (unit half), E7, E34 (the lock part), E36, E45.
- **Docs:** none; ADR-0027 describes it.

### S12: Re-space integration, leak and sync property tests · M
The tests that need Postgres. The leak tests and the sync property file are not held; `order-respace.int.test.ts` is the user's exception (D15).
- **`apps/server/test/order-respace.int.test.ts`** (real executor and Postgres; key limit injected at 12): a call that must re-space is rerun once through `/api/ops` and through `/sync/mutate`; moves, bulk-shaped placements through `placeIssues`, re-spaces and creates from several sessions at once on overlapping runs end in a total order equal to some serial order, with no deadlock (`surface_executor_retries_total{cause="deadlock"}` is 0) and no key between stale bounds; AC-34's cases against the real tables.
- **`apps/server/test/order-respace-leak.int.test.ts`** (**leak**, `propertyParameters(…, { full: true })`): a re-space whose run holds a private team's issues sends a non-member only the `U`s of rows they can see, never an id, title or other field of an invisible issue, over the socket, catch-up and the operation's answer; and for the second half of AC-14, in re-space mode a ref naming an invisible issue gets the answer, stored key and rewritten rows of an unknown ref given the same database and injected sources. The test also records the accepted exception (the estimate of hidden issues between two visible ones, permissions.md §5, SPEC-020 D19) as the only signal left.
- **Sync property suite** (`tests/sync-sim`; SPEC-020 D22, decided by the user on 2026-11-30): random moves and re-spaces run on the **real server and Postgres, under the harness's network faults** (`src/network.ts`). The fake hub is not extended: it holds only `DebugItem` and a second copy of the server's rules could hide a bug. `src/steps.ts` gains a move step (`issue.update` with `position` and a combined drop), `src/real-server.ts` injects the key limit 12, and the new `test/issues-order-real-server.int.test.ts` joins the generator so runs reach re-spacing. The file is added to `realFiles()` in `scripts/sim-deep-plan.mjs`.
- Migration: none. Operations: none.
- **Tests:** the three files above. Existing real-server files stay green.
- **Done when:** `pnpm test:int` is green on the three new files, and `sim:deep --file issues-order-real-server` has been run once at its full case count.
- **Covers:** AC-13 (the sync property half, real server and Postgres under network faults), AC-15 (integration half), AC-14 (re-space half), AC-25, AC-34 (integration half), E3, E34, E43.
- **Docs:** permissions.md §5 and sync-protocol §10 were updated at the gate; check them.

### S13: `packages/ui` list: visible columns, nested headers, count toggle · M
Presentational props, no store.
- **`packages/ui/src/components/IssueRow/IssueRow.tsx`**: a `columns` prop (the visible set and the order of §3.8; Title always), the narrow-row set below 768 px, the identifier showing the team key on request, and a row key prop for the group path. **`GroupHeader/GroupHeader.tsx`**: a `level` (1 for groups, 2 for sub-groups; the 36 px header, inset by `--row-inset`), the estimate-sum toggle on the count (hidden when no team has estimates), `aria-level` and collapsed names that include the count. Stories (light and dark, axe) for both.
- Migration: none. Operations: none.
- **Tests:** `packages/ui/test/issue-components.test.tsx` (extended), `issue-row-columns.test.tsx` (new: each column shows or hides, defaults equal M1's columns, Title is never hidden), `group-header-level.test.tsx` (new: level, count toggle, accessible name). Stories are the local DoD.
- **Done when:** the M1 list renders unchanged with no new props.
- **Covers:** AC-16 (the row half), AC-7 (headers, with S14), AC-21 (header names, with S23).
- **Docs:** design-system §5.3 inventory (applied at the gate; check it).

### S14: The list on view state · L
The list and My issues read a `ViewState` and the S2 functions. No stored state yet: the value is `DEFAULT_VIEW_STATE`, so M1 users see no change.
- **`apps/web/src/features/issues/list-model.ts`** (387 lines) moves its grouping onto `groupIssues` (`statusGroups` and `namedStatusGroups` stay exported for the archive and deleted variants of PLAN-015 S4). **`useIssueRows.ts`** feeds it the view state and the lookups. **`IssueList.tsx`** (693 lines) renders nested sub-group headers (`aria-level` 2, rows at level 3), the visible columns (S13), the count toggle, and `T` on a sub-group header. **`focus-model.ts`**: focus ids become row keys (group path, issue id), so `J`/`K` visit every copy of an issue in view order and a property key repaints all copies (E27). **`collapse-state.ts`**: keyed by view and grouping, `localStorage`, `try/catch`.
- **The seam for the board and PLAN-021 S16's pages:** a new `apps/web/src/features/views/IssueViewSurface.tsx` that takes the rows source, a `ViewState` and a `setViewState` callback and renders the list now (the board in S18). PLAN-021 S16's pages host it.
- **The completed window clock** (`apps/web/src/features/issues/completed-window-clock.ts`, new): re-evaluates `completedWindowIncludes` against the device clock when the view opens and every minute, so an issue leaves the window without a delta, and a focused row moves focus to its neighbour (E19).
- Migration: none. Operations: none.
- **Tests:** `issue-list-model.test.ts` and `issue-list-model.prop.test.ts` (extended: unchanged output for `DEFAULT_VIEW_STATE` against the M1 fixtures in `issue-list-fixtures.ts`), `issue-list-view-state.test.tsx` (new: grouping, sub-grouping and column changes render as specified), `issue-focus-model.test.ts` (extended: row keys; E27; an issue with two labels has two rows, focus on one, `J`/`K` visit both, an edit repaints both), `issue-list-collapse.test.ts` (new: collapse and `Alt+T` survive a reload on the device; Completed and Canceled start collapsed; AC-7), `completed-window-tick.test.ts` (new, fake timers: E19), `issue-list-columns.test.tsx` (new: AC-16 for the list), plus M1's list tests (`issue-list-page.test.tsx`, `issue-list-keys.test.tsx`, `issue-a11y.test.tsx`) unchanged and green.
- **Done when:** the M1 list and My issues are byte-identical in the existing tests, and a custom `ViewState` renders groups, sub-groups and columns.
- **Covers:** AC-1 (the rendering half), AC-7 (list half), AC-16 (list half), AC-26 (focus half), E1 (list), E19, E27.
- **Docs:** SPEC-012 §3.3 item 4 (row keys) and §4.1 were updated at the gate; check them.

### S15: `cardHeight`, `BoardCard`, board tokens · M
- **`packages/ui/src/board-card-height.ts`** (new, exported as `cardHeight`): the pure function of §4.5 with `wrapLines` (greedy over code points; a long word breaks at the limit; an empty title is one line) and the constants `CARD_TITLE_CHARS_PER_LINE` (proposed 36 at 320 px), `CARD_INNER_WIDTH` and the per-kind chip widths, **settled in this slice against the real font** and recorded in "As built". The height is `max(72, 24 + 16 + 4 + 20 * titleLines + (chipRows > 0 ? 8 + 20 * chipRows : 0))`, an integer in 72 to 132, with the avatar's width always reserved.
- **`packages/ui/src/components/BoardCard/`** (new): the card, rendered at exactly `cardHeight` (title clamped to the computed lines), the identifier above the title, up to three label chips then "+n", the avatar at the right end, no interactive children (pills are pointer targets only). `--bg-panel`, `--radius-md`, the hairline edge, no 1 px rules, v0.2 row states.
- **Tokens:** `--board-column-width: 320px` and the lane header height (36) in `packages/ui/src/styles/tokens.css`, with the generated `tokens.gen.ts` and `tokens-generated.test.ts` kept in step.
- Migration: none. Operations: none.
- **Tests:** `packages/ui/test/board-card-height.test.ts` (examples, the empty and 10,000-character titles, bounds), `board-card-height.prop.test.ts` (fast-check over titles and chip lists: the same input gives the same height; an integer in [72, 132]; a longer title never gives a smaller height; adding a chip never gives a smaller height; no input throws), `board-card.test.tsx` (the rendered height equals `cardHeight`; the fields follow the display properties, AC-16's card half; a title over two lines is clamped and the height stays at the two-line value, E26), `tokens-generated.test.ts` and `hairline-token.test.ts` (extended). Story: `BoardCard.stories.tsx` (light and dark, axe, rendered height equals `cardHeight`).
- **Done when:** the story's rendered height equals `cardHeight` for the sample cards.
- **Covers:** AC-24, AC-16 (card half), E26.
- **Docs:** design-system §2.5 (applied at the gate; check it).

### S16: `VirtualGrid`, `BoardColumn`, swimlanes, hidden columns · L
The two-axis window and the presentational board parts. No store.
- **`packages/ui/src/components/VirtualGrid/`** (new; `grid-window.ts` reuses `buildOffsets` and `indexAt` from `VirtualList/window.ts`): columns × rows and lanes over computed sizes (a fixed column width and header heights, a per-column table of cumulative card offsets from `cardHeight`, a binary search for the window), a fixed overscan, the focused card pinned mounted, sticky column headers and lane headers with swimlanes, scroll anchoring by the first visible card's offset when a height above the viewport changes (E25). **`BoardColumn`** (header with icon, name, count or estimate sum, `+`, ⋯ menu with **Hide column**; the column is a `listbox` with `aria-multiselectable`, cards are `option`s with `aria-selected`, `aria-setsize` and `aria-posinset`; the lane's part of a column is a `listbox` named "Todo, 12 issues"), **`SwimlaneHeader`** (a button with `aria-expanded`), **`HiddenColumns`** (the narrow last column with counts, **Show column**, a drop target), **`DropIndicator`**. "No issues" in an empty column.
- Migration: none. Operations: none.
- **Tests:** `packages/ui/test/virtual-grid-window.test.ts` (window arithmetic, the focused card stays mounted, positions from `cardHeight` with no measuring, E25 anchoring), `virtual-grid-mounted.test.tsx` (the gate proxy of AC-17: 10,000 issues in one column and spread over 10 columns with 5 lanes, at any scroll position, the mounted cards and rows stay under the bound of the viewport's capacity plus overscan plus the focused card; E24), `board-components.test.tsx` (column header, hidden columns list, swimlane toggle, listbox and option roles). Stories for each (light and dark, axe). ⏸ the 60 fps trace of AC-17 is checked by hand in S23.
- **Done when:** a 10,000-card column mounts a bounded number of nodes and the stories pass axe.
- **Covers:** AC-17 (gate proxy), AC-6 (presentational half), AC-21 (the structure; tested in S23), E24, E25.
- **Docs:** design-system §5.3 (applied at the gate; check it).

### S17: `DisplayOptions` and the toolbar buttons · M
Presentational, no store, no persistence.
- **`packages/ui/src/components/DisplayOptions/`** (new): the popover body of §3.1: Layout (SegmentedControl, List and Board), Grouping and Sub-grouping (Columns and Rows on a board; hidden controls are hidden, not disabled), Ordering with the reverse button (disabled for Manual, with the tooltip "Manual order can't be reversed." in `aria-describedby`), Completed issues, Show empty groups (named "Show empty columns" on a board), Display properties as `aria-pressed` toggle chips ("Show Labels"), and a **footer slot** that PLAN-021 fills with Reset to default and Set as default. Focus goes to its first control. The v0.2 popover craft (`--radius-lg`, `--shadow-e1`, `--bg-elevated`, no backdrop). Below 768 px it hides Layout and Display properties (§7.3).
- **`packages/ui/src/components/ViewToolbar/`** (new, design-system §5.3; **this slice creates it**): the right-hand actions in order, an **empty `filter` slot that PLAN-021 S13 fills**, the layout toggle (two IconButtons with `Mod+B` in their tooltips) and the Display button (with `Shift+V`). The Display popover's **footer slot** is built here too, with the **Reset to default** and **Set as default** buttons as presentational props (`showReset`, `onReset`, `showSetDefault`, `onSetDefault`); PLAN-021 S16 passes the handlers (S19 passes Reset only on My issues, D18).
- Migration: none. Operations: none.
- **Tests:** `packages/ui/test/display-options.test.tsx` (controls shown and hidden per §3.1 item 4, the reverse button's reason, chips' `aria-pressed`, the footer slot, narrow-width set), `view-toolbar.test.tsx` (buttons, tooltips, order). Stories in light and dark, axe.
- **Done when:** the stories pass axe and the model renders only the controls that apply.
- **Covers:** AC-4 (component half), AC-21 (Display options half), E37 (footer slot).
- **Docs:** design-system §3 and §5.3 (applied at the gate; check them).

### S18: Board page: model, focus, create in a column, hide a column · L
The board on the web side, behind `IssueViewSurface` (S14).
- **`apps/web/src/features/views/`** (the directory is shared with PLAN-021; this plan adds): `board-model.ts` (columns and lanes from `groupIssues`, hidden columns by grouping key, `cardChips(issue, state)` for `cardHeight`, per-layout Show empty columns), `BoardView.tsx` (the S16 grid fed from the store through `useBoardRows.ts`, a region named "<view name> board", one tab stop), `board-focus-model.ts` (one focused card keyed by row key; `J`/`↓` and `K`/`↑` within the column and on into the next or previous lane's part; `←`/`→` to the nearest card by index in the previous or next visible non-empty column; focus survives live re-sorts, follows a moved card, moves to a neighbour when its card leaves, and is restored on return, SPEC-012's rules in two dimensions), the `+` on a column or lane header opening the composer with that value (`features/issues/composer-request.ts`, named status group sets the team's status of that name), **Hide column** and **Show column** and **Show all columns** written through a `setViewState` callback, the "All columns are hidden." state (E18), live moves (E1; no animation), lanes that collapse with `T` and a click.
- **`IssueViewSurface.tsx`** (S14) renders the board when `layout === 'board'` and the width is at least 768 px; below that it renders the list and keeps the stored layout (E16).
- Migration: none. Operations: none (hidden columns reach storage in S19, through PLAN-021 S5's `viewPreference.set`).
- **Tests:** `apps/web/test/board-model.test.ts` and `board-model.prop.test.ts` (columns and lanes agree with `groupIssues`; hidden columns; Show empty columns per layout; one column named after the view for grouping None), `board-focus-model.test.ts` and `board-focus-model.prop.test.ts` (AC-18: moves within and across lanes, `←`/`→` skipping empty columns, survival of live moves, restore on revisit), `board-view.test.tsx` (header, count or estimate sum with the click toggle, `+` prefill with the column's and lane's value, Hide and Show column, swimlane `T` and chevron, empty column, E18), `board-small-screen.test.tsx` (E16), `board-live-update.test.tsx` (E1). Stories for the board states (light and dark, axe).
- **Done when:** a custom `ViewState` with `layout: 'board'` renders and navigates by keyboard in the unit harness.
- **Covers:** AC-6, AC-7 (swimlane half), AC-18, AC-5 (the narrow-width half), E1, E16, E18, E19 (board), E27 (board).
- **Docs:** none.

### S19: Display options in the app: keys, persistence, My issues · L
Wires S17 to storage and registers the whole §3.11 key map. **Needs PLAN-021 S2** (`resolveDisplay`, `sidebarTeams`), **S5** (`viewPreference.set` and `.reset`) and **S16** (the view-state resolver and the pages that host the list and board). PLAN-023 S24 adds the filters to My issues afterwards and depends on this slice.
- **`apps/web/src/features/views/display-options-model.ts`** (new): which controls show; changes build a partial `ViewState`; the hint texts. **`DisplayOptionsHost.tsx`** opens the popover (`Shift+V`, the Display button, "Show display options"), focus returns to the Display button or the focused row. Each change dispatches PLAN-021 S5's `viewPreference.set` (the personal display) with the full state; the footer slot (S17) gets PLAN-021 S16's handlers for Reset to default and Set as default; on a My issues tab only Reset to default (D18). The state a page shows is PLAN-021's `resolveDisplay(preference, default)` (PLAN-021 S2) read with `readViewState`.
- **Layout switch**: `Mod+B`, the layout buttons and "Switch to board layout" keep the focused issue focused and scrolled into view and keep grouping, ordering and properties (§3.2); Show empty groups and hidden columns are per layout.
- **Team grouping** is offered only on views that can hold several teams, ordered by PLAN-021 S2's `sidebarTeams` (passed to `groupIssues` as the teams lookup, S2). The E12 note "This view was grouped by a label group that no longer exists." shows once in the toolbar, from PLAN-021 S16's resolver.
- **My issues**: `MyIssuesPage.tsx` takes the `{myIssues: tab}` target and the board.
- **Shortcuts** (`apps/web/src/shortcuts/registry.ts`, `conflicts.ts`, `commands/catalog.ts`): every key of §3.11 as a registry entry with a command, `milestone: 'M2'`: `Mod+B` and `Shift+V` (`whileTyping: false`), `Alt+↑/↓`, `Alt+Shift+↑/↓`, `Alt+←/→` (board), `←`/`→` (board focus), and `T` extended to sub-group and lane headers. The `Alt` chords match on `event.code` (SPEC-012 §4.2). The `editor.moveUp/moveDown` and `settingsRow.moveUp/moveDown` bindings list the new list-scope ids in their `shadows`. Commands whose handlers come later (S21) are unavailable until then, as PLAN-012 S1 did. **`BUILD_MILESTONE`** (`apps/web/src/shortcuts/milestone.ts`) **stays `M1`** until PLAN-023 S27, the M2 close-out, changes it, so the keys stay hidden until then. A by-hand check before that sets it locally and does not commit it.
- Migration: none. Operations: none new (PLAN-021 S5's `viewPreference.set` and `.reset`).
- **Tests:** `apps/web/test/display-options-model.test.ts` (new: the controls and hints of §3.1), `display-options-commands.test.ts` (a change dispatches `viewPreference.set` through a fake dispatcher; focus returns; AC-4), `layout-switch.test.tsx` (AC-5: focus kept, options kept, per-layout toggles), `my-issues-display.test.tsx` (AC-29: every option, `{myIssues: tab}`, Reset only, `DEFAULT_VIEW_STATE` equals M1's My issues against the existing fixtures, Team grouping order), `shortcuts-conflicts.test.ts` and `shortcut-help.test.tsx` (extended: AC-19, every binding has a command and shows in `?`, `Mod+B` does not steal the editor's bold, the `Alt` chords use `event.code`, the `shadows`), `list-typing.test.tsx` (E15: `Mod+B` in a text field and in the editor).
- **Done when:** with PLAN-021 S2, S5 and S16 merged, a display change persists per view and per My issues tab, and the conflict test is green.
- **Covers:** AC-4, AC-5, AC-19, AC-29, AC-32 (the offering half), E12 (the note), E15, E16 (toolbar half), E37.
- **Docs:** shortcuts.md §3.3 (mark the keys live when PLAN-023 S27 raises the milestone; the table was updated at the gate).

### S20: Drag and drop · L
In-house on pointer events, no new dependency (D11), in both layouts.
- **`apps/web/src/features/views/drag-controller.ts`** (new, a pure state machine over synthetic pointer events): starts after 4 px, a placeholder at the source, the highlighted target, a drop line (`DropIndicator`, S16) only with manual ordering, autoscroll near an edge, `Esc` cancels, a drop outside any group cancels, and an issue deleted mid-drag cancels the drag (E20). **`drop-resolve.ts`**: from the pointer position and the window arithmetic (no measuring) to a target group, lane and drop line; `positionFor` (S3) gives the anchors, never a moved issue (E38).
- **Dispatch**: a drop into another group is one `issue.update` with `dropPatch`'s input (S4) plus `position` when ordering is manual; both the column and the lane in one input; a drop in the same group sends only `position` when manual, and nothing otherwise with the hint "Order by Manual to move issues within a group."; a refused drop snaps back, sends nothing and toasts the reason; the server's refusal rolls back the overlay and shows its message. A drop on a hidden column's entry applies that column's patch, and with manual ordering the issue goes to the top. The announcer says "Moved ENG-42 to In Progress". A drag of a selected card is PLAN-022's (`blockPositions` and one `issue.bulkUpdate`); this slice exposes the controller's `moved` set parameter for it.
- Migration: none. Operations: none new.
- **Tests:** `apps/web/test/drag-controller.test.ts` (AC-9: 4 px threshold, Esc, outside drop, refused drop, same-group hint, hidden-column drop, E20), `drop-resolve.test.ts` and `drop-resolve.prop.test.ts` (a drop line yields anchors that are never moved issues; with Label grouping another copy is never an anchor), `drag-autoscroll.test.ts` (fake timers), `drag-dispatch.test.ts` (the exact `issue.update` inputs through a fake dispatcher), ⏸ `e2e/board-drag.spec.ts` (held; checked by hand in S23).
- **Done when:** a drop in the unit harness dispatches the inputs of §3.6 for each grouping.
- **Covers:** AC-9, AC-31 (the drag half), E20, E2 (queued intents).
- **Docs:** none.

### S21: Keyboard moves and the automatic top move · M
- **`apps/web/src/features/views/move-commands.ts`** (new): `Alt+↑/↓` (one position within the group, Manual only), `Alt+Shift+↑/↓` (top or bottom of the group), `Alt+←/→` (the previous or next visible column: `dropPatch` for that column, and with manual ordering the top of the column), registered through `useCommand` for the handlers S19 left unavailable. A move at a group's edge does nothing, and `Alt+↓` never crosses into the next group. Hints: "Order by Manual to move issues.", "Group the board to move cards between columns.", "Move one issue at a time." (the selection parameter is passed in; the real selection and the bulk dispatch are PLAN-022's).
- **The automatic top move** (D4, `apps/web/src/features/issues/issue-pickers.ts`, `useIssueCommands.ts`): changing the grouped property by picker, `S` or the command menu on a manually ordered board adds `position: {before: <first card of the new column that is not the moved issue>}`, and none when the column has no such card; picking the current value sends nothing; a Label or label-group change by picker adds no automatic position; a list or another ordering sends none; no toast. For a selection the same rule gives `blockPositions` with `up` null (PLAN-022 dispatches it).
- Migration: none. Operations: none new.
- **Tests:** `apps/web/test/move-commands.test.ts` (each key's dispatch and `position`; edge no-ops; E14), `move-availability.test.ts` (each hint; E31), `grouped-property-move.test.ts` (the automatic move; current value sends nothing; Label grouping adds none; no `position` in a list; AC-10 and AC-31), `move-block.test.ts` (the block computation for a selection with `down`, and an empty column, E32, without the bulk dispatch).
- **Done when:** every key of §3.7 dispatches the expected input in the unit harness.
- **Covers:** AC-10 (single-issue half; the bulk dispatch is PLAN-022's), AC-31 (keyboard half), E14, E31, E32 (computation).
- **Docs:** shortcuts.md (with S19).

### S22: Command-menu commands for display and moves · M
**Needs PLAN-022 S3** (the new `UI_CONTEXTS`, `list`).
- **`apps/web/src/features/views/display-commands.ts`** (new) registered in `apps/web/src/features/commands.ts`, in the `list` command context only: Show display options; Switch to board or list layout; Group by… and Sub-group by… (sub-pages with §3.3's options); Order by…; Reverse order (unavailable for Manual); Show or Hide empty groups ("empty columns" on a board); Completed issues… ; Show or Hide property…; Move to top, Move to bottom, Move up, Move down (unavailable with several selected); Move to previous or next column (board only). They are web-app commands like SPEC-012's property commands, not new registry `ui` entries; a view-state change is dispatched through `viewPreference.set` and is not on the undo stack, a move is.
- Migration: none. Operations: none new.
- **Tests:** `apps/web/test/display-commands.test.ts` (AC-20: in the list context only, each applies its change, availability per §3.7), `command-sources.test.ts` (extended).
- **Done when:** the commands show in `Mod+K` on a list or board page and nowhere else.
- **Covers:** AC-20.
- **Docs:** command-menu.md §2 (applied at the gate; check it).

### S23: Accessibility, small screens, announcements, scale proxies · M
- **Structure and names** (AC-21): the list treegrid levels and header names including the count ("In Progress, 12 issues, collapsed"); the board region, one `listbox` per column (per lane with swimlanes), `option` cards with the setsize and position, named cards ("ENG-42, Fix login, Todo, Urgent, assigned to Ada") and lanes. **Announcements** (`features/issues/announcer.ts`): "Moved ENG-42 to In Progress", "Moved ENG-42 to position 3 of 12", "ENG-42 can't move there: <reason>". **Narrow rows** below 768 px (SPEC-012 §7.3, renamed from "compact rows" so it doesn't clash with the 36 px compact density): priority, identifier, title, status and assignee whatever the display properties; Display options keeps Grouping, Ordering and the toggles. Every new component has stories in both themes that pass axe.
- **Scale proxies**: a board of 10,000 issues in the unit harness mounts a bounded number of cards (AC-17's gate proxy, end to end through `BoardView`).
- **By hand (held, recorded in "As built")**: the 60 fps Chrome trace of a scripted scroll of 10,000 issues in both layouts (p95 frame time at most 16.7 ms), the drag checks of `e2e/board-drag.spec.ts`, and a keyboard-only walk of display options, board moves and a drag.
- Migration: none. Operations: none.
- **Tests:** `apps/web/test/board-a11y.test.tsx` and `list-a11y.test.tsx` (new), `move-announcer.test.ts` (new), `issue-small-screens.test.tsx` (extended: narrow rows, no board, no Layout control), `board-scale.test.tsx` (new). ⏸ `packages/ui/test/board.perf.test.tsx` and the trace (held).
- **Done when:** axe is green on every new story and the by-hand notes are in "As built".
- **Covers:** AC-21, AC-17 (end-to-end proxy), AC-16 (narrow rows), E16 (narrow rows).
- **Docs:** SPEC-012 §7.3 rename (applied at the gate); the M2 "As built" summary for this plan.

---

## 2. Modules touched

`packages/domain/src/{view-state,view-state-keys,completed-window,issue-compare,issue-groups,drop-patch,move-anchors,move-skips,move-undo,order-key,refs,index}.ts`, `packages/operations/src/{lint,optimistic}.ts` and `ops/issue.ts`, `packages/sync-client/src/{overlay,indexes}.ts`, `apps/server/src/{db/locks.ts,executor/{errors,transaction,execute,context,metrics}.ts,executor/refs/{plan,resolve}.ts,sync/{repo,bulk}.ts,issues/numbering.ts,handlers/issues/{update,create,core,access,order,respace,list-model}.ts}`, `packages/ui/src/{board-card-height.ts,components/{IssueRow,GroupHeader,BoardCard,BoardColumn,SwimlaneHeader,HiddenColumns,VirtualGrid,DropIndicator,DisplayOptions,ViewToolbar},styles/tokens.css,tokens.gen.ts}`, `apps/web/src/features/issues/{list-model,useIssueRows,IssueList,focus-model,collapse-state,completed-window-clock,issue-pickers,useIssueCommands,composer-request,announcer}.ts(x)`, `apps/web/src/features/views/*` (new, shared with PLAN-021), `apps/web/src/features/{commands,screens}.ts`, `apps/web/src/shortcuts/{registry,conflicts}.ts`, `apps/web/src/commands/catalog.ts`, `tests/sync-sim/src/{steps,real-server}.ts`, `tests/sync-sim/scripts/sim-deep-plan.mjs`
Docs, applied at the gate and re-checked by the slices: SPEC-003, SPEC-011, SPEC-012, SPEC-015, sync-protocol, domain-model, events, permissions, glossary, shortcuts, design-system, command-menu, PRD, SPEC-005 §3, and `docs/07-plans/README.md` §6 (the three exceptions are already recorded).

## 3. Migration & rollback

**No migration in any slice.** No table, column, index or sync group is added: `sortOrder` exists, and view state is stored by PLAN-021's models. Everything is forward-only code. **Other M2 plans do add migrations, and this changes what a rollback means:** once a database has run a migration an older version doesn't know, that version **refuses to start** on it (`apps/server/src/db/migrate.ts`, `docs/ops/upgrade.md`), so going back to a release from before M2 means **restoring the backup taken before the upgrade**. An older version never runs after the M2 migrations. Reverting this plan's code on `main` is a **new forward release** that keeps every migration. For this plan alone that is safe: keys already moved keep their values (`sortOrder` is an ordinary column), a re-space's `U` rows stay in `sync_log` and carry only `sortOrder`, and a release that no longer sends `position` simply makes `issue.update` ignore it (the input is optional, so no released operation breaks, `.claude/rules/operations.md`). The catalog snapshot is rewritten on release, never by hand. The UI slices revert freely; a view state that names a grouping an older client does not know reads field by field as the default (S1, E22). The 128-character limit and the 1,000-row cap are executor dependencies, not configuration, so `.env.example` and SPEC-004 §7 don't change.

## 4. Test plan (AC → test)

> ⏸ **Tests that need a browser, a running stack or Postgres are held** (README §6), except the leak tests, the sync property suite and the exceptions listed in the header. Held rows get no test for now and are checked by hand in S23. Unit and property parts are still written. Story tests (axe, visual) are the local DoD of the UI slices, outside `pnpm check`. A test file of PLAN-021, PLAN-022 or PLAN-023 is named only where the spec's own AC needs it; those names are that plan's to confirm.

| AC | Slice | Tests |
|---|---|---|
| AC-1 | S1, S14 | `domain/src/view-state.test.ts`, `view-state.prop.test.ts` (reading, repair, never throws, strict schema), `issue-groups-default.prop.test.ts` (S2), `web/test/issue-list-view-state.test.tsx`, `issue-list-model.prop.test.ts` against M1 fixtures (S14) |
| AC-2 | S2, S1 | `domain/src/issue-groups.test.ts`, `issue-groups.prop.test.ts` (groups, counts, sums, Show empty groups, Assignee order), `completed-window.test.ts`, `completed-window.prop.test.ts` (S1: strict boundary) |
| AC-3 | S2 | `domain/src/issue-compare.test.ts`, `issue-compare.prop.test.ts` |
| AC-4 | S19, S17 | `web/test/display-options-model.test.ts`, `display-options-commands.test.ts` (S19), `ui/test/display-options.test.tsx` + `DisplayOptions.stories.tsx` (S17) |
| AC-5 | S19, S18 | `web/test/layout-switch.test.tsx` (S19), `board-small-screen.test.tsx` (S18) |
| AC-6 | S18, S16 | `web/test/board-view.test.tsx`, `board-composer-prefill.test.ts` (S18), `ui/test/board-components.test.tsx` + stories (S16) |
| AC-7 | S14, S18 | `web/test/issue-list-collapse.test.ts`, `issue-list-view-state.test.tsx` (S14), `board-view.test.tsx` (swimlanes, `T`, chevron, S18) + stories |
| AC-8 | S4 | `domain/src/drop-patch.test.ts`, `drop-patch.prop.test.ts` |
| AC-9 | S20 | `web/test/drag-controller.test.ts`, `drag-dispatch.test.ts`; ⏸ held (e2e) `e2e/board-drag.spec.ts` (checked by hand in S23) |
| AC-10 | S21, S3 | `web/test/move-commands.test.ts`, `move-availability.test.ts`, `grouped-property-move.test.ts`, `move-block.test.ts` (S21), `domain/src/move-anchors.test.ts` (S3); the bulk dispatch of a selection is PLAN-022's |
| AC-11 | S9, S7, S3 | `server/test/issue-position.test.ts`, `issue-position.prop.test.ts`, `ref-or-absent.test.ts` (S7), `domain/src/move-skips.test.ts` (S3); the bulk handler's skips are PLAN-022's; ⏸ held (integration) `issue-position.int.test.ts` |
| AC-12 | S9, S10 | `server/test/issue-position.test.ts` (`updateWhere` with `touchUpdatedAt: false`, never `update`), `operations/src/ops/issue-position.test.ts` (no `updatedAt` in the patch); ⏸ held (integration) `issue-position.int.test.ts` |
| AC-13 | S10, S12 | `operations/src/ops/issue-position.test.ts`, `sync-client/test/overlay-order.test.ts` (S10); the sync property suite `tests/sync-sim/test/issues-order-real-server.int.test.ts`, key limit 12, on the real server and Postgres under network faults (S12; SPEC-020 D22; not held) |
| AC-14 | S9, S12 | `server/test/order-position-leak.int.test.ts` (S9, normal move; leak, not held), the re-space half in `order-respace-leak.int.test.ts` (S12); all with `propertyParameters(…, { full: true })` |
| AC-15 | S5, S6, S11, S12 | `server/test/executor-respace.test.ts` (S5), `sync-repo-bulk.test.ts` (S6), `order-respace.test.ts`, `order-respace.prop.test.ts` (S11), `order-respace.int.test.ts` (S12; the user's exception, D15; deadlock counter 0) |
| AC-16 | S14, S15, S23 | `web/test/issue-list-columns.test.tsx` (S14), `ui/test/board-card.test.tsx`, `issue-row-columns.test.tsx` (S13, S15), `web/test/issue-small-screens.test.tsx` (narrow rows, S23) + stories |
| AC-17 | S16, S23 | `ui/test/virtual-grid-window.test.ts`, `virtual-grid-mounted.test.tsx` (S16, the gate proxy), `web/test/board-scale.test.tsx` (S23); ⏸ held (perf) the Chrome trace, p95 frame time at most 16.7 ms, by hand in S23 |
| AC-18 | S18 | `web/test/board-focus-model.test.ts`, `board-focus-model.prop.test.ts` |
| AC-19 | S19 | `web/test/shortcuts-conflicts.test.ts`, `shortcut-help.test.tsx`, `list-typing.test.tsx` (E15) |
| AC-20 | S22 | `web/test/display-commands.test.ts`, `command-sources.test.ts` |
| AC-21 | S23, S13, S16, S17 | `web/test/board-a11y.test.tsx`, `list-a11y.test.tsx`, `move-announcer.test.ts` (S23); stories with axe in light and dark (S13, S15, S16, S17) |
| AC-22 | S8 | `server/test/issue-list-estimate.test.ts`, `operations/src/ops/issue.test.ts`; ⏸ held (integration) `issue-list-estimate.int.test.ts` |
| AC-23 | S2, S4 | `domain/src/issue-groups.test.ts` (named status groups and same-name labels), `drop-patch.test.ts` (S4) |
| AC-24 | S15 | `ui/test/board-card-height.test.ts`, `board-card-height.prop.test.ts`, `board-card.test.tsx` + `BoardCard.stories.tsx` (rendered height equals `cardHeight`) |
| AC-25 | S12 | `server/test/order-respace-leak.int.test.ts` (leak, not held; `propertyParameters(…, { full: true })`), with `order-respace.prop.test.ts` (S11) for the `keysBetween` properties |
| AC-26 | S2, S14 | `domain/src/issue-groups.test.ts` (row keys), `web/test/issue-focus-model.test.ts` (focus and repaint) |
| AC-27 | S3 | `domain/src/move-undo.test.ts` (the five traces, narrowing), `move-undo.prop.test.ts`; the undo stack's use of them is PLAN-022's (SPEC-022 AC-20) |
| AC-28 | S1 | `domain/src/view-state.test.ts`, `view-state-keys.test.ts`, `view-state-keys.prop.test.ts`; the resolver half (unresolvable `{labelGroup}` to Status with the E12 note, dropped hidden keys) is **PLAN-021 S16**: `apps/web/test/view-state-resolver.test.ts`; the name check is SPEC-021 AC-9 |
| AC-29 | S19 | `web/test/my-issues-display.test.tsx` |
| AC-30 | S3 | `domain/src/move-undo.prop.test.ts` (recorded neighbours, after a re-space, after the prediction is replaced, after another team's issues load); the stack with a fake store is PLAN-022's (SPEC-022 AC-43) |
| AC-31 | S3, S20, S21 | `domain/src/move-anchors.test.ts` (S3), `web/test/drop-resolve.prop.test.ts` (S20), `grouped-property-move.test.ts` (S21) |
| AC-32 | S2, S4, S19 | `domain/src/issue-groups.test.ts` (Team order, one team reads as none), `drop-patch.test.ts` (Team drop refused), `web/test/display-options-model.test.ts` (offered only on multi-team views) |
| AC-33 | S3 | `domain/src/move-anchors.test.ts`, `move-anchors.prop.test.ts` (the four cases, for `down`, `up` and an empty column); the handler and optimistic halves are PLAN-022's bulk tests, and the prediction half with `position` is `operations/src/ops/issue-position.test.ts` (S10) |
| AC-34 | S11, S12 | `server/test/order-respace-skips.test.ts` (S11); `order-respace.int.test.ts` (S12, integration half, D15) |

## 5. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Re-space deadlocks or reads stale keys next to concurrent moves and creates | One order lock first (exclusive for a re-space, shared for moves and creates), a plan with unlocked reads, then every row locked once in one ascending-id statement and never grown. A recorded-statement unit test (S11) and the concurrent real-server test (S12) assert it. The retries counter is read for deadlocks. |
| The rerun is lost on `/sync/mutate` (stored as `INTERNAL`, or the rate token taken twice) | `recordable()` excludes `RespaceNeeded` and the rerun is in `inTransaction`; S5's test runs a stub handler through both entry points, and S11 re-runs it with the real handler. |
| A private team's issues leak through a position neighbour or a re-space | A neighbour that doesn't resolve is absent in every case (S7); bounds count visible issues only; re-space rows go out as `U` only to their own groups. `order-position-leak.int.test.ts` and `order-respace-leak.int.test.ts` run every case in every tier. The estimate of hidden issues between two visible ones is the accepted exception of D19, not a bug. |
| The ordered neighbour read on the client is slow at 10,000 issues, or an optimistic replay recomputes it often | S10 builds an ordered index (O(log n) neighbour) instead of scanning `store.find`, pins the rows touched in the gate, and measures 10,000 issues in `overlay-order.perf.test.ts` against the spec's 16 ms. The spec assumes an index that does not exist today: this is real work, sized into S10. |
| 60 fps at 10,000 issues is only checked by hand | The gate proxies (S16, S23) bound the mounted nodes, `cardHeight` and the window are arithmetic with no measuring, and the trace is run by hand in S23 and recorded. |
| S19 and S22 wait on PLAN-021 S2, S5 and S16 and PLAN-022 S3, and the board is unreachable until S19 | Everything else merges first against `ViewState` and callbacks. The board is dead code until S19, which is acceptable and stated. The coordinator can start S19 as soon as PLAN-021 S2, S5 and S16 are on `main`. |
| `ViewToolbar` is built twice, or the `features/views/` directory collides with PLAN-021 | S17 creates `ViewToolbar` with an empty `filter` slot that PLAN-021 S13 fills, and S18 adds files, not edits, to `features/views/`. PLAN-021 S16 uses S17's footer slot. |
| The M2 shortcuts are registered but hidden because `BUILD_MILESTONE` is `M1` | Same as PLAN-012 S1: the keys exist and are tested; PLAN-023 S27 raises the milestone. By-hand checks before then set it locally and never commit it. Mouse access (toolbar buttons) works before that. |
| A new `list` command context does not exist yet | S22 depends on PLAN-022 S3. If that slips, the display popover and keys still work without `Mod+K` commands. |
| D4's automatic top move surprises (it changes the shared order from a picker) | Only on manually ordered boards, never on a list, never for Label groupings; picking the current value sends nothing; the undo restores the old neighbours (the same `position` inverse). Behaviour is the user's decision D4. |
| Over-limit keys when the cap or an out-of-plan placement is hit | The `warn` line and the fallback are specified (SPEC-020 §4.3 item 6) and tested; the next move near those rows tries again. |
| Two plans build the same piece (`completedWindowFilter`, `orAbsent`, `LENIENT_REF_OPERATIONS`, the retries counter, the `hiddenColumns` key parser, the ordered neighbour read) | Each has one owner. `completedWindowFilter`, the key parser (`parseGroupKey`), `orAbsent` and the ordered neighbour read are this plan's S1, S7 and S10; the counter is PLAN-022 S2, and S5 only adds the `respace` count. PLAN-021 S2 and PLAN-022 S21 each list a duplicate of one of these (reported). |

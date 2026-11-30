# PLAN-021: Filters, custom views and favorites

Implements: [SPEC-021](../06-specs/SPEC-021-filters-views-favorites.md) · Status: **Draft** (the coordinator sets Ready) · Order: **M2, a foundation plan and the last UI plan of the milestone** (S1, S2, S3, S9, S10 and S17 can start at once; the model slices S4 to S6 go one at a time through the migration queue; the client slices S11 to S16 follow; S18 to S22 close the plan) · Depends on, by slice: **PLAN-020 S1** (view-state types, hidden-column keys, `completedWindowFilter`; for S2 and S5), **PLAN-020 S1 and S2** (S12), **PLAN-020 S14** (`IssueViewSurface`, the list on view state; for S16), **PLAN-020 S17** (`DisplayOptions` with its footer slot and `ViewToolbar` with its `filter` slot; for S13 and S16), **PLAN-022 S3** (`UI_CONTEXTS`; for S13, S16, S18, S19 and S21), **PLAN-022 S13, S14, S22 and S25** (selection, the refresh hook and bulk availability, the undo stack, the registry of displayed rows; for S22 only), **PLAN-023 S3** (URL log redaction; for S14); PLAN-011 and PLAN-012 (the issue operations, the list, `filterIssues`, the partial replica; all merged), PLAN-010 (labels and statuses; merged), PLAN-015 (purge; merged), PLAN-016 (v0.2 tokens; merged). **No slice waits for PLAN-022's context menus (PLAN-022 S28 to S33 build them after these slices) or for PLAN-023's profiles (PLAN-023 S22 puts the star there and depends on S19).** Notes and the cross-plan waits are in `sessions/m2-coordination.md` (the coordinator keeps it)

> **Foundations this plan owns:**
> - The Filter tree work: chips, the Advanced filter builder model, `?filter=` encoding, relative-date resolving (`resolveRelativeValues`), and the filter-engine checks (the conformance test reaches nested trees).
> - The synced models **`CustomView`, `ViewDefault`, `ViewPreference` and `Favorite`**, with their sync groups, migrations and leak tests; the references **`ViewRef`** and **`FavoriteRef`**; the operations `view.*`, `viewPreference.*` and `favorite.*`.
> - **The scope check** (`viewScopeProblems`, ids and names), shared by the client and the server.
> - **Team pinning, the size-based on-demand limit, `teamBytes` and `ReplicaLocks.query`** (ADR-0028), and **the server part of a view** (`IssueSummary` fields, `scope` on `issue.list` and `issue.count`, `issue.groupBy` by team).
> - The UI: filter bar, `?filter=` URLs, view tabs, custom views, favorites, label pages and the user's team order.
> - The clean-up of favorites and label-page preferences when a label, view or issue is deleted or purged.
>
> **Not owned here (named as dependencies):** the view-state types and functions, the completed window, manual order and the board (PLAN-020 S1 to S3, S14, S17, S18); the new `UI_CONTEXTS`, bulk operations, undo, selection, peek and every context menu (PLAN-022 S3, S13, S14, S22, S25, S28 to S33); `rateBucket`, `logFields`, URL log redaction, search, recents, profiles and the home choices (PLAN-023 S1 to S4, S22, S25).
>
> **Branches:** `p021-s<n>-<topic>`, for example `p021-s4-custom-view-models`.
>
> **Testing hold ([plans README §6](README.md#6-testing-hold-e2e-smoke-and-integration)):** no new e2e, perf, smoke or Postgres tests, except these, which are written as usual:
> - the **leak tests** this plan names (§3 of each model slice and the table in §5 below), including the new reads and lock paths (`scope`, `groupBy` by team, `favorite.list`, the cascades);
> - the **sync property suite** (the four models join the generator, S5 to S8);
> - the existing **filter conformance test** `apps/server/test/issue-filter-conformance.int.test.ts`, which S1 widens.
>
> Leak and permission properties use `propertyParameters(…, { full: true })` (`@surface/config/properties`). The exceptions granted for M2 (`order-respace.int.test.ts`, `bulk-real-server.int.test.ts`, `issue-search.int.test.ts`) belong to other plans and are not used here. Rows marked ⏸ in §4 stay unwritten and are checked by hand; their unit parts are written now. Story tests (`pnpm --filter @surface/ui test:storybook`) need Chromium and are not in `pnpm check`: they are the UI slices' local Definition of Done.
>
> **Linear is checked in Chrome, by the coordinator or with the user, never with the Linear connector.** Each check is listed in the slice that builds the behaviour (summary in §6). If Linear differs from the spec, the difference is a **dated spec change that the user approves**. The slice neither guesses nor changes the spec alone.

---

## 1. Slices

Sizes: S ≤ 1 day, M 2 to 3 days, L 4 to 5 days. Each slice is one branch and one PR, mergeable alone with a green `pnpm check`. About 72 ideal days in all.

**New operations and M6.** The operation slices (S3, S5 to S9) follow PLAN-060 S1's key-permission rules (`keyPermission`, `sessionOnly`, the pinned lists) if that slice is on main when they start or rebase, giving each new operation a permission. They never weaken SPEC-021 §5.2's rules for keys narrowed by `teamIds` (no personal views, no `teamOrder`, no workspace-view writes); a choice that would change one of those goes to the user first. The coordination notes are in `sessions/m2-coordination.md`.

| Slice | Title | Size | Depends on | Migration |
|---|---|---|---|---|
| S1 | Chip, builder, URL and relative-date functions | M | none | no |
| S2 | Scope check, display resolution and view helpers | M | PLAN-020 S1 | no |
| S3 | Reads for a view's server part | M | none | no |
| S4 | `CustomView` and `ViewDefault`: models, groups, `ViewRef`, reads | L | none | yes |
| S5 | `ViewPreference` | M | S2, S4, PLAN-020 S1 | yes |
| S6 | `Favorite`, and clean-up on purge and label delete | L | S4, S5 | yes |
| S7 | `view.create`, `view.update`, `view.delete` | L | S2, S4, S5, S6 | no |
| S8 | `view.setDefaultDisplay` | M | S2, S4, S5, S7 | no |
| S9 | Team order in `user.updatePreferences` | S | none | no |
| S10 | Replica size and team locks | M | none | no |
| S11 | Pins and the size-based on-demand limit | L | S10 | no |
| S12 | The view source: pinned teams plus the server part | L | S2, S3, S11, PLAN-020 S1 and S2 | no |
| S13 | Filter bar, filter menu and chips | L | S1, PLAN-020 S17, PLAN-022 S3 | no |
| S14 | Filters in the URL and relative dates | M | S1, S13, PLAN-023 S3 | no |
| S15 | Advanced filter builder | L | S1, S13 | no |
| S16 | Team tabs, built-in views, display defaults and the view-state resolver | L | S2, S4, S5, S8, S13, PLAN-020 S14 and S17, PLAN-022 S3 | no |
| S17 | `ViewIcon`, view colour and emoji | M | none | no |
| S18 | Custom views: dialogs, page, Views pages | L | S1, S7, S8, S14, S16, S17, PLAN-022 S3 | no |
| S19 | Favorites: sidebar section, star, commands | L | S6, PLAN-022 S3 | no |
| S20 | Sidebar items and the team order | M | S9, S16, S18, S19 | no |
| S21 | Label pages | M | S6, S12, S13, S16, S19, PLAN-022 S3 | no |
| S22 | Server part wiring, keys, undo, accessibility and the hand checks | M | S12, S16, S18, S19, S20, S21, PLAN-022 S13, S14, S22 and S25 | no |

**Order and parallelism.**
- **At once:** S1, S3, S9, S10, S17; S2 once PLAN-020 S1 has merged.
- **Models, one migration branch at a time:** S4, then S5, then S6. S7 and S8 follow S6. S9 has no migration, so it can run beside them.
- **Client chain:** S10, then S11, then S12 (S12 also needs S2, S3 and PLAN-020 S1 and S2; it waits for nothing in PLAN-022 or PLAN-023).
- **UI:** S13 starts once S1, PLAN-020 S17 and PLAN-022 S3 are in; S14 and S15 run in parallel after S13; S16 needs S8, S13, PLAN-020 S14 and S17 (not S19, which waits for S16); S18 needs S7, S14, S16 and S17; S19 needs S6; S20 follows S18 and S19 because they edit the same `Sidebar.tsx`; S21 follows S12, S16 and S19; S22 is last: it waits for PLAN-022 S13, S14, S22 and S25, and none of them waits for S22 (PLAN-022 S25 waits for S3 and S12; PLAN-020 S19 waits for S2, S5 and S16; PLAN-023 S22 waits for S19 and PLAN-023 S27 waits for all).
- **Hot files:** `Sidebar.tsx` (S19 then S20), `router.tsx` (S16, S18, S20, S21), `subscriptions.ts` (S11 alone; PLAN-022 does not touch it) and `apps/server/src/issues/purge-steps.ts` (S6, and PLAN-023 adds its recents step; the order does not matter, each adds a line).

### S1: Chip, builder, URL and relative-date functions · M
Pure code in `packages/domain/src/filter/` (new files `chips.ts`, `builder.ts`, `normalize.ts`, `url.ts`, `relative.ts` and `view-filters.ts`, exported from `filter/index.ts`). No change to `FilterSchema`, `FILTER_LIMITS`, `ISSUE_FILTER_FIELDS` or the SQL compiler (SPEC-021 §4).
- `chipsFromFilter` and `filterFromChips` (§3.2 item 6's grammar: the canonical node of each chip, the root `and`, the `advanced` chip that keeps its subtree, a root that is not an `and`); `builderFromFilter`, `filterFromBuilder` and `normalizeFilter` (§3.11 item 4, never run on API or URL trees, E25).
- `builtInFilter(tab)` (§3.1's table), `effectiveFilter`, `viewParts`, `urlFilterFor` and `storedFilter` (§3.3 item 4, E51), `filterForSave` (§3.4 item 2, `{filter}` or `{tooLarge: 'depth' | 'nodes'}`, E50).
- `resolveRelativeValues(filter, snapshot)` by the same resolver `resolveFilter` uses (`resolve.ts`, `time.ts`): `YYYY-MM-DD` in the snapshot's zone for `dueDate`, a UTC instant for the instants; `me` stays (E52).
- `encodeFilterParam` and `decodeFilterParam` (§3.3 item 2: UTF-8, base64url without padding; `decode` never throws and returns "invalid" for a value `FilterSchema` refuses).
- **Filter conformance** (§3.11 item 11): widen the generator of `apps/server/test/issue-filter-conformance.int.test.ts` so the sample reaches at least 3 levels of groups and puts chip-shaped nodes (the `or` of "no value" and values) inside `or` groups, and assert both on the generated sample. This test already exists and is not held.
- Migration: none. Operations: none.
- **Tests:** `packages/domain/src/filter/chips.test.ts` (each row of the grammar table, non-canonical nodes become one `advanced` chip, a bare root condition, a root `or`), `chips.prop.test.ts` (round trips for every chip list and every canonical tree; any other tree comes back canonical with the same rows under `filterIssues`), `builder.test.ts` and `builder.prop.test.ts` (round trip both ways; `normalizeFilter` is idempotent and never changes the matched rows), `url.test.ts` and `url.prop.test.ts` (round trip for every valid filter; decode never throws), `relative.prop.test.ts` (for any `ctx`, `filterIssues(rows, resolveRelativeValues(f, s), ctx)` equals `filterIssues(rows, f, {…ctx, now: s.now, timeZone: s.timeZone})`; UTC−8 and UTC+14 at 23:50 and 00:10), `view-filters.test.ts` (`builtInFilter`, `effectiveFilter`, `viewParts`, `urlFilterFor` for E51's two chips, `filterForSave` at 8 levels and 200 nodes from Active, a root `or` at 8 levels returns `tooLarge`), and the widened conformance test.
- **Done when:** every property above passes in the gate share and in `pnpm test:deep`; the conformance test's sample assertion fails when the generator is narrowed (checked once by hand and recorded in "As built").
- **Covers:** AC-2 (the property part), AC-3, AC-5 (functions), AC-24 (builder model, `normalizeFilter`, the conformance obligation), AC-25 (round trip), AC-38 (`filterForSave`), AC-39 (`urlFilterFor`), AC-40 (resolver); E25, E50, E51, E52.
- **Docs:** the domain-model §5 sentence on nested trees (SPEC-021 §12), if it is not already there.

### S2: Scope check, display resolution and view helpers · M
Pure code in `packages/domain/src/`, used by the client before sending and by the server on every write (SPEC-021 §4.4). Needs PLAN-020 S1, which exports the view-state types and the key helpers (`parseGroupKey` and the key builders in `packages/domain/src/view-state-keys.ts`). **S2 imports `parseGroupKey` and builds no second parser**: it keeps only the scope check's own rules (what the actor and the whole scope may see).
- `view-scope.ts`: `viewScopeProblems(filters, display, scope, lookups)` with the two steps (item 1: every id and name resolves for the actor; item 2: the whole scope can see it), each `hiddenColumns` key read with PLAN-020 S1's `parseGroupKey` (`id`, `status` split at the first two `:`, `label`, `none`, `value`, `unreadable`; an unreadable key is treated as an unknown name), nested trees judged condition by condition with paths (`filters.and[1].or[0].value[2]`), the one answer for "invisible" and "unknown" (same code, message, path and `details`), personal scope and `viewPreference.set` skipping item 2, and the stale-value clean-up (`dropUnresolvable`) with its note and the "condition left with no values" marker (§4.4 item 6). `lookups` is an interface over replica rows or SQL, so both sides call one function.
- `view-display.ts`: `resolveDisplay(preference, viewDefault)` (§3.6 item 4: personal, else default, else `DEFAULT_VIEW_STATE`, read field by field with `readViewState`).
- `sidebar-teams.ts`: `sidebarTeams(teams, teamOrder)` (§3.12, §4.6).
- `view-teams.ts`: `teamsAViewCanMatch(view, lookups)` (§5.4 item 1: intersect `eq` and `in` team conditions that are the filter or a direct child of its root `and`; `neq`, `nin`, `or` and nested groups don't narrow; ids that aren't replica teams drop out).
- Migration: none. Operations: none.
- **Tests:** `packages/domain/src/view-scope.test.ts` (every item of §4.4, the exact messages, names with `:` such as `status:started:Won't fix: later` and `label:Bug: p1` read through `parseGroupKey` (its own tests stay in PLAN-020 S1), personal skips item 2, a rename runs neither), `view-scope.prop.test.ts` (a generated filter and display, with ids and names from {public, private-only, both, unknown, containing `:`}, passes the client check iff it passes the server's fake; a private-only answer equals an unknown answer; `propertyParameters(…, { full: true })`), `view-scope-nested.prop.test.ts` (any depth; an `or` never excuses an id; the clean-up never drops a condition silently), `view-display.test.ts`, `sidebar-teams.prop.test.ts` (every member team once; skipped ids; unordered teams by name), `view-teams.prop.test.ts` (Team chips intersect; unknown ids drop out; never misses a row).
- **Done when:** one pure function answers the client and the server cases, and both property tests agree on every generated case.
- **Covers:** AC-9, AC-12 (`resolveDisplay`), AC-25 (the scope-check part), AC-28 (`sidebarTeams`), AC-33 (`teamsAViewCanMatch` property); E2 (client check), E3, E27, E46 (the intersection), E56 (the rule).
- **Docs:** none (permissions §2's scope-check paragraph exists).

### S3: Reads for a view's server part · M
No model. The server-side reads of §5.4 items 3 and 7, and the client mapping of a summary.
- `IssueSummary` gains `sortOrder`, `canceledAt`, `creator` (`{id, name}`), `startedAt` and `teamId` (`packages/operations/src/ops/issue.ts`; the builder is `issueOutputsWithoutReactions` in `apps/server/src/handlers/issues/access.ts`). Additive output fields; `IssueOutput` already has `creator` and `startedAt`.
- `scope?: Filter` on `issue.list` and `issue.count` (`ops/issue.ts`): validated on its own by `FilterSchema` with the same limits, ANDed after `filter` in `scoped()` (`apps/server/src/handlers/issues/list.ts`), next to and never replacing `sync_groups && visibleGroups(actor)` and a key's `teamIds`. `issue.search`, `issue.groupBy` and the other reads don't take it.
- `issue.groupBy` gains `by: 'team'` (`ISSUE_GROUPINGS`, the `by` message and description, a `group` in `apps/server/src/handlers/issues/list-model.ts`): `key` is the team id, `name` the team name, from a subquery that applies the actor's groups and the key's `teamIds`; at most `ISSUE_GROUP_LIMIT` (500) groups.
- `packages/operations/src/issue-filter-row.ts`: `issueFilterRowOfSummary(summary)` (every `ISSUE_FILTER_FIELDS` field, `status.category` through a category map).
- Migration: none. Operations changed: `issue.list`, `issue.count`, `issue.groupBy`. Run `pnpm registry:lint`; examples gain a `scope` example.
- **Tests:** `packages/operations/src/ops/issue-scope.test.ts` (9 levels and 201 nodes in `scope` are `INVALID_INPUT`; `issue.list` and `issue.count` accept it, `issue.groupBy` and `issue.search` refuse an unknown field), `packages/operations/src/issue-filter-row.test.ts` and `issue-filter-row.prop.test.ts` (every filter field reads the same from a summary and from the replica row of the same issue), `apps/server/test/issue-list-scope.test.ts` (`scope` ANDed after `filter`; a `filter` at exactly 8 levels or 200 nodes still reads with `scope` added, E49; the output fields), `apps/server/test/issue-group-by-team.test.ts`; **leak** `apps/server/test/issue-scope-leak.int.test.ts` (for a non-member and a key limited to ENG: `scope` set to `{or: [<any condition>, <a private team's id>]}` returns only visible rows and the same `totalCount`; a `filter` naming a private team's id matches nothing and the list answers, not `NOT_FOUND`; `issue.groupBy {by: 'team'}` lists only visible teams; the same on `issue.count`; property with `{ full: true }`).
- **Done when:** the leak test fails when `scope` replaces the visibility condition (mutation-checked and recorded); the summary and replica rows agree on every field.
- **Covers:** AC-33 (the leak part), AC-38 (the `scope` schema), AC-42; E46 (server side), E49. Leak items §5.3 14.
- **Docs:** SPEC-011 §6.1 (already merged at the gate; correct it if the field list differs); `docs/03-domain/permissions.md` §5 gets the test name beside "A view's server part".

### S4: `CustomView` and `ViewDefault`: models, groups, `ViewRef`, reads · L
**Migration:** tables `custom_views` (columns of §4.1, a CHECK that `team_id` is set exactly when `scope = 'team'`, a CHECK `model = 'issue'` in M2, `owner_id` and `creator_id` to `users`, `sync_groups text[]` with a GIN index) and `view_defaults` (unique `(team_id, tab)`, `updated_by_id`, `sync_groups`). The migration is generated only when this branch holds the migration turn (see §3); it takes the next free number on main then.
- **Domain:** `packages/domain/src/model/view-models.ts` (`CustomView`, `ViewDefault`; both `eager`; `VIEW_SCOPES`, `VIEW_TABS`) exported from `model/index.ts`; `groupsOf`: workspace scope → `workspace`; team scope → the team's groups (public: `workspace`, private: `team:<id>`); personal → `user:<ownerId>`; `ViewDefault` → the team's groups. `packages/domain/src/view-slug.ts` (the cosmetic slug, as `issueSlug`). `SYNCED_MODELS` and `SYNCED_TABLES` in `packages/config/eslint.js` gain both.
- **Server:** schema in `apps/server/src/db/schema/views.ts` (exported from `schema/index.ts`), entries in `apps/server/src/sync/models.ts` with the group function, bootstrap and partial bootstrap in `registry.ts`, the sync scope noted in `apps/server/src/db/README.md`. Both join the `schemaHash`.
- **`ViewRef`** (exists as `namedRef('ViewRef', 'view')` in `packages/domain/src/refs.ts`): a source in `apps/server/src/executor/refs/sources.ts` that resolves a uuid or an exact name among the views the actor can see after key narrowing; a personal view is never resolvable by a key narrowed by `teamIds`; two views with one name give the ambiguity message.
- **Operations** in `packages/operations/src/ops/view.ts` (domain `view`): `view.get` and `view.list` (`listInput` plus `{scope?, team?}`) with `ViewOutput` (§6). Handlers `apps/server/src/handlers/views/{get,list}.ts`, registered in `handlers/index.ts`. Queries: no `optimistic`.
- **Sync property suite:** the generator and checks learn the two models' read side (`tests/sync-sim/src/world.ts`, `properties.ts`); the write steps come in S7 and S8.
- **Tests:** `packages/domain/src/model/view-models.test.ts` (shapes, groups per scope), `packages/domain/src/view-slug.test.ts`, `packages/operations/src/ops/view-read.test.ts` (schemas, examples), `apps/server/test/view-read-handlers.test.ts` (`view.list` filters by scope and team, `ViewRef` by uuid and by name, ambiguity); **leak** `apps/server/test/view-groups.int.test.ts` (a private team's views and defaults never reach a non-member in bootstrap, partial bootstrap, catch-up or live deltas; a workspace or public-team view reaches everyone; a personal view reaches only its owner; mutation-checked by giving the rows `workspace` groups; a property over generated users, teams and scopes with `{ full: true }`) and `apps/server/test/view-read-leak.int.test.ts` (`view.get`, `view.list` and `ViewRef` answer a private team's view `NOT_FOUND`, identical to an unknown id; a key narrowed to ENG gets other teams' views as `NOT_FOUND` and never a personal view; `view.list` leaves them out; no answer holds the view's id or name).
- **Done when:** the leak tests pass and fail under the mutation; `pnpm registry:lint` passes; the `schemaHash` changed on both sides.
- **Covers:** AC-10 (read side: bootstrap, partial, catch-up, deltas, `NOT_FOUND`), AC-19 (groups and `schemaHash`); leak items §5.3 1, 2 (personal views), 15 (reads); E19 (reads).
- **Docs:** `docs/03-domain/permissions.md` §5 gets the two file names beside "Views and defaults"; `docs/04-architecture/sync-protocol.md` §11 change-log row ("schemaHash changes, no codec change"); domain-model §4.15 is merged (check).

### S5: `ViewPreference` · M
**Migration:** table `view_preferences`: `user_id`, `target` (`team`, `view`, `myIssues`, `label`), `team_id`, `view_id`, `label_id`, `tab`, `display jsonb`, `sync_groups`, a CHECK per target, partial unique indexes per target (like `drafts`), a GIN index; no foreign keys (a deleted view's rows are deleted by `view.delete` through the repo). Needs PLAN-020 S1 (`ViewStateSchema`).
- **Domain:** `packages/domain/src/model/view-preference.ts` (`groupsOf` is `user:<userId>` only), `SYNCED_MODELS` and `SYNCED_TABLES`.
- **Operations** `packages/operations/src/ops/view-preference.ts` (domain `personal`): `viewPreference.set` (upsert by target; `display` through the scope check's item 1, never item 2; at most 500 per user: the 501st deletes the least recently updated by `updatedAt`, then `id`, in the same transaction and in `optimistic` too, using `store.find('ViewPreference', {userId})` and `store.now`, as `draft.save` does) and `viewPreference.reset` (a missing row succeeds). Output `{}`. Targets resolve as `TeamRef`, `ViewRef` and `LabelRef`, so only something the user sees can be stored; `{myIssues: tab}` takes SPEC-023's names (`assigned`, `created`).
- **Handlers** `apps/server/src/handlers/view-preferences/{set,reset}.ts`: lock the owner's `users` row `FOR NO KEY UPDATE` first (so two saves and the cap can't race, as `draft.save` does), write through `ctx.repo` only, the eviction's `D` only in `user:<userId>`. A key narrowed by `teamIds`: a personal view or another team's target is `NOT_FOUND`.
- **Sync property suite:** steps `viewPreferenceSet` and `viewPreferenceReset` and the cap property in `tests/sync-sim/src/steps.ts`, `properties.ts`, and `tests/sync-sim/test/view-preferences-real-server.int.test.ts`.
- **Tests:** `packages/domain/src/model/view-preference.test.ts`, `packages/operations/src/ops/view-preference.test.ts` (the optimistic eviction picks the row the handler picks; rebuilding twice gives the same rows), `apps/server/test/view-preference-handlers.test.ts` (upsert makes one row; the 501st deletes the oldest by `updatedAt` then `id`; reset of a missing row succeeds; item 1 runs on every `set` and item 2 never does; a rename-free path runs neither on `reset`), **leak** `apps/server/test/view-preference-leak.int.test.ts` (rows reach only the owner in bootstrap, catch-up and deltas; the eviction's `D` reaches only the owner; naming an invisible team, view or label is `NOT_FOUND`, identical to an unknown id; a key narrowed to ENG naming a DES name or a personal view is `NOT_FOUND`; property with `{ full: true }`).
- **Done when:** the leak test passes and fails under a mutation that gives the rows `workspace` groups; the sync property suite converges with the cap in the generator.
- **Covers:** AC-19 (this model), AC-31, AC-47 (the `viewPreference.set` and `reset` part), AC-27 (preferences); E47, E56 (`viewPreference.set` for a key); leak items §5.3 2 (preferences), 4 (`viewPreference.set`).
- **Docs:** `permissions.md` §5 file names; `apps/server/src/db/README.md`; domain-model §7 lists `viewPreference.set` and `.reset` (merged; check).

### S6: `Favorite`, and clean-up on purge and label delete · L
**Migration:** table `favorites`: `user_id`, `target` (`issue`, `view`, `teamView`, `team`, `label`, `user`), `issue_id`, `view_id`, `team_id`, `label_id`, `target_user_id`, `tab`, `sort_order`, `created_at`, `sync_groups`; a CHECK that exactly the ids of the target are set; partial unique indexes per target (a team can be favorited once as a team and once per tab); GIN; no foreign keys.
- **Domain:** `packages/domain/src/model/favorite.ts` (`groupsOf` `user:<userId>`), `FavoriteRef` in `packages/domain/src/refs.ts` (a uuid, the actor's own row, else `NOT_FOUND`) with its source in `executor/refs/sources.ts`, `SYNCED_*` lists.
- **Operations** `packages/operations/src/ops/favorite.ts` (domain `personal`): `favorite.add` (idempotent: an existing favorite returns its own id; appends at the end; the 101st is `INVALID_INPUT` with §3.7 item 8's message and refused by `optimistic` through `OptimisticRefusal`; every target resolves as its ref, `UserRef` with `allowInactive`), `favorite.remove` (`destructive`; by target, or by `FavoriteRef` so a favorite whose target the actor can no longer see can still be removed, except for a key narrowed by `teamIds`), `favorite.reorder` (`keyBetween`; a narrowed key needs all three refs visible), `favorite.list` (`listInput`; the summary per target of §6, leaves out favorites whose target the actor can't see now; registry lint rule 6). **No `ui` entries here:** they need PLAN-022's contexts and come with S19.
- **Handlers** `apps/server/src/handlers/favorites/{add,remove,reorder,list}.ts`.
- **Clean-up through the repo, each `D` only to the row's owner:** a step in `apps/server/src/issues/purge-steps.ts` deletes every user's favorites of a purged issue (permissions §6; PLAN-023 adds its recents step beside it); `deleteLabel` (`apps/server/src/handlers/labels/core.ts`) deletes every user's favorites of the label (a group's own id too when the group is deleted) and their `ViewPreference` rows with `target = 'label'`, in the same transaction and inside the lock it already takes.
- **Sync property suite:** steps `favoriteAdd`, `favoriteRemove`, `favoriteReorder`; `tests/sync-sim/test/favorites-real-server.int.test.ts`.
- **Tests:** `packages/domain/src/model/favorite.test.ts`, `packages/operations/src/ops/favorite.test.ts` (optimistic: the cap, the refusal queues nothing, reorder keys), `apps/server/test/favorite-handlers.test.ts` (idempotent add, team versus teamView, the 101st, remove by `FavoriteRef` of an invisible target for an unnarrowed caller and `NOT_FOUND` for a narrowed key, reorder), `apps/server/test/favorite-list.test.ts` (summaries per target, hidden targets left out), extensions of `apps/server/test/purge-steps.test.ts` and `apps/server/test/label-delete-cascade.test.ts` (fake repo: the deletes happen, each `D` carries only the owner's group); **leak** `apps/server/test/favorite-leak.int.test.ts` (`favorite.add` of a private team, a private team's label, issue or view, by uuid, key or name, is `NOT_FOUND` identical to an unknown id; rows reach only the owner in bootstrap, partial bootstrap, catch-up and deltas; `favorite.list` leaves out the team of a private team the user left and, for a key narrowed to ENG, other teams' targets; a key narrowed to ENG never gets another team's favorites, labels or teams) and `apps/server/test/favorite-cascade-leak.int.test.ts` (an issue purge and a label delete send each favorite's and label preference's `D` only to its owner, never to the purger; checked by routing: no other socket or catch-up receives it; property with `{ full: true }`).
- **Done when:** both leak tests pass and fail under a mutation that gives the rows `workspace` groups or the purger's group; a purge and a label delete leave no favorite behind.
- **Covers:** AC-14 (the purge part), AC-19 (this model), AC-26 (server part: the label delete cascade, kept and deleted rows), AC-27 (favorites); E9 (server cap), E10 (purged), E30, E31 (server side: `favorite.list` hides); leak items §5.3 2 (favorites), 4, 9, 13.
- **Docs:** SPEC-010 §4.4 and §6 and SPEC-015 §4.5 get the dated "Changed (SPEC-021)" notes (merged at the gate; check they match); `permissions.md` §5 file names; `apps/server/src/db/README.md`.

### S7: `view.create`, `view.update`, `view.delete` · L
Operations in `packages/operations/src/ops/view.ts`, handlers `apps/server/src/handlers/views/{create,update,delete}.ts`. Needs S2 (scope check), S4, S5 and S6 (delete cascades).
- `view.create` (§5.2; Owner = actor; `filters` and `display` through `resolveFilter` and the scope check, item 1 always, item 2 for workspace and team scope; a personal view for a key narrowed by `teamIds` is `FORBIDDEN`, so is a workspace write).
- `view.update` (a change to nothing writes nothing; a shared view by anyone who can see it; `scope: 'personal'` only by the owner or an Admin, and the actor becomes the owner, `creatorId` kept; `owner` on a personal view or with `scope: 'personal'` is `INVALID_INPUT` with §3.4 item 6's message; a team view's new owner must see the team, else `INVALID_INPUT` "The owner must be able to see DES. Pick a member of DES."; when the scope moves to a private team the current owner must see it too; a scope change reruns item 2 on the whole stored filter and display; the repo logs `D` with the old groups then `U` with the new ones). Item 1 runs when `filters`, `display` or the scope change, never for a rename (E56).
- `view.delete` (`destructive`; a shared view by its owner or an Admin who can see it, a personal view by its owner): deletes every user's `Favorite` and `ViewPreference` rows of the view in the same transaction, each `D` only to its owner. The handler locks the view row `FOR NO KEY UPDATE`. **This is a plan choice, not a spec rule:** it follows `draft.save`'s pattern (lock the owner's row first, `apps/server/src/handlers/drafts`) and SPEC-011 §4.8's one global lock order (workspace → team → status or label → issue): a `view.update` or `view.delete` of a team view locks the team row (`FOR KEY SHARE`, as the label handlers' `lockScope` does in `apps/server/src/handlers/labels/core.ts`), then the view row; `label.delete` and `issue.purge` take their own locks first and delete favorites after, so the order has no cycle. `apps/server/test/view-lock-order.test.ts` (modelled on `issue-lock-order.test.ts`) pins the order and that concurrent `update` and `delete` of one view never deadlock.
- `optimistic` for all three (the row, its groups and the ownership rules the client can see); `OptimisticRefusal` for refusals the client already knows.
- **Sync property suite:** steps `viewCreate`, `viewUpdate` (scope moves), `viewDelete`; `tests/sync-sim/test/views-real-server.int.test.ts` (convergence, the `D` then `U` of a scope change, the cascade).
- **Tests:** `packages/operations/src/ops/view.test.ts` (optimistic effects; rebuilding twice gives the same rows), `apps/server/test/view-handlers.test.ts` (the permission matrix of §5.2, owner rules, exact messages, to-personal, no-op writes nothing, E21, E37 to E40), `apps/server/test/view-scope-server.test.ts` (the server's use of S2's function: parity with the client and the same answers for private-only and unknown values on `create` and `update`), **leak** `apps/server/test/view-scope-leak.int.test.ts` (a workspace or public-team view can't store a private team's id, status id, label id or private-only name at any depth of `and`/`or`; the answer to a value the actor can't see equals the answer to an unknown one, a name with `:` included, on `view.create` and `view.update` including personal → shared; property with `{ full: true }`), `view-move-leak.int.test.ts` (public to private sends `D` to everyone who loses it, back sends `U`), `view-delete-leak.int.test.ts` (each favorite's and preference's `D` only to its owner), `view-personal-leak.int.test.ts` (`view.update {owner}` on a personal view is `INVALID_INPUT` and sends no delta; turning a shared view personal by a non-owner Member is `FORBIDDEN`, by the owner or an Admin it becomes the actor's, the `D` reaches everyone else and the `U` only the actor's `user:` group; no sequence of calls puts a personal row into another user's group; a private team view's owner can't be a non-member) and `view-narrowed-key-leak.int.test.ts` (a key narrowed to ENG: every personal view is `NOT_FOUND` on `view.get` by id and by name, `view.update`, `view.delete`, `view.setDefaultDisplay` and as a `ViewRef`, left out of `view.list` and `favorite.list`; `favorite.add`, `viewPreference.set` and `.reset` naming it are `NOT_FOUND`; `favorite.remove {favorite}` and `favorite.reorder` of its favorite are `NOT_FOUND` for the key, while a caller without narrowing can still remove it; `view.create {scope: 'personal'}` and making a view personal are `FORBIDDEN`; workspace writes `FORBIDDEN`; no answer holds the view's id, name or values).
- **Done when:** the leak files pass, each fails under a mutation (a private id accepted in a nested `or`; a personal row given a shared group; a `D` sent to the wrong user); `pnpm registry:lint` passes.
- **Covers:** AC-8, AC-9 (server parity), AC-10 (moving a view in and deleting a view), AC-11, AC-19 (this model), AC-27 (narrowed key), AC-32, AC-47 (`view.create` and `view.update`); E2 (server), E19, E21, E37, E38, E39, E40, E56; leak items §5.3 3, 5, 6, 8 (server side), 12, 15.
- **Docs:** `permissions.md` §5 gets the file names and the items ticked as the tests land (item 7, the M7 obligation, stays unticked and has no M2 test).

### S8: `view.setDefaultDisplay` · M
Operation in `ops/view.ts`, handler `apps/server/src/handlers/views/set-default-display.ts`. Needs S2, S4, S5, S7.
- `{target: {team, tab} | {view}, display}` → `{display}`: upserts the `ViewDefault` of `(team, tab)` (anyone who can see the team; `updatedById` from the actor; the row has the team's groups), or sets `CustomView.display` (as `view.update`). It also clears the actor's own `ViewPreference` for the target. Item 1 always; item 2 for a shared view and for a team default; a key narrowed by `teamIds` can't touch a personal view or another team's tab or a workspace view. `optimistic` predicts the row and the cleared preference.
- **Sync property suite:** step `viewSetDefault` in `views-real-server.int.test.ts`.
- **Tests:** `packages/operations/src/ops/view-default.test.ts`, `apps/server/test/view-default-handlers.test.ts` (upsert once per `(team, tab)`, other users' preferences untouched (E7), the actor's cleared, permission), **leak** `apps/server/test/view-default-scope-leak.int.test.ts` (a `ViewDefault` of a public team can't name a private team's id or a private-only name; for a non-member the answer equals the answer to an unknown name, on a team's tab and on a custom view; `view.setDefaultDisplay` of a private team's tab or view is `NOT_FOUND` identical to an unknown id; property with `{ full: true }`).
- **Done when:** the leak test passes and fails under a mutation that skips item 1 for the tab target.
- **Covers:** AC-8 (the default part), AC-9 (`setDefaultDisplay`), AC-11, AC-12 (the write side), AC-47 (`setDefaultDisplay`); E7; leak items §5.3 1 (`view.setDefaultDisplay`), 3.
- **Docs:** none.

### S9: Team order in `user.updatePreferences` · S
- `PreferencesSchema` gains `teamOrder` (`packages/operations/src/ops/preferences.ts`: uuid[], distinct, at most 500; `readPreferences` and `mergePreferences` keep an unknown or unreadable value as it is); `user.updatePreferences` takes `teamOrder?: TeamRef[]` (`apps/server/src/handlers/users/update-preferences.ts`): an unknown team and a private team the user isn't in are `NOT_FOUND`, identical; a visible team the user isn't a member of is `INVALID_INPUT` "You can only order teams you're a member of."; the stored value is the resolved ids; a key narrowed by `teamIds` is `FORBIDDEN` for `teamOrder`, and its answer has `teamOrder` cut to its teams (in order) and `homeTeamId` null when outside them. `optimistic` writes the value.
- No model, table or migration. Operations changed: `user.updatePreferences`.
- **Tests:** extensions of `packages/operations/src/ops/preferences.test.ts` (schema, merge keeps other keys, optimistic), `apps/server/test/preferences-handlers.test.ts` (new; the three refusal cases, resolved ids stored), **leak** an extension of `apps/server/test/preferences-leak.int.test.ts` plus `apps/server/test/team-order-leak.int.test.ts` (naming a private team the user isn't in answers like an unknown key; the order reaches only its owner; a key narrowed to ENG gets `FORBIDDEN` for `teamOrder` and its output holds no other team's id in `teamOrder` or `homeTeamId`).
- **Done when:** the leak tests pass; an old client's preferences row without `teamOrder` still reads.
- **Covers:** AC-27 (team order), AC-28 (handler side); E33 (last write wins, server side); leak items §5.3 10.
- **Docs:** SPEC-005 §6 (merged at the gate; check), `permissions.md` §5 file names.

### S10: Replica size and team locks · M
Client only (`packages/sync-client`). ADR-0028's measuring half.
- **`teamBytes`:** the storage layer keeps, per replica, `teamBytes[teamId]` (UTF-8 JSON of the team's stored Issue rows and their eager children, `groups` included, kept up to date when rows are written or removed) and the replica's stored size (every team, the user's own rows and the other eager models) as a running total in IndexedDB `meta`. Files: `storage/types.ts` (the contract), `storage/indexeddb.ts`, `storage/memory.ts`, `storage/worker.ts`, `storage/rpc.ts`, `storage/partial-plan.ts`; `store.ts` exposes `teamBytes(teamId)` and `storedBytes()`; the byte count uses `utf8Length` (`packages/domain/src/sha1.ts`) so it matches `issue-size.test.ts`.
- **`ReplicaLocks.query?()`** (`packages/sync-client/src/locks.ts`, additive and optional: the `held` list of `navigator.locks.query()`) and `teamsHeldElsewhere(locks, replica, teamIds, own)` (ids whose `teamLockName` has more holders than this tab's own; `undefined` when `query` is missing or rejects; reads only, takes no lock).
- **Test doubles:** `packages/sync-client/test/support/locks.ts` (`FakeLocks.query` for each tab's `forTab`: every held lock of every tab as `{name, mode}`, and a switch that makes it reject or be missing); `tests/sync-sim/src/locks.ts` gains the same if its double is used by a test that follows teams.
- Migration: none. Operations: none.
- **Tests:** `packages/sync-client/test/team-bytes.test.ts` (rows written, replaced and removed keep `teamBytes` and the total exact; a row measures what `issue-size.test.ts` counts; a reload reads them back), extensions of `storage.contract.test.ts` and `storage.failure.test.ts` (memory and IndexedDB agree), `packages/sync-client/test/teams-held-elsewhere.test.ts` (only teams with more holders than the tab's own; it takes no lock and no other tab's request waits or aborts; `undefined` for a missing or rejecting `query`).
- **Done when:** `pnpm --filter @surface/sync-client test` is green and the IndexedDB and memory stores report equal sizes on the same writes.
- **Covers:** AC-18 (`teamBytes` and the stored size), AC-43 (`teamsHeldElsewhere` and `FakeLocks`); E54 (the lock reading).
- **Docs:** SPEC-011 §5.7 lock note and sync-protocol §9 (merged at the gate; check).

### S11: Pins and the size-based on-demand limit · L
Client (`packages/sync-client`, `packages/domain`, `packages/sync-react`). Needs S10. ADR-0028's behaviour half.
- **`planViewSource(candidates, sizes, budget, order)`** in `packages/domain/src/view-source-plan.ts` (pure): stored teams fixed or removable, the room, the order of Q24 and D29 (stored first, most recently opened first, then the others by recency, then smallest), the cost of a candidate, skipped candidates that don't fit, an unknown size pinned only when stored, at most `pinSlots()` pins, a re-plan keeps every pin and only adds. The numbers of AC-43 (20 MiB fixed; 1.96, 3.27, 6.53 and 19.6 MiB; room 15 MiB; 3.24 MiB left).
- **Subscription manager** (`packages/sync-client/src/subscriptions.ts`): `pin(owner, teamIds)` (order: persisted on-demand list first through `touchOnDemand`, then subscribe, then one `#load` call), `release(owner)`, `pinSlots()` (the free places under `MAX_TEAMS_PER_MESSAGE` = 100 of `packages/sync-protocol/src/socket.ts`, so `dialTeams` never drops a pin silently). Pinned teams are `wanted` and don't count toward the 5.
- **The limit:** `#prune` removes removable teams, least recently opened first, while more than 5 are unpinned or the projected size is over `35 * 1024 * 1024` (`stored size − Σ queued bytes + Σ (estimate − loaded) of pinned loading teams`), under each team's exclusive lock with `ifAvailable`; the loop ends when no removable team is left. At startup (`prepare()`) the persisted list is cut to 5 and **every stored non-member team not in it is removed**. `ON_DEMAND_LIMIT` (`partial.ts`) stays 5 and means unpinned. A single-team page still loads its team.
- **Hooks:** `packages/sync-react/src/hooks.ts` gains the pin and plan reads the view source needs (`usePinnedTeamsState`).
- **Replica figures** (`packages/domain/src/issue-size.test.ts`): re-measure the member-team-only totals SPEC-021 §10 quotes (about 37 MiB for a user in 3 teams and 44.5 MiB for 5, on the skewed split), add them to the test's recorded measurements, and record the result in "As built". **The two `it.fails` cases stay known limits and are not fixed.** Add the new assertion: with the view closed and no other tab holding a team, once the limit has run, no removable on-demand team remains and the stored size is the member teams plus at most 5 teams.
- Migration: none. Operations: none.
- **Tests:** `packages/domain/src/view-source-plan.test.ts` and `view-source-plan.prop.test.ts` (pinned costs never exceed the room; every candidate is in exactly one part; no team charged twice; a re-plan keeps pins), `packages/sync-client/test/pins.test.ts` (the order of steps, two owners, release, `pinSlots`, wanted through dial and reconnect, a plan with unknown sizes pins only stored teams and plans again keeping pins), `packages/sync-client/test/on-demand-limit.test.ts` (the 5 and the projected size, member, pinned, open and other-tab teams never removed, no Web Locks leaves every non-member stored team fixed, the held team kept by the exclusive `ifAvailable`, the loop ends), `packages/sync-client/test/startup-cleanup.test.ts` (E53: a crash between `touchOnDemand` and the load leaves nothing behind), `packages/sync-react/test/team-pins.test.tsx` (load state), and the extended `issue-size.test.ts`.
- **Done when:** the AC-43 numbers hold in the test; the re-measured figures and the new assertion are recorded; `packages/sync-client` tests stay green with the five-team behaviour unchanged for a team page.
- **Covers:** AC-18, AC-43, AC-45; E14, E48, E53, E54 (the plan side).
- **Docs:** SPEC-011 §5.7, E31, D19, §10 (merged at the gate; check and correct); `sync-protocol.md` §9 if the persisted shape differs.

### S12: The view source: pinned teams plus the server part · L
The one place that decides which rows a multi-team view shows (SPEC-021 §5.4 items 7 to 13). New folder `apps/web/src/features/views/`; no UI beyond the loading lines, banners and footer. Needs S2, S3, S11, PLAN-020 S1 (`completedWindowFilter`, view-state types) and PLAN-020 S2 (`groupIssues`, which pages run over the union this slice returns). **It waits for nothing in PLAN-022 or PLAN-023**: it ships the rows and the functions below with its own tests, and S22 connects them to PLAN-022's selection, refresh hook and bulk availability.
- `view-source.ts` (a state machine: teams → `teamsAViewCanMatch` → `issue.groupBy {by: 'team'}` estimate cached 5 minutes and dropped on reconnect → `planViewSource` → `pin` → server part), `server-part.ts` (passes: one snapshot `{now, timeZone}`; `filter` after `resolveRelativeValues`; `scope` = `{and: [{team in unpinned teams}, the page's built-in filter with a label list in chunks of 500, completedWindowFilter(window, now)]}`; pages of 100 ordered by `updatedAt` desc, the first with `withTotal`; up to 1,000 rows and the cap footer; a pass swaps in whole; a newer pass cancels the older and its late answers are ignored; a failed pass keeps the rows; new pass on focus, reconnect, every 60 s while visible, after a bulk change, on filter, plan or window change and when `todayIn(now, timeZone)` differs), `merge-rows.ts` (the union is built first and filtered after, one issue in both shows once from the replica, `issueFilterRowOfSummary`, the header count = matching replica rows outside the server-part teams plus `totalCount`), `use-view-source.ts` (the hook; the loading line after 150 ms, the offline banners, "Couldn't load issues from DES and OPS." with **Try again**). It exposes `refresh()` (starts one new pass; used by the 60 s, focus and reconnect triggers and, from S22, by PLAN-022 S14's `refreshServerPart` hook) and `serverRows()` (the loaded `IssueSummary` rows, capped at 1,000).
- **Editing a server row** (`ensureLocal(row)`): loads its team on demand and pins it for as long as the view is open, even past the budget; the rows move to the replica part in place; a drag between two server rows has no predicted position (E43). **Offline** the rows are read-only: `heldState(row)` answers "held" or "Available when online" for a key, menu action or drag (D31). Held rows still queue. `heldState` and `serverRows()` are the only things the other plans read; S22 wires them to PLAN-022 (selection, bulk availability, the undo reader).
- Migration: none. Operations: none (reads only).
- **Tests:** `apps/web/test/view-source-plan.test.ts` (E41, E55: unknown estimate then re-plan keeping pins), `view-source-pass.test.ts` (snapshot, `filter` and `scope` as sent, pages, cap at 1,000, E42, E49, swap whole, cancel, failure keeps rows, triggers; fake dispatcher, fake hub and fake timers), `view-source-merge.test.ts` and `view-source-merge.prop.test.ts` (union before filter, hidden copy, header count, no double count), `server-part-scope.test.ts` (the added `team` condition names only replica teams; `completedWindowFilter` in `scope`, never stored: `viewScopeProblems` and `view.create` never see it), `view-source-dates.test.ts` (UTC−8 and UTC+14, E52, the local date changing starts a pass and swaps when complete), `server-part-offline.test.ts` (banners, `heldState` read-only offline, E45, queued edits of held issues), `server-part-refresh.test.ts` (`refresh()` starts exactly one pass and makes no `issue.get` per issue), `server-part-edit.test.ts` (E43, E44), `server-part-leak.test.ts` (E46: a private team's id in a Team chip drops out, no server part is read; server rows leave in the same batch as their team).
- **Done when:** a fake workspace of 20 teams shows E41's split and the cap footer; the header count never counts a user's own issue twice.
- **Covers:** AC-33 (the unit part), AC-34 (every part except selection and the undo reader, which are S22's), AC-40 (the pass and the zones), AC-41 (the `scope` part), AC-44 (the pass rules and `refresh()`), AC-46 (`heldState`; the bulk availability part is S22's); E13, E41, E42, E43, E44, E45, E46, E49, E52, E55; leak items §5.3 14 (client side).
- **Docs:** none beyond "As built".

### S13: Filter bar, filter menu and chips · L
UI in `packages/ui/src/components/FilterChip/` and `FilterBar/` (stories, axe) and `apps/web/src/features/filters/` (`filter-menu-model.ts`, `filter-values.ts`, `filter-state.ts`, `FilterMenu.tsx`, `FilterBarHost.tsx`). It mounts on the existing team list (`apps/web/src/features/issues/IssueListPage.tsx`, rows from `useIssueRows.ts`, which now ANDs the built-in and the bar's filters in two separate `filterIssues` passes, §3.2 item 9). Needs S1, PLAN-020 S17 (`ViewToolbar` with its `filter` slot; if S17 has not merged, this slice creates the component with that slot and S17 extends it) and PLAN-022 S3 (`UI_CONTEXTS`: `list`).
- **Filter menu** (`F` in the `list` scope, the Filter button, "Filter…" in `Mod+K`): the properties of §3.2 item 4 (Team only on multi-team views; nothing of M3 or M4), quick filters by typing, "no value" choices, relative dates, the operators in Linear's words; the property pickers are the SPEC-012 `PropertyPicker`. Anchored to the Filter button for `F` and a click alike (D28).
- **Chips:** three parts plus remove; the operator click toggles; values reopen the picker; two values turn "is" into "is either of"; the same chip twice is allowed (E22). Multi-team values by name expand to ids when the chip is built (a status or label name; a label group), ids fixed at that time (D13, §3.2 item 7). The unreadable-chip error state exists here (`resolveFilter` refusal); the **Clear** button and **Remove all filters** (the command and the empty-state button; the two names, D32). The announcements ("Filter added: Assignee is Ada. 12 issues.").
- **Keys:** the new `filter-bar` component scope (`apps/web/src/shortcuts/conflicts.ts`, `ShortcutProvider.tsx`, `registry.ts`): `←`/`→`, `Home`/`End`, `Enter`, `Backspace`/`Delete` act only while focus is inside the bar, and never reach the list. `F` is registered with its command; "Filter…" and "Remove all filters" in `apps/web/src/features/commands.ts`.
- **Linear checks (in Chrome, with the coordinator):** Q23 (does `F` open Linear's filter menu anchored to the button or in the command-menu shell) and D32 (what Linear calls the action that removes every filter). Record the result in "As built". A difference is a dated change to SPEC-021 that the user approves.
- Migration: none. Operations: none.
- **Tests:** `packages/ui/test/filter-chip.test.tsx`, `apps/web/test/filter-menu-model.test.ts` (exactly §3.2's M2 properties; quick filters; each choice produces its table's Filter, and `filterIssues` matches it), `filter-values.test.ts` (names to ids, label groups; AC-4), `filter-chip-operators.test.ts` (operator switching), `filter-bar-scope.test.tsx` (the keys act only inside the bar), `filter-empty-state.test.tsx` (E22; the two removal actions), `filter-two-pass.test.ts` (built-in and bar filters ANDed in two passes, the completed window after), stories `FilterChip.stories.tsx`, `FilterBar.stories.tsx`.
- **Done when:** a team list filters by assignee and label from the keyboard; stories pass axe in light and dark (local DoD); the two Linear checks are recorded.
- **Covers:** AC-2 (menu and chips), AC-3 (operators), AC-4, AC-17 (the `filter-bar` scope keys), AC-20 (the error state), AC-21 (part: the toolbar and chip names); E22.
- **Docs:** `docs/05-design/shortcuts.md` §2 (the `filter-bar` scope) and `command-menu.md` (the filter commands), as in SPEC-021 §12 (merged; check).

### S14: Filters in the URL and relative dates · M
Needs S1, S13, **PLAN-023 S3** (URL log redaction): this slice writes `?filter=` into addresses, which must never reach the server logs. It does not merge before PLAN-023 S3 is on main. Files: `apps/web/src/features/filters/filter-url.ts`, `use-filter-url.ts`, the route search in `apps/web/src/app/router.tsx`.
- The bar's chips are written with `history.replaceState` as `?filter=<value>`; opening a link applies them; an invalid value is ignored with the toast "This link's filters couldn't be read, so they were left out."; ids the viewer can't resolve stay and the chips read "Unknown label", "Unknown status" or "Unknown team", never a name (E1, E20); display options never enter the URL; past 4,000 characters `?filter` leaves the address, the filter still applies and the bar says "This filter is too long to share as a link. Save it as a view instead." (E15). Sidebar links carry no query (§3.3 item 5).
- Relative dates re-evaluate every minute and on focus; rows leave or join without a delta (E18); a chip `resolveFilter` refuses isn't evaluated (the S13 error state is wired here).
- **Logger cases:** extend `apps/server/test/logger.test.ts` with `/team/ENG/all?filter=…`, `/view/<id>/bugs?filter=…` and `/label/<id>?filter=…` if PLAN-023's slice has not already; the code change itself (`redactUrl`, `isServerPath`) is PLAN-023's.
- **Linear check (optional observation, not a spec obligation):** note, while in Linear's web app, what its `?filter=` value looks like; the encoding is decided (D11) and nothing changes unless the user asks.
- Migration: none. Operations: none.
- **Tests:** `apps/web/test/filter-url.test.ts` (write with `replaceState`, read a link, the toast, "Unknown …" chips at any depth, display excluded, the 4,000 limit and its message, E1, E15, E20), `filter-url.prop.test.ts` (encode, decode, apply is stable), `filter-relative-timer.test.ts` (fake timers: the minute tick and focus; E18; AC-20), and the `logger.test.ts` cases.
- **Done when:** a link round-trips through reload; the log test shows no query string for these paths.
- **Covers:** AC-5 (the page part), AC-20, AC-25 (a nested filter written and read back), AC-30 (the filter URLs; the logger change is PLAN-023's); E1, E15, E18, E20; leak items §5.3 8 (the client: "Unknown label" at every depth).
- **Docs:** none.

### S15: Advanced filter builder · L
UI in `packages/ui/src/components/FilterBuilder/` (stories, axe) and `apps/web/src/features/filters/builder-model.ts`, `FilterBuilderPopover.tsx`. Needs S1 and S13. Built on `builderFromFilter` and `filterFromBuilder`; no change to the tree.
- Opens from the filter menu's last item ("adv", `Enter`), "Advanced filter…" in `Mod+K`, and an Advanced filter chip; edits the whole bar filter (the saved chips on a custom view; never the built-in filter). Rows are conditions (the chip pickers, quick filters, no-value choices, relative dates, multi-team names) or nested groups with All of / Any of; **Add condition** and **Add group**; Apply (`Mod+Enter`) normalises, replaces the bar's filter and updates the URL; Cancel (`Esc`) changes nothing. Limits of `FILTER_LIMITS` counted on the bar's filter alone with the disabled-button hints. The `tree` accessibility of §7.4, the keys of §3.11 item 7 and the builder's own `Mod+K` commands. Not offered below 768 px (the chips are read-only there).
- A condition left with no values shows "Pick at least one value." and the change isn't sent; a scope problem marks the row its path names (S2).
- **Linear check (in Chrome, with the coordinator):** Q18 (D25), how Linear's bar shows an Advanced filter next to ordinary chips (chips for chip-shaped rows and one chip per nested group, or something else). Record the result; a difference is a dated spec change the user approves.
- Migration: none. Operations: none.
- **Tests:** `apps/web/test/builder-model.test.ts` (open from each entry point; chips and Advanced filter chips; limits and hints at 8 levels and 200 nodes; E24, E25, E26, E27, E28), `builder-apply.test.ts` (normalised, URL updated, cancel changes nothing), `builder-save.test.ts` (a nested filter saves into a view and reopens with the same chips, AC-25), `builder-keys.test.tsx` (§3.11 item 7), `filter-large-tree.test.ts` (50 conditions in 3 levels evaluate correctly: the behaviour the held perf budget measures), stories `FilterBuilder.stories.tsx`.
- **Done when:** the builder builds, applies and reopens any tree `FilterSchema` accepts; stories pass axe; the Q18 check is recorded.
- **Covers:** AC-24 (the builder), AC-25 (reopen), AC-21 (the tree), AC-23 (the correctness part of the ⏸ perf budget); E24, E25, E26, E27, E28.
- **Docs:** `command-menu.md` builder commands (merged; check).

### S16: Team tabs, built-in views and display defaults · L
`apps/web/src/features/views/` and `features/issues/`. Needs S2, S4, S5, S8, S13, PLAN-020 S14 (`IssueViewSurface`, the list on view state, which these pages host), PLAN-020 S17 (the Display popover's footer slot and **Reset**) and PLAN-022 S3 (`UI_CONTEXTS`: `teamTab`). **It does not need PLAN-020 S19**, which waits for this slice (S2, S5 and S16).
- **Routes** in `apps/web/src/app/router.tsx`: `/team/$key/all`, `/team/$key/active` and `/team/$key/backlog`; M1's `/team/$key/issues` redirects to `/all`; the built-in filters of `builtInFilter` (not shown as chips); the header count; the tab strip (Radix Tabs, v0.2 pill tokens; custom view tabs join in S18); the empty states "No active issues in ENG." and "Nothing in the ENG backlog."; the sidebar's Issues item current on every tab (the sidebar edit itself is S20).
- **Keys and commands:** `G` `E`, `G` `A`, `G` `B` for the current team by SPEC-012's team rule, the hint "Join a team to see its issues" (E17), "Go to ENG active issues" and "Go to ENG backlog" in `Mod+K`.
- **Display state** (`display-state.ts`): personal display (replica `ViewPreference`) else the tab's `ViewDefault` else `DEFAULT_VIEW_STATE`, through `resolveDisplay`; **this slice owns the view-state resolver**: `resolveViewState(preference, viewDefault, lookups)` in `apps/web/src/features/views/view-state-resolver.ts`, which returns `{state, notes}`. It calls `resolveDisplay` (S2) and reads the stored states with `readViewState`, so a field that no longer resolves falls back on its own, and it returns the E12 note ("This view was grouped by a label group that no longer exists.") that PLAN-020 S19 shows once in the toolbar; any display change dispatches `viewPreference.set` with a full state, debounced at most once per 500 ms per target (like drafts); **Set display as default for everyone** dispatches `view.setDefaultDisplay` and clears the actor's preference; **Reset display to default** dispatches `viewPreference.reset`; the Display popover's footer (PLAN-020's slot) shows both; commands for the `teamTab` context. A personal display is a full copy (E7); a broken stored field falls back field by field (E8).
- **Linear checks:** none new. Filters are never saved here (§3.6 item 7).
- Migration: none. Operations: none.
- **Tests:** `apps/web/test/team-tabs.test.ts` (each tab holds §3.1's issues; routes and the redirect; `G` keys and the hint; one display state per tab), `apps/web/test/view-state-resolver.test.ts` (**the test PLAN-020's AC-28 and E12 rows point to**; it covers SPEC-020 E12 and the resolver part of AC-28: a broken stored field falls back field by field, a deleted label group gives the E12 note, a name the scope check would refuse still reads), `display-resolution.test.ts` (personal, default, `DEFAULT_VIEW_STATE`; a full copy; Set as default clears the preference; Reset; other users' preferences untouched; the 500 ms debounce with fake timers; AC-12), `team-tab-commands.test.ts` (availability), `app-router.test.tsx` extended (routes).
- **Done when:** a display change survives navigation and a second device; the three tabs hold exactly their issues.
- **Covers:** AC-1 (tabs, routes, keys), AC-12, AC-17 (`G` `A`, `G` `B` bindings); E7, E8, E17; the resolver halves of PLAN-020 AC-28 and E12.
- **Docs:** SPEC-012 and SPEC-005 route notes (merged at the gate; check).

### S17: `ViewIcon`, view colour and emoji · M
`packages/ui` and `packages/domain`. No dependency on the models.
- `VIEW_ICONS` (`packages/domain/src/view-icons.ts`, a fixed list of Lucide names), the nine preset swatches, `viewColorFor(hex, theme)` (`packages/ui/src/view-color.ts`: keeps hue and chroma in OKLCH, moves lightness only as far as needed for 3:1 against `--bg-panel` and `--bg-elevated`), the `ViewIcon` component and its picker (Icons and Emojis tabs, search, a categorised grid, nine swatches and a custom `#rrggbb` mode with a live preview in both themes and "Enter a colour like #3b82f6."), `ColorPicker` gains the custom mode for `ViewIcon` only, the Emojis tab reuses `EmojiPicker` and the bundled list (no network). `isSingleEmoji` (`packages/domain/src/emoji.ts`) is the check on both sides.
- Migration: none. Operations: none.
- **Tests:** `packages/ui/test/view-color.test.ts` and `view-color.prop.test.ts` (every generated `#rrggbb` reaches 3:1 in both themes with hue and chroma kept), `packages/ui/test/view-icon-picker.test.tsx`, an extension of `emoji-picker-no-network.test.tsx` (the Emojis tab makes no request), `packages/domain/src/view-icons.test.ts`, the contrast test `contrast.test.ts` extended with the preset swatches, stories `ViewIcon.stories.tsx`.
- **Done when:** the colour property passes; stories pass axe in light and dark.
- **Covers:** AC-36, AC-21 (the picker's story).
- **Docs:** design-system §2.2 and §5.3 (merged at the gate; check).

### S18: Custom views: dialogs, page, Views pages · L
`apps/web/src/features/views/`. Needs S1, S7, S8, S14, S16, S17 and PLAN-022 S3 (`UI_CONTEXTS`: `view`). It builds the view's menu from commands and builds no right-click menu: PLAN-022 S33 adds those after this slice. Custom views do not need the board (PLAN-020 S18): the page hosts `IssueViewSurface` (PLAN-020 S14, through S16), which shows the board when it exists.
- **Create view** dialog (`Alt+V`, **Save view**, `/views/new`, Duplicate; Name, Description, Icon and colour, Scope, prefilled by page): dispatches `view.create` with `filterForSave(builtIn, chips)` and the current display state; the limit hint disables **Create view** and sends nothing (E50); "Discard this view?"; the stale-value clean-up with its note (S2). **Edit view** with **Owner** for a shared view only; **Delete view** confirm; `Alt+V` unavailable without a chip, with the hint "Add a filter first, then save it as a view." (E16).
- **View page** `/view/$id/$slug?` and `/views/new`: breadcrumb, icon, name and menu, star (S19 adds the favorite), the bar starting from the saved chips, `?filter` through `urlFilterFor`, **Clear** and **Save ▾** (main action `view.update {filters: storedFilter(chips)}`; menu **Save as new view…**), "This view was deleted." and the not-found state (E5, E6, E23), the view's display through S16's resolution, `Set as default` writing `CustomView.display`, **Remove all filters** versus **Clear** (E51). **Copy view URL**.
- **Views pages** `/views` and `/team/$key/views`: sections, rows (icon, name, scope, owner, star), `J`/`K`/`Enter`, the view menu; EmptyState; `G` `U` and `O` `V` ("Open view…"); the team **view tabs** join S16's strip (⋯ overflow, E23). **The sort order is a plan choice, not a spec rule:** the spec says only "sorted by name". Tabs and Views-page rows sort with `name.localeCompare(other.name, 'en') || id` (the pattern of `apps/web/src/features/teams/model.ts` and `apps/web/src/app/workspace.ts`), pinned by `apps/web/test/view-sort.test.ts` (case, accents, equal names fall back to the id).
- **Linear check (optional observation):** what Linear's **Save** menu holds (D4 says it wasn't recorded; the spec gives it **Save as new view…**).
- Migration: none. Operations: none (dispatches S7 and S8).
- **Tests:** `apps/web/test/create-view-dialog.test.ts` (AC-6: `Alt+V`, New view, Duplicate "<name> copy", `filterForSave` from Active, limit hint), `view-page-model.test.ts` (AC-7 and AC-39 with a fake URL: absent when equal, `{and: []}`, Clear returns the saved chips, Remove all filters doesn't, Save, Save as new view…, E4, E6, E51), `team-view-tabs.test.ts` (AC-1's view tabs, E23), `views-page-model.test.ts` and `open-view-source.test.ts` (AC-15), `view-sort.test.ts`, `view-menu.test.ts` (commands of the `view` context), `view-delete-dialog.test.tsx`.
- **Done when:** the keyboard path of AC-22 (filter, save as a team view, set as default, favorite, open with `O` `F`, delete) works by hand.
- **Covers:** AC-1 (view tabs), AC-6, AC-7, AC-15 (Views pages and `O` `V`), AC-39 (the view page); E4, E5, E6, E16, E23, E50, E51.
- **Docs:** `docs/05-design/design-system.md` §3 view tabs (merged; check).

### S19: Favorites: sidebar section, star, commands · L
`apps/web/src/features/favorites/`, `packages/ui/src/components/FavoriteItem/`, `apps/web/src/shell/Sidebar.tsx` (the Favorites section only; S20 adds the rest). Needs S6 and PLAN-022 S3 (`UI_CONTEXTS`: `issue`, `view`, `teamTab`, `team`, `label`, `member`, `favorite`). It builds an item's menu from its two commands and does not wait for PLAN-022's context menus (S33 adds them) or for PLAN-023's profiles: the user favorite opens `/profiles/:username` once PLAN-023 S22 has added the route, and the star in the profile header is PLAN-023 S22's, which depends on this slice.
- **Operations' `ui` entries:** **Add to favorites** on `favorite.add` (contexts `issue`, `view`, `teamTab`, `team`, `label`, `member`) and **Remove favorite** on `favorite.remove` (those plus `favorite`), `available` only when they apply; the per-team web commands "Add ENG to favorites" / "Remove ENG favorite" in `Mod+K` (the TEAM_MENU host in `apps/web/src/features/hosts.ts`); `Alt+F` on the focused or open issue only (never the selection); the star in headers; `O` `F` ("Open favorite…").
- **Sidebar section:** appears with the first favorite, hidden with none; items per target (§3.7 item 3); drag reorders by dispatching `favorite.reorder` with the right neighbours; an item's menu has only **Copy URL** and **Remove favorite**; × removes; no keyboard or menu reorder (D9).
- **Favorite source** (`favorite-source.ts`): a not-held issue renders from the one `favorite.list` call (online, again on focus), "Issue not loaded" offline; `NOT_FOUND`, archived or deleted is hidden and asked again on focus; teams, labels and users render from the replica; a team, label or team view of a team the user can't see is hidden and returns on rejoining; archived label stays; a label moved to the workspace opens its new route; a deactivated user stays (§3.7 items 6 and 7); the cap at 100 refused optimistically with hidden favorites counted, and the **Remove those** toast.
- **Linear check (in Chrome, with the coordinator):** Q22 (D27): how Linear draws a favorite team, label and user in the sidebar, and where its star sits on a label view and a profile. The label page's star itself ships in S21. Record the result; a difference is a dated spec change the user approves.
- Migration: none. Operations: S6's, with `ui` entries added here.
- **Tests:** `apps/web/test/favorites-sidebar-model.test.ts` (appears and hides; per-target rendering; drag neighbours; the item menu; ×; AC-13), `favorite-commands.test.ts` (one entry per op, `available`, `Alt+F` never the selection, the toast wording), `favorite-cap.test.ts` (the 101st, hidden counted, **Remove those** dispatches one `favorite.remove {favorite}` each and confirms), `favorite-source.test.ts` (AC-14 with a fake dispatcher: held versus not held, offline, hidden and restored, E10, E11), `favorite-targets.test.ts` (AC-26: team, label and user favorites, hidden and back, kept when archived, moved, deactivated; E29, E31, E36), `open-favorite-source.test.ts` (`O` `F`), `packages/ui/test/favorite-item.test.tsx`, stories `FavoriteItem.stories.tsx`.
- **Done when:** a favorite of every target adds, renders, opens and removes; the cap toast works.
- **Covers:** AC-13, AC-14, AC-15 (`O` `F`), AC-26 (client), AC-21 (favorite moves); E9, E10, E11, E12, E29 (the favorite opens the new route), E30 (the item leaves), E31, E36.
- **Docs:** `command-menu.md` and `shortcuts.md` (merged; check).

### S20: Sidebar items and the team order · M
`apps/web/src/shell/Sidebar.tsx`, `apps/web/src/features/teams/`, `apps/web/src/shortcuts/`. Needs S9, S16, S18, S19 (same file as S19, so after it).
- **Items:** **Views** after Drafts (opens `/views`), and under each team **Issues** (All issues, current on every tab), **Views** (one page link; no views listed under it), **Home**, **Archive**, in that order; the Search row's hint is `/` (PLAN-023 owns the page).
- **Team order:** the team headers under **Your teams** are draggable (the accent drop line, 50 % opacity, `Esc` cancels; **Browse teams** isn't draggable; not below 768 px); a drop dispatches one `user.updatePreferences {teamOrder}` with every shown team in the new order, optimistically and offline (E32); the sidebar lists `sidebarTeams(memberTeams, teamOrder)`; new teams go after the ordered ones by name (E34); a team the user left is skipped and returns to its place on rejoining (E35); **`Ctrl+Shift+1…9`** open the n-th team of `sidebarTeams`; SPEC-020's Team grouping calls the same function (PLAN-020 consumes it).
- **Linear check (in Chrome, with the coordinator):** Q20 (D26), whether Linear's team menu has Move up and Move down or only drag. Add a menu or keyboard path only if it shows one, as a dated spec change the user approves.
- Migration: none. Operations: none (dispatches S9's).
- **Tests:** `apps/web/test/sidebar-model.test.ts` (AC-16: order of items, Views after Drafts, Favorites above Your teams, Issues current on every tab), `sidebar-team-order.test.ts` and `sidebar-team-order.prop.test.ts` (drag model: one operation per drop, all shown teams written in order; E32 to E35; not draggable under 768 px; no keyboard reorder), `ctrl-shift-teams.test.ts` (the n-th team of the sidebar order), extensions of `sidebar-team-pages.test.tsx` and `app-router.test.tsx`; story `Sidebar` states if the story exists.
- **Done when:** the drag order follows the user to a second device; `Ctrl+Shift+2` opens the second team of the new order.
- **Covers:** AC-16, AC-28 (the drag, `Ctrl+Shift+1…9`, the narrowed key is S9's), AC-21 (team drag has no keyboard equivalent); E32, E33 (client), E34, E35.
- **Docs:** SPEC-012 §3.6 and D15, SPEC-005 §7 (merged; check).

### S21: Label pages · M
`apps/web/src/features/labels/` (a `LabelPage`, `label-page-model.ts`) and the routes `/team/$key/label/$id` and `/label/$id` in `router.tsx`. Needs S6, S12, S13, S16, S19 and PLAN-022 S3 (`UI_CONTEXTS`: `label`); the page hosts `IssueViewSurface` through S16.
- The built-in filter `labels in [id]` (a group: the ids of its labels from the replica when the page renders); a team label is a single-team list loaded on demand, a workspace label a multi-team view through S12 (pinned teams and server part, with its loading line, offline banner and footer); redirect from another team's key or a team route to the label's own route (E29); breadcrumb, colour dot, the star, an archived label's note, "No issues have the label Bug."; the personal display is a `ViewPreference` with target `label`, no **Set as default**, **Reset display to default** only; the not-found state for an unknown or invisible label comes from the replica alone and sends no request (§5.3 item 11).
- **"View labeled issues"** in the label settings row (`apps/web/src/features/labels/LabelRow.tsx`) opens this page instead of a filtered list (SPEC-010's item). `O` `L`, a pill click and `Mod+K` label results do not open it in M2 (D20).
- **Linear check:** the label page's star position belongs to Q22 and is recorded in S19.
- Migration: none. Operations: none.
- **Tests:** `apps/web/test/label-page-model.test.ts` (AC-29: exactly the live issues with the label, a group's labels, redirects, the personal display, no Set as default), `label-page-source.test.ts` (a workspace label plans, pins and reads a server part with the fake hub), `label-page-not-found.test.ts` (unknown and invisible look alike and send no request; leak item 11), `label-row-link.test.tsx`.
- **Done when:** a favorite of a label opens its page for a team label and a workspace label.
- **Covers:** AC-29; E29, E30 (the open page shows not-found after a delete); leak items §5.3 11.
- **Docs:** SPEC-010 §3 label row (merged; check).

### S22: Server part wiring, keys, undo, accessibility and the hand checks · M
The closing slice. Needs S12, S16, S18, S19, S20, S21 and **PLAN-022 S13** (selection), **S14** (bulk dispatch: the `refreshServerPart` hook and bulk availability), **S22** (the undo stack) and **S25** (the registry of displayed rows). PLAN-022 S25 waits for this plan's S3 and S12 only, so there is no cycle; nothing waits for this slice except the two close-out slices PLAN-022 S34 and PLAN-023 S27.
- **Server part wiring (SPEC-021 §5.4 items 9, 11, 13):** register the view's `refresh()` (S12) as PLAN-022 S14's `refreshServerPart` callback, so one bulk change that touched a server row starts exactly one pass; expose the loaded `serverRows()` to PLAN-022 S13's selection (loaded server rows are selectable; while the part is capped, `Mod+A` selects the loaded rows and the bar reads "N selected · more not loaded") and register them in PLAN-022 S25's registry of displayed rows, so an edit of a server row can be undone; make S12's `heldState` the source of PLAN-022 S14's bulk availability (a bulk action whose selection includes any issue the device doesn't hold is unavailable offline, D31).
- **Registry:** every binding of §3.9 is registered with a command, shown in `?`, and passes the conflict and reserved-keys tests (`G` `U` opens Views and `G` `V` stays unbound; `G` `A`, `G` `B`, `O` `V`, `O` `F` and `Alt+F` leave the reserved list). **`BUILD_MILESTONE` stays `M1`** until PLAN-023 S27, the M2 close-out, changes it; the keys exist and are tested but stay hidden. A by-hand check before then sets it locally and does not commit it.
- **Undo:** none of this spec's operations is in `UNDOABLE_OPERATIONS`; `Mod+Z` skips them (D24).
- **Accessibility sweep:** the live-region announcements, tab and toolbar names, the `tree` of the builder, the stories of every new component in light and dark.
- **Hand checks (⏸):** AC-22 (the keyboard-only path), AC-23 (10,000-issue repaint and 50 conditions in 3 levels), AC-37 (opening a view that pins N teams; the server part at the reference scale); record the numbers and the Linear results in "As built". No e2e or perf file is written.
- **M7 note:** §5.3 item 7 (`team.setPrivacy` regroup) is an **M7 obligation**; it has **no M2 test** and stays unticked in `permissions.md` §5.
- Migration: none. Operations: none.
- **Tests:** `apps/web/test/shortcuts-conflicts.test.ts` (extended: every §3.9 binding, reserved keys, `G` `V` unbound), `apps/web/test/shortcuts-views.test.ts` (each key runs its command), `undo-skips-view-ops.test.ts` (after `favorite.remove`, `view.delete`, `viewPreference.set` or a team drag, `Mod+Z` undoes the newest issue change or nothing), `apps/web/test/filter-announcer.test.ts` (AC-21's announcements), `apps/web/test/server-part-wiring.test.ts` (one pass after a bulk change and no `issue.get` per issue, AC-44; loaded server rows selectable with "· more not loaded" and in the undo reader, AC-34; a bulk action with any unheld issue unavailable offline while held issues still queue, AC-46; fake dispatcher, fake timers and PLAN-022's fakes). ⏸ held: `e2e/views-keyboard.spec.ts`, `e2e/perf/filter-repaint.spec.ts`, `packages/sync-client/test/view-source.perf.test.ts`.
- **Done when:** `pnpm check` is green with the whole plan; the three ⏸ checks are done by hand and recorded; every Linear check of §6 is recorded.
- **Covers:** AC-17, AC-21, AC-22 ⏸, AC-23 ⏸, AC-34 (selection and the undo reader), AC-35, AC-37 ⏸, AC-44 (the bulk-change refresh), AC-46 (bulk availability).
- **Docs:** mark each slice `✅ Done` with an "As built" note; update the SPEC-021 status if behaviour changed; tick the permissions §5 items; update `docs/07-plans/README.md` through the coordinator.

---

## 2. Modules touched

`packages/domain/src/{filter/*,view-scope,view-display,sidebar-teams,view-teams,view-source-plan,view-slug,view-icons}.ts`, `packages/domain/src/model/{view-models,view-preference,favorite}.ts`, `packages/domain/src/{refs,issue-size.test}.ts`, `packages/operations/src/{issue-filter-row.ts,ops/{view,view-preference,favorite,issue,preferences}.ts}`, `packages/sync-client/src/{subscriptions,locks,partial,store}.ts` and `storage/*`, `packages/sync-react/src/hooks.ts`, `packages/ui/src/components/{FilterChip,FilterBar,FilterBuilder,FavoriteItem,ViewIcon,ColorPicker}` and `packages/ui/src/view-color.ts`, `packages/config/eslint.js`, `apps/server/src/{db/schema/{views,view-preferences,favorites}.ts,sync/{models,registry}.ts,executor/refs/sources.ts,handlers/{views,view-preferences,favorites,issues,labels,users}/*,issues/purge-steps.ts}` and three migrations, `apps/web/src/{app/router.tsx,shell/Sidebar.tsx,shortcuts/*,features/{filters,views,favorites,issues,labels,teams}/*,features/{commands,hosts}.ts}`, `tests/sync-sim/{src,test}`.

Docs the slices check or update (most were merged at the M2 gate, SPEC-021 §12): `docs/03-domain/permissions.md` §5 (this plan adds the leak-test file names), `docs/04-architecture/sync-protocol.md`, `docs/05-design/{shortcuts,command-menu,design-system}.md`, SPEC-005, SPEC-010, SPEC-011, SPEC-012, SPEC-015, `apps/server/src/db/README.md`.

## 3. Migration & rollback

**Three migrations, one per model slice and in this order:** S4 (`custom_views`, `view_defaults`), S5 (`view_preferences`), S6 (`favorites`). Every other slice has none. **No migration number is reserved here.** Only one branch generates migrations at a time, across every M2 plan and M6, and only after the coordinator says it may (`sessions/m2-coordination.md`, kept by the coordinator). When that branch generates its migration it takes the next free number on main; if main gains another migration first, the branch regenerates its own before it reaches main. The latest on main today is `0017_attachments.sql`.

**Forward-only, and no older version can run on a migrated database.** A migration is never deleted or edited once committed, and there is no down migration. Once a database has a migration an older version doesn't know, that version refuses to start (`apps/server/src/db/migrate.ts`; `docs/ops/upgrade.md`). So after an upgrade, going back means restoring the backup taken before it. Reverting this plan's code on main is a **new forward release that keeps every migration**: the three tables stay, empty or unused, and nothing outside this plan refers to them (the last two have no foreign keys, by design). Their rows hold only data their owners or scopes already see. A client with an unknown synced model is handled by the `schemaHash` and a resync (SPEC-002). The sync-client changes (S10, S11) are code only: `teamBytes` and the stored size in `meta` are recomputed when absent, so the release after a revert reads an existing replica without a fix. The UI slices revert freely as code.

## 4. Test plan (AC → test)

> ⏸ **Tests that need a browser, a running stack or Postgres are held** ([README §6](README.md#6-testing-hold-e2e-smoke-and-integration)). Held rows get no test for now and are checked by hand in S22. Their unit parts are written. **Not held:** the leak tests (`*-leak.int.test.ts`, `view-groups.int.test.ts`), the sync property suite (`*-real-server.int.test.ts`) and the existing conformance test. Test paths are relative to the package named in the slice. Story tests are the UI slices' local DoD, outside `pnpm check`.
>
> **Checked against the spec's own test types (SPEC-021 §9) for all 47 rows.** Every unit, property, leak, sync-suite and story part of a row is written now. A leak test is never held. The only ⏸ parts are the ones the spec marks: the integration parts of AC-8, AC-14 (purge), AC-26 (label-delete cascade), AC-38 and AC-42, and all of AC-22, AC-23 and AC-37. **No difference from the spec**, with one addition: for AC-14, AC-26 and AC-38 the §5.3 leak tests (items 9, 13 and 14) already cover the Postgres behaviour, so the held integration test adds nothing the leak test lacks; the spec's ⏸ marking is kept.

| AC | Test | Slice |
|---|---|---|
| AC-1 | `web/test/team-tabs.test.ts`, `web/test/team-view-tabs.test.ts`, `domain/src/filter/view-filters.test.ts` (`builtInFilter`) | S16, S18 |
| AC-2 | `domain/src/filter/chips.prop.test.ts`, `web/test/filter-menu-model.test.ts` | S1, S13 |
| AC-3 | `domain/src/filter/chips.test.ts`, `chips.prop.test.ts`, `web/test/filter-chip-operators.test.ts` | S1, S13 |
| AC-4 | `web/test/filter-values.test.ts` | S13 |
| AC-5 | `domain/src/filter/url.test.ts`, `url.prop.test.ts`, `web/test/filter-url.test.ts`, `filter-url.prop.test.ts` | S1, S14 |
| AC-6 | `web/test/create-view-dialog.test.ts`, `domain/src/filter/view-filters.test.ts` (`filterForSave`) | S18, S1 |
| AC-7 | `web/test/view-page-model.test.ts` | S18 |
| AC-8 | `operations/src/ops/view.test.ts`, `server/test/view-handlers.test.ts`, `view-default-handlers.test.ts`; integration ⏸ (the leak files, never held, cover the Postgres behaviour) | S7, S8 |
| AC-9 | `domain/src/view-scope.test.ts`, `view-scope.prop.test.ts`, `view-scope-nested.prop.test.ts`, `server/test/view-scope-server.test.ts` | S2, S7, S8 |
| AC-10 | leak `server/test/view-groups.int.test.ts`, `view-read-leak.int.test.ts`, `view-preference-leak.int.test.ts`, `favorite-leak.int.test.ts`, `view-move-leak.int.test.ts`, `view-delete-leak.int.test.ts` | S4, S5, S6, S7 |
| AC-11 | leak `server/test/view-scope-leak.int.test.ts`, `view-default-scope-leak.int.test.ts`, `view-narrowed-key-leak.int.test.ts` | S7, S8 |
| AC-12 | `web/test/display-resolution.test.ts`, `view-state-resolver.test.ts`, `domain/src/view-display.test.ts`, `server/test/view-default-handlers.test.ts` | S16, S2, S8 |
| AC-13 | `web/test/favorites-sidebar-model.test.ts`, `favorite-commands.test.ts`, `favorite-cap.test.ts`, story `FavoriteItem.stories.tsx` | S19 |
| AC-14 | `web/test/favorite-source.test.ts`; purge: `server/test/purge-steps.test.ts`, leak `favorite-cascade-leak.int.test.ts` (never held; the spec's integration test stays ⏸) | S19, S6 |
| AC-15 | `web/test/views-page-model.test.ts`, `open-view-source.test.ts`, `open-favorite-source.test.ts` | S18, S19 |
| AC-16 | `web/test/sidebar-model.test.ts`, extended `sidebar-team-pages.test.tsx`, story | S20 |
| AC-17 | `web/test/shortcuts-conflicts.test.ts`, `shortcuts-views.test.ts`, `filter-bar-scope.test.tsx` | S22, S13 |
| AC-18 | `domain/src/view-source-plan.prop.test.ts`, `sync-client/test/team-bytes.test.ts`, `on-demand-limit.test.ts`, `sync-react/test/team-pins.test.tsx` | S11, S10 |
| AC-19 | sync property suite: `tests/sync-sim/test/views-real-server.int.test.ts`, `view-preferences-real-server.int.test.ts`, `favorites-real-server.int.test.ts`; `operations/src/ops/view.test.ts`, `favorite.test.ts`, `view-preference.test.ts` | S7, S5, S6, S4, S8 |
| AC-20 | `web/test/filter-relative-timer.test.ts` (fake timers), `filter-url.test.ts` (error chip) | S14, S13 |
| AC-21 | `web/test/filter-announcer.test.ts`, stories (axe) of every new component | S22 |
| AC-22 | ⏸ `e2e/views-keyboard.spec.ts`, checked by hand | S22 |
| AC-23 | ⏸ `e2e/perf/filter-repaint.spec.ts`, checked by hand; unit part `web/test/filter-large-tree.test.ts` | S22, S15 |
| AC-24 | `domain/src/filter/builder.test.ts`, `builder.prop.test.ts`, `web/test/builder-model.test.ts`, `builder-apply.test.ts`, `builder-keys.test.tsx`, conformance `server/test/issue-filter-conformance.int.test.ts` | S1, S15 |
| AC-25 | `domain/src/view-scope-nested.prop.test.ts`, `web/test/builder-save.test.ts`, `filter-url.test.ts` | S2, S15, S14 |
| AC-26 | `web/test/favorite-targets.test.ts`; label delete: `server/test/label-delete-cascade.test.ts`, leak `favorite-cascade-leak.int.test.ts` (never held; the spec's integration test stays ⏸) | S19, S6 |
| AC-27 | leak `server/test/favorite-leak.int.test.ts`, `favorite-cascade-leak.int.test.ts`, `team-order-leak.int.test.ts`, `view-narrowed-key-leak.int.test.ts` | S6, S9, S7 |
| AC-28 | `domain/src/sidebar-teams.prop.test.ts`, `server/test/preferences-handlers.test.ts`, `web/test/sidebar-team-order.test.ts`, `ctrl-shift-teams.test.ts` | S20, S2, S9 |
| AC-29 | `web/test/label-page-model.test.ts`, `label-page-source.test.ts`, `label-page-not-found.test.ts`, `label-row-link.test.tsx` | S21 |
| AC-30 | `server/test/logger.test.ts` (the logger change and its cases are PLAN-023 S3; S14 adds the filter-URL cases) | S14 |
| AC-31 | `operations/src/ops/view-preference.test.ts`, `server/test/view-preference-handlers.test.ts`, sync suite `view-preferences-real-server.int.test.ts` | S5 |
| AC-32 | leak `server/test/view-personal-leak.int.test.ts` | S7 |
| AC-33 | leak `server/test/issue-scope-leak.int.test.ts`; unit `web/test/server-part-leak.test.ts`, `domain/src/view-teams.prop.test.ts` | S3, S12, S2 |
| AC-34 | `web/test/view-source-pass.test.ts`, `view-source-merge.test.ts`, `server-part-edit.test.ts`, `server-part-offline.test.ts`; selection and undo reader: `server-part-wiring.test.ts` | S12, S22 |
| AC-35 | `web/test/undo-skips-view-ops.test.ts` (with PLAN-022 S22's undo stack) | S22 |
| AC-36 | `ui/test/view-color.test.ts`, `view-color.prop.test.ts`, `view-icon-picker.test.tsx`, `emoji-picker-no-network.test.tsx`, story | S17 |
| AC-37 | ⏸ `sync-client/test/view-source.perf.test.ts`, checked by hand | S22 |
| AC-38 | `domain/src/filter/view-filters.test.ts` (`filterForSave`), `operations/src/ops/issue-scope.test.ts`; `issue.list` output and `scope` in SQL: integration ⏸ (the leak test `issue-scope-leak.int.test.ts`, never held, also covers the SQL) | S1, S3 |
| AC-39 | `web/test/view-page-model.test.ts`, `domain/src/filter/view-filters.test.ts` (`urlFilterFor`), `web/test/filter-empty-state.test.tsx` | S18, S1, S13 |
| AC-40 | `domain/src/filter/relative.prop.test.ts`, `web/test/view-source-dates.test.ts` | S1, S12 |
| AC-41 | PLAN-020 S1's `completedWindowFilter` property test; `web/test/server-part-scope.test.ts` (the filter is in `scope`, never stored) | S12 |
| AC-42 | `operations/src/issue-filter-row.test.ts`, `issue-filter-row.prop.test.ts`; `issue.list` output: integration ⏸ (`server/test/issue-list-scope.test.ts` is the unit part) | S3 |
| AC-43 | `domain/src/view-source-plan.test.ts`, `sync-client/test/teams-held-elsewhere.test.ts`, `on-demand-limit.test.ts`, `startup-cleanup.test.ts` | S11, S10 |
| AC-44 | `web/test/view-source-pass.test.ts`, `view-source-merge.test.ts`, `view-source-merge.prop.test.ts`, `server-part-refresh.test.ts`; the hook: `server-part-wiring.test.ts` | S12, S22 |
| AC-45 | `sync-client/test/pins.test.ts` | S11 |
| AC-46 | `web/test/server-part-offline.test.ts`; bulk availability: `server-part-wiring.test.ts` | S12, S22 |
| AC-47 | `server/test/view-scope-server.test.ts`, `view-preference-handlers.test.ts`, `view-default-handlers.test.ts`, leak `view-scope-leak.int.test.ts`, `view-preference-leak.int.test.ts` | S7, S5, S8 |

### Leak checklist (SPEC-021 §5.3) → named files

SPEC-021 names no leak-test files and `permissions.md` §5 cites only AC numbers. These names are added to `permissions.md` §5 by the slice that writes each test.

| §5.3 item | Test file (`apps/server/test/` unless noted) | Slice |
|---|---|---|
| 1 | `view-groups.int.test.ts`, `view-read-leak.int.test.ts`, `view-default-scope-leak.int.test.ts` | S4, S8 |
| 2 | `view-groups.int.test.ts`, `view-preference-leak.int.test.ts`, `favorite-leak.int.test.ts` | S4, S5, S6 |
| 3 | `view-scope-leak.int.test.ts`, `view-default-scope-leak.int.test.ts` | S7, S8 |
| 4 | `favorite-leak.int.test.ts`, `view-preference-leak.int.test.ts` | S6, S5 |
| 5 | `view-move-leak.int.test.ts` | S7 |
| 6 | `view-delete-leak.int.test.ts` | S7 |
| 7 | **M7 obligation** (`team.setPrivacy`): no M2 test | none |
| 8 | `view-scope-leak.int.test.ts` (nested); client: `apps/web/test/filter-url.test.ts` | S7, S14 |
| 9 | `favorite-leak.int.test.ts`, `favorite-cascade-leak.int.test.ts` | S6 |
| 10 | `team-order-leak.int.test.ts` (and the extended `preferences-leak.int.test.ts`) | S9 |
| 11 | `apps/web/test/label-page-not-found.test.ts` (client, no request) | S21 |
| 12 | `view-personal-leak.int.test.ts` | S7 |
| 13 | `favorite-cascade-leak.int.test.ts` | S6 |
| 14 | `issue-scope-leak.int.test.ts`; unit `apps/web/test/server-part-leak.test.ts` | S3, S12 |
| 15 | `view-narrowed-key-leak.int.test.ts` | S7 |

### SPEC-021 §12 rows → slice

"Code" rows change code; the others are documents merged at the M2 gate, which the named slice only checks against what it built.

| §12 row | Kind | Slice |
|---|---|---|
| ADR-0028 (new) and `adr/README.md` | doc, merged | S11 checks the "Where 35 MiB is not guaranteed" list |
| ADR-0020 status line | doc, merged | none |
| SPEC-011 §5.7, E31, D19, AC-14, §10 (the on-demand limit, the 5 and 35 MiB) | **code** | S11 |
| SPEC-011 §5.7 team locks (`ReplicaLocks.query`, `teamsHeldElsewhere`) | **code** | S10 |
| SPEC-011 §6.1 (`groupBy` team, `IssueSummary`, `scope`) | **code** | S3 |
| sync-protocol.md §2, §6.1, §9, §10, §11 | doc | S4 (§11), S10 and S11 (§9) |
| domain-model.md §4.15, §4.2, §5, §2, §7 | doc (models and `teamOrder` are code) | S4, S5, S6, S9 |
| SPEC-003 §4 refs (`FavoriteRef`, `ViewRef` narrowing) | **code** | S4, S6 |
| SPEC-003 §3.1 `ui` contexts | PLAN-022 S3 | S13, S16, S18, S19 and S21 depend on it |
| permissions.md §2, §3.4, §3.5, §5, §6 | doc | the leak slices add §5 file names; S6 and S7 check §6 |
| SPEC-010 `label.delete` also deletes Favorite and `ViewPreference` | **code** | S6 |
| SPEC-010 label row "View labeled issues" opens the label page | **code** | S21 |
| SPEC-015 §4.5 purge deletes the issue's favorites | **code** | S6 |
| SPEC-012 `Ctrl+Shift+1…9` follows `sidebarTeams` | **code** | S20 |
| SPEC-012 routes and `G` `E` (`/team/:key/all`) | **code** | S16 |
| SPEC-020 §3.3 Team grouping uses `sidebarTeams` | PLAN-020 S19 | S2 provides it |
| SPEC-020 §3.9 completed window sent as `completedWindowFilter` | PLAN-020 S1 and S12 | S12 sends it |
| SPEC-004 §10 logs and `apps/server/src/logger.ts` (`redactUrl`, AC-30) | **code**, PLAN-023 S3 | S14 depends on it |
| SPEC-005 §6 `teamOrder` | **code** | S9 |
| SPEC-005 §3 routes and §7 sidebar | **code** | S16, S18, S20, S21 |
| SPEC-023 coordination | doc, merged | none |
| glossary.md | doc | S22 checks the terms |
| shortcuts.md (`G` `U`, `filter-bar`, reserved list) | doc and registry **code** | S13 (`filter-bar`), S22 (registry) |
| command-menu.md | doc | S13, S15, S18, S19 |
| design-system.md §3 Sidebar, view tabs, §2.2, §5.3 | doc and components **code** | S13, S17, S19, S20 |
| PRD FR-VIEW-08, FR-VIEW-10, FR-NAV-08, FR-NAV-01 | doc, merged | none |
| SPEC-022 §3.11 coordination | doc, merged | none |

## 5. Risks & mitigations

| Risk | Mitigation |
|---|---|
| A private team's id, status, label or name reaches non-members through a shared view, a default, a `?filter=` link or `scope` | One pure scope check shared by client and server (S2) with a property that they agree; every write path runs it (S7, S8); `scope` only adds conditions beside visibility (S3); each leak test is mutation-checked and runs every case (`{ full: true }`). |
| The client and the server disagree on what a nested filter or a relative date means | The conformance test reaches nested trees (S1); `resolveRelativeValues` is property-tested against `filterIssues` (S1); the server never resolves a relative value (S12). |
| The pin and limit code (S11) breaks the five-team behaviour of ADR-0020, or removes a team another tab uses | The removal keeps the exclusive `ifAvailable` lock; `teamsHeldElsewhere` only feeds the plan (S10); `subscriptions.test.ts` and `partial.prop.test.ts` run unchanged; the AC-43 numbers are in a test. |
| The replica passes 35 MiB anyway (member teams, a pinned team that grows) | Stated limits: ADR-0028's list. The two `it.fails` cases stay; the re-measured figures and the new assertion are recorded in S11, not hidden. |
| Server rows go stale, or a row edited mid-pass is missed | By design (60 s, focus, reconnect, after a bulk change); the header count is documented as "as of the last pass"; a failed pass keeps the old rows. |
| `?filter=` reaches the logs | S14 doesn't merge before PLAN-023 S3 (URL log redaction), and adds the filter-URL cases to `logger.test.ts`. |
| The model slices queue behind the one migration branch (shared with the other M2 plans and M6) | S4 to S6 are sequenced and wait for the coordinator's turn; each regenerates its migration if main gains one first; S1, S2, S3, S9, S10 and S17 need none and run beside them. |
| `Sidebar.tsx`, `router.tsx` and `purge-steps.ts` conflict with PLAN-022 and PLAN-023 | S19 then S20 for the sidebar; router additions are separate route objects; each plan adds its own purge step line; the coordinator orders merges. |
| PLAN-022 S3 (`UI_CONTEXTS`) lands late | The server slices (S6 to S8) ship no `ui` entries; the UI slices that need the contexts (S13, S16, S18, S19, S21) wait for PLAN-022 S3 only. The right-click menus are PLAN-022 S33's, after this plan, and no slice here waits for them. |
| `label.delete` or `issue.purge` change their lock path under PLAN-022's `FOR NO KEY UPDATE` team locks | S6 adds its deletes inside the lock each already takes, and rebases if that lock changes; the cascade tests (fake repo) don't depend on the lock. |
| Favorites and preferences flood the queue while the user clicks through options | `viewPreference.set` is debounced to once per 500 ms per target (S16); the caps (500, 100) are server-side too. |
| A Linear check shows a difference | Each check is in its slice, done in Chrome with the coordinator or the user (never the connector); a difference becomes a dated spec change the user approves before the slice finishes. |
| A UI slice finishes without stories or axe | The stories are the local Definition of Done; S22's sweep lists every new component. |

## 6. Linear checks by slice

All in Chrome, by the coordinator or with the user, never with the Linear connector. A difference is a dated spec change the user approves.

| Check | Slice |
|---|---|
| Q23, D28: where `F` opens the filter menu (anchored to the button or in the command-menu shell) | S13 |
| D32: what Linear calls the action that removes every filter | S13 |
| Q18, D25: how the bar shows an Advanced filter next to ordinary chips | S15 |
| Q22, D27: how a favorite team, label and user look in the sidebar, and where the star sits on a label view and a profile | S19 (the label page's star ships in S21) |
| Q20, D26: whether Linear's team menu has Move up and Move down | S20 |
| Optional, not an obligation: the `?filter=` value (Q4) and what Linear's Save menu holds (D4) | S14, S18 |

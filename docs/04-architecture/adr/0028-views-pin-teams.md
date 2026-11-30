# ADR-0028: Views pin the teams they show

Status: **Accepted** (decided by the user, SPEC-021 D1, 2026-11-25, amended by D23, 2026-11-26; pin order D29 and cap D30, 2026-11-26; recorded at the M2 acceptance gate) · Date: 2026-11-30 · Partly supersedes [ADR-0020](0020-partial-issue-sync.md) (its "up to 5 other public teams, on demand" clause); the rest of ADR-0020 stands.

## Context
ADR-0020 keeps the live issues of the user's own teams up front, plus **up to 5 other public teams** opened on demand (least recently opened dropped first). That fits a team page. It does not fit a **multi-team view**: a workspace view, a personal view or a workspace label page can match issues of teams the client doesn't hold, and its list, counts, groups and ordering must be right and fast.

SPEC-011 D19 also planned a size-based limit to replace "5 largest", against the **35 MiB replica budget**. Full design: [SPEC-021 §5.4](../../06-specs/SPEC-021-filters-views-favorites.md#54-where-a-views-issues-come-from-partial-issue-loading).

## Options
1. **Pin every public team the view can match** while it is open (the first decision, D1). One local rendering path, instant and offline, but a workspace-wide view would load every public team and can pass the budget.
2. **A server-backed list for every team the client doesn't hold** (`issue.list`). Keeps the limit and budget, but two rendering paths, and no local edits or offline use for those rows.
3. **Pin what fits, read the rest from the server** (chosen, D23).
Pin order when teams don't all fit (Q24, D29): held teams first, then most recently opened, then smallest (chosen); smallest first; largest first. Server part cap (Q25, D30): 1,000 rows (chosen).

## Decision
Option 3. **The user chose it on 2026-11-26 (D23).**

- A multi-team view **pins the public teams it can match that fit the budget** (`planViewSource`). They are subscribed like on-demand teams and rendered from the replica, with every list feature working as for member teams.
- A pinned team is **exempt from the 5-team limit but counts toward the 35 MiB budget**. Pins live in memory, per tab, and are released when the view closes.
- **The teams that don't fit are the view's server part.** The view reads their issues with `issue.list` and merges them into the same list: filters, grouping, ordering, counts and the completed window all run over the union with the same code. Server rows are not live: they are read again on focus, reconnect, every 60 s and after a bulk change. They are capped at **1,000 rows** (pages of 100, newest updated first), with a footer naming the total. They are **read-only offline** (D31, 2026-11-30).
- `issue.list` and `issue.count` gain an additive `scope?: Filter` input (ANDed beside visibility, never replacing it), `issue.groupBy` gains a `team` grouping (the size estimate), and `IssueSummary` gains `sortOrder`, `canceledAt`, `creator`, `startedAt` and `teamId`.
- **The on-demand limit becomes:** at most 5 **unpinned** on-demand teams, removed least recently opened first **while there are more than 5, or the replica's projected stored size is over 35 MiB** (`35 * 1024 * 1024`). Teams pinned by an open view and teams another tab holds are not removed. The replica reports `teamBytes` per team and its stored size in `meta`.
- Editing a server row loads its team on demand, as opening the issue does, and the view then pins that team while it stays open, **even past the budget**.

## Where 35 MiB is not guaranteed
The limit is **not** an unconditional promise. The replica can be over 35 MiB when:
- the member teams, the open page's team and the user's own rows alone exceed it (E48);
- a pinned team grows after the plan was made;
- a team is pinned past the budget by editing a server row;
- another tab holds a team (it is never removed);
- there are no Web Locks on a shared origin (stored teams can't be removed or proven unheld, so orphans can stay until a start with locks);
- a single-team page is larger than the room (the known limit of SPEC-011 D19);
- the lock snapshot (`ReplicaLocks.query`) is unknown, so the room may be overestimated until the next plan.

**This ADR does not fix the known member-team overage.** SPEC-011 AC-14's two `it.fails` cases (a user in 3 or 5 teams on the skewed split, about 37 and 44.5 MiB by the review's computation, to be re-measured by the slice) stay known limits. It makes no promise about them.

## Consequences
+ A view over many teams opens at once from the replica, then fills from the server, with one list and one code path for sorting and counting.
+ The budget guard is size-based, as SPEC-011 D19 planned, instead of "5 largest".
+ The new reads keep the private-team rule (leak-tested): the added `team` condition names only replica teams (public teams the user can see), visibility applies in SQL, and `issue.groupBy {by: 'team'}` lists only visible teams (SPEC-021 §5.3 item 14, AC-33).
− Two ways to get an issue (replica and server). Server rows can be up to about 60 s old, and a row edited while a pass runs can be missed until the next pass.
− Past 1,000 matching rows the view shows the first 1,000 and asks the user to filter.
− More moving parts in the sync client: pins, `teamBytes`, `ReplicaLocks.query` and `teamsHeldElsewhere`.
− ADR-0020's text keeps its "up to 5 other public teams" clause. Read it through this ADR.

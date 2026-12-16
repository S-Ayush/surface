# ADR-0035: Cross-team links under union sync groups

Status: **Accepted** (M3 acceptance gate) · Date: 2026-12-16

## Context
A row is visible when its `sync_groups` overlap the actor's groups, which is a union. permissions.md §2 asked for an IssueRelation to reach only users who can see **both** issues, "the intersection of the two issues' groups". For issues in two different private teams no set of groups means "members of both". A parent id has the same problem: it is a column on the child, so everyone who sees the child sees it.

## Options
1. Filter each row by both issues at read and delta time. Exact, but every sync path gains a second, per-row visibility rule.
2. Sync the row to both teams and accept that ids leak. Breaks architecture rule 4.
3. Allow only links whose audience a union of groups can express (chosen).

## Decision
Option 3, decided by the user on 2026-12-16 (SPEC-030 D3). A relation in one team takes that team's group; between two public teams, both groups; between a private and a public team, the private team's group only; between two different private teams it is refused. A parent must be in the child's team or in a public team. Counts that could include hidden issues are never stored. Details: [SPEC-030 §5](../../06-specs/SPEC-030-sub-issues-relations.md#5-sync--permissions).

## Consequences
+ No new visibility rule in the sync engine.
− Two private teams can't link their issues in v1.
− A team privacy change (M7) must re-check relations and parents that touch the team.

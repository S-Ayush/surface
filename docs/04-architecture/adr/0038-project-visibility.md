# ADR-0038: Project visibility

Status: **Accepted** (M3 acceptance gate) · Date: 2026-12-16

## Context
permissions.md §2 put a project with only private teams in the union of those teams' groups. With two private teams, the Project row (its `leadTeamId`) and the ProjectTeam rows tell each team's members that the other private team exists. In a public project, a private team's ProjectTeam row in `workspace` would name that team to everyone.

## Options
1. Keep the union and hide individual fields per viewer. Needs per-viewer rows in the sync engine.
2. Allow only two kinds of project (chosen).

## Decision
Option 2, decided by the user on 2026-12-16 (SPEC-033 D1). A **public project** has at least one public team, its lead team is public, and a private team's ProjectTeam row is in that team's group only. A **private project** has exactly one team, which is private. Visibility can widen with confirmation and never narrows. Details: [SPEC-033 §5](../../06-specs/SPEC-033-projects-milestones.md#5-sync--permissions).

## Consequences
+ No project row names a private team to a non-member.
− Two private teams can't share a private project.
− A team privacy change (M7) must recompute the groups of its projects.

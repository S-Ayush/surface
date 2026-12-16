# ADR-0036: Identifier aliases are server-only

Status: **Accepted** (M3 acceptance gate) · Date: 2026-12-16

## Context
An issue that moves between teams gets a new identifier, and the old one must keep resolving. The domain model listed `IssueIdentifierAlias` as synced and eager in the issue's team group. The string `SEC-12` alone reveals the key of a private team to everyone who can see the issue after it moves out.

## Options
1. Sync the alias in the new team's group. Leaks the old key.
2. Sync it in the old team's group. Useless to people who only see the new team, and it must be rewritten on privacy changes.
3. Keep it server-only and check visibility when resolving (chosen).

## Decision
Option 3. An alias resolves only for an actor who can see both the issue and the team it came from. Anything else is the same `NOT_FOUND` as an unknown id. Details: [SPEC-031 §4](../../06-specs/SPEC-031-move-issue-team.md#4-domain-changes).

## Consequences
+ No team key crosses a privacy boundary.
− Opening an old link needs the server; offline it doesn't resolve.

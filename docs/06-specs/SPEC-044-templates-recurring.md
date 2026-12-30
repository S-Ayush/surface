# SPEC-044: Issue templates (and recurring issues: not in v1)

Status: **Draft** · Milestone: **M4** · Date: 2026-12-30 · Covers: FR-COL-07, the templates part of FR-TEAM-04 · Plan: [PLAN-044](../07-plans/PLAN-044-templates-recurring.md)

Depends on: SPEC-010 (statuses, labels, estimates), SPEC-012 (composer), SPEC-013 (editor), SPEC-023 §3.9 (pre-filled create URL), SPEC-033 (project visibility).

> **Recurring issues are not specified here.** The PRD's only row for them, FR-ISS-15, is **v2**, and this spec covers v1 rows only. The M4 lists in METHODOLOGY name them, so the two documents disagree (Q1).

## 1. Problem & goal

Bug reports and release checklists start the same way every time. A template lets a team fill in an issue's properties and description once, and start from them with two keystrokes.

## 2. Scope / non-scope

In: issue templates per team, their settings page, using one from the composer, from `Alt+C` and from a pre-filled URL.

Out:
- Recurring issues (FR-ISS-15, v2). Document templates (FR-COL-08, v2). Project templates (FR-PROJ-09, v2).
- Linear features that no v1 row asks for: workspace templates, form templates, a team's default template, sub-issues in a template, placeholder text, applying a template to an existing issue (`Ctrl+Alt+Shift+T` stays reserved), making a template from an issue, filtering issues by template.
- Images and files in a template's description (D4).

## 3. User flows

1. **Manage.** Settings → Teams → ENG → **Templates** lists the team's templates by name. "New template" opens the editor: template name, an optional note on when to use it, then the issue's title, description and properties. Save returns to the list. A row's ⋯ menu has Edit, Duplicate and Delete….
2. **From the composer.** A **Template** button sits next to the team name when the team has templates. It opens a searchable list; choosing one fills the composer.
3. **By keyboard.** `Alt+C` (or "Create issue from template…" in `Mod+K`) opens the list: the current team's templates first, then those of the user's other teams, each with its team key. Choosing one opens the composer for that team, filled in.
4. **By URL.** `/new?team=ENG&template=Bug%20report` or `/team/ENG/new?template=<id>`.

### 3.1 How a template fills the composer

- It fills each field it sets **that the user hasn't set**: a non-empty title, a non-empty description, or a property the user (or the page the composer opened from) chose stays as it is.
- Choosing another template first clears the values the previous one filled and the user hasn't changed since. "No template" does only that.
- With "Create more", the chosen template fills the next issue too.
- Changing the team clears the template and applies SPEC-012's team-change rules to the values.
- A value that no longer exists or can't be used (a deleted label, an archived status, a deactivated assignee, a deleted project) is dropped, and the composer's note names it, as for a restored draft.
- In a team with triage on, someone outside the team still creates into Triage: the template's status is not filled in for them (SPEC-042 §4).
- The created issue holds plain values. It keeps no link to the template, so editing the template later changes nothing.
- A saved draft holds the filled values, not the template.
- **Undo and Duplicate** leave out what can no longer be used, as read when they run, and say so ("Dropped: a label, a mention." / "Duplicated without …"). A mention of an issue or project that is trashed, private to another audience or not held on this device becomes plain words ("Inaccessible issue"), never its title, so the description is kept.
- In a pre-filled URL, every other parameter wins over the template. An unknown template is ignored and named in the note.

## 4. Domain changes

| Model | Load | Fields |
|---|---|---|
| `Template` | eager | `id`, `teamId`, `name` (1–80, trimmed), `note` (0–255), `kind` (`issue`), `data` (JSON), `creatorId`, `groups`, `createdAt`, `updatedAt` |

`data` is `TemplateData`, a strict Zod object in `packages/domain`:

| Field | Type |
|---|---|
| `title` | string, 0–255 |
| `description` | editor JSON or null, at most 50 KB, no `image` or `file` nodes |
| `statusId` | uuid or null (null: the team's default when used) |
| `priority` | 0–4 |
| `assigneeId` | uuid or null |
| `labelIds` | uuids, at most `ISSUE_LABEL_LIMIT`, at most one per exclusive group |
| `estimate` | integer or null, valid on the team's scale |
| `projectId` | uuid or null |

- **INV (new):** template names are unique per team, ignoring case (unique index on `team_id, lower(name)`).
- At most **50 templates per team**.
- `teamId` never changes. A template is deleted for good, as in Linear; undo creates it again.
- `readTemplateData` reads each field on its own, like `readComposerDraft`, so one bad field never loses the rest.
- Deleting a label, status or project does not rewrite templates. §3.1 drops the value when the template is used, and the settings page shows it as "Unknown label".

## 5. Sync & permissions

- **Groups:** the team's, as for its statuses: `workspace` for a public team, `team:<id>` for a private one (permissions §2 already lists templates).
- **Offline:** the list, the pickers and filling the composer read the replica only. Management mutations queue.
- **Read and use:** anyone who can see the team. **Create, update, delete:** members of the team and Admins who can see it (permissions §3.2). A template named by id is checked against its own team.
- **Key limited by `teamIds`:** only its teams' templates; others are `NOT_FOUND`.
- **What a template may name.** Saving checks every id under the actor and the template's audience: status of this team; label of this team or the workspace; an active assignee, who is a member if the team is private; a project that is public or, for a private team, that team's own private project. An id the actor can't see is `NOT_FOUND`, as an unknown one. A private project in a public team's template is `INVALID_INPUT` "This project is private, so a public team's template can't use it.": the row would carry the project's id to everyone. An archived status or a deleted project is `INVALID_INPUT`, named by id too. A mention in the description of an issue or project follows the same audience rule: it must be public or the same private team's, and a hidden, unknown or document mention gets one answer.
- **Leak tests:** a private team's template never reaches a non-member by bootstrap, catch-up, deltas, `template.list`, `template.get`, `TemplateRef` by id or by name, or an error message. The note for an invisible template in a URL is the same as for an unknown one.

## 6. API

Domain `template`. `TemplateRef` is a new reference type: an id, or an exact name scoped to `team`.

| Operation | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `template.list` | `team?` | templates by team, then name; `data` with descriptions as Markdown | any | — |
| `template.get` | `template`, `team?` | one template, description as Markdown and JSON. Stored ids come back as stored, a stale one included; only a project the reader can't see reads as null. Nothing marks a stale id: `issue.create` refuses one and names it | any | A name without `team`: `INVALID_INPUT` |
| `template.create` | `id?`, `team`, `name`, `note?`, `title?`, `description?` (Markdown or JSON), `status?`, `priority?`, `assignee?`, `labels?`, `estimate?`, `project?` | template | team member or Admin | Name taken: `CONFLICT` "ENG already has a template called Bug report." 51st: `INVALID_INPUT` "A team can have 50 templates." A file in the description: `INVALID_INPUT` "Templates can't hold images or files yet. Use a link instead." |
| `template.update` | `template`, `team?`, any field above | template | team member or Admin | As create. Null clears a property |
| `template.delete` | `template`, `team?` | `{ id }` | team member or Admin | Destructive |

References are the operations' usual ones (`StatusRef`, `LabelRef`, `UserRef`, `ProjectRef`), resolved to ids for storage. All three mutations have `optimistic` and inverses (delete's is create with a fresh id). Saving is last-writer-wins for each field; there is no `baseVersion`, because templates are edited rarely and saved whole.

`issue.create` does not change. An API or MCP client reads a template with `template.get` and passes the values it wants.

**Events:** `template.created`, `template.updated`, `template.deleted`, with the template id and team id. No outbox consumer in v1.

## 7. UI

- **Settings page** `/settings/teams/:key/templates` and `…/templates/:id` (`new` for a new one), in the team settings sidebar after Labels. Non-members see it read-only, as the other team pages. The editor uses the composer's property pills, the rich editor without upload, and Save template / Cancel. Leaving with unsaved changes asks first.
- **Composer:** ghost button "Template" with a file icon next to the team pill; once chosen it shows the template's name. It is hidden when the team has none.
- **Picker rows:** name, note as muted text; `↑` `↓` `Enter` `Esc` as every picker.
- **Shortcuts:** `Alt+C` leaves the reserved list; global, `whileTyping: false`, matched on `KeyC` by code. `Mod+Enter` saves the template editor.
- **Command menu:** "Create issue from template…"; in a team's context, "New template".
- **Empty states:** settings: "No templates yet. Create one so issues in ENG start complete." with New template. `Alt+C` with none in any team: "None of your teams has templates." with a link to the settings page of the current team.

## 8. Edge cases

- **E-1** A template is deleted while the composer is using it: the values stay, and the button shows "Template" again.
- **E-2** A template's exclusive-group labels came to conflict because a label moved groups: the first by the template's order is kept, and the note names the other.
- **E-3** The team changes its estimate scale: an estimate that is no longer valid is dropped when used.
- **E-4** Two members create "Bug" at once: one gets `CONFLICT` from the unique index, not a 500.
- **E-5** The assignee leaves the private team: dropped when used.
- **E-6** A user with templates in one team presses `Alt+C` while in a team without any: the list shows the other team's, and choosing one switches the composer's team.
- **E-7** A private team turns public (M7): the privacy operation must drop ids its new audience can't see and recompute groups. An obligation for M7.
- **E-8** A template's description mentions someone: they are notified when an issue is created from it, not when the template is saved (SPEC-041).

## 9. Acceptance criteria

- **AC-1** A team member can create, edit, duplicate and delete a template, and the list updates in another tab.
- **AC-2** Someone outside the team can use a public team's templates but not change them.
- **AC-3** Choosing a template fills title, description and every property of §4, and leaves what the user typed or chose.
- **AC-4** Switching template, "No template", "Create more" and changing the team follow §3.1 (property test: user-set fields never change).
- **AC-5** `Alt+C` lists the current team's templates first and opens the composer filled, offline too.
- **AC-6** `template=` in a pre-filled URL works by id and by name, and other parameters win.
- **AC-7** Values that can't be used are dropped and named in the note.
- **AC-8** A template can't store an id its team's audience can't see (§5).
- **AC-9** The leak tests of §5 pass, for a non-member, a non-member Admin and a narrowed key.
- **AC-10** Undo restores a deleted template and an edited one.

## 10. Metrics / perf budget

Opening the picker < 50 ms. 200 templates of 2 KB add < 0.5 MB to the replica.

## 11. Open questions

| # | Question | Recommended answer (used meanwhile) |
|---|---|---|
| Q1 | Recurring issues: PRD FR-ISS-15 says v2; METHODOLOGY's M4 row says M4. Which holds? | **Keep them in v2**, as the PRD says, and correct METHODOLOGY. Moving them to v1 needs a PRD change, a new table and a scheduled job, and would be its own spec. Nothing here would have to change |

## 12. Changes to other docs (applied 2026-12-30, except ADR-0043, still Proposed)

| Doc | Change | ADR |
|---|---|---|
| domain-model §4.14, §6, §7 | Template as §4; the name invariant; add `template.get` | No |
| events.md | The three template events | No |
| permissions §5 | The template leak item | No |
| METHODOLOGY M4 row and the Collaboration coverage row | "recurring issues" → "(recurring issues: v2, FR-ISS-15)" | No |
| SPEC-003 §4 | `TemplateRef` | No |
| SPEC-012 §3.1, SPEC-023 §3.9, E24 | The Template button; `template` is read | No |
| shortcuts §3.1, §3.9; command-menu §4 | `Alt+C` specified; "Create issue from template…" | No |
| ADR-0023 | `templates.data` holds stored documents | Yes: the shared ADR of SPEC-043 §12 |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-30 | Team templates only, as FR-COL-07 says. Linear also has workspace templates |
| D2 | 2026-12-30 | The client fills the composer. The server never applies a template by itself, as Linear's API needs an explicit request |
| D3 | 2026-12-30 | No default template per team. It is a separate Linear setting, not part of FR-COL-07 |
| D4 | 2026-12-30 | No files in templates. They would need a fourth kind of file owner and a copy per issue |

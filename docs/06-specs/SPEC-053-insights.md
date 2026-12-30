# SPEC-053: Insights

Status: **Draft** · Milestone: **M5** · Date: 2026-12-30 · Covers: FR-INS-01 (what M3 left open) · Plan: [PLAN-053](../07-plans/PLAN-053-insights.md)

## 1. Problem & goal

The PRD puts almost all of Insights after 1.0. This spec records that, and finishes the one v1 row: the cycle and project graphs work, but they have no dates, no legend, no values and nothing for screen readers beyond totals.

## 2. Scope / non-scope

| Row | Tier | Here |
|---|---|---|
| FR-INS-01 Cycle graph and project progress graph | v1, Should | **In.** Data and a first drawing shipped in M3 (SPEC-032, SPEC-033) |
| FR-INS-02 Insights: charts of issue counts and estimates | v2 | Out |
| FR-INS-03 Dashboards | Later | Out |
| FR-INS-04 Pulse | Later | Out |

METHODOLOGY's M5 row names insights, dashboards, Pulse and sub-initiatives. It is older than the PRD's tiers, and the PRD decides scope. Also out: the initiative graph, completion forecasts, capacity (v2) and chart export.

## 3. User flows

- **Read.** The graph on a cycle or project shows scope, started and completed over time, with dates below and today marked.
- **Inspect.** Point at the graph, or focus it and press `←`/`→`, to see one date's values.
- **As a table.** "Show as table" under the graph lists the same points.

## 4. Domain changes

None. The graph draws the `series` of `cycle.progress` and `project.progress`, and a completed cycle's frozen snapshot.

## 5. Sync & permissions

Unchanged. Both queries count only issues the viewer can see, so two people can see different graphs. The graph draws only what it is given and says nothing about what is missing. Offline: "Progress is available online".

## 6. API

No new operation or event, and no change to an existing one.

## 7. UI

`ProgressGraph` in `packages/ui`, drawn as SVG with our own code and design tokens. It takes points, a start and end date, a target date, today and a unit, and knows nothing about cycles or projects.

- **Lines:** Scope (grey), Started (yellow) and Completed (accent), each with a legend entry and its latest value. The area under Completed is lightly filled. Lines differ in dash as well as color.
- **Axes:** the vertical axis starts at 0 and has at most four round ticks. The horizontal axis has three to six dates in the viewer's locale.
- **Cycle:** the axis covers the whole cycle, with a dashed target line from 0 at the start to the current scope at the end. The lines stop at today.
- **Project:** the axis runs from the first point to the later of today and the target date, which has a vertical marker. There is no target line.
- **Unit:** points, or issues when no issue in the graph has points. The caption names it.
- **Reading a point:** a vertical guide with date, scope, started and completed. `Home` and `End` go to the ends. Each step is announced.
- **Screen readers:** the graph has a one-sentence label ("Completed 12 of 30 points by December 30") and the table holds every point.
- **States:** a skeleton of the same height while loading; "No progress yet" with fewer than two points; the message of `ProgressPanel` on failure. Works in both themes and with reduced motion.

## 8. Edge cases

- **E-1** All values are 0: the lines lie on the baseline and the axis shows 0 and 1.
- **E-2** Scope falls during the period: the line falls. Completed may be above it for a while, and both are drawn as they are.
- **E-3** A project's target date is far away: the axis extends to at most twice the elapsed time, and the marker sits at the edge with its date.
- **E-4** A cycle that hasn't started: "Starts <date>", no graph.
- **E-5** 104 weekly points in a 280 px panel: the graph stays readable, and pointing picks the nearest point.

## 9. Acceptance criteria

- **AC-1** The cycle and project pages show the graph with legend, both axes, today, and the target line or marker.
- **AC-2** Every point's date and three values can be read by pointer, by keyboard and in the table, and they equal the series.
- **AC-3** A completed cycle draws its frozen snapshot, and later changes to its issues don't change it.
- **AC-4** Scales and ticks are right for any series (property test: every point is inside the frame, and ticks are round, ordered and cover the maximum).
- **AC-5** The states of §7 and the edge cases of §8 render without an error in both themes.

## 10. Metrics / perf budget

104 points render in < 5 ms. No new dependency; `ProgressGraph` is < 5 KB gzipped.

## 11. Changes to other docs (not applied)

| Doc | Change |
|---|---|
| METHODOLOGY §3 (M5) and §4 | M5 contents: "Initiatives, project and initiative updates with health and reminders, timeline view". Mark sub-initiatives and insights v2, dashboards and Pulse Later |
| PRD FR-INS-01 | Milestone "M3, M5" with a link to this spec |
| design-system §4 | A `ProgressGraph` entry |

## 12. Open questions

| # | Question | Recommended (used meanwhile) |
|---|---|---|
| Q1 | METHODOLOGY lists insights, dashboards, Pulse and sub-initiatives in M5; the PRD puts them in v2 or Later. Which holds for "finish the milestones"? | **The PRD.** M5 is complete without them. Building them needs a PRD change and their own specs first |

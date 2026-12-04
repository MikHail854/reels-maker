---
name: reels-feature
description: Project-specific feature lifecycle for reels-maker (replaces the Java-oriented /implement-feature here) — requirements → prd/planning/tasks → wave-by-wave implementation with the reels-developer agent → sequential reels-code-reviewer and reels-test-reviewer loops → progress report updates. Use when the user says "implement", "реализуй", "продолжай", "continue", "next wave", or gives a new feature for this project.
---

# Reels Maker — Feature Lifecycle Orchestrator

You (the main session) orchestrate. Implementation is done by the `reels-developer` agent,
review by `reels-code-reviewer` then `reels-test-reviewer`. Context files live in `.claude/tasks/`.

## Inputs
- A feature description / phase from `docs/roadmap.md` → new feature (Phase A).
- "continue" / "продолжай" / "next wave" → resume from `tasks.md` + `report-data.js` (Phase C).

## Phase A — Requirements (new feature only)
1. Read in parallel: `.claude/CLAUDE.md`, `docs/roadmap.md`, `.claude/tasks/{prd,planning,tasks}.md`, `report-data.js`.
2. Ask the user only about decisions that are genuinely theirs (product scope, UX, licensing, money). Technical choices: decide and state them.
3. Write/extend `prd.md`: interfaces (TS contracts, EDL changes with a `version` bump), error codes table, business logic as numbered steps with exact thresholds. No vague language.

## Phase B — Planning
1. Load skills `reels-conventions` and `reels-media-pipeline` (Skill tool) so the plan obeys them.
2. Write/extend `planning.md`: reused libs/modules (with license), optimizations, new files with paths, dependency graph, waves, decisions pending on spikes.
3. Write/extend `tasks.md` (format below) and `report-data.js` (`window.REPORT_DATA`, keep existing statuses, append new tasks).
4. Print the task list and the waves, then ask: **"План готов. Задач: N. Начать реализацию?"** Do not implement before an explicit yes.

Task format:
```
## Task N: <Name>
**Status:** TODO
**Depends on:** Task X (or none)
**Files:**
- NEW: `path` — purpose
- EDIT: `path` — change
**Done when:** <verifiable criteria>
```

## Phase C — Waves
Wave = tasks whose dependencies are all `done`. Print the wave before starting it.
Respect gates written in `planning.md` (e.g., after Phase 0 spikes: show results, record decisions, wait for the user).

### C1. Mark in progress
Update `tasks.md` **and** `report-data.js` together: wave tasks → `in_progress`, 50%, `updatedAt` now.

### C2. Implement
- Launch one `reels-developer` agent per task. Tasks touching disjoint files → launch in parallel (one message, several Agent calls).
  Tasks sharing files → sequential.
- A trivial task (≤ ~30 lines, single file) may be done directly in the main session — still reviewed.
- Each prompt contains: the full task block from `tasks.md`, the relevant `prd.md` sections (copied, not referenced), relevant `planning.md` decisions, paths of files produced by its dependencies, and the "Done when" criteria.
- The developer must return: changed files, commands run with results (lint/typecheck/test), deviations from spec, new sub-tasks discovered.
- New sub-tasks → add to `tasks.md` + `report-data.js` immediately and slot into this or the next wave.

### C3. Mark in review
`tasks.md` + `report-data.js`: wave tasks → `in_review`, 90%.

### C4. Review loop (sequential, never parallel between the two reviewers)
1. `reels-code-reviewer` with: changed non-test files, task blocks, relevant prd/planning sections.
   - APPROVED → step 2.
   - CHANGES REQUESTED → print CRITICAL/HIGH/MEDIUM findings, send exact fixes to `reels-developer` (SendMessage to the same agent if still available, else a new one), re-review. Max 3 iterations, then stop and ask the user.
2. `reels-test-reviewer` with: test files, code under test, the "Done when" criteria and PRD rules covered.
   - APPROVED → wave tasks `done`, 100% in both files; print ✓.
   - CHANGES REQUESTED → developer fixes tests → re-run **only** `reels-test-reviewer`. Max 3 iterations, then ask.
3. Reviews of different tasks in the same wave may be batched into one reviewer call.

### C5. Commit
After a wave is done and the user has not opted out: one commit per task (Conventional Commits, `Task: TN` in the body, the attribution line from the system). Never push without being asked.

## Phase D — Feature completion
- Feature `status: "done"`, `endDate` today in `report-data.js`; all `DONE` + TOTAL 100% in `tasks.md`.
- Update `.claude/CLAUDE.md` (sections "Packages", "Key modules", "Commands") if new packages/modules/commands appeared.
- Update `docs/roadmap.md` phase status.
- Print:
```
✅ <Feature> — DONE
   Tasks: N/N · Code review: APPROVED (iter X) · Test review: APPROVED (iter X)
   New files: … · Modified files: …
   CLAUDE.md: updated / up-to-date · Roadmap: updated
```

## Rules
1. No implementation without a confirmed plan.
2. No task is `done` without both reviews APPROVED.
3. Code review before test review; after test-only fixes re-run only the test reviewer.
4. `tasks.md` and `report-data.js` always change together, before each transition (todo → in_progress → in_review → done). Never leave stale statuses.
5. Read before edit. Full context in every agent prompt (agents start cold).
6. Print progress after each step: wave start, implementation results, review verdicts.

## report-data.js entry
`report.html` is the product owner's view: **plain Russian, no jargon**. Keep it current on every transition
(same moment as `tasks.md`), not only the statuses.
```js
{ id: N, name: "<technical EN name>", title: "<понятное название по-русски>",
  what: "<что это даёт пользователю, 1 фраза по-русски>",
  now: "<текущее состояние по-русски, только пока не done>",   // optional
  waitingForUser: true,                                         // optional: shows «Ждёт вас»
  status: "todo"|"in_progress"|"in_review"|"done"|"blocked", progress: 0|50|70|90|100,
  notes: "<technical EN: wave, review iterations>", updatedAt: "YYYY-MM-DDTHH:mm:ss" }
// feature.status: any task in_progress/in_review → "in_progress"; all done → "done"
```
Top-level blocks (Russian, rewrite whenever they go stale):
- `now` — `{ stage, summary, appStatus }`: which stage we are in, what is ready, whether the app can be opened yet.
- `userActions` — what the user must do or decide next, as concrete steps (commands, paths, time estimate). Empty array if nothing.
- `tryNow` — what can be opened on localhost right now: `{ title, command, url, note }`.
- `feature.stages` — `{ title, taskIds, note?, gate?, milestone? }`; new tasks must be added to a stage.
- `glossary` — add a term when a new concept appears in the texts above.

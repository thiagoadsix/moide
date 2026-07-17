# Feature: Close the vacuous `plan` gate (etapa 4c de tmux-orchestration)

**Parent**: `.specs/features/tmux-orchestration/proposal.md` (source of truth — update its Roadmap table when this etapa changes status)
**Predecessor**: `.specs/features/tmux-orchestration/04b-coordination-hardening/` — 4b shipped the gate substrate honestly but left the `plan` gate **vacuously `satisfied`**, documented as a known limitation (not a bug). Etapa 5 then shipped auto-composition, not this hold; 4c is the small hardening that finally makes `plan` hold.
**Depends on**: etapa 4b (gate substrate, `releaseReviewers`, `.moide/bin/gate` helper, role templates). No new etapa dependency.
**Status**: ✅ Implemented 2026-07-17 — typecheck + `plan-gate-e2e` + `coord-e2e` green

## Problem

`GateManager.buildInitialGates` born the `plan` gate as `{ state: 'satisfied', members: {} }` — **vacuous**: it held no slot, so it satisfied the instant it was created and gated nothing. Workers could start editing before the lead had produced a plan — exactly the plan→build hold the gate was named for but never enforced. 4b called this out as a known limitation and deferred the real hold; through etapa 5 (auto-composition) the gate stayed vacuous.

## Solution

Make `plan` a **real, held barrier when — and only when — the team has workers**, staying inside the system's soft-coordination model:

- **Born `open` holding the lead.** `buildInitialGates` now births `plan` as `open` with the **lead** as its single `waiting` slot **when the team has ≥1 worker**. A lead-only / no-worker team keeps `plan` born vacuously `satisfied` (nobody to hold).
- **Lead releases → daemon fans out the GO.** When the lead runs `.moide/bin/gate plan` (writes `plan.done`), the gate handler satisfies the lead's slot + the gate, then `releaseWorkers(team)` sends every worker the pt-BR message `▶ Plano liberado pelo lead — comece agora a trabalhar na sua frente.` — mirroring the existing `releaseReviewers`.
- **Templates cooperate.** The worker role template now instructs the worker to **WAIT** for that GO message before editing; the lead template makes running `gate plan` a **REQUIRED first step**. The hold is behavioral — workers cooperate via their template, not a hard lock.
- **Independent gate, no new deadlock.** `plan` stays an **independent** gate: `build` / `review` / `merge` do NOT depend on it (`requestMerge` still checks only `review`). A never-signalled `plan` slot therefore can never stall the merge path — unlike the lead-in-`build` deadlock 4b had to fix, this adds no deadlock class.
- **Restart-safe.** `reconcile()` replays on-disk markers, so a daemon restart re-satisfies `plan` from `plan.done` and re-sends the GO (a benign duplicate).

## Requirements

| ID | What | Status |
|---|---|---|
| PLAN-01 | `plan` gate born `open` with the lead as its one `waiting` slot when the team has ≥1 worker; lead-only / no-worker teams keep it vacuously `satisfied` | Done |
| PLAN-02 | Lead's `gate plan` (writes `plan.done`) satisfies the lead's slot + the gate, then `releaseWorkers` sends each worker the pt-BR GO `▶ Plano liberado…` (mirrors `releaseReviewers`) | Done |
| PLAN-03 | Worker template WAITs for the GO before editing; lead template makes `gate plan` a REQUIRED first step | Done |
| PLAN-04 | `plan` stays independent — `build`/`review`/`merge` never depend on it (`requestMerge` checks only `review`); no new deadlock path (soft, behavioral hold) | Done |
| PLAN-05 | `plan-gate-e2e`: `plan` born open with workers, `gate plan` satisfies it + fans out the GO, lead-only stays vacuous; `coord-e2e` regression green | Done |

## Non-goals

- **No HARD front-deferral.** The hold is behavioral (workers wait per template), not an enforced lock that stops an off-script worker from editing early.
- **No build-gate dependency on `plan`.** `build` / `review` / `merge` stay independent of `plan` — deliberately, so no new deadlock path is introduced.
- **No auto-timeout release.** Release is manual (`gate plan`) plus the existing gate **force** path only — no timer auto-opens the gate.

## Acceptance

- [ ] `pnpm -r typecheck` green.
- [ ] `plan-gate-e2e`: `plan` born `open` holding the lead with workers present; `gate plan` flips it `satisfied` and every worker receives the `▶ Plano liberado…` GO; a lead-only team keeps `plan` vacuously `satisfied`.
- [ ] `coord-e2e` regression green — the build → review → reject → re-satisfy → merge loop is unchanged by the new hold.

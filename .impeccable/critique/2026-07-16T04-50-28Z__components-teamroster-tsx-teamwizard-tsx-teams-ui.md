---
target: teams UI (TeamRoster.tsx + TeamWizard.tsx)
total_score: 32
p0_count: 0
p1_count: 0
timestamp: 2026-07-16T04-50-28Z
slug: components-teamroster-tsx-teamwizard-tsx-teams-ui
---
Method: dual-agent (A: critique2-a · B: critique2-b)

Provenance notes: Assessment A judged from full source (both components + Sidebar/App wiring + both locales) — its live-browser pass was blocked the entire run by the single-instance Playwright lock held by Assessment B; pixel-only verdicts (rendered focus rings, live contrast) are flagged as unverified. Assessment B ran the deterministic CLI scan plus in-page overlay injection on the live app (Vite :5274, own live-server :8400, stopped after). The TeamRoster main view could not be overlaid: no team exists and creating one spawns real agent PTYs (forbidden during critique). Mid-run, the wizard's member section was restructured at the user's order (role select removed → fixed lead/reviewer chairs + worker-only add/remove); findings that predate it are marked ⏳stale.

## Design Health Score

| # | Heuristic | Score | Key Issue |
|---|-----------|-------|-----------|
| 1 | Visibility of System Status | 3 | In-dialog fan-out excellent; a backgrounded team's completion has no active confirmation (only badge/list updates) |
| 2 | Match System / Real World | 3 | pt-BR throughout, but role values stay English (`worker`/`reviewer`); plan is command-jargon (fine for this audience) |
| 3 | User Control and Freedom | 3 | Esc/cancel, honest background, values preserved on error — but no abort of in-flight spawn |
| 4 | Consistency and Standards | 3 | Two team surfaces diverge: roster uses real `<button>`+Ash status; sidebar uses `div[role=button]`+`text-dim` status; stale "cards" word |
| 5 | Error Prevention | 3 | Fixed chairs now structural (post-restructure); but plan preview (consequence view) collapsed by default before irreversible create; no final confirm |
| 6 | Recognition Rather Than Recall | 4 | Roles icon+word, exact commands shown, no memory bridge |
| 7 | Flexibility and Efficiency | 3 | Shuffle, smart defaults, Enter-submits — no shortcut to open wizard/Times tab, no bulk member ops |
| 8 | Aesthetic and Minimalist Design | 3 | Disciplined; slight over-density (7 columns, sub-11px) in roster rows |
| 9 | Error Recovery | 4 | Typed pt-BR errors, names failed members, disconnect guidance, form preserved — genuinely excellent |
| 10 | Help and Documentation | 3 | Strong contextual help (tooltips, hints, plan) — no formal docs |
| **Total** | | **32/40** | **Good band** (baseline was 27) |

## Anti-Patterns Verdict

**LLM assessment — not slop.** A deliberate instrument panel, faithful to DESIGN.md: grayscale, mono machine-values, Lamp-only glow, Ember-only-for-failure, dense liveness rows. A Linear/Raycast-fluent dev trusts it on sight. Distinctive purposeful touches: command-level plan preview, honest "continue in background", per-member fan-out Lamps. Three slop-adjacent tells: (a) stale copy — `teams.roster.endedBanner` still says "os cards abaixo" though the roster is now a list; (b) a self-violated house rule — Soot carries words in the sidebar member status; (c) extreme sub-11px density risking "fiddly" over "exact".

**Deterministic scan — CLEAN at source level.** `detect.mjs` on both target files: 0 findings, exit 0. Overlay injection (rendered-DOM heuristics, page-wide): 23 visible overlay boxes. In-target, source-confirmed: `nested-cards` (bg-card wells inside the bordered dialog — TeamWizard L50/62/630) and `tiny-text`/`flat-type-hierarchy` (hardcoded ramp text-[9.5px]→text-[13px] — TeamRoster L181/188/230, TeamWizard hintClass) — real, but consistent with intentional dense cockpit typography. Proven false positives at target level: `layout-transition` (resizable sidebar shell, fires with wizard closed), `overused-font` roboto (global body font, targets set none), `gpt-thin-border-wide-shadow` (shared primitive). Overlay screenshots saved to scratchpad (`view-a-sidebar-teams-overlay.png`, `view-b-wizard-open-overlay.png`); no live tab left open.

## Overall Impression

The teams UI has graduated from "correct" to "trustworthy": the fan-out lifecycle is honest end-to-end (plan → per-member Lamps → background-not-cancel), and the roster reads like the instrument list the product doctrine demands. What holds it below the excellent band is periphery, not core: the sidebar's team sub-tree still speaks Soot, the one element that earns trust before an irreversible create is hidden by default, and the metadata type floor dips below comfortable.

## What's Working

- **Command-level plan preview** (`git worktree add…`, `tmux:…`, `claude --append-system-prompt`) — trust via exact transparency; correctly non-editable (no arbitrary exec).
- **Honest fan-out lifecycle** — Lamp + N-of-M + SR announcements + "background not cancel". The durability claim rendered as UI.
- **Roster as instrument list** — rail→name→live-title→status with `w-28` alignment; purpose-built for the 5–15-agent maintainer; Ember failed-rail scannable down the column.

## Priority Issues

- **[P2] Soot carries words in sidebar member status.** `Sidebar.tsx:1328` renders running/exited status in `text-dim`/`text-dim/70` (≈2.3–2.7:1, below AA); wizard/roster use Ash. Self-violates the No-Soot-Words Rule and splits the two team surfaces. **Fix:** `text-muted-foreground`. → /impeccable polish
- **[P2] Plan preview collapsed by default.** The one element explaining an irreversible action (worktrees + real PTYs) hides before "Criar time". **Fix:** expand by default, or an always-visible one-line summary ("3 agentes · 1 worktree · team/x"). → /impeccable onboard
- **[P2] Sub-11px metadata floor in roster.** 9.5px badge / 10px adapter / 10.5px status across 7 columns strains low-vision reading and 200% zoom. **Fix:** ≥11px floor or drop a column. → /impeccable typeset
- **[P3] Stale "cards" copy** in `teams.roster.endedBanner` (roster is a list now). **Fix:** "as linhas abaixo". → /impeccable clarify
- **[P3] No abort of in-flight fan-out.** Honest but a control gap; a misconfig spotted mid-spawn can't be stopped. **Fix:** document wire limitation / roadmap a team.abort. → (protocol work, out of design scope)

## Persona Red Flags

- **Alex (power user):** no keyboard shortcut to open the wizard or reach the Times tab; no bulk-add; cannot abort a mis-fired spawn; must expand the plan to verify before committing.
- **Sam (accessibility):** sidebar exited-member status in `text-dim/70` effectively unreadable; roster 9.5–10.5px mono tiny at 200% zoom. Otherwise wizard a11y genuinely strong — focus lands+selects name field, `aria-expanded`/`aria-controls` disclosure, `role=status`/`role=alert`, keyboard-scrollable `<pre>` plan lines. (Rendered focus rings unverified — browser locked.)
- **Maintainer (5–15 agents):** roster built for them — strength. But sidebar sub-tree status is Soot-dim, and a backgrounded team's completion produces no active signal (only badge/list mutates) — easy to miss while attention is elsewhere.

## Minor Observations

- Role values stay English inside pt-BR copy (`worker`, `reviewer`) — arguably vocabulary, worth a decision.
- `SidebarGroupLabel` "TIMES" also `text-dim`.
- ROLE_ICONS duplicated across 3 files (acknowledged as per-file vocabulary).
- Empty states are bare but the CTA sits directly above (teaching empty state still pending — onboard).
- `backend===null` disables New-team with no tooltip explaining why.
- ⏳stale (superseded mid-run): the role `<Select>`, its locked-lead sr-copy and "transfers leadership" suffix were removed by the fixed-chairs restructure; the exactly-one-lead invariant is now structural rather than enforced-by-lockout.

## Questions to Consider

- If the plan is what earns trust, why hide it by default?
- Should spawning N real agents get a genuine confirm/summary like destructive actions — is "create" here closer to "deploy" than "save"?
- When a backgrounded team finishes, should durability be announced, not just reflected in a badge count?

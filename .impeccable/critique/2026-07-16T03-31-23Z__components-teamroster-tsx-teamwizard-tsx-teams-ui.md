---
target: teams UI (TeamRoster + TeamWizard)
total_score: 27
p0_count: 0
p1_count: 2
timestamp: 2026-07-16T03-31-23Z
slug: components-teamroster-tsx-teamwizard-tsx-teams-ui
---
Method: dual-agent (A: critique-a · B: critique-b)

## Design Health Score

| # | Heuristic | Score | Key Issue |
|---|-----------|-------|-----------|
| 1 | Visibility of System Status | 2 | Roster liveness excellent (Lamp/rail/status), but team creation shows only a static "Criando…" — no per-member fan-out progress despite `team.updated` streaming members in (App.tsx:326) |
| 2 | Match System / Real World | 3 | lead/worker/reviewer + worktree/branch fit the mental model; "Frente" for a member's first prompt is opaque jargon |
| 3 | User Control and Freedom | 2 | No abort of in-flight fan-out; Cancel stays enabled mid-submit and closes the dialog while the daemon keeps spawning; no team end/teardown from the roster |
| 4 | Consistency and Standards | 4 | Near-perfect reuse of the app's vocabulary (Lamp, metaBadgeClass, copy-attach, error keys) |
| 5 | Error Prevention | 3 | tmux gate with visible reason, one-lead lock, non-editable plan; missing confirm on the expensive fan-out |
| 6 | Recognition Rather Than Recall | 3 | Good defaults + plan preview; disabled lead-role options carry no inline reason (rule lives in a distant hint) |
| 7 | Flexibility and Efficiency | 2 | No shortcut to open the wizard; no bulk member add; name re-randomizes every open; no Cmd+Enter |
| 8 | Aesthetic and Minimalist Design | 3 | Calm and restrained; but the roster is an identical-card grid (the banned anti-reference) + heavy micro-label reliance |
| 9 | Error Recovery | 3 | Typed errors → translated banner, values preserved; but banner has no `role="alert"` and a failed member has no retry |
| 10 | Help and Documentation | 2 | Plan protocol line teaches; empty states don't; roles unexplained inline |
| **Total** | | **27/40** | **Acceptable — top of band; solid foundation, feedback + a11y gaps** |

## Anti-Patterns Verdict

**LLM assessment:** hand-built, doctrine-driven — not slop. Grayscale-only, one type family, idioms deliberately inherited from Sidebar. One genuine self-contradiction: the roster grid (`TeamRoster.tsx:257`, `grid-cols-1 md:grid-cols-2 xl:grid-cols-3`) is the literal "SaaS dashboard card grid" named as anti-reference in PRODUCT.md/DESIGN.md. Secondary tell: uppercase-tracked micro-labels on every field group (fieldLabelClass, planSectionLabelClass, role badges).

**Deterministic scan:** CLI detector on both TSX files: exit 0, zero findings. Live-DOM scan (injected in the running app, light theme, EN): 27 findings — low-contrast ×6 (incl. 2.3:1 #a1a1aa placeholder/helper text — confirms DESIGN.md's open Soot/Ash audit item), tiny-text ×4 (11.5px hints), layout-transition ×5 (width/margin animated), line-length ×2, all-caps-body ×2, nested-cards ×5, thin-border-wide-shadow ×1 (dialog's stock shadcn shadow vs the Light-Means-Alive doctrine), overused-font ×1, flat-type-hierarchy ×1.

**False positives:** overused-font "roboto 87%" is just system-ui resolving to Roboto in the test browser (doctrine is one family, deliberate); nested-cards = wizard member rows inside the dialog (form rows, not cards); all-caps-body = the intentional field-label style (though its ubiquity is exactly the eyebrow-tell A flagged).

**Browser evidence:** dev server booted headlessly (browser mode, port 5273), wizard exercised without creating a team, overlay injection succeeded in the automated tab (since closed — no live overlay remains). Narrow viewport 900×700: zero horizontal overflow. **Concrete catch: the plan preview renders `git worktree add ~/.moide/worktress/…` — "worktress" typo. Not in source; it's the `git.worktreesDir` value in the dev daemon's settings.json. Real worktrees land in the misspelled directory.**

## Overall Impression

The teams UI is the app's own design system executed faithfully — a user who trusts the Sessions side trusts this on sight. The wizard's opening is genuinely considered (seeded members, random name, pre-selected project) and the read-only plan preview is a real trust artifact. The gap is proportionality: the single most expensive, semi-irreversible action in the app (spawning N agents into a shared worktree) gets the least feedback in the app — a static verb, a collapsed safety net, and silence for screen readers. Biggest opportunity: make the commit moment as legible as the roster makes the aftermath.

## What's Working

1. **Earned familiarity via literal reuse** — Lamp, liveness rail, meta badges, copy-attach, and the typed error→translated banner pipeline are the same components/idioms as the Sessions side. Consistency scored 4/4; nothing here needs relearning.
2. **The plan preview as a trust artifact** (`TeamWizard.tsx:539–587`) — mirrors the daemon's real slug/worktree/tmux naming, deliberately non-editable (security posture), and its protocol line teaches the collaboration model in one sentence. It even surfaced a real config typo during this critique — proof it works.
3. **Signal honesty** — the roster invents nothing: running/exited/exit-code/title/usage all come from real `SessionInfo` (TeamRoster.tsx:104–117). "Durability must be legible" without fabrication.

## Priority Issues

1. **[P1] Fan-out is a black box.** `TeamWizard.tsx:594` shows only "Criando…" while the daemon spawns N PTYs + a worktree; `App.tsx:326` already streams `team.updated` with members appearing — unused for progress. Users can't tell progress from hang, and there's no cancel. *Fix:* per-member N-of-M progress in the dialog (or land on a skeleton roster that fills in), driven by the existing stream. **Suggested: /impeccable harden**
2. **[P1] Async state + errors are invisible to assistive tech.** Error banner is a bare `<p>` (`TeamWizard.tsx:338`, no `role="alert"`); submit state never announced (no live region); `onOpenAutoFocus` prevented (:323) leaves focus outside the dialog; roster cards are `role="button"` with nested interactive children (`TeamRoster.tsx:123,189,206`); Soot-tier text (2.3:1 live-measured) on adapter line, attach command, worktree path, plan lines. *Fix:* `role="alert"`, `aria-live="polite"` status, focus the first field on open, restructure card interaction, lift Soot text to Ash where it carries information. **Suggested: /impeccable audit**
3. **[P2] The safety net is opt-in.** The plan preview — the only preview-before-commit for an irreversible fan-out — is collapsed by default (`TeamWizard.tsx:543`). *Fix:* expand once the form becomes valid (or always), making preview the default path. **Suggested: /impeccable onboard**
4. **[P2] Roster grid contradicts the doctrine.** `TeamRoster.tsx:257` is an identical-card grid — the named anti-reference. *Fix:* re-form as a dense instrument list (the sidebar tree's vocabulary at main-area scale) or make cards read as instrument rows; at minimum document the exception in DESIGN.md. **Suggested: /impeccable layout**
5. **[P3] Empty states state, don't teach.** "Nenhum time ainda." / "Nenhum membro neste time." — no hint of what a team is, that it shares one worktree/branch, or that tmux is required (that reason only appears on the disabled button). The project field's own empty copy ("register one in the Sessions tab first") shows the house already knows how. **Suggested: /impeccable onboard**

Also concrete: fix `git.worktreesDir` = "…/worktress" in the dev-instance settings (config value, not code — one-line settings edit).

## Persona Red Flags

**Alex (power user):** no keyboard path to the wizard; 5-worker team = 4 separate "Adicionar membro" clicks; team name re-randomizes every open so he re-clears it every time; no Cmd+Enter submit. Esc works — the one win.

**Sam (accessibility):** cannot hear the error banner or "Criando…" (no alert/live region); focus stays outside the dialog on open; copy button + usage popover nested inside a `role="button"` card break linear tab flow; Soot text below AA on the values that matter (attach command, paths). Status is never color-alone — text always accompanies the Lamp — that part is right.

**Thiago (dogfooding maintainer):** monitors many teams, but only one roster is viewable at a time (`App.tsx:682`) — cross-team oversight falls back to the sidebar tree; the tall scrolling dialog re-seeds and re-collapses on every open, adding chrome-friction to a daily action. The per-card attach command + copy is the feature he'll actually use — reattach from a real terminal.

## Minor Observations

- Transitions at `duration-[120ms]` sit below DESIGN.md's 150–250ms floor (consistent app-wide, so a system decision, not a teams bug).
- Live-DOM scan found width/margin transitions (layout properties) — likely inherited `transition-all` from the Button primitive.
- The dialog's stock shadcn shadow (1px border + ~28px blur) technically violates the Light-Means-Alive rule (only the Lamp may glow).
- A filled-but-collapsed "front" is easy to forget before submit (`frontActive` styles the toggle, but nothing summarizes hidden content).
- Cancel mid-submit closes the dialog, yet a still-resolving create fires `onCreated` and navigates to the new roster — a "cancelled" action that succeeds.
- pt-BR copy is high quality; "Frente" is the one term worth revisiting.
- 900×700: zero horizontal overflow — the narrow-viewport ban is clean.

## Questions to Consider

1. Where is the reassurance proportional to the stakes? The app's most expensive action has the app's thinnest feedback.
2. Is a 1/2/3-column card grid the instrument-panel form for monitoring agents — or should the roster read as a dense liveness list, like the sidebar tree it derives from?
3. Should the one-lead constraint be expressed where the user meets it (inline "promote to transfer lead") instead of disabled options explained by a distant hint?

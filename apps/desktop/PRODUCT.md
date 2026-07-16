# Product

## Register

product

## Platform

web

## Users

Power developers who already live in terminal coding agents (Claude Code first; Codex, Gemini CLI, Aider and others next) and run many sessions in parallel — across projects, worktrees, and now agent teams. Their context is long working sessions at a desk, agents often left running unattended while attention moves elsewhere. The maintainer is user #1 and dogfoods the app daily.

## Product Purpose

moIDE is a multi-OS desktop cockpit for terminal-based coding agents. A local daemon owns the PTY sessions independently of the window, so the UI is a viewport onto long-lived agent work rather than its container. Success looks like trust: a developer closes the window, crashes the daemon, comes back hours later, and every agent session is exactly where they left it — alive and legible.

## Positioning

Sessions that never die. Durability is the claim every screen reinforces: agents survive window close and daemon restarts (daemon + private tmux server), and the interface always makes session liveness and state visible at a glance.

## Brand Personality

Calm, precise, invisible. Instrument-panel restraint: the tool disappears and the agents are the show. Confidence expressed through quiet exactness — no spectacle, no noise, nothing competing with the terminals for attention.

## Anti-references

- **SaaS dashboard** — card grids, hero metrics, gradient accents, marketing-flavored UI inside a working tool.
- **Hacker-terminal cosplay** — green-on-black, scanlines, neon glow; terminal aesthetics used as decoration rather than function.

## Design Principles

1. **The agents are the show.** Chrome recedes; every pixel of decoration competes with the terminals. The UI is an instrument panel, not a stage.
2. **Durability must be legible.** The user should never wonder whether a session is alive. Liveness, exit state, and reconnection are always visible at a glance — the reliability claim is proven on-screen, not just in the architecture.
3. **Native to each desk.** Adapt to each desktop OS's conventions (macOS, Windows, Linux) — window chrome, shortcuts, platform idioms — rather than shipping one identical look everywhere.
4. **Earned familiarity.** Standard affordances and a consistent component vocabulary screen to screen; strangeness only with purpose. A dev fluent in the best tools should trust every control on sight.

## Accessibility & Inclusion

WCAG AAA as the target: 7:1 contrast for body text, with stronger accommodations throughout (full keyboard navigation, honored reduced-motion preferences). Resolved posture (2026-07, see DESIGN.md "No-Soot-Words Rule"): body text (Chalk) is AAA in both themes; secondary/meta text (Ash) is AA-guaranteed on every surface — a documented, deliberate exception, since 7:1 secondary text would flatten the tonal hierarchy; Soot (`--dim`) is decoration-only and never carries words.

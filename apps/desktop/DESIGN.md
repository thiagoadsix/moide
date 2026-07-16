---
name: moIDE
description: Multi-OS desktop cockpit for terminal coding agents — grayscale instrument panel where the agents are the show.
colors:
  carbon: "#0a0a0b"
  graphite: "#18181a"
  graphite-raised: "#1e1e21"
  graphite-inset: "#131315"
  seam: "#2c2c30"
  chalk: "#e8e8ea"
  ash: "#8a8a90"
  soot: "#5a5a60"
  ember: "#c25b5b"
typography:
  body:
    fontFamily: "system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
  label:
    fontFamily: "system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 500
  mono:
    fontFamily: "ui-monospace, 'JetBrains Mono', 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace"
    fontSize: "14px"
    fontWeight: 400
rounded:
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "14px"
components:
  button-primary:
    backgroundColor: "{colors.chalk}"
    textColor: "{colors.graphite}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-primary-hover:
    backgroundColor: "#e8e8eacc"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.chalk}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-ghost-hover:
    backgroundColor: "{colors.graphite-inset}"
  button-destructive:
    backgroundColor: "#c25b5b1a"
    textColor: "{colors.ember}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.chalk}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
---

# Design System: moIDE

## 1. Overview

**Creative North Star: "The Instrument Panel"**

moIDE's interface is an instrument panel, not a stage. Every element is a gauge: grayscale dials read by lightness, a pinned red warning lamp for the one thing that must interrupt (destruction), and terminals — the agents' own output — as the only content that gets to glow. The chrome is calm, precise, and invisible; it exists to make the liveness and state of many long-running agent sessions legible at a glance, then get out of the way.

The system explicitly rejects two failure modes named in PRODUCT.md: the **SaaS dashboard** (card grids, hero metrics, gradient accents, marketing-flavored UI inside a working tool) and **hacker-terminal cosplay** (green-on-black, scanlines, neon glow — terminal aesthetics as decoration). Terminals here are functional surfaces, not set dressing; oversight is expressed through quiet exactness, not spectacle.

**Key Characteristics:**
- Grayscale-only palette; the single chromatic color (Ember) is reserved for destructive/error actions.
- Status conveyed by lightness and opacity, never by hue.
- Depth by tonal layering — raised surfaces lighten; shadows do not exist as decoration.
- Light means alive: the only permitted glow is the running-session Lamp.
- Dual themes (dark canonical, light mirror) with identical structure, resolved once in JS via `data-theme`.
- Small, exact controls (32px default height); density serves oversight of many sessions.

## 2. Colors: The Graphite & Ash Palette

A grayscale instrument palette: four neutral surfaces stepped by lightness, three text tiers, one seam, one ember.

### Primary
- **Chalk** (#e8e8ea): the near-white that doubles as text and as the primary action color (`--accent`). Filled primary buttons are Chalk with Graphite ink — the brightest thing on screen is always either the user's next action or the agents' words.

### Neutral
- **Carbon** (#0a0a0b): the page background (`--page-bg`), the most recessed layer; the darker "desk" the floating panels sit on.
- **Graphite** (#18181a): panel/sidebar base surface (`--bg`).
- **Graphite Raised** (#1e1e21): cards, popovers, hover surfaces (`--bg-raised`) — one lightness step up means one layer closer.
- **Graphite Inset** (#131315): recessed wells (`--bg-inset`) and the terminal background itself.
- **Seam** (#2c2c30): borders and dividers (`--line`) — visible joints, never emphasis.
- **Ash** (#8a8a90): secondary text (`--muted`) — the **information floor**: the dimmest tone allowed to carry words, guaranteed ≥4.5:1 on every surface in both themes (dark: 4.85–5.41:1; light: 4.54–5.36:1).
- **Soot** (#5a5a60): the faintest tier (`--dim`) — **decoration only**: chevrons, dividers-adjacent glyphs, disabled states, the exited Lamp. At 2.3–2.7:1 it is invisible as text by measurement, not by mood.

### Tertiary
- **Ember** (#c25b5b): the only hue in the app (`--danger`). Destructive actions and errors exclusively. Its rarity is the alarm.

**The One Hue Rule.** Ember is the only chromatic color permitted anywhere in the UI. Adding a second hue — for success, info, branding, charts, anything — is prohibited. Status is conveyed by lightness and motion, never by color.

**The No-Soot-Words Rule.** Soot (`--dim` / `text-dim`) never carries information: no labels, no status text, no machine values, no placeholders. Information text starts at Ash (`--muted`), which is contrast-guaranteed on every surface in both themes. De-emphasis of live vs. exited, primary vs. secondary is carried by the Lamp, weight, and Ash-vs-Chalk — never by dropping words below the AA floor. Audit test: if you can read it, it must measure ≥4.5:1.

**The Light Mirror Rule.** The light theme (`data-theme='light'`) remaps the same roles into a light range — Carbon→#ececee, Graphite→#f6f6f7, Raised→#ffffff, Inset→#f1f1f3, Seam→#e4e4e7, Chalk→#18181b, Ash→#6a6a72, Soot→#a1a1aa, Ember→#b3413f — preserving elevation direction (raised still lightens). Never design a surface that only works in one theme. (Ash's light value is deliberately NOT zinc-500 #71717a: that misses 4.5:1 on the inset and page surfaces; #6a6a72 clears it everywhere.)

## 3. Typography

**Body Font:** system-ui (with Segoe UI / Roboto / Helvetica Neue fallbacks)
**Mono Font:** ui-monospace (with JetBrains Mono / Cascadia Code / SF Mono / Menlo / Consolas fallbacks)

**Character:** One native sans, one native mono, zero display fonts. The UI type is deliberately unremarkable — the terminal output is the typography with personality.

### Hierarchy
- **Body** (400, 14px): the app-wide default (`font-size: 14px` on `body`); labels, rows, dialog copy.
- **Title** (500, 14px): button labels, row titles, section headers — emphasis by weight, not size.
- **Label** (500, 12px): compact chrome — badges, `xs` buttons, metadata.
- **Mono** (400, 14px): terminal panes and any machine-authored value (paths, branches, session ids, usage numbers).

**The Terminal Is the Typography Rule.** No display font, no font pairing games, no fluid clamp scales. The type system stays at fixed rem/px sizes with a tight range (12–14px); anything expressive on screen must come from the agents' own output.

## 4. Elevation

Depth is tonal, not cast: each layer closer to the user is one lightness step up (Inset → Graphite → Raised), joints are drawn with Seam borders, and box-shadows do not exist as decoration anywhere in the app. Floating layers (popovers, dialogs) separate by tone and border alone.

### Shadow Vocabulary
- **Lamp glow** (`box-shadow: 0 0 6px 1px color-mix(in srgb, var(--text) 40%, transparent)`): the single sanctioned glow — the running-session status Lamp, pulsing at 2.4s while a session is alive.

**The Light-Means-Alive Rule.** Glow is a liveness signal, never a style. If something emits light, it must be running; decorative shadows, ambient glows, and glassmorphism are forbidden.

## 5. Components

Precise and quiet: small exact controls, state changes by tone shift, a 1px translate on press. Nothing asks for attention.

### Buttons
- **Shape:** gently rounded (10px radius, `rounded-lg`); 32px default height, 24–36px range (`xs`–`lg`).
- **Primary:** Chalk fill with Graphite text — hover dims the fill to 80% opacity; the press state translates down 1px.
- **Ghost / Outline / Secondary:** transparent or Seam-bordered; hover raises the surface one tonal step (Inset/Raised), never brightens to white.
- **Destructive:** Ember at 10% opacity as fill with Ember text; hover deepens to 20%. Never a solid red slab at rest.
- **Focus:** 3px ring in Soot at 50% (`ring-ring/50`) on shadcn controls; bare elements get a 2px Chalk outline offset 2px.
- **Disabled:** 50% opacity, pointer-events off.

### Inputs / Fields
- **Style:** transparent well with Seam border, 10px radius, 32px height.
- **Focus:** border shifts to ring color + 3px Soot ring — no glow.
- **Error:** border and ring recolor to Ember (`aria-invalid`), 20–40% ring opacity.

### Cards / Containers
- **Corner Style:** 10–14px radius; the app window itself is a rounded floating card on a transparent OS window.
- **Background:** Graphite Raised over Graphite over Carbon — role by tonal step, never by shadow.
- **Border:** 1px Seam on every joint.

### Navigation (Sidebar)
- Inset floating card (shadcn "sidebar-08" style) on the Carbon page background; icon-led groups, pinned footer.
- Rows: 14px body text, hover raises one tonal step, selection by tone + Chalk text — never a hue.
- Live rows carry a left-edge liveness rail pulsing via `rail-pulse` (opacity 0.45 at midpoint).

### The Lamp (signature component)
A 9px square dot (2px radius) beside each session: running = Chalk fill + the sanctioned glow, pulsing at 2.4s ease-in-out (`lamp-pulse`); exited = static Soot. It is the durability claim — "sessions that never die" — rendered as a component. Honors `motion-reduce` by dropping the animation.

## 6. Do's and Don'ts

### Do:
- **Do** convey every status by lightness, opacity, or motion — Lamp, liveness rail, tonal steps.
- **Do** keep Ember (#c25b5b) exclusively for destructive/error, and always tinted at rest (10% fill), solid only as text.
- **Do** design every surface for both themes; verify the light mirror before shipping.
- **Do** keep transitions 150–250ms, ease-out, state-conveying; honor `prefers-reduced-motion` on every animation.
- **Do** use mono for every machine-authored value: paths, branches, ids, usage numbers.
- **Do** hold the contrast posture: Chalk body text is AAA (≥15:1 both themes); Ash secondary/meta text is AA-guaranteed on every surface (a documented, deliberate exception under PRODUCT.md's AAA ambition — full 7:1 on secondary text would compress the tonal hierarchy the whole system is built on); Soot never carries words (the No-Soot-Words Rule). Never introduce a text tier below Ash.

### Don't:
- **Don't** build a **SaaS dashboard**: no card grids, hero metrics, gradient accents, or marketing-flavored UI inside the working tool (PRODUCT.md anti-reference, verbatim).
- **Don't** do **hacker-terminal cosplay**: no green-on-black, scanlines, or neon glow — terminal aesthetics as decoration is prohibited (PRODUCT.md anti-reference, verbatim).
- **Don't** add a second hue. No success-green, no info-blue, no brand color. If it isn't Ember-destructive, it's grayscale.
- **Don't** cast shadows or glows on anything that isn't alive; the Lamp owns the glow.
- **Don't** use display fonts, gradient text, or fluid clamp headings anywhere in the UI.
- **Don't** flash hover states bright white; hover moves one tonal step, not to Chalk. (If a highlight blinds you in dark mode, you used `--accent` where `--bg-raised` belongs.)

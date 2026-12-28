---
name: DingYao Advisory
description: Dark editorial design system for dingyaoadvisory.tw — South African property, residency and education advisory for Taiwan clients.
colors:
  primary: "{colors.brand.gold}"
  secondary: "{colors.brand.navy-mid}"
  tertiary: "{colors.brand.gold-light}"
  neutral: "{colors.surface.warm-white}"
  brand:
    navy-deep: "#0A0E17"
    navy-dark: "#0C1B33"
    navy-mid: "#1E3A5F"
    navy-light: "#2D4A7A"
    gold: "#C9A84C"
    gold-light: "#D4AF37"
    gold-pale: "#E8D5A3"
  surface:
    warm-white: "#F5F0E8"
    cream: "#EDE7D9"
    card: "rgba(15, 23, 42, 0.8)"
    glass: "rgba(10, 14, 23, 0.85)"
  border:
    card: "rgba(201, 168, 76, 0.15)"
    glass: "rgba(201, 168, 76, 0.1)"
  text:
    muted: "#8B8FA3"
typography:
  h1:
    fontFamily: "'Playfair Display', 'Cinzel', Georgia, serif"
    fontSize: 4.5rem
  h2:
    fontFamily: "'Playfair Display', 'Cinzel', Georgia, serif"
    fontSize: 3.2rem
  h3:
    fontFamily: "'Playfair Display', 'Cinzel', Georgia, serif"
    fontSize: 2rem
  body:
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: 1rem
  accent:
    fontFamily: "'Cinzel', 'Playfair Display', Georgia, serif"
    fontSize: 0.875rem
spacing:
  sm: 8px
  md: 24px
  lg: 100px
rounded:
  sm: 4px
  md: 10px
motion:
  smooth:
    duration: 400ms
    timingFunction: "cubic-bezier(0.25, 0.46, 0.45, 0.94)"
  fast:
    duration: 200ms
    timingFunction: "ease"
---

## Overview

Dark navy canvas with warm gold accents. Editorial, private-bank tone — never bright,
never gradient-heavy. Page background is always `{colors.brand.navy-deep}`; light surfaces
use `{colors.surface.warm-white}` only for reading blocks and printed documents.

This file describes **dingyaoadvisory.tw only**. The two South African sister sites use a
different design language (light background `#F8F9FA`, gold `#C5A059`) — never copy tokens
between repos. Each repo has its own DESIGN.md.

## Tokens live in CSS custom properties

Every HTML under `dist/` carries the same `:root` block (19 tokens — verified identical across
365 pages). Do not invent values: use the variables, e.g. `var(--gold)`, `var(--navy-deep)`,
`var(--font-heading)`. Tokens not listed in the YAML above:

| variable | value |
|---|---|
| `--card-bg` | `rgba(15, 23, 42, 0.8)` |
| `--card-border` | `rgba(201, 168, 76, 0.15)` |
| `--glass-bg` | `rgba(10, 14, 23, 0.85)` |
| `--glass-border` | `rgba(201, 168, 76, 0.1)` |
| `--shadow-gold` | `rgba(201, 168, 76, 0.15)` |
| `--shadow-dark` | `rgba(0, 0, 0, 0.4)` |
| `--max-width` | `1200px` |
| `--section-padding` | `100px 24px` |
| `--transition-smooth` | `all 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94)` |
| `--transition-fast` | `all 0.2s ease` |

## Colors

- **navy-deep (#0A0E17)** — page background, footer
- **gold (#C9A84C)** — primary accent: links, borders, section labels, CTA outline
- **gold-light (#D4AF37)** — hover state of gold, decorative rules
- **warm-white (#F5F0E8)** — primary body text on dark
- **muted (#8B8FA3)** — captions, metadata, secondary text
- Third-party brand greens (LINE #06C755, WhatsApp #25D366) are only allowed on their own
  contact buttons.

## Typography

Headings use Playfair Display (`{typography.h1.fontFamily}`); body text uses Inter
(`{typography.body.fontFamily}`); small overline labels use Cinzel
(`{typography.accent.fontFamily}`). Chinese text falls back to Noto Sans TC.
Never use more than two weights per page.

Fluid sizes in production (do not hard-code a single px):
`h1 clamp(2.2rem, 5vw, 4.5rem)`, `h2 clamp(1.8rem, 3.5vw, 3.2rem)`,
`h3 clamp(1.3rem, 2.5vw, 2rem)`. Article-body h2 is 1.45rem–1.85rem inside the blog layout.

## Layout

Content width is capped at `{spacing.lg}`-scale 1200px (`--max-width`); section padding is
`100px 24px` on desktop. Breakpoints actually used in the pages: **1024px** (two columns
collapse), **768px** (single column; the most frequent rule), **480px** (mobile). Mobile
first padding bottoms out at 24px.

## Elevation & Depth

Cards use translucent surfaces on the navy canvas — never pure white cards.
Gold-tinted borders (`{colors.border.card}`) mark elevated blocks; glass panels use
`{colors.surface.glass}` with `{colors.border.glass}`.

## Shapes

Corners are near-square. Buttons and cards use 4px–10px radius (8px and 12px also appear on
inputs/panels); circular shapes (`50%`) are reserved for avatars and icons.

## Motion & Micro-interaction

Transitions are calm: 200ms for hover feedback, 400ms for reveals. Color transitions are
commonly `color 0.3s` / `all 0.3s`; scroll reveals use `opacity 0.8s ease, transform 0.8s ease`.
No bounce, no parallax.

## Voice & Content Strategy

Traditional Chinese (Taiwan) for the main site; English pages are full translations,
not stubs. Speak to the client as an educated peer. Numbers always carry their
date or source. Never promise investment returns.

## Where this file lives

`DESIGN.md` sits at the repo root **on purpose** — it is documentation, not a deployable
asset. The Worker serves `./dist` only, so this file never reaches the public site.
Change a token on the site → update this file in the same commit → run
`npx @google/design.md lint DESIGN.md` (0 errors to pass).

## Known inconsistencies in the live pages

- 68 distinct hex values exist across `dist/`; most are derived shades and third-party brand
  colors, not drift. Do not add new hex values — add a variable instead.

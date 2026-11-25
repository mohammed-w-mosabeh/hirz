# 0008 — UI components under strict CSP and Trusted Types

- **Status:** accepted
- **Date:** 2026-11-25

## Context

PLAN §4 picks shadcn/ui (Radix) and §5.3 requires a strict CSP (no inline scripts/styles) plus Trusted
Types. Some Radix primitives inject a `<style>` element at runtime (e.g. Select's viewport, and
Dialog/Popover through `react-remove-scroll`/`react-style-singleton`), which `style-src 'self'` blocks.

## Decision

- UI primitives follow shadcn/ui's approach (copy-in components, `class-variance-authority`, Tailwind)
  but are hand-written and vetted for CSP. P0 uses no Radix packages.
- Before adopting any Radix primitive, check it doesn't create `<style>` elements or use HTML sinks;
  Playwright e2e runs against the production server with the real CSP, so violations fail tests.
- Native elements where they are accessible and RTL-correct (e.g. `<select>`).
- A Trusted Types `default` policy allows only same-origin script URLs (service worker) and rejects
  every HTML/script string. QR codes render as React SVG (via `uqr` matrix), never `innerHTML`.
- Fonts (Inter, Noto Sans Arabic) are self-hosted via `@fontsource` — no third-party requests.

## Consequences

Dialogs/popovers will need CSP-safe implementations (native `<dialog>` or vetted libraries) in later
phases.

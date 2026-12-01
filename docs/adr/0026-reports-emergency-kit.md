# 0026 — Posture report and emergency kit

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.12 (P2) asks for a PDF/HTML posture report (personal or household) and an **emergency kit**.
The kit is a printable sheet saying where recovery codes and hardware keys are kept (locations, never
secrets), plus a recovery runbook for each critical account.

Everything the two sheets need is already available through the user's own APIs: score and history,
findings, the weekly plan, the household summary, accounts with recovery data, security keys,
identities and recovery drills.

## Decision

- **A printable page in the web app** (`/reports`) with two views, the posture report and the emergency
  kit. "Print / save as PDF" opens the browser's print dialog. The app's navigation and header have
  `print:hidden`, and the sheet is laid out with `break-inside-avoid` sections.
- **Nothing new on the server.** No PDF library, no rendering service, no new endpoint. The sheets are
  built in the browser from data the user can already see, so they can't show anything the user
  couldn't, and no file is stored.
- **Posture report:** score, coverage, 90-day trend, pillar scores, this week's plan, and open findings
  grouped by pillar (titles only). For household admins it adds the household score and each member's
  score, which the household view already shows them (ADR 0019).
- **Emergency kit:**
  - a warning about where to keep the sheet;
  - security keys with their recorded locations;
  - for each active critical account: its 2FA methods, its last recovery drill, and numbered recovery
    steps built from the data:
    1. the provider's recovery page (from the 2FA Directory when known);
    2. the enrolled keys and where they are kept;
    3. where the recovery codes are kept;
    4. the recovery email and phone;
    5. the provider's recovery form.
  - It lists locations and recovery contacts, never codes, passwords or secrets. Hirz doesn't have
    those anyway.

## Alternatives considered

- **Server-side PDF** (pdfkit, headless Chromium): a new dependency, plus a renderer handling personal
  data on the server for something every browser already does well, including Arabic shaping and RTL
  layout, which PDF libraries often get wrong.
- **Emailing the report:** sends personal data to a mail provider. The user can save the PDF and share
  it themselves.

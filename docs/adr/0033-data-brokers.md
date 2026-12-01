# 0033 — Data brokers: registries, deletion letters and follow-ups

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.9 (P3): "Data broker exposure: curated broker list per country (`data/brokers/`) with opt-out
links and generated GDPR / CCPA / other-law deletion request letters; track status and follow-up
reminders." The user chose: official public registries for the US, a small hand-curated UK/EU list, and
letters that work for any company.

## Decision

**Sources.**

- **California data broker registry** (CalPrivacy): `https://cppa.ca.gov/data_broker_registry/registry.csv`,
  a public CSV of registered brokers (625 rows and 78 columns when checked on 2026-12-01). New provider
  `ca_broker_registry` (category datasets, host `cppa.ca.gov`, off by default). The page links the ca.gov
  Conditions of Use, which weren't reviewed, so the provider is **terms not verified** and the file is
  fetched weekly at runtime, never bundled. The parser finds columns by header prefix (Broker ID, name,
  DBA, primary website, primary contact email, country, and the page on exercising privacy rights), keeps
  only https/http URLs without credentials and plausible emails, strips control characters, and refuses a
  file without the expected header or with more than 5000 rows. Stored in a shared `brokers` table,
  replaced on each sync. Checked against the real file: all 625 entries parse.
- **Vermont registry: not included.** The Secretary of State's page refused automated access (HTTP 403)
  and its search page is rendered by JavaScript, with no stable download URL to fetch. Revisit if Vermont
  publishes a file (its new data broker law takes effect 2027-01-01).
- **Curated UK/EU list** (`data/brokers/curated.yaml`, under Hirz's licence): 12 credit reference
  agencies, marketing-data brokers and people-search sites, **names and websites only**, written from
  general knowledge and not checked against each site. Contact emails and opt-out pages are left out on
  purpose: they change, and a wrong one sends someone's details to the wrong place. The letter page asks
  the user to take the address from the company's privacy page. Validated at startup.
- **California DROP:** the page points California residents to the state's Delete Request and Opt-out
  Platform (privacy.ca.gov/drop), which reaches every registered broker with one request.

**Letters in the browser.** `brokerLetter(law, broker, person, date)` (shared, pure) writes an English
letter for GDPR (Arts. 17, 19, 21; one month, Art. 12(3)), UK GDPR (same, plus the ICO), CCPA
(§§1798.105, .120, .121; confirm in 10 business days, answer in 45 days, §1798.130) or "other law". The
user's name, email and any extra identifiers are typed in the page, used to build the text, copied or
opened in their email app, and **never sent to the server**. An e2e test checks that no request carries
them.

**Requests** (`broker_requests`): the user says "I sent it" and Hirz records the company (listed key or a
name and website they typed), the law, status (`sent`, `confirmed`, `refused`, `cancelled`), when it was
sent and when an answer is due (30 days for GDPR / UK GDPR / other, 45 for CCPA). No letter text, no
personal details. "Sent again" restarts the clock. At most 500 per user; exported and purged with the
user's data; the registry is shared reference data and stays.

**Follow-ups.** A request still `sent` after its due date raises `broker_reply_overdue` (identity pillar,
0.15, 10 min) with the next steps: a reminder, then the regulator (ICO, the EU authority, CalPrivacy). It
shows in the weekly digest like any finding.

**API.** `GET /api/v1/brokers?region=&q=&limit=` (curated + registry, name/DBA/website search; wildcards
stripped), `GET/POST /api/v1/broker-requests`, `PATCH/DELETE /api/v1/broker-requests/:id` (owner only,
strict schemas: no field for personal details), `POST /api/v1/admin/brokers/sync` (admin, rate-limited,
audited).

## Consequences

- Without the provider on, US users get only the custom-company letter and the DROP link.
- The curated list needs occasional upkeep (see `data/brokers/README.md`).
- No "exposure" finding: Hirz can't know which brokers hold someone's data, so it doesn't guess.

## Alternatives considered

- **Community opt-out lists:** licences are often unclear or non-commercial.
- **Sending the letters from the server (SMTP):** would put the user's identifiers through the server and
  make Hirz the sender; the user's own mailbox is better evidence of what was sent.

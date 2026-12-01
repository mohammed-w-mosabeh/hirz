# Data brokers

`curated.yaml` is a small, hand-written list of UK and EU companies that trade in personal data
(credit reference agencies, marketing-data brokers, people-search sites), for the deletion-letter page
(PLAN §2.9, ADR 0033). It is part of Hirz and under Hirz's licence.

- **What's in it:** a stable `slug` (never reuse one), the company `name`, its main `website`, `region`
  (`uk` or `eu`) and ISO `country`.
- **What's not:** contact emails and opt-out URLs. They change often and a wrong address sends someone's
  details to the wrong place, so the page asks the user to copy the address from the company's own
  privacy page.
- **Adding an entry:** only companies whose business is collecting, profiling or selling personal data
  about people who aren't their customers. Check the website yourself and say where you checked in the
  pull request.

US brokers come from the California data broker registry, fetched at runtime by the
`ca_broker_registry` provider (off by default), not from this file.

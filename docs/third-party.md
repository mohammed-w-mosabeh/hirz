# Third-party datasets, APIs and licenses

Every external dataset or API Hirz uses is listed here with its license/terms, verified at the time it
is integrated (PLAN §18.6). If a license forbids redistribution, Hirz fetches at runtime instead of
bundling.

| Source     | Used for | License / terms | Bundled? | Verified |
| ---------- | -------- | --------------- | -------- | -------- |
| _none yet_ |          |                 |          |          |

Phase 1.1 registers the providers in `packages/shared/src/providers.ts` (all disabled by default) so the
Privacy page can disclose them. Their terms are verified and recorded here when each adapter is
implemented (Phase 1.2+), before any code calls them.

# Third-party datasets, APIs and licenses

Every external dataset or API Hirz uses is listed here with its license/terms, verified at the time it
is integrated (PLAN §18.6). If a license forbids redistribution, Hirz fetches at runtime instead of
bundling.

| Source                                                  | Used for                                  | License / terms                                                                   | Bundled?               | Verified |
| ------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------- | ---------------------- | -------- |
| Have I Been Pwned — breach catalog (`/api/v3/breaches`) | Breach details, service-breached matching | Believed CC BY 4.0 (attribution). **Not yet verified against the current terms.** | No, fetched at runtime | ✗        |
| Have I Been Pwned — `breachedaccount`                   | Email breach checks (admin's API key)     | Paid API key, HIBP terms of use. **Not yet verified.**                            | No                     | ✗        |
| XposedOrNot — `check-email`                             | Free email breach checks                  | **Not yet verified.**                                                             | No                     | ✗        |
| `yaml` (npm, eemeli)                                    | Parsing `data/playbooks`                  | ISC                                                                               | Dependency             | ✓        |

Every provider is **off by default** and is only called after an admin enables it on the Privacy page.
The terms marked ✗ must be checked against the providers' current documentation (PLAN §18.6) and this
table updated before a release. Phase 1.2 did not fetch them online. Pwned Passwords, 2FA Directory and
Passkeys Directory are registered in `packages/shared/src/providers.ts`. They are added here when their
adapters land.

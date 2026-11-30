# 0021 — More importers, generic CSV mapping, re-import diffing

- **Status:** accepted
- **Date:** 2026-11-30

## Context

PLAN §2.1 (P2): LastPass CSV, Dashlane CSV, KeePass 2 XML, Enpass JSON, NordPass CSV; a generic CSV
importer with a column-mapping UI; and "re-import diffing: what you fixed and what regressed since the
last import". The zero-knowledge rules of ADR 0012 still apply: parsing happens in the browser worker or
the CLI, and only derived facts reach the server.

The vendors' help pages couldn't be fetched when this was written. The column and field names below come
from the names Bitwarden's open-source importers read (`bitwarden/clients`, `libs/importer`), used only as
a reference for the formats: no code was copied. Fixtures are synthetic.

## Decision

**Formats** (`packages/importers`):

| Source     | Detection                                                                                    | Notes                                                                                                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lastpass` | CSV with `url, username, password, extra, name, grouping`                                    | `url = http://sn` is a secure note; rows with `profilename` are form fills; `totp` optional                                                                                                                         |
| `nordpass` | CSV with `name, url, username, password, type, cardholdername`                               | only `type = password`; `additional_urls` is a JSON array                                                                                                                                                           |
| `dashlane` | CSV with `username, title, password, url, note, category`                                    | TOTP from `otpUrl` or `otpSecret`; username falls back to `username2/3`                                                                                                                                             |
| `keepass2` | text starting with `<KeePassFile` (after an XML declaration)                                 | `Entry > String{Key,Value}` directly under `Group` (so `History` copies are ignored); the `Meta/RecycleBinUUID` group is skipped; TOTP from `otp` / `TimeOtp-Secret-Base32`; date from `Times/LastModificationTime` |
| `enpass`   | JSON whose items have `template_type`, or `fields` arrays without Bitwarden's numeric `type` | logins = `login.*` / `password.*` or any non-identity, non-card item with a password; deleted fields, trashed and archived items skipped                                                                            |

CSV formats are checked before the generic `name,url,username,password` (Chrome) header they all
contain. Enpass is checked before Bitwarden JSON, because both have `items` and `folders`.

**XML.** Workers have no `DOMParser`, so `xml.ts` is a ~100-line reader for elements, attributes, text,
CDATA, comments, and the predefined and numeric entities. It **refuses `<!DOCTYPE`** and any `<!`
declaration, so entity expansion (billion laughs, XXE) can't happen. Nesting is capped at 64 levels.
It fails only with `ImportError` (property-tested).

**Generic CSV.** The `generic` source takes a mapping
`{ url, name?, username?, password, totp?, modified? }` → column names, chosen in the UI from the file's
header. The header is read in the worker; the page only ever sees column names and the row count,
never values. The CLI accepts the same mapping as `--map url=Website,password=Pass,…`. The worker
suggests a mapping from common header names, and a CSV that auto-detection doesn't recognise opens the
mapper instead of failing. A mapping is checked against the header (known fields only, each column used
once, `url` and `password` required) and fails with `invalid_mapping`.

**Re-import diffing.** When an import is saved, the server compares the merged view of the vault
(latest import per source, ADR 0012) **before** and **after** it, keyed by `(domain, username_bidx)`.
Entries without both are left out. For each key it compares four flags (breached, weak, reused,
insecure URL) plus whether the password changed (a different `reuse_group`). The result goes in the
import's `summary_json.diff`:
`{ previous: <import id|null>, added, removed, changed, fixed: {breached, weak, reused, insecure},
regressed: {…} }`, counts only. A flag is compared only when both sides know it: a re-import with the
breach check skipped (`pwned_count` null) or without a strength doesn't count as a fix. "Reused" is
personal reuse within each merged view. `previous` is the newest import before this one, of any source;
the UI and the CLI show the diff only when it is set. The Passwords page shows it after each import and
a "N fixed, M new problems" line in the history; `hirz import`/`sync` print it. Only derived facts are
compared, so nothing new is learnt.

## Consequences

- Twelve formats plus generic CSV. Real exports may differ from the reference column names. Unknown
  headers can still be imported with the generic mapper.
- The diff describes the merged vault, so importing a second manager can "fix" or "regress" entries that
  both managers hold. The UI labels it "compared with your vault before this import".

## Alternatives considered

- **An XML dependency** (`fast-xml-parser`, `sax`): one more parser in the zero-knowledge path for a
  single format. The restricted reader is smaller and refuses DTDs outright.
- **Diffing only against the previous import of the same source**: misses the effect on the score a
  user actually sees. The merged view is what findings use.
- **Server-side parsing of uploads for the generic mapper**: violates PLAN §5.1.

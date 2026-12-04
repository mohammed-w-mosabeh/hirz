# 0044 — Provider plugins

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.13 (P4): a provider plugin interface, so an instance can use a breach service Hirz doesn't ship
with (a regional index, a paid service, a company's own lookup) without forking. Every external call goes
through the egress module and the provider registry (ADR 0009); the Privacy page discloses each one. A
plugin must not get around any of that, and it must not be a way to run third-party code inside the
process that holds the master key.

## Decision

**Declarative manifests, never code.** A plugin is a JSON file in `HIRZ_PLUGIN_DIR` (default
`$HIRZ_DATA_DIR/plugins`), read once at startup. It describes one HTTP request and where the answer is in
the JSON response. No JavaScript, templates, regexes or redirects to follow.

- **Kind:** only `breach_account` for now (email in, breach names out). Other kinds get added when a
  real need shows up, each with its own narrow schema.
- **Provider:** a plugin becomes provider `plugin:<id>` in category `breaches`. It is off by default,
  always `personal` (it receives email addresses) and always `termsVerified: false`, so the Privacy page
  shows the warning. Admins switch it on and set its key like any built-in; the key is encrypted under the
  settings key and needs a fresh re-auth.
- **Egress:** the manifest's `hosts` (at most 4 public DNS names: no IP literals, no single labels, no
  `.local`/`.internal`/`.lan`/…) are the plugin's allowlist. The request URL must be https on port 443, on
  one of those hosts, with `{email}` exactly once in the path or query (URL-encoded when sent). The
  connect-time SSRF rules still apply, so a name that resolves to a private address is refused.
- **Headers:** at most 8, values may contain only `{apiKey}`; `Host`, `Cookie`, `User-Agent`,
  `Content-Length` and the like are refused, and so are line breaks.
- **Response:** `notFound` statuses mean "in no breach"; any other non-2xx is an error (429 honours
  `Retry-After`, 401/403 stop retrying). `breachNames` is a path such as `result[].source.name`. Only own
  properties are followed, only strings kept (trimmed, ≤ 200 chars, ≤ 1,000 names, 1 MiB body). A
  response whose shape doesn't fit the path is an error, not "no breaches", so an API change is visible.
- **Names:** resolved against the HIBP catalog as usual; unknown names become stub rows under
  `plugin:<id>`, so nothing is invented.
- **Order:** HIBP (with a key), then XposedOrNot, then enabled breach plugins by id. A plugin is a
  fallback, not an override.
- **Failures:** a manifest that fails validation, a duplicate id, a symlink, a file over 64 KiB or more
  than 32 files is skipped and logged; admins see the reasons on the Privacy page. The server still starts.
- **Strings:** a manifest brings its own `name`, `purpose` and `sends` in English and optionally Arabic.
  The UI shows them as plain text, with a "Plugin" badge.

## Consequences

- Adding a breach source is a file drop plus a restart; nothing to build or trust beyond the manifest.
- A plugin can only send an email address to hosts it declared, and only once an admin turned it on and
  read what it sends. It can't reach the network otherwise, read other data, or run code.
- Uninstalling leaves its settings row and stub breaches; links keep their provider id, shown as the bare
  id.
- Not covered: plugins for other categories, signed manifests, and installing from the UI. A UI install
  would let a stolen admin session add an egress destination, so it stays a file-system action.

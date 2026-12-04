# Provider plugins

Hirz can use a breach lookup service it doesn't ship with, described by a JSON manifest (ADR 0044).
Manifests are data, not code: one HTTPS request, and where the breach names are in the answer.

## Install

1. Put the manifest in the plugin directory: `$HIRZ_DATA_DIR/plugins/` (`/data/plugins` in the image), or
   set `HIRZ_PLUGIN_DIR`. One file per plugin, ending in `.json`.
2. Restart Hirz. The log says `provider plugin loaded` or `provider plugin skipped` with the reason.
3. Settings → Privacy: the plugin is listed under Breaches, off, with a "Plugin" badge. Read what it
   sends and its terms, set the API key if it needs one, and switch it on.

Hirz uses HIBP (with a key) first, then XposedOrNot, then enabled plugins in id order.

## Manifest

```json
{
  "hirzPlugin": 1,
  "id": "leakcheck",
  "kind": "breach_account",
  "name": { "en": "Leak Check", "ar": "فحص التسريب" },
  "purpose": { "en": "Checks your monitored email addresses against Leak Check's breach index." },
  "sends": { "en": "Your monitored email addresses, once a day each." },
  "hosts": ["api.leakcheck.example"],
  "termsUrl": "https://leakcheck.example/terms",
  "apiKey": "required",
  "rateLimitMs": 1000,
  "request": {
    "url": "https://api.leakcheck.example/v2/lookup?email={email}",
    "headers": { "X-Api-Key": "{apiKey}" }
  },
  "response": {
    "notFound": [404],
    "breachNames": "result[].source.name"
  }
}
```

| Field                    | Rules                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------- |
| `id`                     | `a-z`, `0-9`, `-`; 2–32 characters. The provider becomes `plugin:<id>`.                |
| `kind`                   | `breach_account`.                                                                      |
| `name`/`purpose`/`sends` | `en` required, `ar` optional. Plain text.                                              |
| `hosts`                  | 1–4 public hostnames. No IP addresses, single labels or local suffixes.                |
| `termsUrl`               | https.                                                                                 |
| `apiKey`                 | `required` (then `{apiKey}` must appear in a header) or `none`.                        |
| `rateLimitMs`            | 250–60000, default 1000: minimum time between calls.                                   |
| `request.url`            | https, port 443, host in `hosts`, `{email}` exactly once in the path or query.         |
| `request.headers`        | At most 8; values may use `{apiKey}`. `Host`, `Cookie`, `User-Agent` etc. are refused. |
| `response.notFound`      | Statuses meaning "in no breach", default `[404]`.                                      |
| `response.breachNames`   | Path to the names: field names joined by `.`, `[]` for every element of an array.      |

Path examples: `breaches[].Name` for `{"breaches":[{"Name":"A"}]}`; `breaches[][]` for
`{"breaches":[["A","B"]]}`; `[]` for `["A","B"]`.

Unknown fields make the manifest invalid. A response that doesn't fit the path is reported as an error
(`bad_response`), not as "no breaches".

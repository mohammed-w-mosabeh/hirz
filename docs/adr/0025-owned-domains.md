# 0025 — Owned domains: DNS, email-security and takeover checks

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.7 (P2) lists these checks for owned domains:

- registration expiry (RDAP) and registrar lock;
- DNSSEC;
- TLS certificate expiry and configuration;
- SPF, DKIM, DMARC, MTA-STS and TLS-RPT;
- CAA;
- dangling CNAMEs (takeover risk);
- security.txt and HSTS.

It also asks for alerts at 60/30/7/1 days before domain and certificate expiry, and for lookalike-domain
monitoring. PLAN §9 sketches `domains` and `lookalike_hits`, and the job list has a daily `domain-check`.

Like home networks, a domain is owned by a user, or by the household when the user is in one. This
commit (2.7a) covers the domains themselves and every check DNS can answer. RDAP, TLS, HTTPS and the
expiry alerts follow in 2.7b, and lookalikes in 2.7c.

## Decision

**Ownership and access** follow ADR 0024:

- In a household, the household owns the domain. All members see it; only admins add, edit or remove it.
- Outside a household, the domain is the user's own.
- At most 20 domains are visible per user. Removing the user's data (ADR 0017) removes their own
  domains; household domains stay with the household.
- A domain must be a **registrable domain** (eTLD+1 by the ICANN section of the Public Suffix List, via
  `tldts`), entered in ASCII/punycode.
- Extra hosts to watch (`subdomains`, up to 20) must be under the domain. The checks therefore only ever
  look up names under the user's own domain, plus the targets of its CNAMEs.

**Provider `domain_checks`** (category `network`, off by default). All lookups go through
`Egress.dns`, so they obey the egress kill switch and the provider setting (ADR 0009). The operator's
own resolver answers, so Hirz uses no third-party DNS-over-HTTPS service. Node can't query DS records,
so the egress module contains a ~60-line DNS wire client for that single query, sent to the system
resolver over UDP.

**What is checked** (stored as `domains.checks_json`; these are public DNS facts, so not encrypted):

| Check             | How                                                                                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delegated         | NS records exist (otherwise no other finding: an expired domain is 2.7b's)                                                                          |
| Mail              | MX records other than a null MX (`0 .`, RFC 7505)                                                                                                   |
| SPF               | one `v=spf1` TXT record; `-all` ok, `~all` soft fail (accepted), `+all` / `?all` / no `all` without `redirect=` permissive, several records invalid |
| DMARC             | `_dmarc` TXT `v=DMARC1`, policy `p=`                                                                                                                |
| DKIM              | `<selector>._domainkey` TXT with a key. The user's selectors, or a list of common ones                                                              |
| MTA-STS / TLS-RPT | `_mta-sts` TXT `v=STSv1`, `_smtp._tls` TXT `v=TLSRPTv1` (the HTTPS policy file is fetched in 2.7b)                                                  |
| CAA               | any CAA record                                                                                                                                      |
| DNSSEC            | a DS record for the domain (signed delegation); a failed lookup = unknown                                                                           |
| Dangling CNAME    | for the apex, `www` and the listed subdomains: a CNAME whose target is NXDOMAIN for both A and AAAA                                                 |

A lookup that fails (SERVFAIL or timeout) is recorded in `errors`. Its check is then **unknown**, never
failed.

Checks run daily per domain while the provider is on, right after a domain is added, and on "Check
now" (rate-limited, inline).

**Findings** (pillar `network`, shown as "Network & domains"; subject `domain`; tier high; `factsAt`
= 0, so a daily re-check doesn't reopen a finding the user resolved):

| Kind                 | Severity | When                                                                  |
| -------------------- | -------- | --------------------------------------------------------------------- |
| `dom_dangling_cname` | 1.0      | any dangling host (details: the hosts)                                |
| `dom_spf_missing`    | 0.6      | no SPF                                                                |
| `dom_spf_weak`       | 0.5      | several records, or permissive                                        |
| `dom_dmarc_missing`  | 0.6      | no DMARC                                                              |
| `dom_dmarc_weak`     | 0.3      | `p=none` or invalid                                                   |
| `dom_dkim_missing`   | 0.4      | the domain receives mail, the user gave selectors, and none has a key |
| `dom_mail_tls`       | 0.2      | the domain receives mail and lacks MTA-STS or TLS-RPT                 |
| `dom_dnssec_off`     | 0.2      | no DS record                                                          |
| `dom_caa_missing`    | 0.1      | no CAA                                                                |

- SPF and DMARC findings also apply to domains that send no mail, because spoofing a parked domain
  still works. The fix text gives the `v=spf1 -all` form.
- When the user gave no selectors, a missing DKIM key is shown as "unknown", not as a finding.
- Each checked, delegated domain adds 4 to the pillar capacity.

## Alternatives considered

- **DNS-over-HTTPS (Cloudflare/Google)** for DNSSEC validation (the AD bit): it would disclose every
  domain to a third party. Instead a DS record at the parent is used as the signal for "DNSSEC on".
  It doesn't validate signatures, which is acceptable for a posture check.
- **Verifying domain ownership** (TXT challenge): every check here reads public data anyone can look
  up, so ownership proof adds friction without adding safety. Lookups stay inside the named domain.
- **Encrypting domain names:** account domains are already stored plain (ADR 0013), and the daily
  checks need the name in clear on the server anyway.

## Amendment (2.7b, 2026-12-01): registration, TLS, HTTPS and expiry alerts

**RDAP.** A new provider `rdap` (category `network`, off by default) reads IANA's bootstrap file
(`data.iana.org/rdap/dns.json`, cached for a day) and queries the TLD's HTTPS RDAP server for
`domain/<name>`.

- The registry hosts aren't fixed, so `rdap` is a user-host provider. HTTPS, the SSRF rules and the
  no-redirect rule still apply.
- From the response Hirz keeps the `expiration` event and whether `status` contains client or server
  transfer prohibited. A TLD without RDAP, or a failed lookup, gives `rdap: null` (unknown).

**TLS.** `Egress.tls` handshakes with `host:443` (SNI, with verification done by hand), for the apex
and `www` when they have an address. It resolves first and refuses blocked addresses, using the same
rules as HTTP egress. It records validity (chain plus name), the error code, `valid_to` and the
negotiated protocol. The probe lives in the egress module.

**HTTPS** (provider `domain_checks`, via normal egress):

- `GET https://<first valid TLS host>/`: HSTS counts when `max-age` is at least 180 days. The header is
  read even from a redirect response.
- `/.well-known/security.txt`: must return 200 with a `Contact:` line.
- When the `_mta-sts` record exists, `https://mta-sts.<domain>/.well-known/mta-sts.txt`: its `mode`.
  A missing file or `mode: none` means MTA-STS doesn't count toward `dom_mail_tls`.

Results go in `checks_json.web`. Registration expiry and the earliest certificate expiry also go in
`domains.expires_at` and `cert_expires_at`.

**Findings:**

| Kind                      | Severity                                 |
| ------------------------- | ---------------------------------------- |
| `dom_expiring`            | ≤ 30 days: 0.6; ≤ 7 days or expired: 1.0 |
| `dom_transfer_unlocked`   | 0.3                                      |
| `dom_cert_invalid`        | 1.0 (hosts and error code in details)    |
| `dom_cert_expiring`       | ≤ 14 days: 0.8; ≤ 3 days: 1.0            |
| `dom_tls_old`             | 0.4 (TLS 1.0/1.1 negotiated)             |
| `dom_hsts_missing`        | 0.2                                      |
| `dom_securitytxt_missing` | 0.05                                     |

A domain with TLS results adds 2 to capacity, and one with RDAP results adds 1.

**Alerts.** After each check, Hirz finds the smallest threshold in 60/30/7/1 days that the registration
or certificate expiry has crossed. It notifies everyone who can see the domain (events `domain_expiry`,
critical; `cert_expiry`, warning). The key is domain + threshold + expiry date, so each threshold
alerts once per expiry date, and a renewal starts over. The messages name no domain at any detail
level, like the network alerts.

## Amendment (2.7c, 2026-12-01): lookalike monitoring

**Candidates** (`domains/lookalike.ts`, pure) are dnstwist-style permutations of the registrable
domain's label:

- **Typos:** omission, repetition, adjacent swap, QWERTY replacement and insertion, hyphenation.
- **Bitsquatting:** single-bit flips that stay `[a-z0-9-]`.
- **ASCII homoglyphs:** for example `o↔0`, `l↔1`, `m↔rn`, `w↔vv`, `d↔cl`.
- **IDN homographs:** Cyrillic/Greek look-alike letters, emitted as punycode.
- **Additions:** one letter or digit appended, or a word from a small phishing dictionary (`login`,
  `secure`, `account` …).
- **TLD swaps:** a list of 30 common TLDs.

Only valid labels are kept. They are ordered most convincing first (IDN, homoglyph, TLD, omission …)
and capped at **400** per watched name.

**Resolution.** A new provider `lookalike_watch` (off by default), separate from `domain_checks`
because it looks up names that aren't the user's own and in much larger numbers. Through `Egress.dns`:

- an NS lookup per candidate decides whether it is registered;
- registered ones get A and MX lookups;
- only candidates with an A or MX record are hits, as PLAN asks;
- 8 lookups run at a time.

**Storage:** `lookalike_hits` (owner `domain` + domain id, or `user` + user id; candidate, technique,
has A/MX, first/last seen, active). Candidates that disappear become inactive.

**Schedule and alerts:**

- The scan runs daily per owned domain, plus once right after a domain is added.
- The first scan is the **baseline** (`domains.lookalike_checked_at` is null): its hits are listed and
  become findings, but don't alert. Later scans alert (`lookalike_found`, warning, naming nothing) for
  hits that are new or active again.

**Findings:** `dom_lookalike` (0.3), one per active hit of an owned domain (subject `lookalike_hit`).
The user resolves it with the normal finding actions (for example accept the risk).

**Critical providers (opt-in per user).** A user can also watch the domains of their **critical**
accounts (at most 10). The switch and the baseline live in `users.settings_json`.

- These hits **alert only and never become findings**: the user can't fix someone else's domain, and
  it shouldn't cost them points.
- Turning the switch off deletes those hits and the baseline.
- The scan runs daily per opted-in user.

A household domain's hits are shared like the domain. Purging a user's data removes their domains'
hits and their provider hits.

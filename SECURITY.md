# Security policy

Hirz is a security tool and people trust it with facts about their passwords, accounts and homes. We
treat vulnerabilities in it as the highest-priority work.

## Reporting a vulnerability

**Please don't open a public issue.** Report privately through GitHub:
[**Report a vulnerability**](https://github.com/mohammed-w-mosabeh/hirz/security/advisories/new)
(Security tab → Advisories). Only the maintainers can see the report.

Please include:

- the affected component (server, web app, import worker, CLI, agent, extension, Helm chart, image) and
  the version or commit;
- what an attacker needs (network position, account role, user interaction) and what they gain;
- steps to reproduce or a proof of concept. Test on your own instance only, never someone else's.

What to expect:

| Step                                    | Target                                  |
| --------------------------------------- | --------------------------------------- |
| Acknowledgement                         | within 72 hours                         |
| First assessment (accepted / severity)  | within 7 days                           |
| Fix for critical / high                 | as fast as possible, aiming for 30 days |
| Public advisory and credit (if desired) | when the fix is released                |

We follow coordinated disclosure. Please give us a reasonable chance to ship a fix before you publish.
We'll keep you updated and credit you in the advisory unless you prefer otherwise. There is no bug
bounty.

## Supported versions

Hirz is pre-1.0. Security fixes go into the latest release and `main` only. Please upgrade before
reporting, if you can.

## Scope

In scope: everything in this repository. That covers the server, web app and import worker, the CLI,
the home-network agent, the browser extension, the Helm chart, the Dockerfiles and the release
workflow. It includes the zero-knowledge import guarantee: plaintext passwords never leave the browser
(see [docs/threat-model.md](docs/threat-model.md) and [docs/why-trust.md](docs/why-trust.md)).

Especially interesting: anything that gets secret material onto the server or into logs; ways around
authentication, re-authentication or token scopes; one household member or MSP admin reading another's
data without consent; SSRF through providers or plugins; supply-chain weaknesses in our build or release.

Out of scope: vulnerabilities in third-party services Hirz calls (report them to that service);
findings that need an already compromised server or admin account, unless they cross a boundary we
claim to hold; missing hardening without a demonstrated impact; denial of service by flooding.

Known limitations we've accepted are listed in [docs/threat-model.md](docs/threat-model.md) and
[ADR 0053](docs/adr/0053-pre-launch-review-fixes.md). Reports that make them worse are welcome.

## Verifying release images

Release images are signed keyless with cosign and carry an SPDX SBOM and a GitHub build-provenance
attestation ([ADR 0056](docs/adr/0056-github-repository-hardening.md),
[ADR 0058](docs/adr/0058-no-buildkit-provenance.md)):

```sh
cosign verify ghcr.io/mohammed-w-mosabeh/hirz:<version> \
  --certificate-identity-regexp '^https://github.com/mohammed-w-mosabeh/hirz/.github/workflows/release.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/mohammed-w-mosabeh/hirz:<version> --repo mohammed-w-mosabeh/hirz
```

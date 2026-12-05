# Setting up breach providers (HIBP, XposedOrNot)

Hirz makes **no outbound calls until an admin turns a provider on**. Everything is on one page:
**Settings → Privacy & providers** (`/settings/privacy`). For each provider it shows the exact host it
contacts, what it sends, and a link to its terms. Licensing details for every source are in
[third-party.md](third-party.md).

## What each breach provider does

| Provider                          | Key           | Cost          | Sends                                     | Gives you                                                                          |
| --------------------------------- | ------------- | ------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| **Pwned Passwords**               | none          | free          | first 5 hex chars of a SHA-1 hash, padded | "this password is in a breach" (k-anonymity)                                       |
| **HIBP breach catalog**           | none          | free          | nothing personal                          | details of each breach (date, data classes)                                        |
| **HIBP email search**             | HIBP API key  | paid          | your full email address + the key         | which breaches include each address                                                |
| **XposedOrNot**                   | none          | free          | your full email address                   | which breaches include each address                                                |
| HIBP stealer logs / domain search | same HIBP key | HIBP Pro tier | your verified domains, addresses on them  | infostealer exposure, whole-domain monitoring ([hibp-domains.md](hibp-domains.md)) |

A sensible start: turn on **Pwned Passwords** and the **breach catalog** (neither sends anything about
you), then pick **one** email-search provider. HIBP is the most complete and has clear terms.
XposedOrNot is free.

## Have I Been Pwned (HIBP)

1. Buy a key at <https://haveibeenpwned.com/API/Key>. The smallest tier is enough for a household: Hirz
   checks each address once a day and spaces its calls 6 seconds apart. Rate-limit replies (429) are
   retried after the time HIBP asks for.
2. In Hirz: **Settings → Privacy & providers → Have I Been Pwned — email search**. Paste the key, save,
   and switch the provider on. The key is stored encrypted on the server and is never shown again. To replace it, paste a new one.
3. **Identities**: each user adds the email addresses they want watched. Results appear after the
   next daily check, or press **Check now**. Only add addresses that belong to the people using the
   instance (see the terms below).

Terms worth knowing (HIBP Terms of Use, checked 2026-11-30):

- Use the key only to check **your own users'** addresses and show the results to them. That is exactly
  what Hirz does. Don't use one instance to monitor other people's addresses.
- Don't share the key. Each instance needs its own.
- Breach data is CC BY 4.0. Hirz shows the attribution next to the results.

**Stealer logs and domain search** reuse the same key, but need a higher HIBP tier and domains verified on
your HIBP dashboard. See [hibp-domains.md](hibp-domains.md).

## XposedOrNot

1. **Settings → Privacy & providers → XposedOrNot** → switch it on. There's no key.
2. Add addresses under **Identities**, as above.

Things to know:

- It receives your **full email address**, like HIBP's email search.
- Its terms couldn't be verified when it was integrated, so the Privacy page marks it **"terms not
  verified"**. Read <https://xposedornot.com/api_doc> and decide for yourself before you turn it on.
- It is free and its coverage differs from HIBP's. Running both gives more matches, but sends your
  address to two services.

## Checking it works

- **Admin → Jobs** shows the daily `breach-catalog-sync` and `breach-check` runs and any errors.
- An `auth` error means the provider rejected the key: paste it again or renew it.
- `rate_limited` errors resolve themselves on the next attempt. If they keep coming, your HIBP tier is
  too small for the number of addresses.
- **Settings → Privacy & providers** shows, for every provider that's on, the hosts it may reach.

## Turning a provider off

Switch it off on the same page. Hirz stops calling it immediately, and findings already made stay until
you resolve them. For HIBP, removing the key also disables stealer logs and domain search.

Other providers on the Privacy page (2FA Directory, data broker registries, username checks, the
outside port check, and so on) follow the same rules, and their pages are linked from there. Third-party
breach services can also be added as [provider plugins](plugins.md).

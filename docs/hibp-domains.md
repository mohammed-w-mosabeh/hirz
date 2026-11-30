# HIBP domain search and stealer logs

Hirz can monitor every address on domains **you own** through Have I Been Pwned (ADR 0023). This needs
an HIBP subscription that includes domain search (and Pro or higher for stealer logs), and each domain
must be verified on the HIBP account whose API key Hirz uses.

## 1. Verify the domain on HIBP

1. Sign in to the [HIBP dashboard](https://haveibeenpwned.com/DomainSearch) with the account that owns
   the API key.
2. Add the domain and pick a verification method:
   - **DNS TXT record** (recommended): add the TXT record HIBP shows to the domain's DNS, wait for it to
     propagate, then press verify.
   - **Meta tag** on the site's home page, or **email** to admin@, hostmaster@, info@, security@ or
     webmaster@ the domain.
3. The domain now appears under your verified domains.

Only add domains you control. HIBP's terms forbid searching domains on behalf of someone else.

## 2. Turn it on in Hirz

1. Settings → Privacy & providers: set the key on **Have I Been Pwned — email search**.
2. Turn on **Have I Been Pwned — domain search**. Turn on **— stealer logs** too if your plan includes
   them; members' monitored addresses on your verified domains are then checked against stealer logs.
3. Administration → Domain breaches → **Refresh and check now**.

Hirz refreshes the list of verified domains daily and checks each one weekly. The first check is a
baseline; later checks alert administrators when new breached addresses appear (the alert names no
addresses or domains).

## What is stored

Results (aliases and breach or website names) are encrypted with the instance settings key and visible
to administrators only; each view is written to the audit log. A domain removed from your HIBP account
loses its stored results at the next refresh. Pages that show HIBP data carry the CC BY 4.0
attribution HIBP requires.

# Domains

Add the domains you own on the **Domains** page. Hirz checks them every day once an administrator turns
on **Hirz — domain checks** under Privacy & providers. It is off by default.

## What Hirz checks

- **Email spoofing:** SPF, DMARC and DKIM.
  - Hirz doesn't know your DKIM selector unless you give it (your mail provider's documentation names
    it, for example `google` or `selector1`). Without it, Hirz only tries a few common selectors.
- **Email encryption in transit:** MTA-STS and TLS-RPT records, for domains that receive mail.
- **Takeover risk:** CNAME records on the domain, `www` and any subdomains you list that point to a name
  that no longer exists. Whoever claims that name controls your subdomain.
- **DNSSEC:** whether the registry publishes a DS record for your domain.
- **CAA:** whether you restrict which certificate authorities may issue certificates.

Registration expiry, registrar lock, TLS certificates, HSTS and security.txt are coming in a later
release.

## What leaves your server

Only DNS lookups of your domain names (and of the targets of their CNAMEs), sent to the DNS resolver
your server already uses. No third-party service is involved. In a household, domains are shared: every
member sees them, and only admins add or change them.

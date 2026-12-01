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

- **Registration:** expiry date and registrar transfer lock, from the registry's RDAP service. This
  needs **RDAP — domain registration data** turned on as well.
- **Website:** TLS certificate validity and expiry for the domain and `www`, the TLS version, HSTS and
  security.txt. If an MTA-STS record exists, also whether its policy file is served.

You get an alert 60, 30, 7 and 1 days before a registration or certificate expires, on your
notification channels. The alert doesn't name the domain.

## Lookalikes

With **Hirz — lookalike domains** turned on (off by default), Hirz looks every day for registered
domains that look like yours. It checks typos, look-alike letters (including foreign letters that look
Latin), added words and other endings, up to 400 names per domain. A lookalike counts when it is
registered and has a website (A) or mail (MX) record.

- The first scan only lists what already exists. After that you get an alert for each new one.
- Lookalikes of your own domains appear as findings. Accept the risk on the Findings page if one is
  harmless.
- You can also watch the sites of your **critical accounts** (your bank, your email). Those only
  alert; they don't change your score.

## What leaves your server

- DNS lookups of your domain names (and of the targets of their CNAMEs), sent to the DNS resolver your
  server already uses.
- HTTPS requests and TLS handshakes to your own domain's web hosts, and to `mta-sts.<your domain>`.
- With lookalike monitoring on: DNS lookups of the look-alike names, to the same resolver.
- With RDAP on: your domain names, sent to the registry of their top-level domain, and a download of
  IANA's list of registry servers. In a household, domains are shared: every
  member sees them, and only admins add or change them.

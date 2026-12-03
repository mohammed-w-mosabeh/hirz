# OIDC sign-in

Hirz can let people sign in through your own identity provider (Authelia, Authentik, Keycloak or any
OpenID Connect provider). It's an **extra** sign-in method next to passkeys and password + TOTP; see
[ADR 0038](adr/0038-oidc.md) for the design.

## How it works

- Each person links their provider account themselves, from **Settings → Single sign-on**, while signed
  in to Hirz. Only a linked account can sign in, and it signs in as the person who linked it. Hirz never
  matches accounts by email or username, and never creates users from the provider.
- Signing in through the provider starts a normal session but **doesn't count as a re-auth**: adding a
  passkey, changing the password, exporting data and other sensitive steps still ask for a passkey or
  password. Everyone keeps at least one of those.
- Unlocking the zero-knowledge password data still needs your passkey (PRF) or passphrase; the provider
  never sees or provides it.

## Provider settings

Register a confidential client:

| Setting               | Value                                                   |
| --------------------- | ------------------------------------------------------- |
| Redirect URI          | `${HIRZ_PUBLIC_URL}/api/v1/auth/oidc/callback`          |
| Grant / response type | authorization code / `code`                             |
| PKCE                  | S256 (Hirz always sends it; you can require it)         |
| Scopes                | `openid` (nothing else is requested)                    |
| Token endpoint auth   | `client_secret_basic` (default) or `client_secret_post` |
| ID token signing      | RS256, ES256 or EdDSA                                   |

Then set:

```sh
HIRZ_OIDC_ISSUER=https://auth.example.com     # Keycloak: https://kc.example.com/realms/<realm>
HIRZ_OIDC_CLIENT_ID=hirz
HIRZ_OIDC_CLIENT_SECRET_FILE=/run/secrets/hirz_oidc_secret   # or HIRZ_OIDC_CLIENT_SECRET
HIRZ_OIDC_NAME=Authelia                       # label on the button
```

Use the issuer exactly as the provider's discovery document states it, including any trailing slash
(Authentik: `https://authentik.example.com/application/o/<slug>/`).

### Authelia example

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: hirz
        client_name: Hirz
        client_secret: '$pbkdf2-sha512$…' # hash of the value in HIRZ_OIDC_CLIENT_SECRET(_FILE)
        redirect_uris: ['https://hirz.example.com/api/v1/auth/oidc/callback']
        scopes: ['openid']
        require_pkce: true
        pkce_challenge_method: S256
        token_endpoint_auth_method: client_secret_basic
        authorization_policy: two_factor
```

## Network

Hirz reaches only the issuer's origin and the token/JWKS endpoints its discovery document names, with
GET/POST only, no redirects, a 10 s timeout and a 1 MiB cap. Unlike provider calls to the internet, this
connection may go to a private (LAN) address, since that's where self-hosted providers usually live. An
`http://` issuer works but is only sensible on a trusted network; an `https://` issuer never talks to a
plain-HTTP endpoint.

If the provider is down, the sign-in button sends people back to the login page with a message; the other
sign-in methods keep working.

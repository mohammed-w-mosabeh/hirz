# Problem types

Every API error is an RFC 9457 `application/problem+json` body with a stable `code`. Its `type` is a link to
the matching section below. Codes never change meaning once published; clients should branch on `code`,
not on `title` or `detail`.

```json
{
  "type": "https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/problems.md#csrf-invalid",
  "title": "…",
  "status": 403,
  "code": "csrf_invalid"
}
```

## validation

`validation` · HTTP 400

Some fields are not valid. Please check and try again.

## bad-request

`bad_request` · HTTP 400

The request could not be processed.

## unauthenticated

`unauthenticated` · HTTP 401

Please sign in to continue.

## invalid-credentials

`invalid_credentials` · HTTP 401

Those details didn't work. Please check and try again.

## totp-required

`totp_required` · HTTP 401

Enter the 6-digit code from your authenticator app.

## reauth-required

`reauth_required` · HTTP 401

For your security, please confirm it's you.

## forbidden

`forbidden` · HTTP 403

You don't have permission to do this.

## csrf-invalid

`csrf_invalid` · HTTP 403

Your session changed. Reload the page and try again.

## origin-invalid

`origin_invalid` · HTTP 403

This request came from an unexpected address. Open Hirz at its configured URL.

## demo-read-only

`demo_read_only` · HTTP 403

The demo is read-only. Install Hirz yourself to make changes.

## not-found

`not_found` · HTTP 404

Not found.

## setup-already-complete

`setup_already_complete` · HTTP 409

Setup is already complete.

## setup-required

`setup_required` · HTTP 409

Finish setup first.

## conflict

`conflict` · HTTP 409

This conflicts with the current state. Reload and try again.

## household-last-admin

`household_last_admin` · HTTP 409

A household needs at least one admin. Make someone else an admin first.

## already-in-household

`already_in_household` · HTTP 409

This account is already in a household. Leave it first to join another.

## webauthn-failed

`webauthn_failed` · HTTP 400

The passkey could not be verified.

## challenge-expired

`challenge_expired` · HTTP 400

That took too long. Please try again.

## provider-key-required

`provider_key_required` · HTTP 400

This provider needs an API key before it can be turned on.

## provider-disabled

`provider_disabled` · HTTP 409

This provider is turned off. An administrator can enable it under Privacy & providers.

## upstream-failed

`upstream_failed` · HTTP 502

The external service did not respond correctly. Please try again later.

## rate-limited

`rate_limited` · HTTP 429

Too many attempts. Please wait a moment and try again.

## internal

`internal` · HTTP 500

Unexpected server error. Please try again.

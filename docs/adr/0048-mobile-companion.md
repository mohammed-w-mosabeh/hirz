# 0048 — Mobile companion: the installed app plus Web Push

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.13 (P4): "mobile companion". Hirz is already a PWA (P0): installable, responsive, offline
read-only. What a phone adds is being told when something happens: a breached service, a new device on
the network, a domain about to expire. Alerts today go to channels the user runs elsewhere (ntfy,
Telegram, email, Matrix, …). A native iOS/Android app would mean two more codebases, app-store accounts
and review, and a push relay run by us (APNs and FCM need a vendor account), which a self-hosted project
can't offer without becoming a service everyone depends on.

## Decision

**The companion is the installed web app, with Web Push as a ninth notification channel.**

- **Channel `webpush`:** on the Notifications page, "Notify this device" asks for notification
  permission, subscribes with the server's VAPID key and stores the subscription (endpoint and keys,
  encrypted with the user's DEK like every channel config). Each device is its own channel, with the
  usual severity, routing and quiet hours. The label is coarse ("Firefox · Android").
- **Delivery, no dependencies:** node:crypto only.
  - VAPID (RFC 8292): one P-256 key pair per instance, generated on first use and stored encrypted
    under the settings key; a 12-hour ES256 JWT per request, `sub` = the public URL (or a placeholder
    mailto when it isn't https).
  - Payload encryption (RFC 8291, `aes128gcm`, one 4 KB record): the push service relays ciphertext. The
    payload is the same title, text and link as other channels, at the channel's detail level.
  - `410/404` from the push service (subscription gone) is a permanent error shown on the channel.
- **Egress:** a new provider `webpush`, off by default, whose allowlist is the three push services
  browsers use: `fcm.googleapis.com` (Chrome, Edge on Android, most Android browsers),
  `updates.push.services.mozilla.com` (Firefox), `web.push.apple.com` (Safari, iOS 16.4+ home-screen
  apps). Subscriptions to other services are refused when added. Disclosed on the Privacy page: the push
  service learns when a message goes to which device, never its content.
- **Service worker:** `push-sw.js`, imported by the generated worker, shows the notification and opens
  the link on tap, same-origin only.
- **iOS:** push works only for apps added to the home screen; the page says so.

## Consequences

- Phones get native-feeling alerts with nothing new to run and no vendor account.
- Metadata (timing, device) reaches Google, Mozilla or Apple when a user turns this on; content doesn't.
  Users who want no third party keep using ntfy on their own server.
- Edge on Windows (WNS, per-region host names) isn't on the allowlist yet.
- Not covered: a native app, background sync of findings, biometric unlock beyond what the browser's
  passkeys already give.

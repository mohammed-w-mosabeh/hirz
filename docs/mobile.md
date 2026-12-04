# Hirz on your phone

Hirz is an installable web app. On a phone it works like an app: its own icon, full screen, offline
read-only, and alerts as notifications (ADR 0048).

## Install

- **Android (Chrome, Firefox, Edge, Samsung Internet):** open your Hirz address, then _Install app_ or
  _Add to Home screen_ from the browser menu.
- **iPhone / iPad (iOS 16.4+):** open it in Safari → Share → _Add to Home Screen_, then open Hirz from the
  home screen. Notifications only work this way on iOS.

Hirz must be served over https for installing and notifications (a reverse proxy with a certificate).

## Notifications on this device

1. An admin turns on **Browser push** under Settings → Privacy (off by default).
2. On the phone, in the installed app: Settings → Notifications → type _This device (push)_ → **Notify
   this device**, and allow notifications.
3. Use _Test_ on the new channel. Repeat on every device that should get alerts.

Alerts are encrypted so that only that device can read them; the push service (Google, Mozilla or Apple,
depending on the browser) only relays them. To stop, remove the channel, or block notifications for Hirz
in the phone's settings.

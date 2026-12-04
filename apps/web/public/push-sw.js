/* Web Push for the installed app (ADR 0048). Loaded into the generated service worker via importScripts.
   The payload was encrypted to this browser; it holds a title, a short text and a link back into Hirz. */
const sameOrigin = (u) => {
  try {
    const url = new URL(u, self.location.origin);
    return url.origin === self.location.origin ? url.href : self.location.origin + '/';
  } catch {
    return self.location.origin + '/';
  }
};

self.addEventListener('push', (event) => {
  let d;
  try {
    d = (event.data && event.data.json()) || {};
  } catch {
    d = {};
  }
  const title = typeof d.title === 'string' && d.title ? d.title.slice(0, 200) : 'Hirz';
  const body = typeof d.body === 'string' ? d.body.slice(0, 1000) : '';
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/pwa-192.png',
      badge: '/pwa-192.png',
      tag: 'hirz-alert',
      renotify: true,
      data: { url: sameOrigin(d.url) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = sameOrigin(event.notification.data && event.notification.data.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin && 'focus' in w) {
          return w.focus().then((c) => (c && 'navigate' in c ? c.navigate(url) : c));
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

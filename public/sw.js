// Service worker of Home Portal: ONLY web-push notifications (no caching, no fetch interception).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = {}; }
  const title = typeof d.title === 'string' && d.title ? d.title : 'Hermes';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      // The owner is looking at the portal right now -> the in-app toast is enough.
      if (wins.some((w) => w.visibilityState === 'visible' && w.focused)) return undefined;
      return self.registration.showNotification(title, {
        body: typeof d.body === 'string' ? d.body : '',
        tag: typeof d.tag === 'string' ? d.tag : 'hermes-main',
        renotify: true,
        icon: '/icon.svg',
        badge: '/icon.svg',
        data: { url: typeof d.url === 'string' && d.url.startsWith('/') ? d.url : '/hermes' },
      });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/hermes';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if ('focus' in w) {
          if (w.navigate) w.navigate(url).catch(() => {});
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

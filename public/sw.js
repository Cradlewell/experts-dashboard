// The dashboard's service worker: shows the session reminders the server sends (server/push.mjs), even when the
// dashboard is closed. Clicking the reminder, or Join, opens the meeting; Close only closes it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { /* not ours */ }
  if (!d.title) return;
  e.waitUntil(self.registration.showNotification(d.title, {
    body: d.body || '',
    icon: '/logo.webp',
    badge: '/favicon.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    requireInteraction: true, // stays until the expert clicks it (on computers that allow it)
    data: { url: d.url || '/' },
    actions: d.join ? [{ action: 'join', title: 'Join' }, { action: 'close', title: 'Close' }] : [{ action: 'open', title: 'Open dashboard' }],
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  if (e.action === 'close') return;
  let url = '/';
  try { const u = new URL(e.notification.data?.url || '/', self.location.origin); if (u.protocol === 'https:' || u.origin === self.location.origin) url = u.href; } catch { /* the dashboard */ }
  e.waitUntil((async () => {
    // The dashboard itself: an open tab of it is used if there is one.
    if (new URL(url).origin === self.location.origin) {
      const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const tab = tabs.find((c) => new URL(c.url).origin === self.location.origin);
      if (tab) { await tab.focus(); return tab.navigate(url); }
    }
    return self.clients.openWindow(url);
  })());
});

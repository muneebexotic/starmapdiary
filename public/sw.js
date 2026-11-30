// Only here to receive reminders. Nothing is cached: the diary is useless offline anyway, and a
// stale cached app is a worse failure than a network error.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

const FALLBACK = {
  title: "Star Map Diary",
  body: "Tonight is still open. A line or two is enough.",
  tag: "nightly-reminder",
  data: { url: "/" }
};

self.addEventListener("push", (event) => {
  let payload = FALLBACK;

  try {
    payload = event.data ? { ...FALLBACK, ...event.data.json() } : FALLBACK;
  } catch (_error) {
    payload = FALLBACK;
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      // Same tag replaces rather than stacks, so the tray holds one reminder, not three. renotify
      // makes each one still buzz; without it the second and third would swap in silently.
      tag: payload.tag,
      renotify: Boolean(payload.tag),
      data: payload.data || { url: "/" }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification?.data?.url || "/", self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // An open diary is better than a second copy of it. navigate() is not used here: it throws
      // on a window this worker doesn't control, which used to leave the tap doing nothing.
      const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (existing && "focus" in existing) return existing.focus();
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return null;
    })()
  );
});

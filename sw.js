/* Cross Company Crew App — service worker (web push only).
 *
 * Deliberately no fetch handler and no cache. The app has always relied
 * on the browser HTTP cache plus versioned asset URLs (?v=... in
 * index.html); a cache-first worker could strand a phone on old code.
 * This worker only receives push events and handles notification taps.
 *
 * Push payload shape (JSON, sent by doorbell/push_notify.py):
 *   { "title": "...", "body": "...", "tab": "chat", "tag": "..." }
 * "tab" names the app tab to open on tap (home, clips, calendar,
 * decisions, chat, more). When the app is already open, the worker
 * messages it to switch tabs; otherwise it opens the app with ?tab=.
 */

self.addEventListener("install", () => {
  // Nothing to cache; take over right away.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  const title = data.title || "Cross Company Crew";
  const options = {
    body: data.body || "",
    icon: "logo-round.jpg",
    badge: "logo-round.jpg",
    data: { tab: data.tab || null, target: data.target || null },
  };
  if (data.tag) options.tag = data.tag;
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const tab = (event.notification.data && event.notification.data.tab) || null;
  const target = (event.notification.data && event.notification.data.target) || null;
  const scope = self.registration.scope;
  const targetUrl = tab ? scope + "?tab=" + encodeURIComponent(tab) + (target ? "&target=" + encodeURIComponent(target) : "") : scope;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (client.url.startsWith(scope)) {
          await client.focus();
          if (tab) client.postMessage({ type: "ccc-open-tab", tab, target });
          return;
        }
      }
      await self.clients.openWindow(targetUrl);
    })()
  );
});

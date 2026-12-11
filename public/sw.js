/* MCAT Study Clock service worker: keeps the app itself available offline.
   Your data is handled separately by shim.js (device cache + outbox). */
const VERSION = "mcat-v5";
const SHELL = ["/", "/shim.js", "/manifest.webmanifest", "/icon.png", "/icon-192.png", "/favicon.png"];
const LIB_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com", "cdnjs.cloudflare.com", "cdn.jsdelivr.net"];

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    for (const u of SHELL) { try { const r = await fetch(u, { cache: "no-store", redirect: "manual" }); if (r.ok && r.type === "basic") await c.put(u, r); } catch (err) { /* cached on next visit */ } }
    self.skipWaiting();
  })());
});
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Data API: always live; shim.js handles being offline.
  if (url.origin === location.origin && url.pathname.startsWith("/api/")) return;

  // Sign-in pages are never cached or served from cache.
  if (url.origin === location.origin && (url.pathname === "/login" || url.pathname === "/logout")) return;

  // The app's own files: network first so updates arrive, cached copy when offline.
  // A redirect (to the sign-in page) passes straight through and is never cached as the app.
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      const c = await caches.open(VERSION);
      try {
        const r = await fetch(req);
        if (r.ok && !r.redirected && r.type === "basic" && (req.mode !== "navigate" || url.pathname === "/")) c.put(req.mode === "navigate" ? "/" : req, r.clone());
        return r;
      } catch (err) {
        return (await c.match(req.mode === "navigate" ? "/" : req)) || (await c.match("/")) || Response.error();
      }
    })());
    return;
  }

  // Fonts and the Anki reader libraries: cache first, refresh in the background.
  if (LIB_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(VERSION);
      const hit = await c.match(req);
      const net = fetch(req).then(r => { if (r.ok || r.type === "opaque") c.put(req, r.clone()); return r; }).catch(() => null);
      return hit || (await net) || Response.error();
    })());
  }
});

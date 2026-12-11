/* Self-hosted stand-in for the claude.ai page runtime: provides the "db" and "sample"
   namespaces the page asks for via window.claude.use(), backed by this server's API.
   Works offline: every document is cached on this device, and changes made without a
   connection wait in an outbox and are sent to the server when it's reachable again. */
(function () {
  "use strict";
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const clone = v => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");

  /* ---- local cache + outbox ---- */
  const CK = "mcat.offline.cache", OK = "mcat.offline.outbox";
  const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } };
  let cache = load(CK, {});          // path -> data
  let outbox = load(OK, []);         // [{op:"set"|"delete", path, data}]
  let online = true, signedOut = false;
  const persistCache = () => save(CK, cache);
  const persistOutbox = () => { save(OK, outbox); badge(); };

  function overlay(path, data, exists) {      // apply queued writes on top of server data
    for (const o of outbox) if (o.path === path) { if (o.op === "set") { data = clone(o.data); exists = true; } else { data = null; exists = false; } }
    return { data, exists };
  }
  function overlayCollection(prefix, docs) {   // docs: {id: data}
    for (const o of outbox) {
      if (!o.path.startsWith(prefix) || o.path.slice(prefix.length).includes("/")) continue;
      const id = o.path.slice(prefix.length);
      if (o.op === "set") docs[id] = clone(o.data); else delete docs[id];
    }
    return docs;
  }

  /* ---- status pill ---- */
  let pill = null;
  function badge() {
    if (!document.body) return;
    if (!pill) {
      pill = document.createElement("div");
      pill.setAttribute("role", "status");
      pill.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(16px + env(safe-area-inset-bottom,0px));z-index:30;" +
        "font:600 13px/1 Inter,system-ui,sans-serif;padding:9px 14px;border-radius:24px;background:#1c1c1c;color:#fff;box-shadow:6px 6px 50px rgba(0,0,0,.15)";
      document.body.appendChild(pill);
    }
    const n = outbox.length;
    if (signedOut) {
      pill.hidden = false; pill.textContent = "";
      const t = document.createElement("span");
      t.textContent = n ? `Signed out · ${n} change${n === 1 ? "" : "s"} saved on this device ` : "Signed out · showing saved data ";
      const a = document.createElement("a"); a.href = "/login"; a.textContent = "Sign in to sync";
      a.style.cssText = "color:inherit;text-decoration:underline;margin-left:6px";
      pill.append(t, a); return;
    }
    if (online && !n) { pill.hidden = true; return; }
    pill.hidden = false;
    pill.textContent = online ? `Syncing ${n} change${n === 1 ? "" : "s"}…` : n ? `Offline · ${n} change${n === 1 ? "" : "s"} will sync when you're back` : "Offline · showing saved data";
  }
  document.addEventListener("DOMContentLoaded", badge);

  async function api(method, url, body) {
    let r;
    try { r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, cache: "no-store" }); }
    catch (e) { const err = new Error("offline"); err.code = "unavailable"; err.offline = true; throw err; }
    if (r.status === 401 || r.redirected || r.type === "opaqueredirect") { setSignedOut(true); const e = new Error("signed_out"); e.code = "signed_out"; e.signedOut = true; throw e; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.message || j.error || "request_failed"); e.code = j.code || j.error || (r.status === 413 ? "quota_exceeded" : "unavailable"); throw e; }
    if (signedOut) setSignedOut(false);
    return j;
  }
  function setSignedOut(v) { if (signedOut !== v) { signedOut = v; badge(); if (!v) { flush(); refreshAll(); } } }
  function setOnline(v) { if (online !== v) { online = v; badge(); if (v) { flush(); refreshAll(); } } }

  /* ---- outbox flush ---- */
  let flushing = false;
  async function flush() {
    if (flushing) return; flushing = true;
    try {
      while (outbox.length) {
        const o = outbox[0];
        try {
          if (o.op === "set") await api("PUT", "/api/doc?path=" + encodeURIComponent(o.path), o.data);
          else await api("DELETE", "/api/doc?path=" + encodeURIComponent(o.path));
          setOnline(true);
        } catch (e) {
          if (e.offline) { setOnline(false); break; }
          if (e.signedOut) break;              /* keep the change; it syncs after you sign in */
          /* server rejected it (bad data): drop it so the queue can't jam */
        }
        outbox.shift(); persistOutbox();
      }
    } finally { flushing = false; }
  }
  window.addEventListener("online", () => { flush(); refreshAll(); });
  if (outbox.length) setTimeout(flush, 0);   // send anything left over from last time (offline or signed out)
  setInterval(() => { if (outbox.length) flush(); }, 15000);

  /* ---- snapshots ---- */
  const meta = (fromCache) => ({ fromCache, hasPendingWrites: outbox.length > 0 });
  const docSnap = (id, exists, data, fromCache) => ({ id, exists, data: () => (exists ? clone(data) : undefined), metadata: meta(fromCache) });
  function collSnap(prefix, docsObj, fromCache) {
    const docs = Object.keys(docsObj).sort().map(id => docSnap(id, true, docsObj[id], fromCache));
    return { docs, size: docs.length, empty: !docs.length, metadata: meta(fromCache), docChanges: () => docs.map((doc, i) => ({ type: "added", doc, oldIndex: -1, newIndex: i })) };
  }
  function cachedCollection(prefix) {
    const out = {};
    for (const k in cache) if (k.startsWith(prefix) && !k.slice(prefix.length).includes("/")) out[k.slice(prefix.length)] = cache[k];
    return overlayCollection(prefix, out);
  }

  const subs = new Set();
  function emitLocal(s) {   // from this device's cache, instantly
    if (!s.alive) return;
    if (s.kind === "coll") s.next(collSnap(s.path + "/", cachedCollection(s.path + "/"), true));
    else { const o = overlay(s.path, cache[s.path], s.path in cache); s.next(docSnap(s.path.split("/").pop(), o.exists, o.data, true)); }
  }
  async function refresh(s) {
    try {
      if (s.kind === "coll") {
        const prefix = s.path + "/";
        const j = await api("GET", "/api/collection?path=" + encodeURIComponent(s.path));
        for (const k of Object.keys(cache)) if (k.startsWith(prefix) && !k.slice(prefix.length).includes("/")) delete cache[k];
        const docs = {};
        for (const d of j.docs) { cache[prefix + d.id] = d.data; docs[d.id] = d.data; }
        persistCache(); setOnline(true);
        if (s.alive) s.next(collSnap(prefix, overlayCollection(prefix, docs), false));
      } else {
        const j = await api("GET", "/api/doc?path=" + encodeURIComponent(s.path));
        if (j.exists) cache[s.path] = j.data; else delete cache[s.path];
        persistCache(); setOnline(true);
        const o = overlay(s.path, j.data, j.exists);
        if (s.alive) s.next(docSnap(s.path.split("/").pop(), o.exists, o.data, false));
      }
    } catch (e) {
      if (e.offline) { setOnline(false); emitLocal(s); }
      else if (e.signedOut) emitLocal(s);
    }
  }
  const refreshAll = () => subs.forEach(refresh);
  const emitAllLocal = () => subs.forEach(emitLocal);

  let version = -1, looping = false;
  async function loop() {
    if (looping) return; looping = true;
    for (;;) {
      try {
        const j = await api("GET", "/api/wait?v=" + version);
        setOnline(true);
        if (j.version !== version) { version = j.version; refreshAll(); }
      } catch (e) { if (e.offline) setOnline(false); await sleep(signedOut ? 15000 : online ? 3000 : 10000); }
    }
  }
  function subscribe(kind, path, next, error) {
    const s = { kind, path, next, error, alive: true };
    subs.add(s);
    if (Object.keys(cache).length || outbox.length) emitLocal(s);   // show saved data right away
    refresh(s); loop();
    return () => { s.alive = false; subs.delete(s); };
  }

  /* ---- writes: apply locally, queue, send ---- */
  function queue(op, path, data) {
    if (op === "set") cache[path] = clone(data); else delete cache[path];
    for (let i = outbox.length - 1; i >= 0; i--) if (outbox[i].path === path && i > 0) outbox.splice(i, 1);  // keep only the newest write per doc (never the one in flight)
    outbox.push({ op, path, data: op === "set" ? clone(data) : null });
    persistCache(); persistOutbox();
    emitAllLocal();
    return flush();
  }

  function docRef(path) {
    return {
      id: path.split("/").pop(), path,
      async get() {
        try { const j = await api("GET", "/api/doc?path=" + encodeURIComponent(path)); const o = overlay(path, j.data, j.exists); return docSnap(this.id, o.exists, o.data, false); }
        catch (e) { if (!e.offline) throw e; const o = overlay(path, cache[path], path in cache); return docSnap(this.id, o.exists, o.data, true); }
      },
      async set(data) { await queue("set", path, data); },
      async update(data) {
        const cur = await this.get();
        if (!cur.exists) { const e = new Error("Document does not exist"); e.code = "invalid_argument"; throw e; }
        await this.set(Object.assign(cur.data(), clone(data)));
      },
      async delete() { await queue("delete", path); },
      onSnapshot(next, error) { return subscribe("doc", path, next, error); },
      collection(sub) { return collRef(path + "/" + sub); }
    };
  }
  function collRef(path) {
    return {
      path,
      doc(id) { return docRef(path + "/" + (id || newId())); },
      async add(data) { const ref = docRef(path + "/" + newId()); await ref.set(data); return ref; },
      async get() {
        try { await refresh({ kind: "coll", path, alive: false, next() {} }); } catch (e) { /* use cache */ }
        return collSnap(path + "/", cachedCollection(path + "/"), !online);
      },
      onSnapshot(next, error) { return subscribe("coll", path, next, error); }
    };
  }
  const db = Object.freeze({ doc: docRef, collection: collRef });

  /* ---- weekly review through the server ---- */
  async function sample(input, opts = {}) {
    const prompt = typeof input === "string" ? input : input.map(m => m.content).join("\n\n");
    let r;
    try { r = await fetch("/api/sample", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt }), signal: opts.signal }); }
    catch (e) { if (e.name === "AbortError") throw e; const err = new Error("You're offline. Reviews need a connection to your server."); err.code = "upstream"; throw err; }
    if (r.status === 401) { setSignedOut(true); const err = new Error("You're signed out. Sign in again to use this."); err.code = "upstream"; throw err; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.message || "sample_failed"); e.code = j.code || "unavailable"; throw e; }
    if (opts.onText) opts.onText({ text: j.text, delta: j.text });
    return { text: j.text, truncated: false };
  }

  let configP = null;
  const config = () => configP || (configP = api("GET", "/api/config").catch(() => ({ sample: true, auth: false })));

  /* ---- sign out ---- */
  async function signOut(btn) {
    btn.disabled = true; btn.textContent = "Signing out…";
    try { await flush(); } catch (e) {}
    if (!outbox.length) { try { localStorage.removeItem(CK); localStorage.removeItem(OK); } catch (e) {} }
    const f = document.createElement("form"); f.method = "post"; f.action = "/logout"; document.body.appendChild(f); f.submit();
  }
  document.addEventListener("DOMContentLoaded", async () => {
    const c = await config(); if (!c.auth) return;
    const host = document.querySelector(".countdown") || document.body;
    const b = document.createElement("button"); b.type = "button"; b.textContent = "Sign out"; b.className = "signout";
    b.onclick = () => signOut(b);
    host.appendChild(b);
  });
  window.claude = Object.freeze({
    async use(name) {
      if (name === "db") return db;
      if (name === "sample") return (await config()).sample ? sample : null;
      return null;
    }
  });
})();

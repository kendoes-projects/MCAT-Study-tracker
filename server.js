// MCAT Study Clock - self-hosted server. No dependencies: Node 18+.
// Serves the page and a small JSON document store that the page uses to sync across devices.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || "/data";
const STORE = path.join(DATA_DIR, "store.json");
const PASSWORD = process.env.APP_PASSWORD || "";
const USERNAME = process.env.APP_USERNAME || "";   // optional; when blank, only the password is checked
const API_KEY = process.env.ANTHROPIC_API_KEY || "";
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
// Local model (Ollama or any OpenAI-compatible server). Used instead of the Anthropic API when set.
const LOCAL_URL = (process.env.LOCAL_LLM_URL || "").replace(/\/+$/, "");
const LOCAL_MODEL = process.env.LOCAL_LLM_MODEL || "qwen2.5:7b";
const REVIEWS_ON = !!(LOCAL_URL || API_KEY);
const PUBLIC = path.join(__dirname, "public");

/* ---------- store ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
let store = { version: 0, docs: {} };
try { store = JSON.parse(fs.readFileSync(STORE, "utf8")); } catch (e) { /* first run */ }
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = STORE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, STORE);
  }, 300);
}
const waiters = new Set();
function bump() {
  store.version++;
  persist();
  for (const w of waiters) w(store.version);
  waiters.clear();
}
const SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
function validPath(p, even) {
  const parts = p.split("/");
  return parts.length >= 1 && parts.length <= 15 && parts.every(s => SEG.test(s) && s !== "." && s !== "..") &&
    (parts.length % 2 === 0) === even;
}

/* ---------- helpers ---------- */
function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}
function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(new Error("too_large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}
/* ---------- sign-in ---------- */
// Sessions are signed cookies, so they survive restarts. The signing key mixes a random secret kept in
// DATA_DIR with the current username and password: changing either signs everyone out.
const COOKIE = "mcat_session";
const LONG = 30 * 864e5, SHORT = 12 * 3600e3;
let secret;
try { secret = fs.readFileSync(path.join(DATA_DIR, "session.key")); if (secret.length < 32) throw new Error("short"); }
catch (e) {
  secret = crypto.randomBytes(32);
  try { fs.writeFileSync(path.join(DATA_DIR, "session.key"), secret, { mode: 0o600 }); }
  catch (err) { console.warn("Couldn't save session.key; sign-ins will reset when the container restarts."); }
}
const signKey = crypto.createHmac("sha256", secret).update(USERNAME + "\0" + PASSWORD).digest();
const mac = s => crypto.createHmac("sha256", signKey).update(s).digest("base64url");
function makeToken(remember) { const body = `v1.${Date.now() + (remember ? LONG : SHORT)}.${remember ? 1 : 0}`; return body + "." + mac(body); }
function readToken(t) {
  const m = /^(v1\.(\d+)\.([01]))\.([A-Za-z0-9_-]+)$/.exec(t || ""); if (!m) return null;
  const want = Buffer.from(mac(m[1])), got = Buffer.from(m[4]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const exp = +m[2]; if (exp < Date.now()) return null;
  return { exp, remember: m[3] === "1" };
}
const cookies = req => Object.fromEntries((req.headers.cookie || "").split(";").map(c => c.trim().split("=")).filter(c => c[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));
const isHttps = req => req.socket.encrypted || req.headers["x-forwarded-proto"] === "https" || /https/.test(req.headers["cf-visitor"] || "");
function setSession(req, res, remember) {
  const parts = [`${COOKIE}=${makeToken(remember)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (remember) parts.push(`Max-Age=${LONG / 1000}`);
  if (isHttps(req)) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}
function clearSession(req, res) { res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(req) ? "; Secure" : ""}`); }
const same = (a, b) => { const x = crypto.createHash("sha256").update(String(a)).digest(), y = crypto.createHash("sha256").update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
function checkLogin(user, pass) { return same(pass, PASSWORD) & (USERNAME ? same((user || "").trim(), USERNAME) : 1); }
function session(req) {
  if (!PASSWORD) return { open: true };
  const tok = readToken(cookies(req)[COOKIE]); if (tok) return tok;
  const h = req.headers.authorization || "";       // scripts (curl backups) can still use Basic auth
  if (h.startsWith("Basic ")) { const [u, ...p] = Buffer.from(h.slice(6), "base64").toString("utf8").split(":"); if (checkLogin(u, p.join(":"))) return { basic: true }; }
  return null;
}
// failed attempts per address: 8 per 15 minutes
const attempts = new Map();
const clientIp = req => (req.headers["cf-connecting-ip"] || (req.headers["x-forwarded-for"] || "").split(",")[0] || req.socket.remoteAddress || "").trim();
function limited(ip) { const a = attempts.get(ip); if (!a || a.reset < Date.now()) return false; return a.n >= 8; }
function failed(ip) { const a = attempts.get(ip); if (!a || a.reset < Date.now()) attempts.set(ip, { n: 1, reset: Date.now() + 15 * 60e3 }); else a.n++; }
function readForm(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 8192) { reject(new Error("too_large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")))));
    req.on("error", reject);
  });
}
const safeNext = n => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/login")) ? n : "/";
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let loginTpl = null;
function loginPage(res, { error = "", note = "", next = "/", code = 200, user = "" } = {}) {
  loginTpl = loginTpl || fs.readFileSync(path.join(__dirname, "login.html"), "utf8");
  const html = loginTpl
    .replace("{{USER_FIELD}}", USERNAME ? `<label for="username">Username<input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required value="${esc(user)}"></label>` : `<input type="hidden" name="username" value="" autocomplete="username">`)
    .replace("{{AUTOFOCUS}}", USERNAME && !user ? "username" : "password")
    .replace("{{NEXT}}", esc(next))
    .replace("{{MESSAGE}}", error ? `<p class="msg err" role="alert">${esc(error)}</p>` : note ? `<p class="msg" role="status">${esc(note)}</p>` : "");
  res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY" });
  res.end(html);
}

/* ---------- weekly review (optional): local model first, then Anthropic API ---------- */
async function sample(prompt) {
  if (LOCAL_URL) return localSample(prompt);
  return anthropicSample(prompt);
}
async function localSample(prompt) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 180000);
  try {
    const r = await fetch(LOCAL_URL + "/v1/chat/completions", {
      method: "POST", signal: ctrl.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: LOCAL_MODEL, temperature: 0.4, max_tokens: 900, stream: false,
        messages: [{ role: "user", content: String(prompt).slice(0, 60000) }] })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && (j.error.message || j.error)) || `Local model returned ${r.status}`);
    return ((j.choices || [])[0] || {}).message?.content || "";
  } catch (e) {
    throw new Error(e.name === "AbortError" ? "The local model took too long. Try a smaller model." : `Couldn't reach the local model at ${LOCAL_URL}: ${e.message}`);
  } finally { clearTimeout(t); }
}
async function anthropicSample(prompt) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, messages: [{ role: "user", content: String(prompt).slice(0, 60000) }] })
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j && j.error && j.error.message) || "api_error");
  return (j.content || []).filter(c => c.type === "text").map(c => c.text).join("");
}

/* ---------- server ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

http.createServer(async (req, res) => {
  if (req.url === "/healthz") return send(res, 200, { ok: true });
  // Icons, manifest and service worker hold no data. They stay public so Unraid's Docker tab
  // and the phone's "install app" flow can fetch them without the password prompt.
  const PUBLIC_FILES = { "/icon.png": "image/png", "/icon-192.png": "image/png", "/favicon.png": "image/png",
    "/manifest.webmanifest": "application/manifest+json", "/sw.js": "text/javascript" };
  const pf = req.url.split("?")[0];
  if (PUBLIC_FILES[pf]) {
    return fs.readFile(path.join(PUBLIC, pf.slice(1)), (err, buf) => {
      if (err) return send(res, 404, "Not found", "text/plain");
      res.writeHead(200, { "Content-Type": PUBLIC_FILES[pf], "Cache-Control": pf === "/sw.js" ? "no-cache" : "public, max-age=86400" });
      res.end(buf);
    });
  }
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    /* sign-in routes */
    if (p === "/login") {
      if (!PASSWORD) { res.writeHead(303, { Location: "/" }); return res.end(); }
      const next = safeNext(url.searchParams.get("next"));
      if (req.method === "GET") {
        if (session(req)) { res.writeHead(303, { Location: next }); return res.end(); }
        return loginPage(res, { next, note: url.searchParams.get("out") ? "You're signed out." : "" });
      }
      if (req.method === "POST") {
        const ip = clientIp(req);
        const f = await readForm(req);
        const nx = safeNext(f.next);
        if (limited(ip)) return loginPage(res, { code: 429, next: nx, user: f.username, error: "Too many attempts. Wait 15 minutes, then try again." });
        if (!checkLogin(f.username, f.password || "")) {
          failed(ip); await new Promise(r => setTimeout(r, 400));
          return loginPage(res, { code: 401, next: nx, user: f.username, error: USERNAME ? "That username and password don't match. Try again." : "That password isn't right. Try again." });
        }
        attempts.delete(ip);
        setSession(req, res, f.remember === "on");
        res.writeHead(303, { Location: nx }); return res.end();
      }
    }
    if (p === "/logout") {
      clearSession(req, res); res.writeHead(303, { Location: "/login?out=1" }); return res.end();
    }

    const sess = session(req);
    if (!sess) {
      if (p.startsWith("/api/")) return send(res, 401, { error: "signed_out", code: "signed_out" });
      if (req.method === "GET") { res.writeHead(303, { Location: "/login" + (p === "/" ? "" : "?next=" + encodeURIComponent(p + url.search)) }); return res.end(); }
      return send(res, 401, "Sign in first", "text/plain");
    }
    // keep active "remember me" sessions alive: renew when under 20 days remain
    if (sess.remember && sess.exp - Date.now() < 20 * 864e5 && p === "/") setSession(req, res, true);

    if (p === "/api/config") return send(res, 200, { sample: REVIEWS_ON, engine: LOCAL_URL ? "local" : API_KEY ? "anthropic" : null, auth: !!PASSWORD });

    // Long-poll: resolves when the store changes or after 25 s.
    if (p === "/api/wait") {
      const since = +url.searchParams.get("v") || 0;
      if (store.version !== since) return send(res, 200, { version: store.version });
      let done = false;
      const fin = v => { if (!done) { done = true; send(res, 200, { version: v }); } };
      waiters.add(fin);
      const t = setTimeout(() => { waiters.delete(fin); fin(store.version); }, 25000);
      req.on("close", () => { clearTimeout(t); waiters.delete(fin); done = true; });
      return;
    }

    if (p === "/api/collection" && req.method === "GET") {
      const coll = url.searchParams.get("path") || "";
      if (!validPath(coll, false)) return send(res, 400, { error: "invalid_argument" });
      const prefix = coll + "/";
      const docs = Object.keys(store.docs)
        .filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
        .sort()
        .map(k => ({ id: k.slice(prefix.length), data: store.docs[k] }));
      return send(res, 200, { version: store.version, docs });
    }

    if (p === "/api/doc") {
      const dp = url.searchParams.get("path") || "";
      if (!validPath(dp, true)) return send(res, 400, { error: "invalid_argument" });
      if (req.method === "GET") return send(res, 200, { version: store.version, exists: dp in store.docs, data: store.docs[dp] ?? null });
      if (req.method === "PUT") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) return send(res, 400, { error: "invalid_argument" });
        store.docs[dp] = body; bump();
        return send(res, 200, { version: store.version });
      }
      if (req.method === "DELETE") {
        if (dp in store.docs) { delete store.docs[dp]; bump(); }
        return send(res, 200, { version: store.version });
      }
    }

    if (p === "/api/sample" && req.method === "POST") {
      if (!REVIEWS_ON) return send(res, 403, { code: "not_granted" });
      const body = await readBody(req, 512 * 1024);
      try { return send(res, 200, { text: await sample(body.prompt || "") }); }
      catch (e) { return send(res, 502, { code: "upstream", message: e.message }); }
    }

    if (p === "/api/export" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="mcat-study-clock-backup.json"' });
      return res.end(JSON.stringify(store));
    }

    // static files
    if (p === "/login.html") return send(res, 404, "Not found", "text/plain");
    const file = p === "/" ? "/index.html" : p;
    const full = path.join(PUBLIC, path.normalize(file).replace(/^(\.\.[/\\])+/, ""));
    if (!full.startsWith(PUBLIC)) return send(res, 404, "Not found", "text/plain");
    fs.readFile(full, (err, buf) => {
      if (err) return send(res, 404, "Not found", "text/plain");
      res.writeHead(200, { "Content-Type": MIME[path.extname(full)] || "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(buf);
    });
  } catch (e) {
    send(res, e.message === "too_large" ? 413 : 500, { error: e.message });
  }
}).listen(PORT, () => console.log(`MCAT Study Clock on :${PORT}, data in ${DATA_DIR}${PASSWORD ? `, sign-in on${USERNAME ? " (username + password)" : ""}` : ", no password set"}${LOCAL_URL ? `, reviews via local model ${LOCAL_MODEL}` : API_KEY ? ", reviews via Anthropic API" : ""}`));

process.on("SIGTERM", () => {
  clearTimeout(saveTimer);
  try { fs.writeFileSync(STORE, JSON.stringify(store)); } catch (e) {}
  process.exit(0);
});

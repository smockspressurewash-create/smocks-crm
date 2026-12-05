// A small stateful stand-in for Supabase (PostgREST + auth) shared by every
// browser context in a test, so two simulated devices read and write the same
// rows the way two phones share the real database. Nothing leaves the
// machine: every request to the project's Supabase host is answered here,
// /api/* is answered by the caller's handler, and any other outside request
// (Google, fonts, realtime socket) is refused.
//
// Supports what the app uses: select (plain column lists), eq/neq/gt/gte/lt/
// lte/like/ilike/is/in/cs filters and their not.* forms, or=(...), order,
// limit/offset and Range paging (reads capped at 1,000 rows like the real
// server), count=exact, single/maybeSingle objects, PATCH with filters
// (return=representation), POST insert/upsert (on_conflict) and DELETE.
const REF = "boaqaihymgmrhnjtiqrs";
const CAP = 1000;
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");

function makeSession(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = b64u({ alg: "HS256", typ: "JWT" }) + "." + b64u({ sub: uid, email, role: "authenticated", aud: "authenticated", exp: now + 36000, iat: now }) + ".sig";
  const user = { id: uid, aud: "authenticated", role: "authenticated", email, app_metadata: { provider: "email" }, user_metadata: {} };
  return { key: `sb-${REF}-auth-token`, user, session: { access_token: jwt, token_type: "bearer", expires_in: 36000, expires_at: now + 36000, refresh_token: "r", user } };
}

const unquote = s => s.replace(/^"(.*)"$/, "$1");
const listOf = v => v.replace(/^[({]|[)}]$/g, "").split(",").map(s => unquote(s.trim())).filter(s => s !== "");
const cmp = (a, b) => {
  if (a == null && b == null) return 0; if (a == null) return 1; if (b == null) return -1;
  const na = Number(a), nb = Number(b);
  if (a !== "" && b !== "" && !Number.isNaN(na) && !Number.isNaN(nb) && typeof a !== "boolean") return na - nb;
  return String(a).localeCompare(String(b));
};
function test(row, col, expr) {
  let negate = false;
  if (expr.startsWith("not.")) { negate = true; expr = expr.slice(4); }
  const dot = expr.indexOf(".");
  const op = expr.slice(0, dot), val = expr.slice(dot + 1);
  const v = row[col];
  let ok;
  switch (op) {
    case "eq": ok = v != null && String(v) === unquote(val); break;
    case "neq": ok = v == null || String(v) !== unquote(val); break;
    case "gt": ok = v != null && cmp(v, unquote(val)) > 0; break;
    case "gte": ok = v != null && cmp(v, unquote(val)) >= 0; break;
    case "lt": ok = v != null && cmp(v, unquote(val)) < 0; break;
    case "lte": ok = v != null && cmp(v, unquote(val)) <= 0; break;
    case "like": case "ilike": {
      const re = new RegExp("^" + unquote(val).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[*%]/g, ".*") + "$", op === "ilike" ? "i" : "");
      ok = v != null && re.test(String(v)); break;
    }
    case "is": ok = val === "null" ? v == null : val === "true" ? v === true : val === "false" ? v === false : false; break;
    case "in": ok = listOf(val).includes(String(v)); break;
    case "cs": { const want = listOf(val); ok = Array.isArray(v) && want.every(w => v.map(String).includes(w)); break; }
    default: ok = true;
  }
  return negate ? !ok : ok;
}
function splitTop(s) { // split "a.eq.1,b.in.(x,y)" on top-level commas
  const out = []; let depth = 0, cur = "";
  for (const ch of s) { if (ch === "(" || ch === "{") depth++; if (ch === ")" || ch === "}") depth--; if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch; }
  if (cur) out.push(cur); return out;
}
function orTest(row, expr) {
  return splitTop(expr.replace(/^\(|\)$/g, "")).some(part => { const i = part.indexOf("."); return test(row, part.slice(0, i), part.slice(i + 1)); });
}
const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
function filterRows(rows, sp) {
  let out = rows;
  for (const [k, v] of sp.entries()) {
    if (RESERVED.has(k)) continue;
    if (k === "or") { out = out.filter(r => orTest(r, v)); continue; }
    if (k === "and") { out = out.filter(r => splitTop(v.replace(/^\(|\)$/g, "")).every(part => { const i = part.indexOf("."); return test(r, part.slice(0, i), part.slice(i + 1)); })); continue; }
    out = out.filter(r => test(r, k, v));
  }
  return out;
}
function pick(rows, select) {
  if (!select || select.trim() === "*" || select.includes("*")) return rows.map(r => ({ ...r }));
  const cols = splitTop(select).map(c => c.trim()).filter(c => c && !c.includes("("));
  return rows.map(r => Object.fromEntries(cols.map(c => { const [alias, real] = c.includes(":") ? c.split(":") : [c, c]; return [alias, r[real] === undefined ? null : r[real]]; })));
}
function order(rows, ord) {
  if (!ord) return rows;
  const keys = ord.split(",").map(s => { const [col, dir] = s.split("."); return { col, desc: dir === "desc" }; });
  return [...rows].sort((a, b) => { for (const { col, desc } of keys) { const c = cmp(a[col], b[col]); if (c) return desc ? -c : c; } return 0; });
}

function createFakeDb(tables) {
  const db = { tables: {}, log: [], hooks: [] };
  for (const [t, rows] of Object.entries(tables || {})) db.tables[t] = rows.map(r => ({ ...r }));
  db.rows = t => (db.tables[t] = db.tables[t] || []);
  db.get = (t, id) => db.rows(t).find(r => r.id === id);
  return db;
}

// attach(ctx, db, opts): answers this browser context's Supabase traffic from db.
//   opts.label: device name for the write log
//   opts.delay(req, info) -> ms: simulated network time per request
//   opts.fail(info) -> true: the request never gets an answer (no signal)
//   opts.api(route, req, url): answers /api/* (default {} 200)
//   opts.ownerUid: auth user id
async function attach(ctx, db, opts) {
  const label = opts.label || "device";
  const auth = makeSession(opts.ownerUid, opts.email || "owner@example.com");
  await ctx.route(url => !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(String(url)), async route => {
    const req = route.request(); const u = new URL(req.url());
    if (!u.hostname.startsWith(REF + ".supabase.co")) return route.abort();
    const p = u.pathname; const method = req.method(); const headers = req.headers();
    const accept = headers["accept"] || ""; const prefer = headers["prefer"] || "";
    const sp = u.searchParams;
    const json = (b, s = 200, extra = {}) => route.fulfill({ status: s, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", ...extra }, body: b === undefined ? "" : JSON.stringify(b) });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    if (p.startsWith("/auth/v1/token")) return json(auth.session);
    if (p.startsWith("/auth/v1/user")) return json(auth.user);
    if (p.startsWith("/auth/v1/logout")) return json({}, 204);
    if (p.startsWith("/auth/v1")) return json({});
    if (p.startsWith("/realtime")) return route.abort();
    if (p.startsWith("/storage/v1") || p.startsWith("/functions/v1")) return json({});
    const m = /^\/rest\/v1\/(rpc\/)?([\w]+)/.exec(p);
    if (!m) return json({});
    if (m[1]) return json(null);
    const table = m[2];
    const body = (() => { try { return req.postData() ? JSON.parse(req.postData()) : null; } catch { return null; } })();
    // Reads are answered from the data as it is when the request arrives and
    // the answer comes back after the network delay (so a slow read can land
    // after newer writes, like on a weak phone signal). Writes reach the
    // server after the delay.
    if (opts.fail && opts.fail({ method, table, sp, body, label })) return route.abort("internetdisconnected");
    const wait = opts.delay ? Number(opts.delay({ method, table, sp, body, label })) || 0 : 0;
    const stamp = Date.now();
    const isRead = method === "GET" || method === "HEAD";
    if (wait && !isRead) await new Promise(r => setTimeout(r, wait));
    const rows = db.rows(table);
    const object = accept.includes("pgrst.object");
    const wantRep = prefer.includes("return=representation");
    const entry = { t: stamp, done: Date.now(), device: label, method, table, query: u.search, body };
    if (method === "GET" || method === "HEAD") {
      db.reads = db.reads || []; db.reads.push({ t: stamp, done: Date.now(), device: label, table, query: u.search });
      let hit = order(filterRows(rows, sp), sp.get("order"));
      const total = hit.length;
      let from = Number(sp.get("offset") || 0), to = sp.get("limit") ? from + Number(sp.get("limit")) - 1 : from + CAP - 1;
      const range = headers["range"]; if (range) { const r = /(\d+)-(\d+)/.exec(range); if (r) { from = +r[1]; to = +r[2]; } }
      if (to - from + 1 > CAP) to = from + CAP - 1;
      hit = hit.slice(from, to + 1);
      const out = pick(hit, sp.get("select"));
      const cr = { "content-range": `${out.length ? from : "*"}-${out.length ? from + out.length - 1 : ""}/${prefer.includes("count=exact") ? total : "*"}`.replace("*-/", "*/") };
      const snapshot = JSON.parse(JSON.stringify(out));
      if (wait) await new Promise(r => setTimeout(r, wait));
      if (method === "HEAD") return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", ...cr } });
      if (object) return snapshot.length === 1 ? json(snapshot[0], 200, cr) : json({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${snapshot.length} rows` }, 406);
      return json(snapshot, 200, cr);
    }
    if (method === "PATCH") {
      const hit = filterRows(rows, sp);
      for (const r of hit) Object.assign(r, body || {});
      entry.matched = hit.map(r => r.id);
      db.log.push(entry); db.hooks.forEach(h => h(entry));
      if (!wantRep) return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
      const out = pick(hit, sp.get("select"));
      return object ? (out.length === 1 ? json(out[0]) : json({ code: "PGRST116" }, 406)) : json(out);
    }
    if (method === "POST") {
      const list = Array.isArray(body) ? body : [body];
      const upsert = prefer.includes("resolution=merge-duplicates") || prefer.includes("resolution=ignore-duplicates");
      const key = sp.get("on_conflict") || "id";
      const written = [];
      for (const rowIn of list) {
        const row = { ...rowIn };
        if (row.id == null && key === "id") row.id = "gen-" + Math.random().toString(36).slice(2);
        const existing = rows.find(r => r[key] != null && String(r[key]) === String(row[key]));
        if (existing && !upsert) return json({ code: "23505", message: `duplicate key value violates unique constraint "${table}_pkey"` }, 409);
        if (existing) { if (!prefer.includes("ignore-duplicates")) Object.assign(existing, row); written.push(existing); }
        else { rows.push(row); written.push(row); }
      }
      entry.matched = written.map(r => r.id);
      db.log.push(entry); db.hooks.forEach(h => h(entry));
      if (!wantRep) return route.fulfill({ status: 201, headers: { "access-control-allow-origin": "*" } });
      const out = pick(written, sp.get("select"));
      return object ? json(out[0] || null, 201) : json(out, 201);
    }
    if (method === "DELETE") {
      const hit = new Set(filterRows(rows, sp));
      db.tables[table] = rows.filter(r => !hit.has(r));
      entry.matched = [...hit].map(r => r.id);
      db.log.push(entry); db.hooks.forEach(h => h(entry));
      return wantRep ? json(pick([...hit], sp.get("select"))) : route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
    }
    return json({});
  });
  // Realtime socket: never reaches the real project.
  if (ctx.routeWebSocket) await ctx.routeWebSocket(/supabase\.co/, ws => ws.close()).catch(() => {});
  await ctx.route(url => { try { return new URL(String(url)).pathname.startsWith("/api/"); } catch { return false; } }, (route) => {
    const req = route.request();
    if (opts.api) return opts.api(route, req, new URL(req.url()));
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  // Signed in as the owner on first load, like a phone that has used the app
  // before (the same seed the other checks use, plus the last owner id).
  await ctx.addInitScript(([k, v, uid]) => {
    try { if (location.origin.startsWith("http") && !sessionStorage.getItem("seeded")) { localStorage.setItem(k, v); localStorage.setItem("smocks.lastOwnerSession", "1"); localStorage.setItem("smocks.lastOwnerId", uid); sessionStorage.setItem("seeded", "1"); } } catch {}
  }, [auth.key, JSON.stringify(auth.session), opts.ownerUid]);
  return auth;
}

module.exports = { createFakeDb, attach, makeSession, filterRows, REF };

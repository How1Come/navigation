import { findCovers } from "./cover.js";
import { ApiError, MAX_CATALOG_BYTES, migrateCatalog, validateCatalog } from "./catalog.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};
const DAY = 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

function json(body, status = 200) {
  return Response.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store" } });
}

async function readJson(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "JSON body required");
  const decoder = new TextDecoder();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new ApiError(413, "Request exceeds the size limit");
    }
    parts.push(decoder.decode(value, { stream: true }));
  }
  parts.push(decoder.decode());
  try { return JSON.parse(parts.join("")); }
  catch { throw new ApiError(400, "Expected valid JSON"); }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      const id = env.CATALOG.idFromName("navigation");
      return await env.CATALOG.get(id).fetch(request);
    } catch {
      return json({ error: "Catalog service unavailable. Check the Durable Object binding." }, 503);
    }
  },
};

export class Catalog {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.env = env;
    this.sql.exec("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, role TEXT NOT NULL, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS catalog_meta (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS catalog_parts (part INTEGER PRIMARY KEY, content BLOB NOT NULL)");
  }

  revision() {
    return [...this.sql.exec("SELECT revision FROM catalog_meta WHERE id = 1")][0]?.revision;
  }

  // A catalog may contain legacy uploads larger than the SQLite per-row limit.
  store(catalog, revision) {
    const bytes = encoder.encode(JSON.stringify(catalog));
    this.sql.exec("DELETE FROM catalog_parts");
    const chunk = 256 * 1024;
    for (let start = 0; start < bytes.length; start += chunk) {
      this.sql.exec("INSERT INTO catalog_parts VALUES (?, ?)", start, bytes.slice(start, start + chunk).buffer);
    }
    this.sql.exec("INSERT OR REPLACE INTO catalog_meta VALUES (1, ?)", revision);
  }

  load() {
    const decoder = new TextDecoder();
    const parts = [];
    for (const row of this.sql.exec("SELECT content FROM catalog_parts ORDER BY part")) {
      parts.push(decoder.decode(row.content, { stream: true }));
    }
    parts.push(decoder.decode());
    return JSON.parse(parts.join(""));
  }

  async initialize() {
    if (this.revision() !== undefined) return;
    const previous = await this.env.SITES.get("sites");
    // Another request can finish migration while KV is being read.
    if (this.revision() !== undefined) return;
    const source = previous ?? this.env.INITIAL_CATALOG ?? "[]";
    let catalog;
    try { catalog = migrateCatalog(JSON.parse(source)); }
    catch (e) {
      const detail = e instanceof ApiError ? e.message : "invalid JSON";
      throw new ApiError(503, "Catalog import failed. Check the private source. " + detail);
    }
    this.storage.transactionSync(() => this.store(catalog, 0));
  }

  async login(request, role) {
    const body = await readJson(request, 16 * 1024);
    const admin = role === "admin";
    const password = admin ? this.env.ADMIN_PASSWORD : this.env.VISITOR_PASSWORD;
    const username = this.env.ADMIN_USERNAME;
    if (!password || (admin && !username)) throw new ApiError(503, "Login credentials are not configured");
    if (body?.password !== password || (admin && body?.username !== username)) {
      throw new ApiError(401, "Invalid credentials");
    }
    const token = crypto.randomUUID();
    this.sql.exec("DELETE FROM sessions WHERE expires <= ?", Date.now());
    this.sql.exec("INSERT INTO sessions VALUES (?, ?, ?)", token, role, Date.now() + DAY);
    return json({ token });
  }

  role(token) {
    const session = [...this.sql.exec("SELECT role FROM sessions WHERE token = ? AND expires > ?", token, Date.now())][0];
    if (!session) throw new ApiError(401, "Sign in again to access the catalog");
    return session.role;
  }

  async handle(request) {
    const path = new URL(request.url).pathname.replace(/^\/nav\/api(?=\/|$)/, "").replace(/\/$/, "");
    const { method } = request;
    if (method === "POST" && path === "/visit") return this.login(request, "visitor");
    if (method === "POST" && path === "/auth") return this.login(request, "admin");
    if (!((path === "/sites" && ["GET", "POST"].includes(method)) || (["/logout", "/cover"].includes(path) && method === "POST"))) {
      throw new ApiError(404, "Route not found");
    }
    const token = /^Bearer (\S+)$/i.exec(request.headers.get("Authorization") || "")?.[1];
    if (!token) throw new ApiError(401, "Bearer token required");
    const role = this.role(token);
    if (path === "/logout") {
      this.sql.exec("DELETE FROM sessions WHERE token = ?", token);
      return json({ ok: true });
    }
    if (method === "POST" && role !== "admin") throw new ApiError(403, "Administrator access required");
    if (path === "/cover") {
      const body = await readJson(request, 16 * 1024);
      try { return json({images: await findCovers(body?.url)}); }
      catch { return json({error: "Could not read website metadata"}, 502); }
    }
    await this.initialize();
    if (method === "GET") {
      this.role(token);
      const { categories, sites } = this.load();
      const visible = role === "admin" ? sites : sites.filter(s => !s.isRestricted).map(({ specialImageUrl, ...s }) => s);
      return json({ sites: visible, categories, revision: this.revision() });
    }
    const body = await readJson(request, MAX_CATALOG_BYTES);
    if (!Number.isSafeInteger(body?.revision) || body.revision < 0) throw new ApiError(400, "Expected a nonnegative revision");
    const catalog = validateCatalog(body);
    this.role(token);
    const revision = this.storage.transactionSync(() => {
      const current = this.revision();
      if (current !== body.revision) throw new ApiError(409, "Catalog has changed. Reload before saving.");
      this.store(catalog, current + 1);
      return current + 1;
    });
    return json({ revision });
  }

  async fetch(request) {
    try { return await this.handle(request); }
    catch (e) {
      if (e instanceof ApiError) return json({ error: e.message }, e.status);
      return json({ error: "Catalog storage unavailable. Check the Worker bindings and storage." }, 503);
    }
  }
}

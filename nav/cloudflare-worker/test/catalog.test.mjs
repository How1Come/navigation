import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import * as worker from "../src/index.js";

const admin = { username: "test-user", password: "unit-admin" };
const visitor = { password: "unit-visitor" };
const site = {
  id: "default-1", name: "Example", url: "https://example.org/", description: "Example bookmark",
  category: "娛樂", imageUrl: "https://example.org/nav/images/image2.jpg", isRestricted: false,
};
const hidden = { ...site, id: "hidden", category: "AI畫圖", isRestricted: true };
const upload = "data:image/png;base64,iVBORw0KGgo=";

function service(legacy = null, initial = null) {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: { exec(statement, ...args) { return db.prepare(statement).all(...args); } },
    transactionSync(fn) {
      db.exec("BEGIN");
      try { const result = fn(); db.exec("COMMIT"); return result; }
      catch (err) { db.exec("ROLLBACK"); throw err; }
    },
  };
  const env = {
    ADMIN_USERNAME: admin.username, ADMIN_PASSWORD: admin.password, VISITOR_PASSWORD: visitor.password,
    SITES: { async get(key) { return key === "sites" && legacy !== null ? JSON.stringify(legacy) : null; } },
    INITIAL_CATALOG: initial === null ? undefined : JSON.stringify(initial),
  };
  let instance;
  env.CATALOG = {
    idFromName(name) { return name; },
    get() { return instance ??= new worker.Catalog({ storage }, env); },
  };
  async function call(path, { body, token } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const request = new Request("https://test.invalid" + path, {
      method: body === undefined ? "GET" : "POST", headers, body: JSON.stringify(body),
    });
    const response = await worker.default.fetch(request, env);
    return { status: response.status, data: await response.json(), headers: response.headers };
  }
  async function login(role = "admin") {
    const result = role === "admin"
      ? await call("/auth", { body: admin })
      : await call("/visit", { body: visitor });
    assert.equal(result.status, 200);
    assert.ok(result.data.token);
    return result.data.token;
  }
  return { call, login, env, restart() { instance = undefined; } };
}

test("catalog requires a server session and rejects missing configured credentials", async () => {
  const { call, env } = service();
  assert.equal((await call("/sites")).status, 401);
  assert.equal((await call("/auth", { body: visitor })).status, 401);
  assert.equal((await call("/visit", { body: admin })).status, 401);
  delete env.VISITOR_PASSWORD;
  const result = await call("/visit", { body: { password: "" } });
  assert.equal(result.status, 503);
  assert.equal(result.data.token, undefined);
});

test("same-origin navigation API reaches the existing catalog and sessions", async () => {
  const { call } = service([site]);
  const prefix = "/nav/api";
  assert.equal((await call(prefix + "/sites")).status, 401);
  const result = await call(prefix + "/visit", { body: visitor });
  assert.equal(result.status, 200);
  const { token } = result.data;
  const catalog = await call(prefix + "/sites", { token });
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.data.sites.map(item => item.id), [site.id]);
  assert.equal((await call("/sites", { token })).status, 200);
});

test("legacy IDs and categories survive, and only admins receive restricted records and special covers", async () => {
  const { call, login } = service([site, hidden,
    { ...site, id: "123", category: "同人", imageUrl: upload, specialImageUrl: "/nav/simages/custom.png" },
    { ...site, id: "456", category: "AI画图" },
  ]);
  const read = await call("/sites", { token: await login() });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(read.data.sites.map(s => [s.id, s.category, s.specialImageUrl]), [
    ["default-1", "entertainment", "simages/s2.jpg"], ["hidden", "ai-art", undefined],
    ["123", read.data.categories.find(c => c.label === "同人").id, "/nav/simages/custom.png"],
    ["456", "ai-art", undefined],
  ]);
  assert.equal(read.data.sites[2].imageUrl, upload);
  const token = await login("visitor");
  const view = await call("/sites", { token });
  assert.deepEqual(view.data.sites.map(s => s.id), ["default-1", "123", "456"]);
  assert.ok(view.data.sites.every(s => !Object.hasOwn(s, "specialImageUrl")));
  assert.equal((await call("/sites", { token, body: read.data })).status, 403);
  assert.equal((await call("/logout", { token, body: {} })).status, 200);
  assert.equal((await call("/sites", { token })).status, 401);
});

test("initial seed is used only for missing KV and empty revisions remain empty after restart", async () => {
  const app = service(null, [site]);
  const token = await app.login();
  const read = await app.call("/sites", { token });
  assert.equal(read.data.sites.length, 1);
  const edit = { ...read.data, sites: [], categories: [{ id: "custom", label: "Custom", icon: "fas fa-star" }] };
  assert.equal((await app.call("/sites", { token, body: edit })).status, 200);
  app.restart();
  const after = await app.call("/sites", { token });
  assert.deepEqual(after.data.sites, []);
  assert.deepEqual(after.data.categories, edit.categories);
  const migrated = service([], [site]);
  const empty = await migrated.call("/sites", { token: await migrated.login() });
  assert.deepEqual(empty.data.sites, []);
  assert.equal(empty.data.revision, 0);
});

test("concurrent edits to one revision can only commit once", async () => {
  const { call, login } = service([site]);
  const token = await login();
  const { data } = await call("/sites", { token });
  const edits = await Promise.all(["First", "Second"].map(name => call("/sites", {
    token, body: { ...data, sites: [{ ...data.sites[0], name }] },
  })));
  assert.deepEqual(edits.map(r => r.status).sort(), [200, 409]);
  const current = await call("/sites", { token });
  assert.equal(current.data.revision, 1);
  assert.equal(current.data.sites[0].name, edits[0].status === 200 ? "First" : "Second");
});

test("invalid records are rejected without losing the previously saved catalog", async () => {
  const { call, login } = service([site]);
  const token = await login();
  const { data } = await call("/sites", { token });
  const [saved] = data.sites;
  for (const change of [
    { sites: null }, { sites: [saved, saved] }, { sites: [{ ...saved, category: "missing" }] },
    { sites: [{ ...saved, isRestricted: "yes" }] }, { sites: [{ ...saved, url: "relative" }] },
    { sites: [{ ...saved, imageUrl: "file:///tmp/cover" }] },
    { categories: [{ ...data.categories[0], icon: "free form text" }] },
    { revision: undefined },
  ]) {
    const result = await call("/sites", { token, body: { ...data, ...change } });
    assert.equal(result.status, 400);
    assert.ok(result.data.error);
  }
  assert.deepEqual((await call("/sites", { token })).data, data);
});

test("an empty legacy category list can recover categories from its saved sites", async () => {
  const { call, login } = service({ sites: [site], categories: [] });
  const result = await call("/sites", { token: await login() });
  assert.equal(result.status, 200);
  assert.equal(result.data.sites[0].category, "entertainment");
});

test("legacy custom category names retain distinct spelling while built-in aliases merge", async () => {
  const { call, login } = service({ sites: [site], categories: ["Work", "work", "娛樂", "娱乐"] });
  const result = await call("/sites", { token: await login() });
  assert.equal(result.status, 200);
  const labels = result.data.categories.map(c => c.label);
  assert.ok(labels.includes("Work"));
  assert.ok(labels.includes("work"));
  assert.equal(result.data.categories.length, 6);
});

test("large raster uploads survive across SQLite rows and worker restarts", async () => {
  const app = service([]);
  const token = await app.login();
  const { data } = await app.call("/sites", { token });
  const imageUrl = "data:image/png;base64," + "YWJj".repeat(600_000);
  const uploadSite = { ...site, category: "tools", imageUrl, description: "圖片".repeat(100) };
  const save = await app.call("/sites", { token, body: { ...data, sites: [uploadSite] } });
  assert.equal(save.status, 200);
  app.restart();
  assert.deepEqual((await app.call("/sites", { token })).data.sites, [uploadSite]);
});

test("failed private import can be corrected without overwriting it with defaults", async () => {
  const app = service(null, [{ ...site, url: "" }]);
  const token = await app.login();
  const invalid = await app.call("/sites", { token });
  assert.equal(invalid.status, 503);
  app.env.INITIAL_CATALOG = JSON.stringify([site]);
  const fixed = await app.call("/sites", { token });
  assert.equal(fixed.data.sites[0].id, site.id);
});

test("tokens expire after 24 hours even if their holder keeps reading", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  const app = service();
  const token = await app.login();
  t.mock.timers.tick(23 * 60 * 60 * 1000);
  assert.equal((await app.call("/sites", { token })).status, 200);
  t.mock.timers.tick(60 * 60 * 1000);
  assert.equal((await app.call("/sites", { token })).status, 401);
});

test("cover discovery requires an admin and skips nonpublic page URLs", async () => {
  const { call, login } = service();
  const body = { url: "http://localhost/bookmark" };
  assert.equal((await call("/nav/api/cover", {body})).status, 401);
  assert.equal((await call("/nav/api/cover", {body, token: await login("visitor")})).status, 403);
  assert.deepEqual((await call("/nav/api/cover", {body, token: await login()})).data, {images: []});
});

import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker, { createHandler } from "../infra/cloudflare/daily-active/worker.mjs";

const migration = fs.readFileSync(new URL("../infra/cloudflare/daily-active/migrations/0001_daily_active.sql", import.meta.url), "utf8");
const TEST_TOKEN = "local-only-test-admin-token-0123456789";
const TEST_NOW = Date.parse("2026-10-27T15:59:59Z");
const ORIGIN = "https://daily-active.test.invalid";
const id = (value) => value.toString(16).padStart(64, "0");

// Real SQLite executes the production SQL/trigger, behind D1's small async surface.
class TestD1 {
  constructor() { this.sqlite = new DatabaseSync(":memory:"); this.sqlite.exec(migration); }
  prepare(sql) {
    const statement = this.sqlite.prepare(sql);
    const result = (values) => ({
      bind: (...parameters) => result(parameters),
      run: async () => { const info = statement.run(...values); return { success: true, meta: { changes: Number(info.changes) } }; },
      all: async () => ({ success: true, results: statement.all(...values).map((row) => ({ ...row })) }),
      execute: () => ({ success: true, results: statement.all(...values).map((row) => ({ ...row })) }),
    });
    return result([]);
  }
  async batch(statements) {
    this.sqlite.exec("BEGIN");
    try { const results = statements.map((statement) => statement.execute()); this.sqlite.exec("COMMIT"); return results; }
    catch (error) { this.sqlite.exec("ROLLBACK"); throw error; }
  }
  rows(sql, ...values) { return this.sqlite.prepare(sql).all(...values).map((row) => ({ ...row })); }
}

function limiter(maximum = 10000) {
  const seen = new Map();
  return { async limit({ key }) { const next = (seen.get(key) || 0) + 1; seen.set(key, next); return { success: next <= maximum }; } };
}

function fixture(t, overrides = {}, now = () => TEST_NOW) {
  const DB = new TestD1();
  t.after(() => DB.sqlite.close());
  return { handler: createHandler({ now }), env: { DB, ADMIN_TOKEN: TEST_TOKEN, USAGE_LIMITER: limiter(), ADMIN_LIMITER: limiter(), ...overrides } };
}

function request(pathname, { method = "GET", body, headers = {}, ...options } = {}) {
  return new Request(`${ORIGIN}${pathname}`, { method, headers: { "CF-Connecting-IP": "192.0.2.10", ...headers }, ...(body === undefined ? {} : { body }), ...options });
}

function activity(overrides = {}) { return { schema: 1, day: "2026-10-27", deviceDayId: id(1), version: "3.0.18", edition: "prod", ...overrides }; }

function activeRequest(payload = activity(), options = {}) {
  const { headers, ...rest } = options;
  return request("/v1/active", { method: "POST", body: JSON.stringify(payload), headers: { "Content-Type": "application/json", ...headers }, ...rest });
}

function statsRequest(query = "?days=30", options = {}) {
  const { headers, ...rest } = options;
  return request(`/v1/stats${query}`, { headers: { Authorization: `Bearer ${TEST_TOKEN}`, ...headers }, ...rest });
}

test("Worker uses SQLite uniqueness and trigger counters for concurrent retries and first-version ownership", async (t) => {
  const { handler, env } = fixture(t);
  const replies = await Promise.all(Array.from({ length: 60 }, (_, n) => handler.fetch(activeRequest(activity({ version: n % 2 ? "3.0.19" : "3.0.18" })), env)));
  assert.ok(replies.every((reply) => reply.status === 200));
  await handler.fetch(activeRequest(activity({ deviceDayId: id(2), version: "3.0.19" })), env);
  assert.deepEqual(env.DB.rows("SELECT * FROM daily_active_totals"), [{ day: "2026-10-27", active_devices: 2 }]);
  assert.deepEqual(env.DB.rows("SELECT version, active_devices FROM daily_active_versions ORDER BY version"), [{ version: "3.0.18", active_devices: 1 }, { version: "3.0.19", active_devices: 1 }]);
  assert.deepEqual(env.DB.rows("SELECT version FROM daily_active_visitors WHERE device_day_id = ?", id(1)), [{ version: "3.0.18" }]);
  assert.deepEqual(await replies[0].json(), { ok: true, day: "2026-10-27" });
});

test("Shanghai midnight and the seven-day acceptance window use real calendar days", async (t) => {
  let clock = TEST_NOW;
  const { handler, env } = fixture(t, {}, () => clock);
  for (const day of ["2026-10-21", "2026-10-27"]) assert.equal((await handler.fetch(activeRequest(activity({ day })), env)).status, 200);
  for (const day of ["2026-10-20", "2026-10-28", "2026-02-30", "2026-10-7", "2026-10-27T00:00:00Z"]) assert.equal((await handler.fetch(activeRequest(activity({ day })), env)).status, 400, day);
  clock += 1000;
  assert.equal((await handler.fetch(activeRequest(activity({ day: "2026-10-21" })), env)).status, 400);
  assert.equal((await handler.fetch(activeRequest(activity({ day: "2026-10-28" })), env)).status, 200);
  assert.equal((await (await handler.fetch(request("/health"), env)).json()).today, "2026-10-28");
});

test("activity validates its exact fields, production edition, lowercase hash and SemVer", async (t) => {
  const { handler, env } = fixture(t);
  const bad = [null, [], { ...activity(), extra: true }, { ...activity(), schema: "1" }, { ...activity(), edition: "dev" }, { ...activity(), deviceDayId: "A".repeat(64) }, { ...activity(), deviceDayId: "a".repeat(63) }, { ...activity(), version: "03.0.18" }, { ...activity(), version: "3.0.18-01" }, { ...activity(), version: "v3.0.18" }, { ...activity(), version: "3.0.18+" + "a".repeat(48) }];
  const missing = activity(); delete missing.edition; bad.push(missing);
  for (const payload of bad) assert.equal((await handler.fetch(activeRequest(payload), env)).status, 400);
  assert.equal((await handler.fetch(activeRequest(activity({ version: "3.0.18-rc.1+build.2" })), env)).status, 200);
  assert.equal(env.DB.rows("SELECT * FROM daily_active_visitors").length, 1);
});

test("activity rejects cross-origin, non-JSON and malformed requests without writes", async (t) => {
  const { handler, env } = fixture(t);
  for (const Origin of ["null", "https://other.test.invalid"]) assert.equal((await handler.fetch(activeRequest(activity(), { headers: { Origin } }), env)).status, 403);
  assert.equal((await handler.fetch(activeRequest(activity(), { headers: { Origin: ORIGIN, "Content-Type": "application/json; charset=utf-8" } }), env)).status, 200);
  assert.equal((await handler.fetch(activeRequest(activity(), { headers: { "Content-Type": "text/plain" } }), env)).status, 415);
  assert.equal((await handler.fetch(request("/v1/active", { method: "POST", body: "{", headers: { "Content-Type": "application/json" } }), env)).status, 400);
  assert.equal((await handler.fetch(request("/v1/active", { method: "POST", body: new Uint8Array([255]), headers: { "Content-Type": "application/json" } }), env)).status, 400);
  assert.equal((await handler.fetch(request("/v1/active"), env)).status, 405);
  assert.equal((await handler.fetch(request("/v1/active", { method: "OPTIONS", headers: { Origin: "https://other.test.invalid" } }), env)).status, 405);
  assert.equal(env.DB.rows("SELECT * FROM daily_active_visitors").length, 1);
});

test("activity enforces byte limits for both declared and streaming bodies", async (t) => {
  const { handler, env } = fixture(t);
  assert.equal((await handler.fetch(activeRequest(activity(), { headers: { "Content-Length": "1025" } }), env)).status, 413);
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(700)); controller.enqueue(new Uint8Array(400)); },
    cancel() { cancelled = true; },
  });
  const reply = await handler.fetch(request("/v1/active", { method: "POST", body: stream, duplex: "half", headers: { "Content-Type": "application/json", "Content-Length": "1" } }), env);
  assert.equal(reply.status, 413);
  assert.equal(cancelled, true);
  assert.equal((await handler.fetch(activeRequest({ ...activity(), extra: "中".repeat(400) }), env)).status, 413);
  assert.equal(env.DB.rows("SELECT * FROM daily_active_visitors").length, 0);
});

test("missing, denied and failed rate-limit bindings fail closed before collecting data", async (t) => {
  const { handler, env } = fixture(t);
  for (const USAGE_LIMITER of [undefined, {}, { limit: async () => ({}) }, { limit: async () => { throw new Error("internal IP and secret must not leak"); } }]) {
    const reply = await handler.fetch(activeRequest(), { ...env, USAGE_LIMITER });
    assert.equal(reply.status, 503);
    assert.deepEqual(await reply.json(), { ok: false, error: "service_unavailable" });
  }
  assert.equal((await handler.fetch(activeRequest(), { ...env, USAGE_LIMITER: { limit: async () => ({ success: false }) } })).status, 429);
  assert.equal((await handler.fetch(activeRequest(activity(), { headers: { "CF-Connecting-IP": "" } }), env)).status, 503);
  assert.equal(env.DB.rows("SELECT * FROM daily_active_visitors").length, 0);
  const limited = { ...env, USAGE_LIMITER: limiter(2) };
  assert.equal((await handler.fetch(activeRequest(), limited)).status, 200);
  assert.equal((await handler.fetch(activeRequest(), limited)).status, 200);
  const rejected = await handler.fetch(activeRequest(), limited);
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers.get("Retry-After"), "60");
});

test("stats require a strong server secret, exact Bearer token and administrator limiter", async (t) => {
  const { handler, env } = fixture(t);
  for (const ADMIN_TOKEN of [undefined, "", "short"]) assert.equal((await handler.fetch(statsRequest(), { ...env, ADMIN_TOKEN })).status, 503);
  for (const Authorization of ["", `bearer ${TEST_TOKEN}`, "Bearer wrong-token", `Bearer ${TEST_TOKEN} trailing`]) assert.equal((await handler.fetch(statsRequest("?days=1", { headers: { Authorization } }), env)).status, 401);
  assert.equal((await handler.fetch(statsRequest(), { ...env, ADMIN_LIMITER: undefined })).status, 503);
  assert.equal((await handler.fetch(statsRequest(), { ...env, ADMIN_LIMITER: { limit: async () => ({ success: false }) } })).status, 429);
  assert.equal((await handler.fetch(statsRequest("?days=1", { headers: { Origin: "https://other.test.invalid" } }), env)).status, 403);
  assert.equal((await handler.fetch(statsRequest("?days=1"), env)).status, 200);
});

test("stats fill zero days, preserve yesterday in a one-day view, and aggregate version device-days", async (t) => {
  const { handler, env } = fixture(t);
  for (const payload of [activity(), activity({ day: "2026-10-26" }), activity({ day: "2026-10-25", deviceDayId: id(2), version: "3.0.19" })]) assert.equal((await handler.fetch(activeRequest(payload), env)).status, 200);
  const reply = await handler.fetch(statsRequest("?days=4"), env);
  assert.deepEqual(await reply.json(), {
    timezone: "Asia/Shanghai", today: "2026-10-27", todayActive: 1, yesterdayActive: 1,
    series: [{ day: "2026-10-24", activeDevices: 0 }, { day: "2026-10-25", activeDevices: 1 }, { day: "2026-10-26", activeDevices: 1 }, { day: "2026-10-27", activeDevices: 1 }],
    versions: [{ version: "3.0.18", activeDevices: 2 }, { version: "3.0.19", activeDevices: 1 }],
  });
  const single = await (await handler.fetch(statsRequest("?days=1"), env)).json();
  assert.equal(single.yesterdayActive, 1);
  assert.equal(single.series.length, 1);
  assert.deepEqual(single.versions, [{ version: "3.0.18", activeDevices: 1 }]);
  assert.equal((await (await handler.fetch(statsRequest(""), env)).json()).series.length, 30);
  for (const query of ["?days=0", "?days=91", "?days=1&days=2", "?days=01", "?days=3.5", "?days=30&sql=DROP", "?days=1%20OR%201=1"]) assert.equal((await handler.fetch(statsRequest(query), env)).status, 400, query);
  assert.equal((await (await handler.fetch(statsRequest("?days=90"), env)).json()).series.length, 90);
});

test("scheduled cleanup expires daily identifiers after seven days without decrementing historical totals", async (t) => {
  const { handler, env } = fixture(t);
  const oldDate = (days) => new Date(Date.parse("2026-10-27T00:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);
  for (const days of [0, 6, 7, 399, 400]) env.DB.sqlite.prepare("INSERT INTO daily_active_visitors (day, device_day_id, version) VALUES (?, ?, ?)").run(oldDate(days), id(days + 1), "3.0.18");
  await handler.scheduled({}, env);
  assert.deepEqual(env.DB.rows("SELECT day FROM daily_active_visitors ORDER BY day"), [{ day: oldDate(6) }, { day: oldDate(0) }]);
  const expected = [399, 7, 6, 0].map((days) => ({ day: oldDate(days), active_devices: 1 }));
  assert.deepEqual(env.DB.rows("SELECT * FROM daily_active_totals ORDER BY day"), expected);
  assert.equal(env.DB.rows("SELECT * FROM daily_active_versions").length, 4);
  await handler.scheduled({}, env);
  assert.deepEqual(env.DB.rows("SELECT * FROM daily_active_totals ORDER BY day"), expected);
  assert.equal((await handler.fetch(activeRequest(activity({ day: oldDate(7) })), env)).status, 400);
});

test("trigger counter failure rolls back the visitor insertion and returns a sanitized error", async (t) => {
  const { handler, env } = fixture(t);
  env.DB.sqlite.exec("CREATE TRIGGER fail_version_insert BEFORE INSERT ON daily_active_versions BEGIN SELECT RAISE(ABORT, 'database-secret-detail'); END;");
  const reply = await handler.fetch(activeRequest(), env);
  assert.equal(reply.status, 503);
  assert.deepEqual(await reply.json(), { ok: false, error: "service_unavailable" });
  assert.equal(env.DB.rows("SELECT * FROM daily_active_visitors").length, 0);
  assert.equal(env.DB.rows("SELECT * FROM daily_active_totals").length, 0);
});

test("health probes the real tables and all responses avoid cache, CORS and internal error disclosure", async (t) => {
  const { handler, env } = fixture(t);
  const health = await handler.fetch(request("/health"), env);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: "ngr-assetpilot-daily-active", schema: 1, timezone: "Asia/Shanghai", today: "2026-10-27" });
  env.DB.sqlite.exec("DROP TABLE daily_active_versions");
  const broken = await handler.fetch(request("/health"), env);
  assert.equal(broken.status, 503);
  assert.deepEqual(await broken.json(), { ok: false, error: "service_unavailable" });
  for (const reply of [health, broken, await handler.fetch(request("/unknown"), env)]) {
    assert.match(reply.headers.get("Cache-Control"), /no-store/);
    assert.equal(reply.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(reply.headers.has("Access-Control-Allow-Origin"), false);
    assert.match(reply.headers.get("Content-Security-Policy"), /frame-src 'none'/);
  }
  await assert.rejects(handler.scheduled({}, { ...env, DB: undefined }), /Daily active maintenance unavailable/);
});

test("only the explicit dashboard assets are served with same-origin CSP and no CORS", async (t) => {
  const fetchedPaths = [];
  const { handler, env } = fixture(t, { ASSETS: { async fetch(value) { fetchedPaths.push(new URL(value.url).pathname); return new Response("dashboard-fixture", { headers: { "Content-Type": "text/html", "Access-Control-Allow-Origin": "*" } }); } } });
  for (const pathname of ["/", "/dashboard", "/dashboard.js", "/dashboard.css"]) {
    const response = await handler.fetch(request(pathname), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.has("Access-Control-Allow-Origin"), false);
    assert.match(response.headers.get("Content-Security-Policy"), /script-src 'self'; style-src 'self'/);
    assert.equal(await response.text(), "dashboard-fixture");
  }
  assert.deepEqual(fetchedPaths, ["/index.html", "/index.html", "/dashboard.js", "/dashboard.css"]);
  assert.equal((await handler.fetch(request("/private.json"), env)).status, 404);
  assert.equal((await handler.fetch(request("/dashboard", { method: "POST" }), env)).status, 405);
  assert.equal(typeof worker.fetch, "function");
  assert.equal(typeof worker.scheduled, "function");
});

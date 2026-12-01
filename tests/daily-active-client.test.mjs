import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate as nextTick } from "node:timers/promises";
import { DailyActiveService, DAILY_ACTIVE_RETRY_MS, dailyActiveDay, normalizeDailyActiveEndpoint } from "../desktop/services/daily-active.mjs";

const endpoint = "https://usage.example.workers.dev/v1/active";
const seed = "a".repeat(64);
const ack = (day) => Response.json({ ok: true, day });

async function fixture(t, extra = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ngr-daily-active-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clock = { now: Date.parse("2026-10-27T03:00:00Z") };
  const calls = [];
  const base = { userDataPath: dir, isPackaged: true, edition: "prod", version: "3.0.18", endpoint,
    randomSeed: () => seed, now: () => clock.now,
    fetchImpl: async (url, options) => { const payload = JSON.parse(options.body); calls.push({ url, options, payload }); return ack(payload.day); }, ...extra };
  const service = new DailyActiveService(base);
  t.after(() => service.dispose());
  await service.initialize();
  return { dir, clock, calls, base, service, saved: async () => JSON.parse(await readFile(path.join(dir, "daily-active.json"), "utf8")) };
}

test("日活同一天多次使用和并发事件只发一次，升级重启保留匿名种子与确认日", async (t) => {
  const { service, calls, saved, base } = await fixture(t);
  await Promise.all(Array.from({ length: 12 }, () => service.markActive()));
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].payload).sort(), ["schema", "day", "deviceDayId", "version", "edition"].sort());
  assert.match(calls[0].payload.deviceDayId, /^[a-f0-9]{64}$/);
  assert.notEqual(calls[0].payload.deviceDayId, seed);
  assert.equal(calls[0].url, endpoint);
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.credentials, "omit");
  assert.deepEqual(service.getState(), { enabled: true, supported: true, configured: true, lastReportedDay: "2026-10-27", pendingDays: 0, status: "sent" });
  assert.equal((await saved()).seed, seed);
  service.dispose();
  const updated = new DailyActiveService({ ...base, version: "3.0.19" });
  t.after(() => updated.dispose());
  await updated.initialize();
  await updated.markActive();
  assert.equal(calls.length, 1);
  assert.equal((await saved()).seed, seed);
});

test("中国日界跨日生成不同标识，重启后只补报最近七天真实使用的日期", async (t) => {
  const { dir, clock, saved, base, calls, service } = await fixture(t);
  service.dispose();
  clock.now = Date.parse("2026-10-26T15:59:59Z");
  await writeFile(path.join(dir, "daily-active.json"), JSON.stringify({ schema: 1, seed, enabled: true, nextAttemptAt: 0,
    records: [
      { day: "2026-10-19", version: "3.0.16", acknowledged: false },
      { day: "2026-10-20", version: "3.0.17", acknowledged: false },
      { day: "2026-10-22", version: "3.0.18", acknowledged: false },
      { day: "2026-10-27", version: "3.0.18", acknowledged: false },
    ] }));
  const restarted = new DailyActiveService(base);
  t.after(() => restarted.dispose());
  await restarted.initialize();
  await restarted.markActive();
  assert.deepEqual(calls.map((call) => call.payload.day), ["2026-10-20", "2026-10-22", "2026-10-26"]);
  assert.equal(calls[0].payload.version, "3.0.17");
  clock.now += 2000;
  await restarted.markActive();
  assert.equal(calls.at(-1).payload.day, "2026-10-27");
  assert.notEqual(calls.at(-2).payload.deviceDayId, calls.at(-1).payload.deviceDayId);
  assert.equal(dailyActiveDay(clock.now), "2026-10-27");
  assert.ok((await saved()).records.every((record) => record.day >= "2026-10-21"));
});

test("未得到匹配日期的成功确认不会丢报，五分钟退避在重启后仍有效", async (t) => {
  let sent = 0;
  const { service, clock, base, saved } = await fixture(t, { fetchImpl: async (_url, options) => {
    sent += 1;
    return sent === 1 ? ack("2026-10-26") : ack(JSON.parse(options.body).day);
  } });
  await service.markActive();
  assert.equal(service.getState().pendingDays, 1);
  assert.equal(service.getState().lastReportedDay, null);
  assert.equal((await saved()).nextAttemptAt, clock.now + DAILY_ACTIVE_RETRY_MS);
  for (let index = 0; index < 5; index += 1) await service.markActive();
  assert.equal(sent, 1);
  service.dispose();
  const restarted = new DailyActiveService(base);
  t.after(() => restarted.dispose());
  await restarted.initialize();
  await restarted.markActive();
  assert.equal(sent, 1);
  clock.now += DAILY_ACTIVE_RETRY_MS;
  await restarted.markActive();
  assert.equal(sent, 2);
  assert.equal(restarted.getState().pendingDays, 0);
});

test("HTTP限流、服务异常、非法确认、重定向及过大响应都保留待报", async (t) => {
  for (const response of [new Response("limited", { status: 429 }), new Response("unavailable", { status: 503 }),
    Response.json({ ok: false, day: "2026-10-27" }), Response.json({ ok: true }), new Response("bad json"),
    new Response("a".repeat(4097)), { ok: true, redirected: true }]) {
    const { service } = await fixture(t, { fetchImpl: async () => response });
    await service.markActive();
    assert.equal(service.getState().pendingDays, 1);
    assert.equal(service.getState().lastReportedDay, null);
  }
});

test("关闭统计立即取消在途请求并持久清空待报，迟到响应不能恢复计数", async (t) => {
  let resolveRequest;
  let requestSignal;
  const { service, saved, base } = await fixture(t, { fetchImpl: (_url, options) => {
    requestSignal = options.signal;
    return new Promise((resolve) => { resolveRequest = resolve; });
  } });
  const reporting = service.markActive();
  while (!requestSignal) await nextTick();
  const state = await service.setSettings({ enabled: false });
  assert.equal(requestSignal.aborted, true);
  assert.equal(state.pendingDays, 0);
  assert.equal(state.status, "disabled");
  await reporting;
  resolveRequest(ack("2026-10-27"));
  await nextTick();
  assert.equal((await saved()).enabled, false);
  assert.equal((await saved()).records.length, 0);
  const restarted = new DailyActiveService(base);
  t.after(() => restarted.dispose());
  await restarted.initialize();
  assert.equal(restarted.getState().enabled, false);
  assert.equal(restarted.getState().status, "disabled");
  await assert.rejects(() => service.setSettings({ enabled: true, endpoint: "https://other.example/v1/active" }), { code: "DAILY_ACTIVE_SETTINGS_INVALID" });
});

test("网络无响应会超时，退出不等待网络并保留可重试日期", async (t) => {
  const keeper = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keeper));
  const { service } = await fixture(t, { timeoutMs: 20, fetchImpl: () => new Promise(() => {}) });
  await service.markActive();
  assert.equal(service.getState().pendingDays, 1);
  const { service: quitting } = await fixture(t, { fetchImpl: () => new Promise(() => {}) });
  const reporting = quitting.markActive();
  while (!quitting.abortController) await nextTick();
  const started = Date.now();
  quitting.dispose();
  await reporting;
  assert.ok(Date.now() - started < 500);
  assert.equal(quitting.getState().pendingDays, 1);
});

test("设置持久化失败回滚开关、待报和退避，已取消请求的迟到确认不能覆盖旧状态", async (t) => {
  let attempts = 0;
  let resolveRequest;
  let requestSignal;
  const { service, clock, saved } = await fixture(t, { fetchImpl: (_url, options) => {
    attempts += 1;
    if (attempts === 1) return new Response("unavailable", { status: 503 });
    requestSignal = options.signal;
    return new Promise((resolve) => { resolveRequest = resolve; });
  } });
  await service.markActive();
  clock.now += DAILY_ACTIVE_RETRY_MS;
  const reporting = service.markActive();
  while (!requestSignal) await nextTick();
  const before = service.getState();
  const diskBefore = await saved();
  const persist = service.persist.bind(service);
  service.persist = async () => { throw new Error("simulated disk write failure"); };
  await assert.rejects(() => service.setSettings({ enabled: false }), /simulated disk write failure/);
  assert.equal(requestSignal.aborted, true);
  await reporting;
  resolveRequest(ack("2026-10-27"));
  await nextTick();
  assert.deepEqual(service.getState(), before);
  assert.deepEqual(service.records, diskBefore.records);
  assert.equal(service.nextAttemptAt, diskBefore.nextAttemptAt);
  assert.deepEqual(await saved(), diskBefore);

  service.persist = persist;
  await service.setSettings({ enabled: false });
  const disabled = service.getState();
  const disabledDisk = await saved();
  service.persist = async () => { throw new Error("simulated disk write failure"); };
  await assert.rejects(() => service.setSettings({ enabled: true }), /simulated disk write failure/);
  assert.deepEqual(service.getState(), disabled);
  assert.deepEqual(await saved(), disabledDisk);
});

test("开发、测试、E2E及未打包环境不发送真实日活", async (t) => {
  for (const extra of [{ isPackaged: false }, { edition: "dev" }, { edition: "test" }, { e2eUserDataPath: "C:/test/profile" }]) {
    const { service, calls } = await fixture(t, extra);
    await service.markActive();
    assert.equal(service.getState().supported, false);
    assert.equal(calls.length, 0);
    assert.equal(service.getState().pendingDays, 0);
  }
});

test("端点仅接受配置中的固定HTTPS计数路径，缺失或损坏配置不阻断启动", async (t) => {
  for (const invalid of ["", "http://usage.example/v1/active", "https://usage.example/other", "https://u:p@usage.example/v1/active", "https://usage.example/v1/active?token=x", "https://usage.example/v1/active#x", "https://localhost/v1/active", "https://127.0.0.1/v1/active", "https://usage.example:8080/v1/active"]) {
    assert.equal(normalizeDailyActiveEndpoint(invalid), "");
  }
  const { service, calls } = await fixture(t, { endpoint: undefined, configPath: path.join(os.tmpdir(), "ngr-missing-daily-active-config.json") });
  await service.markActive();
  assert.equal(service.getState().configured, false);
  assert.equal(calls.length, 0);
  const { service: corrupt, dir, base } = await fixture(t);
  corrupt.dispose();
  await writeFile(path.join(dir, "daily-active.json"), "invalid");
  const restarted = new DailyActiveService(base);
  t.after(() => restarted.dispose());
  await restarted.initialize();
  await restarted.markActive();
  assert.equal(restarted.getState().status, "unavailable");
});

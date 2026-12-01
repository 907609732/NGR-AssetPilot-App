import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { registerDesktopIpc } from "../desktop/main/ipc.mjs";
import channels from "../desktop/shared/ipc-channels.cjs";

const rendererSource = await readFile(new URL("../app/js/daily-active.js", import.meta.url), "utf8");
const settle = () => new Promise((resolve) => setImmediate(resolve));

function renderSettings(api) {
  const change = new Map();
  const focus = new Map();
  const toggle = { checked: false, disabled: true, addEventListener: (name, listener) => change.set(name, listener) };
  const status = { textContent: "正在读取统计设置…" };
  vm.runInNewContext(rendererSource, {
    document: { getElementById: (id) => ({ dailyActiveEnabled: toggle, dailyActiveStatus: status })[id] || null },
    window: { ngrDesktop: api ? { dailyActive: api } : undefined, addEventListener: (name, listener) => focus.set(name, listener) },
  });
  return { toggle, status, change: () => change.get("change")(), refresh: () => focus.get("focus")() };
}

test("日活设置按真实服务状态显示，关闭失败时恢复原开关且不显示发送成功", async () => {
  let state = { enabled: true, supported: true, configured: false, pendingDays: 0, lastReportedDay: null, status: "unavailable" };
  let rejectSet = false;
  const requests = [];
  const ui = renderSettings({
    getState: async () => state,
    setSettings: async (request) => {
      requests.push(request);
      if (rejectSet) throw new Error("save failed");
      state = { ...state, enabled: request.enabled };
      return state;
    },
  });
  await settle();
  assert.equal(ui.toggle.checked, true);
  assert.equal(ui.toggle.disabled, false);
  assert.equal(ui.status.textContent, "统计服务尚未配置。");

  state = { ...state, configured: true, status: "unavailable" };
  await ui.refresh();
  assert.equal(ui.status.textContent, "统计暂不可用，请检查本地数据目录后重启软件。");
  assert.equal(ui.toggle.disabled, false, "an unavailable local store must still allow opting out");

  state = { ...state, pendingDays: 2, status: "pending" };
  await ui.refresh();
  assert.match(ui.status.textContent, /2 天.*联网后自动重试/);
  rejectSet = true;
  ui.toggle.checked = false;
  await ui.change();
  assert.equal(ui.toggle.checked, true, "failed persistence must restore saved preference");
  assert.equal(ui.toggle.disabled, false);
  assert.equal(ui.status.textContent, "统计设置未保存，请重试。");

  rejectSet = false;
  ui.toggle.checked = false;
  await ui.change();
  assert.equal(ui.toggle.checked, false);
  assert.match(ui.status.textContent, /已关闭.*不再发送/);
  assert.deepEqual(Object.keys(requests[0]), ["enabled"]);

  state = { ...state, enabled: true, pendingDays: 0, lastReportedDay: "2026-10-27", status: "sent" };
  await ui.refresh();
  assert.match(ui.status.textContent, /2026-10-27.*北京时间/);
});

test("开发与测试环境禁用日活开关，读取失败不会伪报已统计", async () => {
  const dev = renderSettings({ getState: async () => ({ enabled: false, supported: false, configured: true }) });
  await settle();
  assert.equal(dev.toggle.disabled, true);
  assert.match(dev.status.textContent, /开发版和测试环境不参与/);
  const failed = renderSettings({ getState: async () => { throw new Error("unavailable"); } });
  await settle();
  assert.equal(failed.toggle.disabled, true);
  assert.match(failed.status.textContent, /读取失败/);
  const browser = renderSettings();
  assert.equal(browser.toggle.disabled, true);
  assert.match(browser.status.textContent, /当前环境不参与/);
});

test("日活 IPC 拒绝子框架和任意 URL，渲染层只收到设置与汇总状态", async () => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn), removeHandler: (channel) => handlers.delete(channel), on() {}, removeListener() {} };
  const mainFrame = { routingId: 10, url: "ngr-assetpilot://app/" };
  const webContents = { id: 9, mainFrame, getURL: () => mainFrame.url };
  const window = { isDestroyed: () => false, webContents };
  const event = { sender: webContents, senderFrame: mainFrame };
  let state = { enabled: true, supported: true, configured: true, lastReportedDay: "2026-10-27", pendingDays: 0, status: "sent", seed: "must-stay-in-main", endpoint: "https://not-for-renderer.example/v1/active" };
  let saves = 0;
  const dispose = registerDesktopIpc({
    ipcMain, getWindow: () => window, updater: {}, networkClient: {},
    dailyActive: { getState: () => state, setSettings: async ({ enabled }) => { saves += 1; state = { ...state, enabled }; return state; } },
  });
  try {
    const get = handlers.get(channels.dailyActiveGet);
    const set = handlers.get(channels.dailyActiveSet);
    const exposed = await get(event);
    assert.deepEqual(Object.keys(exposed), ["enabled", "supported", "configured", "lastReportedDay", "pendingDays", "status"]);
    assert.equal(exposed.endpoint, undefined);
    assert.equal(exposed.seed, undefined);
    await assert.rejects(() => get(event, { endpoint: "https://evil.example" }), { code: "DAILY_ACTIVE_INVALID" });
    await assert.rejects(() => set(event, { enabled: false, endpoint: "https://evil.example" }), { code: "DAILY_ACTIVE_INVALID" });
    await assert.rejects(() => set(event, { enabled: "false" }), { code: "DAILY_ACTIVE_INVALID" });
    await assert.rejects(() => set({ sender: webContents, senderFrame: { ...mainFrame, routingId: 11 } }, { enabled: false }), { code: "IPC_SENDER_REJECTED" });
    assert.equal(saves, 0);
    assert.equal((await set(event, { enabled: false })).enabled, false);
    assert.equal(saves, 1);
  } finally { dispose(); }
  assert.equal(handlers.size, 0);
});

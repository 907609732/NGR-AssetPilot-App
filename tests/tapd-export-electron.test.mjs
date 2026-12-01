import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { _electron as electron } from "playwright";
import ExcelJS from "exceljs";
import sharp from "sharp";
import { strFromU8, unzipSync } from "fflate";
import { LocalStore } from "../desktop/services/tapd-report-runtime.mjs";
import { monthPeriod, todayShanghai } from "../integrations/tapd-report/src/shared/report.ts";

test("源码报表界面可勾选导出含图片 Excel，并明确显示快照时间和内置模块身份", { timeout: 60_000 }, async () => {
  const root = path.resolve(import.meta.dirname, "..");
  await fs.mkdir(path.join(root, ".local/tmp"), { recursive: true });
  const runRoot = await fs.mkdtemp(path.join(root, ".local/tmp", "tapd-export-e2e-"));
  const userData = path.join(runRoot, "UserData");
  const today = todayShanghai();
  const period = monthPeriod(today.slice(0, 7));
  const mediaRoot = path.join(runRoot, `TAPD-Bug图片--${period.start}至${period.end}`);
  const mediaFolder = path.join(mediaRoot, "101-图片导出验收");
  await fs.mkdir(mediaFolder, { recursive: true });
  await sharp({ create: { width: 240, height: 160, channels: 3, background: "#267ed8" } }).png()
    .toFile(path.join(mediaFolder, "01-描述-业务截图.png"));
  const store = await LocalStore.open(path.join(userData, "tapd-report"));
  try {
    store.capture({
      id: "export-fixture", capturedAt: "2026-10-13T17:00:37.968Z", account: "测试用户",
      scope: { kind: "range", period }, total: 1, loaded: 1, complete: true, issues: [], groups: [],
      items: [{ key: "1:Bug:101", id: "101", shortId: "101", workspaceId: "1", workspaceName: "测试项目",
        type: "Bug", typeLabel: "Bug", title: "【S2】【运营活动】图片导出验收", status: "已解决", owner: "测试用户",
        processedAt: `${today} 10:00:00`, url: "https://tapd.tencent.com/tapd_fe/1/bug/detail/101" }],
    });
    store.recordExport(mediaRoot, "bug-images", false);
  } finally { store.close(); }
  const app = await electron.launch({ args: [path.join(root, "desktop/main/index.mjs")], cwd: root,
    env: { ...process.env, NGR_E2E_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: "0" } });
  try {
    const main = await app.firstWindow();
    await main.waitForFunction(() => Boolean(window.ngrDesktop?.tapdReport));
    const nextWindow = app.waitForEvent("window");
    await main.locator("#moreFeaturesEntry").click();
    await main.locator("#tapdReportEntry").click();
    const report = await nextWindow;
    await report.getByRole("button", { name: "月报", exact: true }).click();
    const steps = report.getByRole("list", { name: "报表操作步骤" });
    await steps.waitFor();
    assert.deepEqual(await steps.locator(".step-number").allTextContents(), ["1", "2", "3", "4"]);
    const actions = steps.getByRole("listitem");
    assert.equal(await actions.nth(0).getByRole("button", { name: "登录 TAPD" }).isVisible(), true);
    assert.equal(await actions.nth(1).getByRole("button", { name: "抓取所选日期" }).isVisible(), true);
    const confirm = actions.nth(2).getByRole("button", { name: "确认等级 / 分类" });
    await confirm.click();
    assert.equal(await report.getByRole("region", { name: "确认 S 等级与分类" }).isVisible(), true);
    await confirm.click();
    assert.equal(await report.getByRole("region", { name: "确认 S 等级与分类" }).count(), 0);
    assert.equal(await actions.nth(3).getAttribute("aria-current"), "step");
    await report.locator(".period-toolbar").screenshot({ path: path.join(runRoot, "report-steps.png") });
    await report.locator(".report-actions summary").getByText("导出", { exact: true }).click();
    await report.getByRole("checkbox", { name: "月报附带游戏截图", exact: true }).check();
    await report.getByRole("checkbox", { name: "导出草稿", exact: true }).check();
    const outputPath = path.join(runRoot, "with-images.xlsx");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, outputPath);
    await actions.nth(3).getByRole("button", { name: "下载月报 Excel", exact: true }).click();
    await report.getByText("月报已保存", { exact: true }).waitFor();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(outputPath);
    assert.equal(workbook.worksheets.length, 1);
    assert.match(strFromU8(unzipSync(await fs.readFile(outputPath))["xl/worksheets/sheet1.xml"]), /<c r="M2"[^>]* vm="1"/);
    assert.match(await report.locator(".report-status").innerText(), /已嵌入 1 张游戏截图/);
    assert.match(await report.locator("footer").innerText(), /TAPD 报表.*内置模块/);
    assert.match(await report.locator(".capture-snapshot").innerText(), /2026.10.14.*01:00/);
  } finally { await app.close(); }
});

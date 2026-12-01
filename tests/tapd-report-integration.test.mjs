import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { strFromU8, unzipSync } from "fflate";
import ExcelJS from "exceljs";
import { chromium } from "playwright-core";
import * as reportDates from "../integrations/tapd-report/src/shared/report.ts";
import * as reportRuntime from "../desktop/services/tapd-report-runtime.mjs";

import { TapdReportWindowService } from "../desktop/services/tapd-report-window.mjs";
import {
  assertSafeImageUrl,
  buildReport,
  extractBugImagesToDirectory,
  getBugImagePreview,
  listBugImagePreviews,
  normalizeBugImageCandidates,
  selectBugImageTickets,
  unusedBugImageDirectory,
  weeklyText,
  weeklyHtml,
  writeExport,
} from "../desktop/services/tapd-report-runtime.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("上周快捷日期按周一至周日计算并正确跨年", () => {
  assert.deepEqual(reportDates.previousWeekPeriod?.("2026-11-02"), {
    start: "2026-10-26", end: "2026-11-01",
  });
  assert.deepEqual(reportDates.previousWeekPeriod?.("2026-01-01"), {
    start: "2025-12-22", end: "2025-12-28",
  });
});

test("时装与商业化活动标签自动归为商业化，保留人工分类", () => {
  const items = [
    "【兼容适配】【NGR】【Android】【Xiaomi Pad 6 Pro】【一般】【必现】【时装&商业化活动】12人团本活动界面上下未铺满",
    "【兼容适配PC】【NGR】【i9-9900】【Titan Xp】【16G】【TMC-1418】【必现】【时装&商业化活动】【5120x1440】活动-三丽鸥奖励与子页签UI重叠",
    "【兼容适配PC】【NGR】【i5-13490F】【RX 6750 GRE】【16G】【TMC-2411等】【必现】【时装&商业化活动】【3440x1440】【2560x1080】三丽鸥活动右侧背景不全",
  ].map((title, index) => capturedItem({ key: `bug-${index}`, title }));
  const state = capturedState(items);
  const period = { start: "2026-10-12", end: "2026-10-18" };
  assert.deepEqual(buildReport(state, period).items.map((item) => item.category), [
    "商业化", "商业化", "商业化",
  ]);
  state.overrides[items[0].key] = { category: "运营活动" };
  assert.equal(buildReport(state, period).items[0].category, "运营活动");
});

test("月报补取使用行来源单号，需求也能取图", () => {
  const story = capturedItem({
    key: "story", id: "1020416981164433544", shortId: "164433544",
    type: "Story", title: "【S2】【运营活动】需求",
  });
  story.url = new URL(story.url).pathname;
  const bug = capturedItem();
  const state = capturedState([bug, story]);
  const period = { start: "2026-10-12", end: "2026-10-18" };
  assert.deepEqual(reportRuntime.selectMonthlyImageTickets(state, period).map(({ shortId }) => shortId),
    [bug.shortId, story.shortId]);
  assert.deepEqual(reportRuntime.selectMonthlyImageTickets(state, { start: "2026-09-01", end: "2026-09-30" }), []);
});

test("采集保留已办的当前账号筛选，并清除其他处理人筛选", { timeout: 20_000 }, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const context = await browser.newContext();
    await context.route("https://tapd.tencent.com/tapd_fe/my/work", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<div class="avatar-nav" title="tester"></div>
        <div class="worktable-tab-left"><span class="list-item list-item--active">已办</span></div>
        <div class="item-value__space"><span class="tapd-select-tag">所有</span></div>
        <div class="item-value__category"><span class="tapd-select-tag">所有</span></div>
        <button class="list-item__filter" onclick="document.querySelector('.tapd-filter__body').style.display='none'">过滤</button>
        <div class="tapd-filter__body">
          <div class="tapd-filter-item" id="self"><span class="tapd-filter-item__label">处理人</span><span class="tapd-filter-item__value">tester</span></div>
          <div class="tapd-filter-item" id="other"><span class="tapd-filter-item__label">处理人</span><span class="tapd-filter-item__value">other</span>
            <button class="close-field" onclick="this.parentElement.remove()">清除</button></div>
        </div><div class="operation-right__filter-info">共 0 个</div>`,
    }));
    const collector = new reportRuntime.TapdCollector("test-profile", () => {});
    collector.context = context;
    const result = await collector.collect({ kind: "all" });
    assert.equal(result.complete, true);
    assert.equal(await collector.page.locator("#self").count(), 1);
    assert.equal(await collector.page.locator("#other").count(), 0);
  } finally { await browser.close(); }
});

test("月报筛除构建长条、P4V 和重复图，并将游戏图置入主表 M 列", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tapd-game-xlsx-"));
  try {
    const bug = capturedItem();
    const story = capturedItem({ key: "same-short-id-story", shortId: bug.shortId,
      id: "1020416981164433545", type: "Story", title: "【S2】【运营活动】需求界面", processedAt: "2026-10-13 10:00:00" });
    const state = capturedState([bug, story]);
    const period = { start: "2026-10-12", end: "2026-10-18" };
    const candidates = await Promise.all([
      ["界面", 800, 600, "#206aa3"], ["相同截图", 800, 600, "#206aa3"],
      ["版本号", 920, 32, "#333333"], ["P4V", 1000, 650, "#f2f2f2"],
      ["其他界面", 800, 600, "#f08015"],
    ].map(async ([name, width, height, background]) => {
      const absolutePath = path.join(root, name + ".png");
      await sharp({ create: { width, height, channels: 3, background } }).png().toFile(absolutePath);
      return { absolutePath, fileName: name + ".png", bugId: bug.shortId, title: bug.title,
        width, height, source: "描述", url: bug.url, mimeType: "image/png",
        sourceKey: name === "其他界面" ? story.key : bug.key };
    }));
    const output = path.join(root, "month.xlsx");
    const stats = await writeExport(output, "xlsx", state, period, false,
      path.join(projectRoot, "app/tapd-report/monthly-template.xlsx"), candidates);
    assert.equal(stats.imageCount, 2);
    const parts = unzipSync(await readFile(output));
    const sheet = strFromU8(parts["xl/worksheets/sheet1.xml"]);
    assert.match(sheet, /<c r="M2"[^>]* vm="1"/);
    assert.match(sheet, /<c r="M3"[^>]* vm="2"/);
    assert.equal(Object.keys(parts).filter(name => name.startsWith("xl/media/")).length, 2);
    assert.ok(parts["xl/richData/_rels/richValueRel.xml.rels"]);
    assert.equal(parts["xl/worksheets/sheet2.xml"], undefined);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(output);
    assert.equal(workbook.worksheets[0].getCell("A2").value.includes("示例问题"), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("标题缺少 S 等级时从 Bug 修复分支补取，标题和人工选择优先", () => {
  assert.equal(reportDates.levelFromFixBranch?.("Trunk_S2"), "S2");
  assert.equal(reportDates.levelFromFixBranch?.("Trunk_S03"), "S3");
  assert.equal(reportDates.levelFromFixBranch?.("Trunk_S2X"), "");
  assert.equal(reportDates.levelFromFixBranch?.("Trunk"), "");
  const item = capturedItem({ title: "【运营活动】示例问题" });
  item.fixBranch = "Trunk_S2";
  const state = capturedState([item]);
  const period = { start: "2026-10-12", end: "2026-10-18" };
  assert.equal(buildReport(state, period).items[0].level, "S2");
  item.title = "【S1】【运营活动】示例问题";
  assert.equal(buildReport(state, period).items[0].level, "S1");
  state.overrides[item.key] = { level: "S3" };
  assert.equal(buildReport(state, period).items[0].level, "S3");
});

test("采集只打开缺少 S 等级的 Bug 详情并读取修复分支 value", { timeout: 20_000 }, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const context = await browser.newContext();
    const visits = [];
    await context.route("https://tapd.tencent.com/**", async (route) => {
      visits.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `
        <div class="entity-detail-right-col">
          <div class="entity-detail-right-col__key"><span>修复分支</span><span>字段说明</span></div>
          <div class="entity-detail-right-col__value"><span field="custom_field_42" value="Trunk_S2">Trunk_S2</span></div>
        </div>` });
    });
    const missing = capturedItem({ title: "【运营活动】缺等级问题" });
    const expectedUrl = missing.url;
    missing.url = new URL(expectedUrl).pathname;
    const titled = capturedItem({ key: "graded", id: "1020416981164433542", shortId: "164433542" });
    const story = capturedItem({ key: "story", id: "1020416981164433543", shortId: "164433543", type: "Story", title: "【运营活动】需求" });
    const capture = capturedState([missing, titled, story]).capture;
    const progress = [];
    const collector = new reportRuntime.TapdCollector("unused-test-profile", (value) => progress.push(value));
    collector.context = context;
    await collector.enrichFixBranches(capture);
    assert.equal(missing.fixBranch, "Trunk_S2");
    assert.equal(titled.fixBranch, undefined);
    assert.equal(story.fixBranch, undefined);
    assert.deepEqual(visits, [expectedUrl]);
    assert.match(progress.at(-1).message, /识别 S 等级：1\/1/);
  } finally { await browser.close(); }
});

test("Bug 详情页无法打开时保留采集结果供人工确认等级", async () => {
  const item = capturedItem({ title: "【运营活动】缺等级问题" });
  const capture = capturedState([item]).capture;
  const progress = [];
  const collector = new reportRuntime.TapdCollector("unused-test-profile", (value) => progress.push(value));
  collector.context = { async newPage() { throw new Error("Chrome window closed"); } };
  assert.equal(await collector.enrichFixBranches(capture), capture);
  assert.equal(item.fixBranch, undefined);
  assert.match(progress.at(-1).message, /0\/1；其余请人工选择/);
});

test("修复分支字段先挂载后异步填值时仍能补出 S 等级", { timeout: 20_000 }, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const context = await browser.newContext();
    await context.route("https://tapd.tencent.com/**", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8", body: `
        <div class="entity-detail-right-col">
          <div class="entity-detail-right-col__key">修复分支</div>
          <div class="entity-detail-right-col__value"><span field="branch" value=""></span></div>
        </div>
        <script>setTimeout(() => { const field = document.querySelector('[field]'); field.setAttribute('value', 'Trunk_S2'); field.textContent = 'Trunk_S2'; }, 500);</script>`,
    }));
    const item = capturedItem({ title: "【运营活动】异步修复分支" });
    const state = capturedState([item]);
    const collector = new reportRuntime.TapdCollector("unused-test-profile", () => {});
    collector.context = context;
    await collector.enrichFixBranches(state.capture);
    assert.equal(item.fixBranch, "Trunk_S2");
    assert.equal(buildReport(state, state.capture.scope.period).items[0].level, "S2");
  } finally { await browser.close(); }
});

test("修复分支显示加载占位时继续等待，取消后不补写等级且保留用户原页面", { timeout: 20_000 }, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const context = await browser.newContext();
    await context.route("https://tapd.tencent.com/**", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8", body: `
        <div class="entity-detail-right-col">
          <div class="entity-detail-right-col__key">修复分支</div>
          <div class="entity-detail-right-col__value"><span field="branch">加载中…</span></div>
        </div>
        <script>setTimeout(() => { const field = document.querySelector('[field]'); field.setAttribute('value', 'Trunk_S3'); field.textContent = 'Trunk_S3'; }, 500);</script>`,
    }));
    const collector = new reportRuntime.TapdCollector("unused-test-profile", () => {});
    collector.context = context;
    const first = capturedItem({ title: "【运营活动】加载占位" });
    await collector.enrichFixBranches(capturedState([first]).capture);
    assert.equal(first.fixBranch, "Trunk_S3");

    const userPage = await context.newPage();
    const second = capturedItem({ title: "【运营活动】取消异步识别" });
    const opened = context.waitForEvent("page");
    const pending = collector.enrichFixBranches(capturedState([second]).capture);
    const detail = await opened;
    await detail.locator("[field]").waitFor({ state: "attached" });
    collector.cancel();
    await pending;
    assert.equal(second.fixBranch, undefined);
    assert.equal(detail.isClosed(), true);
    assert.equal(userPage.isClosed(), false);
  } finally { await browser.close(); }
});

test("在读取修复分支属性或文本的异步边界取消后不会补写等级", async () => {
  for (const cancelAt of ["attribute", "text"]) {
    const collector = new reportRuntime.TapdCollector("unused-test-profile", () => {});
    let closed = false;
    let readStarted = false;
    const field = {
      async waitFor() {},
      locator: () => ({ first: () => ({
        async count() { return 1; },
        async getAttribute() {
          readStarted = true;
          if (cancelAt === "attribute") { collector.cancel(); return "Trunk_S2"; }
          return "";
        },
      }) }),
      async innerText() { collector.cancel(); return "Trunk_S2"; },
    };
    collector.context = { async newPage() { return {
      async goto() {},
      locator: () => ({ getByText: () => ({}), filter: () => ({ first: () => ({ locator: () => field }) }) }),
      async waitForTimeout() {},
      async close() { closed = true; },
    }; } };
    const item = capturedItem({ title: "【运营活动】异步边界取消" });
    await collector.enrichFixBranches(capturedState([item]).capture);
    assert.equal(readStarted, true);
    assert.equal(item.fixBranch, undefined, cancelAt);
    assert.equal(closed, true);
  }
});

test("TAPD 月报集成产物和模板随主软件提供", async () => {
  const [html, renderer, styles, runtime, preload, template] = await Promise.all([
    readFile(path.join(projectRoot, "app/tapd-report/index.html")),
    readFile(path.join(projectRoot, "app/tapd-report/assets/index.js")),
    readFile(path.join(projectRoot, "app/tapd-report/assets/index.css")),
    readFile(path.join(projectRoot, "desktop/services/tapd-report-runtime.mjs")),
    readFile(path.join(projectRoot, "desktop/preload/tapd-report.cjs")),
    readFile(path.join(projectRoot, "app/tapd-report/monthly-template.xlsx")),
  ]);
  assert.ok(html.length > 100);
  assert.ok(renderer.length > 100_000);
  assert.ok(styles.length > 5_000);
  assert.ok(runtime.length > 30_000);
  assert.ok(preload.length > 500);
  assert.match(preload.toString("utf8"), /tapd:extract-bug-images/);
  assert.match(preload.toString("utf8"), /tapd:list-bug-images/);
  assert.match(preload.toString("utf8"), /tapd:get-bug-image/);
  assert.equal(template.subarray(0, 2).toString("ascii"), "PK");
});

function capturedItem({
  key = "20416981:Bug:1020416981164433540",
  id = "1020416981164433540",
  shortId = "164433540",
  type = "Bug",
  processedAt = "2026-10-12 10:50:00",
  title = "【S1】【运营活动】示例问题",
} = {}) {
  return {
    key,
    id,
    shortId,
    workspaceId: "20416981",
    workspaceName: "示例项目",
    type,
    typeLabel: type,
    title,
    status: "已解决",
    owner: "tester",
    processedAt,
    url: `https://tapd.tencent.com/tapd_fe/20416981/${type.toLowerCase()}/detail/${id}`,
  };
}

function capturedState(items, overrides = {}) {
  return {
    capture: {
      scope: {
        kind: "range",
        period: { start: "2026-10-12", end: "2026-10-18" },
      },
      id: "capture-1",
      capturedAt: "2026-10-18T12:00:00.000Z",
      account: "tester",
      total: items.length,
      loaded: items.length,
      complete: true,
      issues: [],
      items,
      groups: [],
    },
    overrides,
    budgets: {},
    settings: {
      person: "测试人员",
      supplier: "测试供应商",
      unit: "人日(默认)",
      testOrder: "否",
      content: "交互界面",
      width: 2560,
      height: 1440,
      method: "高模渲染",
      productionLevel: "",
      rules: [],
    },
    history: [],
    exports: [],
  };
}

test("Bug 图片范围按当前报表日期选择、包含排除项并按单号去重", () => {
  const bug = capturedItem();
  const duplicate = { ...bug, key: `${bug.key}:duplicate` };
  const story = capturedItem({
    key: "20416981:Story:1020416981164433541",
    id: "1020416981164433541",
    shortId: "164433541",
    type: "Story",
  });
  const state = capturedState([bug, duplicate, story], {
    [bug.key]: { included: false },
  });
  const tickets = selectBugImageTickets(state, {
    start: "2026-10-12",
    end: "2026-10-18",
  });
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].shortId, "164433540");
  assert.throws(
    () =>
      selectBugImageTickets(state, {
        start: "2026-10-01",
        end: "2026-10-18",
      }),
    /超出当前采集范围/,
  );
  assert.throws(
    () =>
      selectBugImageTickets(capturedState([story]), {
        start: "2026-10-12",
        end: "2026-10-18",
      }),
    /没有 Bug 单/,
  );
});

test("Bug 详情图片分类保留描述、评论和附件并排除头像与导航素材", () => {
  const base = {
    kind: "image",
    fileName: "截图.png",
    ownHints: "IMG screenshot",
    ancestorHints: "DIV bug-description rich-content",
    inMain: true,
    visible: true,
    width: 800,
    height: 600,
  };
  const candidates = normalizeBugImageCandidates(
    [
      { ...base, urls: ["/files/description.png"] },
      {
        ...base,
        urls: ["https://cdn.example.com/comment.jpg"],
        ancestorHints: "DIV comment activity",
        visible: false,
      },
      {
        ...base,
        kind: "attachment",
        urls: ["https://cdn.example.com/download?id=1"],
        ancestorHints: "DIV attachment-list",
      },
      {
        ...base,
        urls: ["https://cdn.example.com/avatar.png"],
        ownHints: "IMG user-avatar",
        width: 64,
        height: 64,
      },
      {
        ...base,
        urls: ["https://cdn.example.com/logo.png"],
        ancestorHints: "NAV global-header navbar",
      },
      {
        ...base,
        kind: "attachment",
        urls: ["https://tapd.tencent.com/static/file-image.svg"],
        fileName: "图片.svg",
        ancestorHints: "DIV attachment-list",
        width: 24,
        height: 24,
      },
    ],
    "https://tapd.tencent.com/tapd_fe/20416981/bug/detail/1",
  );
  assert.deepEqual(
    candidates.map((candidate) => candidate.source),
    ["描述", "评论", "附件"],
  );
  assert.equal(candidates[0].urls[0], "https://tapd.tencent.com/files/description.png");
});

test("Bug 图片预览只读取登记目录中的有效大图并返回安全缩略图", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ngr-tapd-preview-"));
  const period = { start: "2026-10-12", end: "2026-10-18" };
  const outputPath = path.join(
    temporaryRoot,
    "TAPD-Bug图片--2026-10-12至2026-10-18",
  );
  const ticketPath = path.join(outputPath, "164433540-示例问题");
  try {
    await mkdir(ticketPath, { recursive: true });
    await writeFile(
      path.join(ticketPath, "01-描述-截图.png"),
      await sharp({
        create: {
          width: 320,
          height: 180,
          channels: 4,
          background: { r: 22, g: 80, b: 140, alpha: 1 },
        },
      })
        .png()
        .toBuffer(),
    );
    await writeFile(
      path.join(ticketPath, "02-附件-图标.png"),
      await sharp({
        create: {
          width: 24,
          height: 24,
          channels: 4,
          background: { r: 20, g: 200, b: 190, alpha: 1 },
        },
      })
        .png()
        .toBuffer(),
    );
    await writeFile(path.join(ticketPath, "03-附件-图片.svg"), "<svg width=\"24\" height=\"24\"/>");
    const state = capturedState([capturedItem()]);
    state.exports = [
      {
        at: new Date().toISOString(),
        path: outputPath,
        kind: "bug-images",
        draft: false,
      },
    ];
    const groups = await listBugImagePreviews(state, period);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].bugId, "164433540");
    assert.equal(groups[0].images.length, 1);
    assert.equal(groups[0].images[0].source, "描述");
    assert.equal(groups[0].images[0].width, 320);
    assert.equal("absolutePath" in groups[0].images[0], false);
    const preview = await getBugImagePreview(state, {
      period,
      bugId: groups[0].bugId,
      imageId: groups[0].images[0].id,
    });
    assert.equal(preview.mimeType, "image/webp");
    assert.ok(preview.data instanceof ArrayBuffer);
    assert.ok(preview.data.byteLength > 0);
    await assert.rejects(
      () =>
        getBugImagePreview(state, {
          period,
          bugId: "164433540",
          imageId: "../outside",
        }),
      /图片标识无效/,
    );
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("Bug 图片导出按单号建目录、去重并记录部分失败", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ngr-tapd-images-"));
  const outputPath = path.join(temporaryRoot, "TAPD-Bug图片--2026-10-12至2026-10-18");
  const png = await sharp({
    create: {
      width: 4,
      height: 4,
      channels: 4,
      background: { r: 20, g: 80, b: 140, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  const candidates = [
    { source: "描述", urls: ["https://cdn.example.com/a"], fileName: "截图.png" },
    { source: "评论", urls: ["https://cdn.example.com/b"], fileName: "重复.png" },
    { source: "附件", urls: ["https://cdn.example.com/c"], fileName: "损坏.png" },
  ];
  const progress = [];
  try {
    const result = await extractBugImagesToDirectory({
      context: {},
      page: {},
      tickets: [
        {
          id: "1020416981164433540",
          shortId: "164433540",
          workspaceId: "20416981",
          title: "标题/包含非法字符",
          url: "https://tapd.tencent.com/tapd_fe/20416981/bug/detail/1020416981164433540",
        },
      ],
      outputPath,
      progress: (value) => progress.push(value),
      stopped: () => false,
      readCandidates: async () => candidates,
      downloadCandidate: async (candidate) => {
        if (candidate.source === "附件") throw new Error("HTTP 403");
        return {
          body: png,
          url: candidate.urls[0],
          format: "png",
          contentType: "image/png",
          fileName: "",
        };
      },
    });
    assert.equal(result.imageCount, 1);
    assert.equal(result.duplicateCount, 1);
    assert.equal(result.failedCount, 1);
    assert.equal(result.canceled, false);
    const entries = await readdir(outputPath);
    assert.ok(entries.some((entry) => entry.startsWith("164433540-")));
    const manifest = await readFile(path.join(outputPath, "提取清单.csv"), "utf8");
    assert.equal(manifest.charCodeAt(0), 0xfeff);
    assert.match(manifest, /成功/);
    assert.match(manifest, /重复/);
    assert.match(manifest, /HTTP 403/);
    assert.ok(progress.some((entry) => entry.phase === "extracting-images"));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("Bug 图片导出取消时保留清单、登录失效时记录原因且不覆盖旧目录", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ngr-tapd-images-stop-"));
  const period = { start: "2026-10-12", end: "2026-10-18" };
  const firstPath = unusedBugImageDirectory(temporaryRoot, period);
  const ticket = {
    id: "1020416981164433540",
    shortId: "164433540",
    workspaceId: "20416981",
    title: "登录测试",
    url: "https://tapd.tencent.com/tapd_fe/20416981/bug/detail/1020416981164433540",
  };
  try {
    const canceled = await extractBugImagesToDirectory({
      context: {},
      page: {},
      tickets: [ticket],
      outputPath: firstPath,
      progress() {},
      stopped: () => true,
      readCandidates: async () => [],
      downloadCandidate: async () => {
        throw new Error("不应下载");
      },
    });
    assert.equal(canceled.canceled, true);
    assert.equal((await readFile(path.join(firstPath, "提取清单.csv"), "utf8")).charCodeAt(0), 0xfeff);
    const secondPath = unusedBugImageDirectory(temporaryRoot, period);
    assert.notEqual(secondPath, firstPath);
    assert.match(secondPath, /\(2\)$/);
    const expiredPath = path.join(temporaryRoot, "expired");
    const expired = await extractBugImagesToDirectory({
      context: {},
      page: {},
      tickets: [ticket],
      outputPath: expiredPath,
      progress() {},
      stopped: () => false,
      readCandidates: async () => {
        throw new Error("TAPD 登录已失效，请重新登录后再试");
      },
      downloadCandidate: async () => {
        throw new Error("不应下载");
      },
    });
    assert.equal(expired.failedCount, 1);
    assert.match(expired.message, /登录已失效/);
    assert.match(await readFile(path.join(expiredPath, "提取清单.csv"), "utf8"), /登录已失效/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("Bug 图片地址拒绝非 HTTPS、本机和内网目标", async () => {
  await assert.rejects(() => assertSafeImageUrl("http://tapd.tencent.com/a.png"), /HTTPS/);
  await assert.rejects(() => assertSafeImageUrl("https://127.0.0.1/a.png"), /内网/);
  await assert.rejects(() => assertSafeImageUrl("https://192.168.1.10/a.png"), /内网/);
});

test("周报按日期汇总且每天只输出一次日期和总人天", () => {
  const report = {
    items: [],
    issues: [],
    includedCount: 3,
    dayCount: 1,
    totalUnits: 100,
    days: [{ date: "2026-10-12", budget: 100, allocated: 100 }],
    entries: [
      {
        key: "a",
        sourceKeys: ["a"],
        title: "第一项",
        category: "运营活动",
        level: "S1",
        dates: ["2026-10-12"],
        units: 34,
        allocations: { "2026-10-12": 34 },
      },
      {
        key: "b",
        sourceKeys: ["b"],
        title: "第二项",
        category: "商业化",
        level: "S2",
        dates: ["2026-10-12"],
        units: 33,
        allocations: { "2026-10-12": 33 },
      },
      {
        key: "c",
        sourceKeys: ["c"],
        title: "第三项",
        category: "运营活动",
        level: "S2",
        dates: ["2026-10-12"],
        units: 33,
        allocations: { "2026-10-12": 33 },
      },
    ],
  };
  const text = weeklyText(report);
  assert.equal((text.match(/10\/12/g) ?? []).length, 1);
  assert.equal(
    text,
    "10/12（S1/S2）1人天\n（S1）【运营活动】第一项\n（S2）【商业化】第二项\n（S2）【运营活动】第三项",
  );
  for (const includeDate of [false, true]) {
    for (const includeEffort of [false, true]) {
      const options = { includeDate, includeEffort };
      const lines = weeklyText(report, false, options).split("\n");
      assert.equal(lines[0], "10/12（S1/S2）1人天");
      assert.equal(lines[1], `${includeDate ? "10/12" : ""}（S1）${includeEffort ? "0.34人天" : ""}【运营活动】第一项`);
      assert.equal(lines[2], `${includeDate ? "10/12" : ""}（S2）${includeEffort ? "0.33人天" : ""}【商业化】第二项`);
      assert.ok(weeklyHtml(report, false, options).includes(lines.join("<br>")));
    }
  }
  // A merged entry's total must not be repeated on each day.
  report.days.push({ date: "2026-10-13", budget: 100, allocated: 100 });
  report.entries[0].allocations["2026-10-13"] = 100;
  report.entries[0].units = 134;
  const merged = weeklyText(report, true, { includeDate: true, includeEffort: true });
  assert.match(merged, /10\/13（S1）1人天【运营活动】第一项/);
  assert.doesNotMatch(merged, /1\.34人天/);
});

test("周报 TXT 和 Markdown 导出采用已保存的正文选项", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ngr-weekly-options-"));
  try {
    const state = capturedState([capturedItem()]);
    state.settings.weeklyContent = { includeDate: true, includeEffort: true };
    const period = { start: "2026-10-12", end: "2026-10-18" };
    for (const kind of ["txt", "md"]) {
      const output = path.join(temporaryRoot, `weekly.${kind}`);
      await writeExport(output, kind, state, period, false, "");
      assert.match(await readFile(output, "utf8"), /10\/12（S1）1人天【运营活动】示例问题/);
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("月报附图只选本次报表纳入的 Bug 图片，跳过排除项和视频", () => {
  const first = capturedItem();
  const excluded = capturedItem({ key: "excluded", id: "1020416981164433542", shortId: "164433542" });
  const state = capturedState([first, excluded], { excluded: { included: false } });
  const media = [
    { bugId: first.shortId, title: "第一单", items: [
      { id: "image-1", kind: "image", source: "描述", fileName: "截图.png", width: 800, height: 600 },
      { id: "video-1", kind: "video", source: "附件", fileName: "录屏.mp4", width: 800, height: 600 },
    ] },
    { bugId: excluded.shortId, title: "排除单", items: [
      { id: "image-2", kind: "image", source: "描述", fileName: "排除.png", width: 800, height: 600 },
    ] },
  ];
  const selected = reportRuntime.selectReportBugImages?.(state, { start: "2026-10-12", end: "2026-10-18" }, media);
  assert.deepEqual(selected, [{
    bugId: first.shortId, mediaId: "image-1", title: "示例问题", source: "描述",
    fileName: "截图.png", width: 800, height: 600, url: first.url,
  }]);
});

test("月报 Excel 可将 PNG 和 WebP 写成原生单元格图片并保留原表", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ngr-monthly-images-"));
  try {
    const source = path.join(temporaryRoot, "截图.png");
    const webpSource = path.join(temporaryRoot, "截图.webp");
    const output = path.join(temporaryRoot, "月报.xlsx");
    await sharp({ create: { width: 900, height: 600, channels: 3, background: "red" } }).png().toFile(source);
    await sharp({ create: { width: 500, height: 800, channels: 3, background: "green" } }).webp().toFile(webpSource);
    const state = capturedState([capturedItem()]);
    await writeExport(output, "xlsx", state, { start: "2026-10-12", end: "2026-10-18" }, false,
      path.join(projectRoot, "app/tapd-report/monthly-template.xlsx"), [
        { bugId: "164433540", title: "示例问题", source: "描述", fileName: "截图.png", width: 900, height: 600,
          url: "https://tapd.tencent.com/tapd_fe/20416981/bug/detail/1020416981164433540", absolutePath: source },
        { bugId: "164433540", title: "示例问题", source: "附件", fileName: "截图.webp", width: 500, height: 800,
          url: "https://tapd.tencent.com/tapd_fe/20416981/bug/detail/1020416981164433540", absolutePath: webpSource },
      ]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(output);
    assert.equal(workbook.worksheets[0].getCell("A2").value.toString().includes("示例问题"), true);
    assert.equal(workbook.worksheets.length, 1);
    const parts = unzipSync(await readFile(output));
    assert.equal((await sharp(parts["xl/media/image1.jpeg"]).metadata()).width, 900);
    assert.equal((await sharp(parts["xl/media/image2.jpeg"]).metadata()).width, 500);
    assert.match(strFromU8(parts["xl/metadata.xml"]), /<valueMetadata count="2">/);
  } finally { await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test("TAPD 子窗口只接受自身主框架请求并清理 IPC", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ngr-tapd-integration-"));
  const previousE2eRoot = process.env.NGR_E2E_USER_DATA;
  process.env.NGR_E2E_USER_DATA = path.join(temporaryRoot, "UserData");
  const handlers = new Map();
  const ipcMain = {
    handle(channel, handler) { handlers.set(channel, handler); },
    removeHandler(channel) { handlers.delete(channel); },
  };
  const created = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.destroyed = false;
      this.events = new Map();
      this.webContents = {
        id: 51,
        mainFrame: { routingId: 7, url: "" },
        send() {},
        getURL: () => this.webContents.mainFrame.url,
      };
      created.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    once(name, callback) { this.events.set(name, callback); }
    on(name, callback) { this.events.set(name, callback); }
    show() {}
    focus() {}
    restore() {}
    destroy() {
      this.destroyed = true;
      this.events.get("closed")?.();
    }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      this.events.get("ready-to-show")?.();
    }
  }
  const app = {
    getPath(name) {
      const paths = {
        appData: path.join(temporaryRoot, "Roaming"),
        userData: path.join(temporaryRoot, "UserData"),
        documents: path.join(temporaryRoot, "Documents"),
      };
      return paths[name];
    },
  };
  const mainWindow = { isDestroyed: () => false };
  const service = new TapdReportWindowService({
    app,
    BrowserWindow: FakeWindow,
    clipboard: { write() {}, writeText() {} },
    dialog: {
      async showMessageBox() { return { response: 1 }; },
      async showSaveDialog() { return { canceled: false, filePath: path.join(temporaryRoot, "带图月报.xlsx") }; },
    },
    ipcMain,
    shell: {},
    createWindowOptions: (preload) => ({ webPreferences: { preload } }),
    hardenWindow() {},
    getMainWindow: () => mainWindow,
    preloadPath: path.join(projectRoot, "desktop/preload/tapd-report.cjs"),
    pageUrl: "ngr-assetpilot://app/tapd-report/index.html",
    templatePath: path.join(projectRoot, "app/tapd-report/monthly-template.xlsx"),
  });
  try {
    assert.equal(handlers.size, 18);
    assert.equal(handlers.has("tapd:extract-bug-images"), true);
    assert.equal(handlers.has("tapd:list-bug-images"), true);
    assert.equal(handlers.has("tapd:get-bug-image"), true);
    assert.deepEqual(await service.open(), { opened: true });
    assert.equal(created.length, 1);
    const child = created[0];
    const trustedEvent = { sender: child.webContents, senderFrame: child.webContents.mainFrame };
    const state = await handlers.get("tapd:load")(trustedEvent);
    assert.equal(state.capture, null);
    const cleared = await handlers.get("tapd:clear-all-data")(trustedEvent);
    assert.equal(cleared.capture, null);
    assert.deepEqual(cleared.history, []);
    assert.deepEqual(cleared.exports, []);
    service.store.close();
    const reportState = capturedState([capturedItem()]);
    service.store = {
      load: () => reportState,
      recordExport: (filePath, kind, draft) => reportState.exports.push({ path: filePath, kind, draft, at: "2026-10-18" }),
      close() {},
    };
    const exportRequest = { kind: "xlsx", period: { start: "2026-10-12", end: "2026-10-18" }, draft: false, includeBugImages: true };
    let fetched = 0;
    let temporaryImages;
    service.collector.extractBugImages = async (tickets, output, options) => {
      fetched++;
      temporaryImages = output;
      assert.equal(options.imagesOnly, true);
      assert.equal(options.account, reportState.capture.account);
      const folder = path.join(output, `${tickets[0].storageId}-示例问题`);
      await mkdir(folder, { recursive: true });
      await sharp({ create: { width: 900, height: 600, channels: 3, background: "blue" } })
        .png().toFile(path.join(folder, "01-描述-截图.png"));
      return { failedCount: 0, canceled: false };
    };
    const automatic = await handlers.get("tapd:export")(trustedEvent, exportRequest);
    assert.equal(fetched, 1);
    assert.match(strFromU8(unzipSync(await readFile(automatic))["xl/worksheets/sheet1.xml"]), /<c r="M2"[^>]* vm="1"/);
    await assert.rejects(() => readdir(temporaryImages), { code: "ENOENT" });
    const mediaRoot = path.join(temporaryRoot, "TAPD-Bug媒体--2026-10-12至2026-10-18");
    const ticketFolder = path.join(mediaRoot, "164433540-示例问题");
    await mkdir(ticketFolder, { recursive: true });
    await sharp({ create: { width: 900, height: 600, channels: 3, background: "blue" } }).png()
      .toFile(path.join(ticketFolder, "01-描述-截图.png"));
    reportState.exports.push({ path: mediaRoot, kind: "bug-media", draft: false, at: "2026-10-18" });
    const exported = await handlers.get("tapd:export")(trustedEvent, exportRequest);
    assert.equal(fetched, 1);
    assert.match(strFromU8(unzipSync(await readFile(exported))["xl/worksheets/sheet1.xml"]), /<c r="M2"[^>]* vm="1"/);
    await assert.rejects(
      () => handlers.get("tapd:load")({ sender: child.webContents, senderFrame: { routingId: 8, url: child.webContents.mainFrame.url } }),
      /不受信任/,
    );
  } finally {
    await service.dispose();
    if (previousE2eRoot === undefined) delete process.env.NGR_E2E_USER_DATA;
    else process.env.NGR_E2E_USER_DATA = previousE2eRoot;
    await rm(temporaryRoot, { recursive: true, force: true });
  }
  assert.equal(handlers.size, 0);
});

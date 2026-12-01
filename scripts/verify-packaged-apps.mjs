import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import releasePolicyFor from "../build/release-policy.cjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runRoot = path.join(projectRoot, ".local/tmp", `packaged-smoke-${Date.now()}`);
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
const allTargets = [
  { edition: "prod", product: "NGR AssetPilot", executable: "NGR AssetPilot.exe", artifact: null, badge: null },
  { edition: "dev", product: "NGR AssetPilot Dev", executable: "NGR AssetPilot Dev.exe", artifact: `NGR-AssetPilot-Dev-${packageJson.version}-portable-x64.exe`, badge: "DEV 开发版" },
  { edition: "test", product: "NGR AssetPilot Test", executable: "NGR AssetPilot Test.exe", artifact: `NGR-AssetPilot-Test-${packageJson.version}-portable-x64.exe`, badge: "TEST 测试版" },
];
const requestedEdition = process.argv[2];
const targets = requestedEdition ? allTargets.filter(({ edition }) => edition === requestedEdition) : allTargets;
assert.ok(targets.length > 0, "请指定 prod、dev 或 test");

async function verifyTarget(target) {
  const executablePath = path.join(projectRoot, ".local/artifacts", target.edition, "win-unpacked", target.executable);
  const userDataPath = path.join(runRoot, target.edition, "UserData");
  assert.equal(fs.existsSync(executablePath), true, `缺少 ${target.product} 可执行文件`);
  fs.mkdirSync(userDataPath, { recursive: true });
  const electronApp = await electron.launch({
    executablePath,
    env: { ...process.env, NGR_E2E_USER_DATA: userDataPath, ELECTRON_ENABLE_LOGGING: "0" },
    timeout: 60_000,
  });
  try {
    // Wait for the renderer before evaluating the main process. On fresh
    // Windows runners the packaged app can still be completing startup, and
    // an immediate main-process evaluation may lose its Playwright promise.
    const window = await electronApp.firstWindow({ timeout: 60_000 });
    const appInfo = await electronApp.evaluate(({ app }) => ({ name: app.getName(), userData: app.getPath("userData") }));
    assert.equal(appInfo.name, target.product);
    assert.equal(path.resolve(appInfo.userData), path.resolve(userDataPath));
    await window.waitForFunction(() => Boolean(
      window.ngrDesktop?.environment && document.querySelector("#apiSettingsView > .settings-tabs"),
    ));
    if (target.badge) {
      await window.waitForFunction(
        (expected) => document.querySelector("#editionBadge")?.textContent?.includes(expected),
        target.badge.split(" ")[0],
      );
    }
    const state = await window.evaluate(async () => ({
      info: await window.ngrDesktop.environment.getInfo(),
      credentials: await window.ngrDesktop.credentials.getStatus(),
      model: await window.ngrDesktop.localImageSearch.getModelStatus(),
      offlineTranslationStatus: await window.ngrDesktop.offlineTranslation.getStatus(),
      apiSettingsPlacement: {
        aiInApi: document.querySelector("#apiSettingsView")?.contains(document.querySelector(".ai-panel")),
        translationInApi: document.querySelector("#apiSettingsView")?.contains(document.querySelector("#translatorSettings")),
        translatorGearExists: Boolean(document.querySelector("#translatorSettingsToggle")),
      },
      badge: document.querySelector("#editionBadge")?.textContent,
      badgeHidden: document.querySelector("#editionBadge")?.classList.contains("hidden"),
      appVersionTexts: [...document.querySelectorAll("[data-app-version]")].map((node) => node.textContent),
      title: document.title,
      nodeRequireType: typeof window.require,
    }));
    assert.equal(state.info.edition, target.edition);
    assert.equal(state.info.distribution, "installer");
    assert.equal(state.info.updaterEnabled, target.edition === "prod");
    assert.equal(state.info.updaterChannel, target.edition === "prod" ? "latest" : target.edition);
    assert.ok(state.appVersionTexts.length > 0);
    assert.deepEqual([...new Set(state.appVersionTexts)], [`V${packageJson.version}`]);
    if (target.badge) {
      assert.match(state.badge, new RegExp(target.badge));
      assert.equal(state.badgeHidden, false);
    } else {
      assert.equal(state.badge, "");
      assert.equal(state.badgeHidden, true);
    }
    assert.match(state.title, new RegExp(target.product));
    assert.equal(state.nodeRequireType, "undefined");
    await window.locator("#moreFeaturesEntry").click();
    await window.locator("#figmaVariantsEntry").click();
    await window.locator("#figmaGuideInstallTab").waitFor({ state: "visible" });
    assert.equal(await window.locator("#figmaVariantsInstallTutorial").isVisible(), true);
    assert.equal(await window.locator("#figmaVariantsTutorial").isVisible(), false);
    await window.waitForFunction(() => {
      const logo = document.querySelector('[data-guide-chapter="install"] .bili-brand img');
      return logo?.complete && logo.naturalWidth > 0;
    });
    await window.locator("#figmaGuideUseTab").click();
    assert.equal(await window.locator("#figmaVariantsTutorial").isVisible(), true);
    assert.equal(await window.locator("#figmaVariantsInstallTutorial").isVisible(), false);
    await window.screenshot({ path: path.join(projectRoot, ".local/artifacts", target.edition, "figma-tutorial-verification.png") });
    await window.locator("#figmaGuideHelpTab").click();
    assert.equal(await window.locator(".figma-guide-video:visible").count(), 0);
    await window.locator("#figmaGuideInstallTab").click();
    await window.locator('[data-guide-image="download.png"]').click();
    assert.equal(await window.locator("#figmaGuideImageDialog").isVisible(), true);
    await window.waitForFunction(() => document.querySelector("#figmaGuideImage")?.naturalWidth > 0);
    await window.keyboard.press("Escape");
    assert.equal(await window.locator("#figmaGuideImageDialog").isVisible(), false);
    await window.keyboard.press("Escape");
    assert.equal(await window.locator("#figmaVariantsDialog").isVisible(), false);
    const tapdWindowPromise = electronApp.waitForEvent("window");
    await window.locator("#moreFeaturesEntry").click();
    await window.locator("#tapdReportEntry").click();
    const tapdWindow = await tapdWindowPromise;
    await tapdWindow.waitForLoadState("domcontentloaded");
    await tapdWindow.waitForFunction(() => Boolean(window.tapd?.load));
    const toolbar = tapdWindow.locator(".period-toolbar");
    await toolbar.getByRole("button", { name: "抓取所选日期", exact: true }).waitFor();
    assert.match(await tapdWindow.title(), /TAPD 周报／月报/);
    await toolbar.locator(".period-menu summary").click();
    await toolbar.getByRole("button", { name: "上周", exact: true }).click();
    await toolbar.locator("summary").getByText("更多", { exact: true }).click();
    for (const name of ["登录 TAPD", "提取 Bug 图片和视频", "清除所有数据"]) {
      assert.equal(await toolbar.getByRole("button", { name, exact: true }).isVisible(), true);
    }
    await toolbar.getByRole("button", { name: "月报", exact: true }).click();
    assert.equal(await toolbar.getByRole("button", { name: "下载月报 Excel", exact: true }).isVisible(), true);
    await toolbar.getByRole("button", { name: "周报", exact: true }).click();
    const weeklyDate = tapdWindow.getByRole("checkbox", { name: "正文添加日期" });
    const weeklyEffort = tapdWindow.getByRole("checkbox", { name: "正文添加人天" });
    assert.equal(await weeklyDate.isChecked(), false);
    assert.equal(await weeklyEffort.isChecked(), false);
    await weeklyDate.check();
    await weeklyEffort.check();
    await tapdWindow.waitForFunction(async () => (await window.tapd.load()).settings.weeklyContent?.includeEffort === true);
    await tapdWindow.reload();
    await tapdWindow.waitForFunction(() => document.querySelector('[aria-label="正文添加人天"]')?.checked);
    assert.equal(await weeklyDate.isChecked(), true);
    assert.equal(await weeklyEffort.isChecked(), true);
    await tapdWindow.screenshot({ path: path.join(projectRoot, ".local/artifacts", target.edition, "weekly-content-verification.png"), fullPage: true });
    await tapdWindow.close();
    if (target.edition === "prod" && !releasePolicyFor(packageJson.version).offlineTranslationOnly) {
      const cloud = await window.evaluate(async () => {
        const response = await window.NgrDesktopBridge.requestProvider("baidu-cfc", "translate", {
          q: "云翻译已恢复", from: "zh", to: "en",
        }, { timeoutMs: 30000 });
        const data = await response.json();
        return { status: response.status, translated: data.trans_result?.map((item) => item.dst).join(" ") };
      });
      assert.equal(cloud.status, 200);
      assert.match(cloud.translated, /cloud translation/i);
      process.stdout.write(`${JSON.stringify({ packagedCloudTranslation: cloud })}\n`);
    }
    const awakeInitial = await window.evaluate(() => window.ngrDesktop.keepAwake.getState());
    assert.equal(awakeInitial.enabled, false);
    try {
      await window.evaluate(() => window.ngrDesktop.keepAwake.setSettings({ enabled: true, mode: "combined" }));
      await window.waitForFunction(async () => {
        const awake = await window.ngrDesktop.keepAwake.getState();
        return awake.systemActive && awake.mouseState === "running";
      }, undefined, { timeout: 20_000 });
      await window.waitForFunction(() => document.querySelector("#generalSettingsView .settings-tabs"));
      await window.locator("#rulesEntry").click();
      await window.waitForFunction(() => document.getElementById("keepAwakeStatus").textContent.includes("待命"));
      await window.screenshot({ path: path.join(projectRoot, ".local/artifacts", target.edition, "keep-awake-verification.png") });
    } finally {
      const stopped = await window.evaluate(() => window.ngrDesktop.keepAwake.setSettings({ enabled: false, mode: "system" }));
      assert.equal(stopped.systemActive, false);
      assert.equal(stopped.mouseState, "stopped");
    }
    assert.equal(state.credentials.available, true);
    assert.equal(state.credentials.configured, false);
    assert.equal(typeof state.model.ready, "boolean");
    assert.equal(state.offlineTranslationStatus.ready, false, "隔离的基础包不应预装离线翻译推理组件");
    await assert.rejects(
      window.evaluate(() => window.ngrDesktop.offlineTranslation.translate({ text: "下载按钮", from: "zh", to: "en" })),
      /onnxruntime-node-1\.30\.0\.tgz/,
    );
    assert.deepEqual(state.apiSettingsPlacement, {
      aiInApi: true,
      translationInApi: true,
      translatorGearExists: false,
    });

    let portableBytes = null;
    if (target.artifact) {
      const portablePath = path.join(projectRoot, ".local/artifacts", target.edition, target.artifact);
      const portableStats = fs.statSync(portablePath);
      assert.ok(portableStats.size > 10 * 1024 * 1024, `${target.product} 便携包大小异常`);
      portableBytes = portableStats.size;
    }

    if (target.edition === "prod") {
      const resourcesPath = path.join(projectRoot, ".local/artifacts", "prod", "win-unpacked", "resources");
      const appUpdate = fs.readFileSync(path.join(resourcesPath, "app-update.yml"), "utf8");
      assert.match(appUpdate, /^provider:\s*github$/m);
      assert.match(appUpdate, /^owner:\s*['\"]?907609732['\"]?$/m);
      assert.match(appUpdate, /^repo:\s*NGR-AssetPilot-App$/m);
      assert.match(appUpdate, /^channel:\s*latest$/m);

      const latestPath = path.join(projectRoot, ".local/artifacts", "prod", "latest.yml");
      const latest = fs.readFileSync(latestPath, "utf8");
      const installerName = `NGR-AssetPilot-${packageJson.version}-Setup-x64.exe`;
      const installerPath = path.join(projectRoot, ".local/artifacts", "prod", installerName);
      const installerSize = fs.statSync(installerPath).size;
      const installerSha512 = crypto.createHash("sha512").update(fs.readFileSync(installerPath)).digest("base64");
      assert.match(latest, new RegExp(`^version:\\s*${packageJson.version.replaceAll(".", "\\.")}$`, "m"));
      assert.match(latest, new RegExp(`^path:\\s*${installerName.replaceAll(".", "\\.")}$`, "m"));
      assert.match(latest, new RegExp(`^\\s*size:\\s*${installerSize}$`, "m"));
      assert.ok(latest.includes(`sha512: ${installerSha512}`));
      assert.equal(fs.existsSync(`${installerPath}.blockmap`), true);
    }
    process.stdout.write(`${JSON.stringify({ edition: target.edition, product: target.product, packagedSmoke: true, portableBytes })}\n`);
  } finally {
    await electronApp.close();
  }
}

try {
  for (const target of targets) await verifyTarget(target);
} finally {
  fs.rmSync(runRoot, { recursive: true, force: true });
}

process.stdout.write("PACKAGED_SMOKE_OK\n");

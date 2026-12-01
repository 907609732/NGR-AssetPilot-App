import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { _electron as electron } from "playwright";

test("教程按当前功能打开，命名与检测视频独占，主页提供目录并正确释放播放器", { timeout: 90_000 }, async () => {
  const root = path.resolve(import.meta.dirname, "..");
  fs.mkdirSync(path.join(root, ".local/tmp"), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, ".local/tmp", "tutorial-context-"));
  const evidence = path.join(root, ".local/artifacts", "tutorial-center");
  fs.mkdirSync(evidence, { recursive: true });
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const app = await electron.launch({ args: [path.join(root, "desktop/main/index.mjs")], cwd: root,
    env: { ...process.env, NGR_E2E_USER_DATA: path.join(dir, "UserData"), ELECTRON_ENABLE_LOGGING: "0" } });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => window.NgrTutorialCenter?.modules?.length >= 11);
    const moduleCount = await page.evaluate(() => window.NgrTutorialCenter.modules.length);
    // This controlled frame verifies CSP, sandbox and lifecycle without claiming live Bilibili playback.
    await page.route("https://player.bilibili.com/player.html?**", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><title>Player fixture</title><p id="player-fixture">Controlled player content</p>' }));
    await page.locator("#tutorialCenterEntry").click();
    assert.equal(await page.locator(".tutorial-center-layout.is-directory").isVisible(), true);
    assert.equal(await page.locator(".tutorial-center-nav-item").count(), moduleCount);
    assert.equal(await page.locator("#tutorialCenterContent").isVisible(), false);
    assert.equal(await page.locator("#tutorialCenterOverlay iframe").count(), 0);
    assert.equal(await page.locator("#tutorialCenterVersion").innerText(), `适用于 V${version}`);
    await page.screenshot({ path: path.join(evidence, "directory-20261026.png") });

    assert.equal(await page.locator('[data-tutorial-module="naming"] .tutorial-card-kind').getAttribute("data-has-video"), "true");
    await page.locator('[data-tutorial-module="naming"]').click();
    assert.equal(await page.locator("#tutorialCenterContent").getAttribute("data-module-id"), "naming");
    assert.equal(await page.locator(".tutorial-video-external").getAttribute("href"), "https://www.bilibili.com/video/BV1mAxg63En7/");
    assert.equal(await page.locator(".tutorial-video-poster-label").innerText(), "播放 开始命名视频教程");
    assert.match(await page.locator("#tutorialCenterStatus").innerText(), /视频 \+ 操作步骤/);
    assert.doesNotMatch(await page.locator("#tutorialCenterContent").innerText(), /UI切图检测/);
    await page.screenshot({ path: path.join(evidence, "naming-20261027.png") });
    await page.locator(".tutorial-video-poster").click();
    assert.equal(await page.locator(".tutorial-video-player iframe").getAttribute("src"), "https://player.bilibili.com/player.html?bvid=BV1mAxg63En7&page=1&autoplay=1");
    await page.locator("#tutorialCenterBack").click();
    assert.equal(await page.locator("#tutorialCenterOverlay iframe").count(), 0);

    await page.locator('[data-tutorial-module="detection"]').click();
    assert.equal(await page.locator("#tutorialCenterContent").getAttribute("data-module-id"), "detection");
    assert.equal(await page.locator("#tutorialCenterNav").isVisible(), false);
    assert.equal(await page.locator(".tutorial-video").count(), 1);
    assert.equal(await page.locator(".tutorial-video-external").getAttribute("href"), "https://www.bilibili.com/video/BV1vyn96eELU/");
    assert.equal(await page.locator(".tutorial-slide-controls .counter").innerText(), "1 / 10");
    await page.screenshot({ path: path.join(evidence, "detection-20261026.png") });
    await page.locator(".tutorial-slide-controls .next").click();
    assert.equal(await page.locator(".tutorial-slide-controls .counter").innerText(), "2 / 10");
    await page.waitForFunction(() => document.querySelector(".tutorial-slide-image img")?.naturalWidth > 0);
    await page.locator(".tutorial-slide-image").click();
    assert.equal(await page.locator("#tutorialCenterImageDialog").isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#tutorialCenterImageDialog").isVisible(), false);
    assert.equal(await page.locator("#tutorialCenterOverlay").isVisible(), true);
    await page.locator(".tutorial-video-poster").click();
    const frame = page.locator(".tutorial-video-player iframe");
    assert.equal(await frame.getAttribute("src"), "https://player.bilibili.com/player.html?bvid=BV1vyn96eELU&page=1&autoplay=1");
    assert.equal(await frame.getAttribute("sandbox"), "allow-scripts allow-same-origin allow-presentation");
    await page.frameLocator(".tutorial-video-player iframe").locator("#player-fixture").waitFor();
    assert.equal(await frame.contentFrame().locator("body").evaluate(() => typeof window.ngrDesktop), "undefined");
    await page.locator("#tutorialCenterBack").click();
    assert.equal(await page.locator("#tutorialCenterOverlay iframe").count(), 0);
    assert.equal(await page.locator(".tutorial-center-layout.is-directory").isVisible(), true);
    await page.locator("#tutorialCenterClose").click();

    // Every entry resolves afresh; a previously selected module must not leak into another feature.
    for (const [view, module] of Object.entries({ work: "naming", detect: "detection", detectionSettings: "detection", localImageSearch: "local-search", localImageSearchSettings: "local-search", rules: "rules", apiSettings: "api", generalSettings: "settings-data", dailyReport: "daily-report", featureTest: "feature-tests" })) {
      await page.evaluate((name) => window.NgrTutorialActions.showView(name), view);
      if (await page.locator("#localSearchGuideOverlay").isVisible()) await page.locator("#localSearchGuideClose").click();
      await page.locator("#tutorialCenterEntry").click();
      assert.equal(await page.locator("#tutorialCenterContent").getAttribute("data-module-id"), module);
      assert.equal(await page.locator("#tutorialCenterNav").isVisible(), false);
      assert.equal(await page.locator(".tutorial-video").count(), ["naming", "detection"].includes(module) ? 1 : 0);
      if (module === "naming") assert.equal(await page.locator(".tutorial-video-external").getAttribute("href"), "https://www.bilibili.com/video/BV1mAxg63En7/");
      await page.locator("#tutorialCenterClose").click();
      assert.equal(await page.locator("#tutorialCenterOverlay iframe").count(), 0);
    }
    await page.evaluate(() => window.NgrTutorialActions.showView("home"));
    await page.locator("#tutorialCenterEntry").click();
    assert.equal(await page.locator(".tutorial-center-layout.is-directory").isVisible(), true);
    await page.locator("#tutorialCenterSearch").fill("鼠标微动");
    assert.equal(await page.locator(".tutorial-center-nav-item").count(), 1);
    assert.equal(await page.locator("#tutorialCenterContent").isVisible(), false);
    await page.locator('[data-tutorial-module="settings-data"]').click();
    assert.match(await page.locator("#tutorialCenterContent").innerText(), /双重保活/);
    await page.locator("#tutorialCenterBack").click();
    await page.locator("#tutorialCenterSearch").fill("");
    await page.locator("#tutorialCenterQuickTour").click();
    await page.locator("#guideOverlay").waitFor({ state: "visible" });
    await page.locator("#guideClose").click();
    await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.unmaximize(); win.setSize(1100, 700); });
    await page.locator("#tutorialCenterEntry").click();
    await page.waitForFunction(() => innerWidth <= 1100 && innerHeight <= 700);
    const dialog = await page.locator(".tutorial-center-dialog").boundingBox();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.ok(dialog.x >= 0 && dialog.y >= 0);
    assert.ok(dialog.x + dialog.width <= viewport.width + 1 && dialog.y + dialog.height <= viewport.height + 1);
    await page.screenshot({ path: path.join(evidence, "directory-small-20261026.png") });
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#tutorialCenterOverlay").isHidden(), true);
  } finally { await app.close(); }
});

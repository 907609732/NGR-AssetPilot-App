import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { _electron as electron } from 'playwright';

test('真实 Electron 设置显示日活开关，源码验收不向正式统计发送数据', { timeout: 60000 }, async () => {
  const root = path.resolve(import.meta.dirname, '..');
  fs.mkdirSync(path.join(root, '.local/tmp'), { recursive: true });
  const temporary = fs.mkdtempSync(path.join(root, '.local/tmp', 'daily-active-electron-'));
  const app = await electron.launch({ args: [path.join(root, 'desktop/main/index.mjs')], cwd: root,
    env: { ...process.env, NGR_E2E_USER_DATA: path.join(temporary, 'user-data'), ELECTRON_ENABLE_LOGGING: '0' } });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => typeof window.ngrDesktop?.dailyActive?.getState === 'function' && Boolean(window.NgrTutorialActions));
    await page.evaluate(() => window.NgrTutorialActions.showView('generalSettings'));
    await page.waitForFunction(() => document.querySelector('#dailyActiveStatus')?.textContent.includes('开发版和测试环境'));
    const state = await page.evaluate(() => window.ngrDesktop.dailyActive.getState());
    assert.equal(state.supported, false);
    assert.equal(state.configured, true);
    assert.equal(state.pendingDays, 0);
    assert.equal(state.lastReportedDay, null);
    assert.equal(await page.locator('#dailyActiveEnabled').isDisabled(), true);
    assert.deepEqual(Object.keys(state).sort(), ['configured', 'enabled', 'lastReportedDay', 'pendingDays', 'status', 'supported']);
    const saved = JSON.parse(fs.readFileSync(path.join(temporary, 'user-data', 'daily-active.json'), 'utf8'));
    assert.equal(saved.records.length, 0);
    const evidence = path.join(root, '.local/artifacts', 'daily-active');
    fs.mkdirSync(evidence, { recursive: true });
    await page.locator('#dailyActiveEnabled').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(evidence, 'settings-20261027.png') });
  } finally { await app.close(); }
});

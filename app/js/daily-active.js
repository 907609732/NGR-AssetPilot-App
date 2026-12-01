(() => {
  const toggle = document.getElementById("dailyActiveEnabled");
  const status = document.getElementById("dailyActiveStatus");
  if (!toggle || !status) return;
  const api = window.ngrDesktop?.dailyActive;
  if (!api) {
    status.textContent = "当前环境不参与匿名日活统计。";
    return;
  }
  let busy = false;

  function render(state) {
    toggle.checked = state.enabled === true;
    toggle.disabled = state.supported !== true;
    if (!state.supported) status.textContent = "开发版和测试环境不参与日活统计。";
    else if (!state.enabled) status.textContent = "已关闭 · 不再发送日活统计，待发送记录已清除。";
    else if (!state.configured) status.textContent = "统计服务尚未配置。";
    else if (state.status === "unavailable") status.textContent = "统计暂不可用，请检查本地数据目录后重启软件。";
    else if (state.pendingDays > 0) status.textContent = `有 ${state.pendingDays} 天的统计待发送，联网后自动重试。`;
    else if (state.lastReportedDay) status.textContent = `已开启 · 最近一次统计日期：${state.lastReportedDay}（北京时间）。`;
    else status.textContent = "已开启 · 实际打开软件后，每天最多统计一次。";
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try { render(await api.getState()); }
    catch {
      toggle.disabled = true;
      status.textContent = "统计设置读取失败，请重新打开设置。";
    } finally { busy = false; }
  }

  toggle.addEventListener("change", async () => {
    if (busy) return;
    busy = true;
    toggle.disabled = true;
    try { render(await api.setSettings({ enabled: toggle.checked })); }
    catch {
      try { render(await api.getState()); } catch { toggle.disabled = true; }
      status.textContent = "统计设置未保存，请重试。";
    } finally { busy = false; }
  });

  window.addEventListener("focus", refresh);
  const panel = document.getElementById("generalSettingsView");
  if (panel && typeof MutationObserver === "function") {
    new MutationObserver(() => {
      if (panel.classList.contains("active")) void refresh();
    }).observe(panel, { attributes: true, attributeFilter: ["class"] });
  }
  void refresh();
})();

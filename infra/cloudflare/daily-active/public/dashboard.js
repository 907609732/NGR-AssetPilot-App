(() => {
  const $ = (id) => document.getElementById(id);
  let token = '';
  let snapshot = null;
  let busy = false;
  const number = (value) => Number(value || 0).toLocaleString('zh-CN');
  async function load() {
    if (busy) return;
    busy = true;
    $('login-button').disabled = true;
    $('refresh').disabled = true;
    $('days').disabled = true;
    $('stats-status').textContent = '正在读取统计…';
    $('login-status').textContent = '';
    try {
      const response = await fetch(`/v1/stats?days=${$('days').value}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(15000) });
      if (response.status === 401) throw new Error('管理员口令不正确。');
      if (response.status === 429) throw new Error('查询过于频繁，请一分钟后再试。');
      if (!response.ok) throw new Error('统计服务暂时不可用，请稍后重试。');
      snapshot = await response.json();
      render(snapshot);
      $('login-panel').hidden = true;
      $('stats-panel').hidden = false;
      $('logout').hidden = false;
      $('admin-token').value = '';
      $('stats-status').textContent = '';
    } catch (error) {
      const message = error.name === 'TimeoutError' ? '连接超时，请检查网络后重试。' : error.message;
      $('login-status').textContent = message;
      $('stats-status').textContent = message;
    } finally {
      busy = false;
      $('login-button').disabled = false;
      $('refresh').disabled = false;
      $('days').disabled = false;
    }
  }
  function render(data) {
    $('today-active').textContent = number(data.todayActive);
    $('yesterday-active').textContent = number(data.yesterdayActive);
    $('average-active').textContent = (data.series.reduce((sum, row) => sum + row.activeDevices, 0) / data.series.length).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
    $('range-caption').textContent = `${data.series[0].day} 至 ${data.series.at(-1).day}`;
    const maximum = Math.max(1, ...data.series.map((row) => row.activeDevices));
    const chart = $('chart');
    chart.replaceChildren();
    chart.setAttribute('aria-label', `每日活跃设备数，${data.series.map((row) => `${row.day}：${row.activeDevices}`).join('；')}`);
    for (const [index, row] of data.series.entries()) {
      const column = document.createElement('div');
      column.className = 'chart-column';
      column.title = `${row.day}：${number(row.activeDevices)} 人（设备）`;
      const value = document.createElement('small');
      value.textContent = row.activeDevices || '';
      const track = document.createElement('div');
      track.className = 'chart-track';
      const bar = document.createElement('div');
      bar.className = 'chart-bar';
      bar.style.height = `${row.activeDevices / maximum * 100}%`;
      track.append(bar);
      const label = document.createElement('span');
      label.textContent = index % Math.max(1, Math.ceil(data.series.length / 7)) === 0 || index === data.series.length - 1 ? row.day.slice(5) : '';
      column.append(value, track, label);
      chart.append(column);
    }
    $('empty-note').hidden = data.series.some((row) => row.activeDevices > 0);
    $('daily-rows').replaceChildren();
    for (const row of [...data.series].reverse()) {
      const tr = document.createElement('tr');
      for (const value of [row.day, number(row.activeDevices)]) { const td = document.createElement('td'); td.textContent = value; tr.append(td); }
      $('daily-rows').append(tr);
    }
    $('version-rows').replaceChildren();
    for (const row of data.versions) {
      const item = document.createElement('div');
      const name = document.createElement('span'); name.textContent = `V${row.version}`;
      const total = document.createElement('strong'); total.textContent = `${number(row.activeDevices)} 设备天`;
      item.append(name, total); $('version-rows').append(item);
    }
    if (!data.versions.length) $('version-rows').textContent = '暂无版本数据';
    $('updated-at').textContent = `最后刷新：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（北京时间）`;
  }
  $('login-form').addEventListener('submit', (event) => { event.preventDefault(); token = $('admin-token').value.trim(); if (token) void load(); });
  $('refresh').addEventListener('click', () => void load());
  $('days').addEventListener('change', () => void load());
  $('logout').addEventListener('click', () => {
    token = ''; snapshot = null;
    $('stats-panel').hidden = true; $('login-panel').hidden = false; $('logout').hidden = true;
    $('daily-rows').replaceChildren(); $('version-rows').replaceChildren(); $('chart').replaceChildren();
    $('admin-token').focus();
  });
  $('export').addEventListener('click', () => {
    if (!snapshot) return;
    const content = '\uFEFF日期,使用人数（去重设备）\r\n' + snapshot.series.map((row) => `${row.day},${row.activeDevices}`).join('\r\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `NGR-日活-${snapshot.today}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
})();

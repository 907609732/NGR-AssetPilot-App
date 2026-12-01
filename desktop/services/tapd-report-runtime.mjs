// integrations/tapd-report/src/main/store.ts
import initSqlJs from "sql.js";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";

// integrations/tapd-report/src/shared/report.ts
var defaultSettings = {
  person: "\u9648\u6708\u8D22",
  supplier: "\u90D1\u5DDE\u540D\u5320\u7F51\u7EDC\u79D1\u6280\u6709\u9650\u516C\u53F8",
  unit: "\u4EBA\u65E5(\u9ED8\u8BA4)",
  testOrder: "\u5426",
  content: "\u4EA4\u4E92\u754C\u9762",
  width: 2560,
  height: 1440,
  method: "\u9AD8\u6A21\u6E32\u67D3",
  productionLevel: "",
  rules: [
    { keyword: "\u620F\u5F71\u8776\u68A6", category: "\u8FD0\u8425\u6D3B\u52A8" },
    { keyword: "\u620F\u5F71\u789F\u68A6", category: "\u8FD0\u8425\u6D3B\u52A8" },
    { keyword: "\u59D1\u5C04\u4FA0\u5BA2\u884C", category: "\u5546\u4E1A\u5316" },
    { keyword: "\u7A37\u4E0B\u767E\u6653\u751F", category: "\u8FD0\u8425\u6D3B\u52A8" },
    { keyword: "\u9996\u5145\u6709\u793C", category: "\u5546\u4E1A\u5316" },
    { keyword: "\u86CB\u7CD5\u578B\u5C0F\u989D\u62BD\u5956", category: "\u5546\u4E1A\u5316" },
    { keyword: "\u8FF7\u4F60\u51AC\u6D3B", category: "\u8FD0\u8425\u6D3B\u52A8" },
    { keyword: "\u674E\u767D\u89D2\u8272\u6D3B\u52A8", category: "\u8FD0\u8425\u6D3B\u52A8" },
    { keyword: "\u738B\u8005\u5468\u5E74\u5E86\u62CD\u7167", category: "\u8FD0\u8425\u6D3B\u52A8" },
    { keyword: "\u798F\u6C14\u8FDE\u73E0", category: "\u5546\u4E1A\u5316" }
  ]
};
var signature = (item) => JSON.stringify([item.title, item.processedAt, item.status]);
function normalizeLevel(value) {
  const text = value.trim().toUpperCase();
  const match = text.match(/^(?:S\s*)?(\d+)$/);
  return match ? `S${match[1].replace(/^0+(?=\d)/, "")}` : text;
}
var validLevel = (value) => /^S(?:0|[1-9]\d*)$/.test(value);
function levelFromFixBranch(value) {
  const match = value.toUpperCase().match(/(?:^|[^A-Z0-9])S\s*(\d+)(?=$|[^A-Z0-9])/);
  return match ? normalizeLevel(match[1]) : "";
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = /* @__PURE__ */ new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === value;
}
function addDays(value, days) {
  if (!validDate(value)) throw new Error("\u65E5\u671F\u683C\u5F0F\u4E0D\u6B63\u786E");
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
}
function dateRange(start, end) {
  if (!validDate(start) || !validDate(end) || end < start)
    throw new Error("\u5F00\u59CB\u548C\u7ED3\u675F\u65E5\u671F\u4E0D\u6B63\u786E");
  const length = Math.round((Date.parse(end) - Date.parse(start)) / 864e5) + 1;
  if (length > 370) throw new Error("\u5355\u6B21\u65E5\u671F\u8303\u56F4\u6700\u591A 370 \u5929");
  return Array.from({ length }, (_, i) => addDays(start, i));
}
function todayShanghai() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(/* @__PURE__ */ new Date());
  return ["year", "month", "day"].map((t) => parts.find((p) => p.type === t)?.value).join("-");
}
function monthPeriod(month) {
  if (!/^\d{4}-\d{2}$/.test(month) || !validDate(`${month}-01`))
    throw new Error("\u8BF7\u9009\u62E9\u6709\u6548\u6708\u4EFD");
  const start = `${month}-01`;
  const next = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)
  ).toISOString().slice(0, 10);
  return { start, end: addDays(next, -1) };
}
function weekPeriod(today = todayShanghai()) {
  const day = (/* @__PURE__ */ new Date(`${today}T00:00:00Z`)).getUTCDay();
  const start = addDays(today, -((day + 6) % 7));
  return { start, end: addDays(start, 6) };
}
var inPeriod = (d, p) => validDate(d) && d >= p.start && d <= p.end;
function captureCovers(capture, period) {
  if (!capture) return false;
  return capture.scope?.kind !== "range" || capture.scope.period.start <= period.start && capture.scope.period.end >= period.end;
}
var captureScopeLabel = (capture) => capture.scope?.kind === "range" ? `${capture.scope.period.start} \u81F3 ${capture.scope.period.end}` : "\u5168\u90E8\u5386\u53F2";
var effortText = (units) => (units / 100).toFixed(2).replace(/\.?0+$/, "") || "0";
var shortDate = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
var dateLabel = (dates) => dates.length > 1 ? `${shortDate(dates[0])}-${shortDate(dates[dates.length - 1])}` : shortDate(dates[0]);
function isNoiseTag(tag) {
  return /^(S\d+|OT|NGR|BUG|必现|偶现|一般|严重|轻微|兼容适配(?:PC)?|热更申请)$/i.test(
    tag
  ) || /^(?:PC|iOS|Android|Harmony|安卓|通用)(?:[\s/、&和]|通用|$)/i.test(tag) || /^(?:双端|双折叠|双端平板|双端折叠|安卓通用|折叠屏|平板)/i.test(tag) || /^(?:i[3579]-|RTX\s|RX\s|Ryzen\s|Ultra\s|Titan\s|TMC-|HUAWEI\s|iPhone\s|Vivo\s|OPPO\s|Realme\s|Xiaomi\s)/i.test(
    tag
  ) || /^\d+\s*(?:GB?|×\d+|x\d+)$/i.test(tag);
}
var fashionCommercialTag = /^时装\s*[&＆]\s*商业化活动$/;
function cleanTitle(raw, settings) {
  const source = raw.trim();
  const leading = source.match(/^(?:[【\[(（][^】\])）]+[】\])）]\s*)+/)?.[0] ?? "";
  const level = normalizeLevel(
    leading.match(/[【\[(（]\s*(S\d+)\s*[】\])）]/i)?.[1] ?? ""
  );
  let title = source.replace(/^[（(]\s*S\d+\s*[）)]\s*/i, "");
  const tags = [...source.matchAll(/[【\[]([^】\]]+)[】\]]/g)].map(
    (m) => m[1].trim()
  );
  const matches = settings.rules.filter(
    (r) => r.keyword.trim() && source.includes(r.keyword.trim())
  );
  const matchedCategories = [
    ...new Set(matches.map((r) => r.category.trim()).filter(Boolean))
  ];
  let category = matchedCategories.length === 1 ? matchedCategories[0] : "";
  if (!matches.length && tags.some((tag) => fashionCommercialTag.test(tag))) {
    category = "\u5546\u4E1A\u5316";
  } else if (!matches.length) {
    const categories = /* @__PURE__ */ new Set();
    for (const tag of tags) {
      if (/^(活动|活动中心|运营活动)$/.test(tag)) categories.add("\u8FD0\u8425\u6D3B\u52A8");
      if (/^商业化$/.test(tag)) categories.add("\u5546\u4E1A\u5316");
      if (/^系统$/.test(tag)) categories.add("\u7CFB\u7EDF");
      if (tag.includes("&") && tag.includes("\u5546\u4E1A\u5316")) {
        categories.add("\u5546\u4E1A\u5316");
        categories.add("\u8FD0\u8425\u6D3B\u52A8");
      }
    }
    if (categories.size === 1) category = [...categories][0];
  }
  title = title.replace(/[【\[]([^】\]]+)[】\]]/g, (whole, tag) => {
    const t = tag.trim();
    return isNoiseTag(t) || /^(活动|活动中心|运营活动|商业化|系统)$/.test(t) || !!category && fashionCommercialTag.test(t) ? "" : whole;
  }).trim();
  const prefix = title.match(/^(?:[【\[][^】\]]+[】\]]\s*)+/)?.[0] ?? "";
  if (prefix) {
    const body = title.slice(prefix.length).trim();
    const names = [...prefix.matchAll(/[【\[]([^】\]]+)[】\]]/g)].map(
      (m) => m[1]
    );
    title = [...names.filter((name) => !body.startsWith(name)), body].filter(Boolean).join(" ");
  }
  return {
    title: title.replace(/[\t\r\n\u00a0 ]+/g, " ").trim(),
    category,
    level
  };
}
function buildReport(state, period) {
  dateRange(period.start, period.end);
  const all = (state.capture?.items ?? []).map((raw) => {
    const base = cleanTitle(raw.title, state.settings), o = state.overrides[raw.key] ?? {};
    const dates = [
      ...new Set(o.dates ?? [raw.processedAt.slice(0, 10)])
    ].sort();
    const changed = !!o.sourceSignature && o.sourceSignature !== signature(raw) && o.acknowledgedSignature !== signature(raw);
    return {
      ...raw,
      cleanTitle: o.title ?? base.title,
      category: o.category ?? base.category,
      level: o.level ?? (base.level || levelFromFixBranch(raw.fixBranch ?? "")),
      included: o.included !== false,
      dates,
      allocations: {},
      mergeId: o.mergeId,
      changed,
      issues: []
    };
  });
  const issues = [];
  if (state.capture && !captureCovers(state.capture, period))
    issues.push(
      `\u5F53\u524D\u5FEB\u7167\u4EC5\u8986\u76D6 ${captureScopeLabel(state.capture)}\uFF0C\u8BF7\u6309\u6240\u9009\u65E5\u671F\u91CD\u65B0\u6293\u53D6`
    );
  const days = /* @__PURE__ */ new Map();
  for (const item of all) {
    if (!item.included) continue;
    for (const date of item.dates) {
      if (!validDate(date)) {
        item.issues.push("\u5DE5\u4F5C\u65E5\u671F\u7F3A\u5931\u6216\u65E0\u6548");
        continue;
      }
      const group = days.get(date) ?? [];
      group.push(item);
      days.set(date, group);
    }
  }
  const dayResults = [];
  for (const [date, items] of days) {
    items.sort((a, b) => a.key.localeCompare(b.key));
    const budget = state.budgets[date] ?? 100;
    const locked = items.filter(
      (i) => state.overrides[i.key]?.lockedUnits?.[date] !== void 0
    );
    const flexible = items.filter((i) => !locked.includes(i));
    let fixed = 0;
    for (const item of locked) {
      const units = state.overrides[item.key].lockedUnits[date];
      if (!Number.isSafeInteger(units) || units < 0)
        item.issues.push(`${date} \u4EBA\u5929\u65E0\u6548`);
      item.allocations[date] = units;
      fixed += units;
    }
    const remaining = Math.max(0, budget - fixed);
    flexible.forEach((item, index) => {
      item.allocations[date] = Math.floor(remaining / flexible.length) + (index < remaining % flexible.length ? 1 : 0);
    });
    const allocated = items.reduce((sum, i) => sum + i.allocations[date], 0);
    if (inPeriod(date, period)) {
      dayResults.push({ date, budget, allocated });
      if (!Number.isSafeInteger(budget) || budget < 0 || allocated !== budget)
        issues.push(
          `${date}\uFF1A\u5206\u914D ${effortText(allocated)} \u4EBA\u5929\u4E0E\u6BCF\u65E5\u603B\u91CF ${effortText(budget)} \u4E0D\u4E00\u81F4`
        );
    }
  }
  const visible = all.filter(
    (item) => item.dates.some((d) => inPeriod(d, period)) || !item.dates.every(validDate) && inPeriod(item.processedAt.slice(0, 10), period)
  );
  const entries = /* @__PURE__ */ new Map();
  for (const item of visible) {
    if (!item.included) continue;
    if (!item.cleanTitle.trim()) item.issues.push("\u4E8B\u9879\u6807\u9898\u4E3A\u7A7A");
    if (!item.category.trim()) item.issues.push("\u5206\u7C7B\u5F85\u786E\u8BA4");
    if (!validLevel(item.level)) item.issues.push("S \u7B49\u7EA7\u5F85\u786E\u8BA4");
    if (item.changed) item.issues.push("\u6E90\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9");
    if (item.issues.length)
      issues.push(`${item.shortId}\uFF1A${item.issues.join("\uFF1B")}`);
    const dates = item.dates.filter((d) => inPeriod(d, period));
    const entryKey = item.mergeId ?? item.key;
    const entry = entries.get(entryKey) ?? {
      key: entryKey,
      sourceKeys: [],
      title: item.cleanTitle,
      category: item.category,
      level: item.level,
      dates: [],
      allocations: {},
      units: 0
    };
    if (entries.has(entryKey) && (entry.title !== item.cleanTitle || entry.level !== item.level || entry.category !== item.category))
      issues.push(`${item.shortId}\uFF1A\u5408\u5E76\u4E8B\u9879\u7684\u6807\u9898\u3001\u5206\u7C7B\u548C\u7B49\u7EA7\u9700\u4E00\u81F4`);
    entry.sourceKeys.push(item.key);
    for (const date of dates) {
      entry.allocations[date] = (entry.allocations[date] ?? 0) + (item.allocations[date] ?? 0);
    }
    entry.dates = Object.keys(entry.allocations).sort();
    entry.units = Object.values(entry.allocations).reduce((a, b) => a + b, 0);
    entries.set(entryKey, entry);
  }
  const sorted = [...entries.values()].filter((e) => e.dates.length).sort(
    (a, b) => a.dates[0].localeCompare(b.dates[0]) || a.dates.join().localeCompare(b.dates.join()) || a.level.localeCompare(b.level, "en", { numeric: true }) || a.key.localeCompare(b.key)
  );
  for (const entry of sorted)
    if (dateRange(entry.dates[0], entry.dates.at(-1)).length !== entry.dates.length)
      issues.push(`${entry.title}\uFF1A\u5408\u5E76\u65E5\u671F\u4E0D\u8FDE\u7EED\uFF0C\u8BF7\u62C6\u5206\u6216\u8C03\u6574`);
  return {
    items: visible.sort(
      (a, b) => a.dates[0].localeCompare(b.dates[0]) || a.key.localeCompare(b.key)
    ),
    entries: sorted,
    issues: [...new Set(issues)],
    includedCount: visible.filter((i) => i.included).length,
    dayCount: dayResults.length,
    totalUnits: sorted.reduce((sum, entry) => sum + entry.units, 0),
    days: dayResults.sort((a, b) => a.date.localeCompare(b.date))
  };
}
function reportGroups(entries) {
  const groups = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    const key = `${entry.dates.join(",")}|${entry.level}`;
    const group = groups.get(key) ?? {
      label: `${dateLabel(entry.dates)}\uFF08${entry.level || "\u5F85\u786E\u8BA4"}\uFF09`,
      units: 0,
      entries: []
    };
    group.units += entry.units;
    group.entries.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()];
}
function weeklyText(report, draft = false, options = {}) {
  const body = report.days.map((day) => {
    const entries = report.entries.filter(
      (entry) => Object.prototype.hasOwnProperty.call(entry.allocations, day.date)
    );
    const levels = [
      ...new Set(entries.map((entry) => entry.level || "\u5F85\u786E\u8BA4"))
    ].sort((a, b) => {
      const aValid = validLevel(a), bValid = validLevel(b);
      if (aValid !== bValid) return aValid ? -1 : 1;
      return a.localeCompare(b, "en", { numeric: true });
    });
    const heading = `${shortDate(day.date)}\uFF08${levels.join("/")}\uFF09${effortText(day.allocated)}\u4EBA\u5929`;
    return [
      heading,
      ...entries.map(
        (entry) => `${options.includeDate ? shortDate(day.date) : ""}\uFF08${entry.level || "\u5F85\u786E\u8BA4"}\uFF09${options.includeEffort ? `${effortText(entry.allocations[day.date])}\u4EBA\u5929` : ""}\u3010${entry.category || "\u5F85\u5206\u7C7B"}\u3011${entry.title}`
      )
    ].join("\n");
  }).join("\n");
  return (draft ? "\u3010\u8349\u7A3F\uFF1A\u91C7\u96C6\u6216\u6574\u7406\u5C1A\u672A\u5B8C\u6210\u3011\n" : "") + body;
}
var escapeHtml = (value) => value.replace(
  /[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
);
var weeklyHtml = (report, draft = false, options = {}) => `<table style="border-collapse:collapse"><tbody><tr><td style="border:1px solid #d9e1e5;white-space:pre-wrap">${escapeHtml(weeklyText(report, draft, options)).replace(/\n/g, "<br>")}</td></tr></tbody></table>`;
var weeklyMarkdown = (report, draft = false, options = {}) => `| \u5468\u62A5 |
| --- |
| ${weeklyText(report, draft, options).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\|/g, "\\|").replace(/\n/g, "<br>")} |
`;

// integrations/tapd-report/src/main/store.ts
var require2 = createRequire(import.meta.url);
var LocalStore = class _LocalStore {
  constructor(db, filename) {
    this.db = db;
    this.filename = filename;
  }
  static async open(directory) {
    mkdirSync(directory, { recursive: true });
    const SQL = await initSqlJs({
      locateFile: (file) => require2.resolve(`sql.js/dist/${file}`)
    });
    const filename = join(directory, "reports.sqlite");
    const db = new SQL.Database(
      existsSync(filename) ? readFileSync(filename) : void 0
    );
    db.run(`CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, captured_at TEXT NOT NULL, account TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS overrides (account TEXT NOT NULL, item_key TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(account,item_key));
      CREATE TABLE IF NOT EXISTS budgets (account TEXT NOT NULL, date TEXT NOT NULL, units INTEGER NOT NULL, PRIMARY KEY(account,date));
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS exports (id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, at TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, draft INTEGER NOT NULL);`);
    const store = new _LocalStore(db, filename);
    store.flush();
    return store;
  }
  query(sql, params = []) {
    const statement = this.db.prepare(sql);
    statement.bind(params);
    const rows = [];
    try {
      while (statement.step()) rows.push(statement.getAsObject());
    } finally {
      statement.free();
    }
    return rows;
  }
  flush() {
    mkdirSync(dirname(this.filename), { recursive: true });
    writeFileSync(`${this.filename}.next`, this.db.export());
    renameSync(`${this.filename}.next`, this.filename);
  }
  activeId() {
    return this.query(
      "SELECT payload FROM settings WHERE key='activeSnapshot'"
    )[0]?.payload;
  }
  load() {
    const selected = this.activeId();
    const snapshot = selected ? this.query("SELECT payload FROM snapshots WHERE id=?", [selected])[0] : void 0;
    const capture = snapshot ? JSON.parse(snapshot.payload) : null;
    const account = capture?.account ?? "";
    const settingsRow = this.query(
      "SELECT payload FROM settings WHERE key='template'"
    )[0];
    return {
      capture,
      overrides: Object.fromEntries(
        this.query("SELECT item_key,payload FROM overrides WHERE account=?", [
          account
        ]).map((r) => [r.item_key, JSON.parse(r.payload)])
      ),
      budgets: Object.fromEntries(
        this.query("SELECT date,units FROM budgets WHERE account=?", [
          account
        ]).map((r) => [r.date, r.units])
      ),
      settings: settingsRow ? JSON.parse(settingsRow.payload) : structuredClone(defaultSettings),
      history: this.query(
        "SELECT id,captured_at,payload FROM snapshots WHERE account=? ORDER BY captured_at DESC LIMIT 30",
        [account]
      ).map((r) => {
        const c = JSON.parse(r.payload);
        return {
          id: r.id,
          capturedAt: r.captured_at,
          loaded: c.loaded,
          complete: c.complete,
          scope: c.scope
        };
      }),
      exports: this.query(
        "SELECT at,path,kind,draft FROM exports WHERE account=? ORDER BY id DESC LIMIT 30",
        [account]
      ).map((r) => ({
        at: r.at,
        path: r.path,
        kind: r.kind,
        draft: !!r.draft
      }))
    };
  }
  capture(capture) {
    this.db.run("INSERT INTO snapshots VALUES (?,?,?,?)", [
      capture.id,
      capture.capturedAt,
      capture.account,
      JSON.stringify(capture)
    ]);
    this.db.run("INSERT OR REPLACE INTO settings VALUES ('activeSnapshot',?)", [
      capture.id
    ]);
    this.flush();
    return this.load();
  }
  restore(id) {
    const state = this.load();
    if (!this.query("SELECT id FROM snapshots WHERE id=? AND account=?", [
      id,
      state.capture?.account ?? ""
    ]).length)
      throw new Error("\u627E\u4E0D\u5230\u8BE5\u8D26\u53F7\u7684\u91C7\u96C6\u8BB0\u5F55");
    this.db.run("INSERT OR REPLACE INTO settings VALUES ('activeSnapshot',?)", [
      id
    ]);
    this.flush();
    return this.load();
  }
  save(input) {
    const state = this.load(), account = state.capture?.account ?? "";
    this.db.run("BEGIN");
    let committed = false;
    try {
      if (input.overrides)
        for (const [key, patch] of Object.entries(input.overrides)) {
          const raw = state.capture?.items.find((i) => i.key === key);
          if (!raw) throw new Error("\u6E90\u8BB0\u5F55\u4E0D\u5B58\u5728\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u62A5\u8868");
          const current = state.overrides[key] ?? {};
          if (patch.dates && (!Array.isArray(patch.dates) || !patch.dates.length || patch.dates.length > 370 || !patch.dates.every(validDate)))
            throw new Error("\u5DE5\u4F5C\u65E5\u671F\u65E0\u6548");
          if (patch.level !== void 0 && typeof patch.level !== "string")
            throw new Error("S \u7B49\u7EA7\u683C\u5F0F\u65E0\u6548");
          const level = patch.level === void 0 ? void 0 : normalizeLevel(patch.level);
          if (level !== void 0 && level !== "" && !validLevel(level))
            throw new Error("\u8BF7\u8F93\u5165 S \u52A0\u975E\u8D1F\u6574\u6570\uFF0C\u4F8B\u5982 S4 \u6216 4");
          if (patch.lockedUnits && Object.entries(patch.lockedUnits).some(
            ([d, u]) => !validDate(d) || !Number.isSafeInteger(u) || u < 0
          ))
            throw new Error("\u4EBA\u5929\u5FC5\u987B\u4E3A\u975E\u8D1F\u6570\uFF0C\u6700\u591A\u4E24\u4F4D\u5C0F\u6570");
          for (const field of ["title", "category"])
            if (patch[field] !== void 0 && (typeof patch[field] !== "string" || patch[field].length > 2e4))
              throw new Error("\u6587\u672C\u5185\u5BB9\u65E0\u6548");
          const merged = {
            ...current,
            ...patch,
            ...level !== void 0 ? { level } : {},
            sourceSignature: current.sourceSignature ?? signature(raw)
          };
          this.db.run("INSERT OR REPLACE INTO overrides VALUES (?,?,?)", [
            account,
            key,
            JSON.stringify(merged)
          ]);
        }
      if (input.budgets)
        for (const [date, units] of Object.entries(input.budgets)) {
          if (!validDate(date) || !Number.isSafeInteger(units) || units < 0)
            throw new Error("\u6BCF\u65E5\u4EBA\u5929\u65E0\u6548");
          this.db.run("INSERT OR REPLACE INTO budgets VALUES (?,?,?)", [
            account,
            date,
            units
          ]);
        }
      if (input.settings) {
        const settings = input.settings;
        if (!settings.person?.trim() || settings.weeklyContent !== void 0 && (!settings.weeklyContent || typeof settings.weeklyContent !== "object" || [settings.weeklyContent.includeDate, settings.weeklyContent.includeEffort].some((value) => value !== void 0 && typeof value !== "boolean")) || !settings.supplier?.trim() || !Number.isFinite(settings.width) || !Number.isFinite(settings.height) || settings.width <= 0 || settings.height <= 0 || !Array.isArray(settings.rules) || settings.rules.length > 1e3 || settings.rules.some(
          (r) => typeof r.keyword !== "string" || typeof r.category !== "string" || !r.keyword.trim() || !r.category.trim()
        ))
          throw new Error("\u8BF7\u68C0\u67E5\u59D3\u540D\u3001\u4F9B\u5E94\u5546\u3001\u5C3A\u5BF8\u548C\u5206\u7C7B\u89C4\u5219");
        this.db.run("INSERT OR REPLACE INTO settings VALUES ('template',?)", [
          JSON.stringify(settings)
        ]);
      }
      this.db.run("COMMIT");
      committed = true;
      this.flush();
      return this.load();
    } catch (error) {
      if (!committed) this.db.run("ROLLBACK");
      throw error;
    }
  }
  recordExport(path4, kind, draft) {
    this.db.run(
      "INSERT INTO exports(account,at,path,kind,draft) VALUES (?,?,?,?,?)",
      [
        this.load().capture?.account ?? "",
        (/* @__PURE__ */ new Date()).toISOString(),
        path4,
        kind,
        Number(draft)
      ]
    );
    this.flush();
  }
  clearReportData() {
    this.db.run("BEGIN");
    let committed = false;
    try {
      this.db.run("DELETE FROM snapshots");
      this.db.run("DELETE FROM overrides");
      this.db.run("DELETE FROM budgets");
      this.db.run("DELETE FROM exports");
      this.db.run("DELETE FROM settings WHERE key='activeSnapshot'");
      this.db.run("COMMIT");
      committed = true;
      this.flush();
      return this.load();
    } catch (error) {
      if (!committed) this.db.run("ROLLBACK");
      throw error;
    }
  }
  close() {
    this.flush();
    this.db.close();
  }
};

// integrations/tapd-report/src/main/bug-media.ts
import { createHash } from "node:crypto";
import { open, readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

// node_modules/yocto-queue/index.js
var Node = class {
  value;
  next;
  constructor(value) {
    this.value = value;
  }
};
var Queue = class {
  #head;
  #tail;
  #size;
  constructor() {
    this.clear();
  }
  enqueue(value) {
    const node = new Node(value);
    if (this.#head) {
      this.#tail.next = node;
      this.#tail = node;
    } else {
      this.#head = node;
      this.#tail = node;
    }
    this.#size++;
  }
  dequeue() {
    const current = this.#head;
    if (!current) {
      return;
    }
    this.#head = this.#head.next;
    this.#size--;
    if (!this.#head) {
      this.#tail = void 0;
    }
    return current.value;
  }
  peek() {
    if (!this.#head) {
      return;
    }
    return this.#head.value;
  }
  clear() {
    this.#head = void 0;
    this.#tail = void 0;
    this.#size = 0;
  }
  get size() {
    return this.#size;
  }
  *[Symbol.iterator]() {
    let current = this.#head;
    while (current) {
      yield current.value;
      current = current.next;
    }
  }
  *drain() {
    while (this.#head) {
      yield this.dequeue();
    }
  }
};

// node_modules/p-limit/index.js
function pLimit(concurrency) {
  let rejectOnClear = false;
  if (typeof concurrency === "object") {
    ({ concurrency, rejectOnClear = false } = concurrency);
  }
  validateConcurrency(concurrency);
  if (typeof rejectOnClear !== "boolean") {
    throw new TypeError("Expected `rejectOnClear` to be a boolean");
  }
  const queue = new Queue();
  let activeCount = 0;
  const resumeNext = () => {
    if (activeCount < concurrency && queue.size > 0) {
      activeCount++;
      queue.dequeue().run();
    }
  };
  const next = () => {
    activeCount--;
    resumeNext();
  };
  const run = async (function_, resolve, arguments_) => {
    const result = (async () => function_(...arguments_))();
    resolve(result);
    try {
      await result;
    } catch {
    }
    next();
  };
  const enqueue = (function_, resolve, reject, arguments_) => {
    const queueItem = { reject };
    new Promise((internalResolve) => {
      queueItem.run = internalResolve;
      queue.enqueue(queueItem);
    }).then(run.bind(void 0, function_, resolve, arguments_));
    if (activeCount < concurrency) {
      resumeNext();
    }
  };
  const generator = (function_, ...arguments_) => new Promise((resolve, reject) => {
    enqueue(function_, resolve, reject, arguments_);
  });
  Object.defineProperties(generator, {
    activeCount: {
      get: () => activeCount
    },
    pendingCount: {
      get: () => queue.size
    },
    clearQueue: {
      value() {
        if (!rejectOnClear) {
          queue.clear();
          return;
        }
        const abortError = AbortSignal.abort().reason;
        while (queue.size > 0) {
          queue.dequeue().reject(abortError);
        }
      }
    },
    concurrency: {
      get: () => concurrency,
      set(newConcurrency) {
        validateConcurrency(newConcurrency);
        concurrency = newConcurrency;
        queueMicrotask(() => {
          while (activeCount < concurrency && queue.size > 0) {
            resumeNext();
          }
        });
      }
    },
    map: {
      async value(iterable, function_) {
        const promises = [];
        try {
          Array.from(iterable, (value, index) => {
            const promise = generator(function_, value, index);
            promises.push(promise);
            return promise;
          });
        } catch (error) {
          for (const promise of promises) {
            promise.catch(() => {
            });
          }
          throw error;
        }
        return Promise.all(promises);
      }
    }
  });
  return generator;
}
function validateConcurrency(concurrency) {
  if (!((Number.isInteger(concurrency) || concurrency === Number.POSITIVE_INFINITY) && concurrency > 0)) {
    throw new TypeError("Expected `concurrency` to be a number from 1 and up");
  }
}

// integrations/tapd-report/src/main/bug-media.ts
import sharp from "sharp";

// integrations/tapd-report/src/main/media-format.ts
function detectVideoFormat(prefix) {
  if (prefix.length >= 16 && prefix.toString("ascii", 4, 8) === "ftyp") {
    const boxSize = prefix.readUInt32BE(0);
    if (boxSize < 16 || boxSize > 1024 * 1024) return null;
    const brand = prefix.toString("ascii", 8, 12);
    if (brand === "qt  ") return { format: "mov", mimeType: "video/quicktime" };
    if (/^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash|cmf[cv]|[34]g[pe][0-9])$/.test(brand))
      return { format: "mp4", mimeType: "video/mp4" };
  }
  if (prefix.length >= 16 && prefix.readUInt32BE(0) === 440786851 && prefix.includes(Buffer.from("webm")))
    return { format: "webm", mimeType: "video/webm" };
  return null;
}

// integrations/tapd-report/src/main/bug-media.ts
var IMAGE_EXTENSIONS = /* @__PURE__ */ new Set([".avif", ".bmp", ".gif", ".jpeg", ".jpg", ".png", ".tif", ".tiff", ".webp"]);
var VIDEO_EXTENSIONS = /* @__PURE__ */ new Set([".mp4", ".webm", ".mov", ".m4v"]);
var MAX_FILES = 2e3;
var MAX_IMAGE_BYTES = 50 * 1024 * 1024;
var MAX_VIDEO_BYTES = 250 * 1024 * 1024;
function inside(root, file) {
  const relative = path.relative(root, file);
  return !!relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function matchingExports(state, period) {
  dateRange(period?.start, period?.end);
  const pattern = new RegExp(`^TAPD-Bug(?:\u56FE\u7247|\u5A92\u4F53)--${period.start}\u81F3${period.end}(?: \\(\\d+\\))?$`);
  return state.exports.filter((entry) => ["bug-images", "bug-media"].includes(entry.kind) && pattern.test(path.basename(entry.path)));
}
async function inspectFile(root, outputPath, folder, name) {
  const ext = path.extname(name).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(ext) && !VIDEO_EXTENSIONS.has(ext)) return null;
  const absolutePath = await realpath(path.join(root, folder, name)).catch(() => "");
  if (!absolutePath || !inside(root, absolutePath)) return null;
  const details = await stat(absolutePath).catch(() => null);
  const kind = VIDEO_EXTENSIONS.has(ext) ? "video" : "image";
  if (!details?.isFile() || details.size <= 0 || details.size > (kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) return null;
  let width = 0, height = 0, mimeType = "";
  if (kind === "image") {
    const metadata = await sharp(await readFile(absolutePath), { animated: false, limitInputPixels: 25e7 }).metadata().catch(() => null);
    if (!metadata?.format) return null;
    width = metadata.width ?? 0;
    height = metadata.height ?? 0;
    if (width > 0 && height > 0 && width < 48 && height < 48) return null;
    mimeType = `image/${metadata.format === "jpg" ? "jpeg" : metadata.format}`;
  } else {
    const handle = await open(absolutePath, "r");
    let format;
    try {
      const prefix = Buffer.alloc(Math.min(details.size, 64 * 1024));
      await handle.read(prefix, 0, prefix.length, 0);
      format = detectVideoFormat(prefix);
    } finally {
      await handle.close();
    }
    if (!format) return null;
    mimeType = format.mimeType;
  }
  const bugId = folder.match(/^(\d+)-/)[1];
  return {
    id: createHash("sha256").update(`${absolutePath}\0${details.size}\0${details.mtimeMs}`).digest("hex").slice(0, 32),
    bugId,
    kind,
    source: name.match(/^\d+-(描述|评论|附件)-/)?.[1] ?? (kind === "video" ? "\u89C6\u9891" : "\u56FE\u7247"),
    fileName: name,
    width,
    height,
    size: details.size,
    mimeType,
    absolutePath,
    root,
    outputPath,
    title: folder.slice(bugId.length + 1),
    mtimeMs: details.mtimeMs
  };
}
var BugMediaLibrary = class {
  key = "";
  files = /* @__PURE__ */ new Map();
  groups = [];
  pending = null;
  generation = 0;
  imageLimit = pLimit(4);
  thumbnails = /* @__PURE__ */ new Map();
  thumbnailBytes = 0;
  clear() {
    this.key = "";
    this.files.clear();
    this.groups = [];
    this.pending = null;
    this.thumbnails.clear();
    this.thumbnailBytes = 0;
    this.generation++;
  }
  async ensure(state, period, refresh = false) {
    const exports = matchingExports(state, period);
    const key = JSON.stringify([state.capture?.account ?? "", period, exports]);
    if (key === this.key) {
      if (this.pending) return this.pending;
      if (!refresh) return { files: this.files, groups: this.groups };
    }
    const generation = ++this.generation;
    this.key = key;
    const pending = (async () => {
      const files = /* @__PURE__ */ new Map();
      const groups = /* @__PURE__ */ new Map();
      const limit = pLimit(4);
      for (const entry of exports) {
        const root = await realpath(entry.path).catch(() => "");
        if (!root) continue;
        const folders = await readdir(root, { withFileTypes: true }).catch(() => []);
        for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
          if (!folder.isDirectory() || !/^\d+-/.test(folder.name) || files.size >= MAX_FILES) continue;
          const bugId = folder.name.match(/^(\d+)-/)[1];
          if (groups.has(bugId)) continue;
          const children = await readdir(path.join(root, folder.name), { withFileTypes: true }).catch(() => []);
          const previews = (await Promise.all(children.filter((child) => child.isFile()).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })).slice(0, Math.max(0, MAX_FILES - files.size)).map((child) => limit(() => inspectFile(root, entry.path, folder.name, child.name).catch(() => null))))).filter((file) => !!file);
          if (!previews.length) continue;
          const items = previews.map(({ absolutePath: _path, root: _root, outputPath: _output, title: _title, mtimeMs: _time, ...item }) => item);
          groups.set(bugId, { bugId, title: previews[0].title, items, outputPath: entry.path });
          previews.forEach((file) => files.set(file.id, file));
        }
      }
      const result = { files, groups: [...groups.values()].sort((a, b) => a.bugId.localeCompare(b.bugId, "en", { numeric: true })) };
      if (generation === this.generation) {
        this.files = files;
        this.groups = result.groups;
      }
      return result;
    })();
    this.pending = pending;
    try {
      return await pending;
    } catch (error) {
      if (generation === this.generation) this.clear();
      throw error;
    } finally {
      if (this.pending === pending) this.pending = null;
    }
  }
  async list(state, period, refresh = false) {
    return (await this.ensure(state, period, refresh)).groups;
  }
  async resolve(state, input) {
    if (!/^\d{1,30}$/.test(input?.bugId ?? "") || !/^[a-f0-9]{32}$/.test(input?.mediaId ?? "")) throw new Error("\u5A92\u4F53\u6807\u8BC6\u65E0\u6548");
    const index = await this.ensure(state, input.period);
    const file = index.files.get(input.mediaId);
    if (!file || file.bugId !== input.bugId) throw new Error("\u5A92\u4F53\u4E0D\u5B58\u5728\u6216\u5DF2\u88AB\u79FB\u52A8\uFF0C\u8BF7\u5237\u65B0\u5A92\u4F53\u5217\u8868");
    const actualRoot = await realpath(file.outputPath).catch(() => "");
    const actual = await realpath(file.absolutePath).catch(() => "");
    if (!actualRoot || actualRoot !== file.root || actual !== file.absolutePath || !inside(actualRoot, actual)) throw new Error("\u5A92\u4F53\u4E0D\u5B58\u5728\u6216\u5DF2\u88AB\u79FB\u52A8\uFF0C\u8BF7\u5237\u65B0\u5A92\u4F53\u5217\u8868");
    const details = await stat(actual).catch(() => null);
    if (!details?.isFile() || details.size !== file.size || details.mtimeMs !== file.mtimeMs) throw new Error("\u5A92\u4F53\u5DF2\u6539\u53D8\uFF0C\u8BF7\u5237\u65B0\u5A92\u4F53\u5217\u8868");
    return file;
  }
  async imageBuffer(state, input, thumbnail = false) {
    return this.imageLimit(async () => {
      const file = await this.resolve(state, input);
      if (file.kind !== "image") throw new Error("\u8BF7\u9009\u62E9\u56FE\u7247");
      if (thumbnail && this.thumbnails.has(file.id)) return this.thumbnails.get(file.id);
      const image = sharp(file.absolutePath, { animated: false, limitInputPixels: thumbnail ? 25e7 : 4e7 }).rotate();
      if (!thumbnail) return image.png().toBuffer();
      const output = await image.resize({ width: 640, height: 480, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
      if (!this.thumbnails.has(file.id)) {
        this.thumbnails.set(file.id, output);
        this.thumbnailBytes += output.length;
        while (this.thumbnailBytes > 32 * 1024 * 1024 || this.thumbnails.size > 200) {
          const oldest = this.thumbnails.keys().next().value;
          this.thumbnailBytes -= this.thumbnails.get(oldest).length;
          this.thumbnails.delete(oldest);
        }
      }
      return output;
    });
  }
};

// integrations/tapd-report/src/main/collector.ts
import { chromium } from "playwright-core";
import { mkdirSync as mkdirSync2 } from "node:fs";

// integrations/tapd-report/src/main/collect-page.ts
import { randomUUID } from "node:crypto";

// integrations/tapd-report/src/main/tapd-dom.ts
function readTapdDOM() {
  const text = (e) => e?.textContent?.trim() ?? "";
  const projects = /* @__PURE__ */ new Map();
  document.querySelectorAll("a[href]").forEach((a) => {
    const match = a.getAttribute("href")?.match(/\/tapd_fe\/(\d+)\/(?:story|bug|task)\//);
    if (match && text(a) && !/^\d+$/.test(text(a)))
      projects.set(match[1], text(a));
  });
  const invalid = [];
  const items = [];
  const heads = [...document.querySelectorAll(".item-head")];
  const groups = heads.map((head, index) => {
    const parent = head.parentElement;
    const name = text(head.querySelector(".item-name")) || `\u5206\u7EC4${index + 1}`;
    const expected = Number(
      text(head.querySelector(".item-total")).replace(/[^0-9]/g, "")
    );
    const container = parent.querySelector(
      ".item-container"
    );
    const collapsed = !!container && getComputedStyle(container).display === "none";
    const rows = parent.querySelectorAll("tr[workspace_id][type]");
    rows.forEach((row) => {
      const id = row.getAttribute("id") ?? "";
      const workspaceId = row.getAttribute("workspace_id") ?? "";
      const type = row.getAttribute("type") ?? "";
      const titleEl = row.querySelector(
        ".title-input__link--clickable, .title-input__link"
      );
      const title = text(titleEl);
      const timeEl = row.querySelector('[data-grid-field="done_time"]');
      const processedAt = timeEl?.getAttribute("data-grid-value") || text(timeEl);
      if (!id || !workspaceId || !type || !title || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(processedAt)) {
        invalid.push(`\u5206\u7EC4${name}\u4E2D\u6709\u8BB0\u5F55\u7F3A\u5C11ID\u3001\u6807\u9898\u6216\u5904\u7406\u65F6\u95F4`);
        return;
      }
      const linkEl = row.querySelector('[data-grid-field="id"] [href]');
      items.push({
        key: `${workspaceId}:${type}:${id}`,
        id,
        workspaceId,
        type,
        title,
        workspaceName: projects.get(workspaceId) ?? workspaceId,
        shortId: text(linkEl) || id,
        typeLabel: text(row.querySelector(".workitem-icon")) || type,
        status: text(row.querySelector('[data-grid-field="status"]')),
        owner: row.querySelector('[data-grid-field="owner"]')?.getAttribute("data-grid-value") ?? "",
        processedAt: processedAt.replace("T", " ").slice(0, 19),
        url: linkEl?.getAttribute("href") || titleEl?.getAttribute("href") || "",
        group: name
      });
    });
    return { name, expected, collapsed, index };
  });
  const totalText = text(
    document.querySelector(".operation-right__filter-info")
  );
  const totalMatch = totalText.match(/共\s*([\d,]+)\s*个/);
  const active = text(
    document.querySelector(
      ".worktable-tab-left:not(.new-tab-left) .list-item--active"
    )
  );
  const account = document.querySelector(".avatar-nav")?.getAttribute("title") ?? "";
  const scopes = ["space", "category"].map(
    (s) => text(document.querySelector(`.item-value__${s} > .tapd-select-tag`))
  );
  const filters = [
    ...document.querySelectorAll(
      ".tapd-filter-item__value:not(.tapd-filter-item__value--empty)"
    )
  ].map((e) => {
    const field = e.closest(".tapd-filter-item");
    return {
      label: text(field?.querySelector(".tapd-filter-item__label,.tapd-filter-item__name,.tapd-filter-item__title") ?? field?.firstElementChild),
      value: text(e)
    };
  });
  const keyword = document.querySelector(
    ".tapd-filter-item--keyword input"
  )?.value ?? "";
  return {
    account,
    active,
    scopes,
    filters,
    keyword,
    total: totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : null,
    groups,
    items,
    invalid
  };
}
function isCurrentOwnerFilter(filter, account) {
  return Boolean(account) && /^处理人[：:]?$/.test(filter.label) && filter.value === account;
}

// integrations/tapd-report/src/main/capture-range.ts
function groupMayIntersect(name, period, today) {
  const canonical = name === "\u672C\u5E74" ? "\u4ECA\u5E74" : name;
  if (!["\u672C\u5468", "\u672C\u6708", "\u4ECA\u5E74", "\u5176\u4ED6"].includes(canonical)) return true;
  const week = weekPeriod(today);
  return dateRange(period.start, period.end).some((date) => {
    if (date > today) return false;
    const bucket = inPeriod(date, week) ? "\u672C\u5468" : date.slice(0, 7) === today.slice(0, 7) ? "\u672C\u6708" : date.slice(0, 4) === today.slice(0, 4) ? "\u4ECA\u5E74" : "\u5176\u4ED6";
    return bucket === canonical;
  });
}
function hasDescendingDates(dates) {
  return dates.every((date, index) => index === 0 || dates[index - 1] >= date);
}

// integrations/tapd-report/src/main/collect-page.ts
async function collectPage(page, scope, check, progress, settle) {
  const today = todayShanghai();
  const capture = {
    id: randomUUID(),
    capturedAt: (/* @__PURE__ */ new Date()).toISOString(),
    scope,
    account: "",
    total: null,
    pageTotal: null,
    scanned: 0,
    loaded: 0,
    complete: false,
    issues: [],
    items: [],
    groups: []
  };
  const byKey = /* @__PURE__ */ new Map();
  const scanned = /* @__PURE__ */ new Set();
  const label = captureScopeLabel(capture);
  const verify = (dom) => {
    check();
    if (!dom.account || capture.account && capture.account !== dom.account)
      throw new Error("\u767B\u5F55\u5DF2\u5931\u6548\u6216\u8D26\u53F7\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u540E\u6293\u53D6");
    if (dom.active !== "\u5DF2\u529E") throw new Error("\u5DF2\u79BB\u5F00\u5DF2\u529E\u9875\u9762\uFF0C\u8BF7\u91CD\u65B0\u6293\u53D6");
    if (dom.scopes.some((s) => s !== "\u6240\u6709") || dom.filters.some((filter) => !isCurrentOwnerFilter(filter, dom.account)) || dom.keyword)
      throw new Error("TAPD \u7B5B\u9009\u6761\u4EF6\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6293\u53D6");
  };
  const announce = (group) => progress({
    phase: "collecting",
    message: `\u6B63\u5728\u6293\u53D6${label} \xB7 ${group}\uFF1A\u5DF2\u7EB3\u5165 ${byKey.size} \u6761\uFF0C\u68C0\u67E5 ${scanned.size} \u6761`,
    loaded: byKey.size,
    total: scope.kind === "all" ? capture.pageTotal : null
  });
  try {
    await page.waitForFunction(
      () => {
        const text = document.querySelector(".operation-right__filter-info")?.textContent ?? "";
        return /共\s*0\s*个/.test(text) || document.querySelectorAll(".item-head").length > 0;
      },
      void 0,
      { timeout: 3e4 }
    );
    const first = await page.evaluate(readTapdDOM);
    verify(first);
    capture.account = first.account;
    capture.pageTotal = first.total;
    if (first.total === null)
      throw new Error("\u672A\u80FD\u8BFB\u53D6\u9875\u9762\u603B\u6570\uFF0C\u65E0\u6CD5\u6838\u5BF9\u91C7\u96C6\u8303\u56F4");
    capture.groups = first.groups.map((g) => ({
      name: g.name,
      expected: g.expected,
      loaded: 0,
      skipped: scope.kind === "range" && !groupMayIntersect(g.name, scope.period, today)
    }));
    if (scope.kind === "range" && first.groups.reduce((sum, group) => sum + group.expected, 0) !== first.total)
      throw new Error(
        "\u65F6\u95F4\u5206\u7EC4\u6570\u91CF\u4E0E\u9875\u9762\u603B\u6570\u4E0D\u4E00\u81F4\uFF0C\u65E0\u6CD5\u786E\u8BA4\u6240\u9009\u65E5\u671F\u662F\u5426\u5B8C\u6574\uFF0C\u8BF7\u91CD\u8BD5"
      );
    for (const group of first.groups) {
      const result = capture.groups[group.index];
      if (result.skipped || group.expected === 0) continue;
      check();
      announce(group.name);
      const head = page.locator(".item-head").nth(group.index);
      const container = head.locator("..");
      await head.scrollIntoViewIfNeeded();
      const current = (await page.evaluate(readTapdDOM)).groups[group.index];
      if (current?.collapsed) await head.locator(".header_click").click();
      await container.locator("tr[workspace_id][type]").first().waitFor({ state: "attached", timeout: 3e4 });
      await settle();
      const seen = /* @__PURE__ */ new Map();
      let stagnant = 0;
      for (let pass = 0; pass < 2e3; pass++) {
        const dom = await page.evaluate(readTapdDOM);
        verify(dom);
        if (dom.groups[group.index]?.name !== group.name || dom.groups[group.index]?.expected !== group.expected)
          throw new Error("\u91C7\u96C6\u671F\u95F4\u65F6\u95F4\u5206\u7EC4\u6216\u6570\u91CF\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6293\u53D6");
        const invalid = dom.invalid.filter(
          (s) => s.startsWith(`\u5206\u7EC4${group.name}\u4E2D`)
        );
        if (invalid.length) throw new Error(invalid[0]);
        for (const { group: _name, ...item } of dom.items.filter(
          (i) => i.group === group.name
        )) {
          seen.set(item.key, item);
          scanned.add(item.key);
          if (scope.kind === "all" || inPeriod(item.processedAt.slice(0, 10), scope.period))
            byKey.set(item.key, item);
        }
        result.loaded = seen.size;
        capture.loaded = byKey.size;
        capture.scanned = scanned.size;
        announce(group.name);
        if (seen.size > group.expected)
          throw new Error(`\u201C${group.name}\u201D\u7684\u8BB0\u5F55\u6570\u91CF\u8D85\u8FC7\u9875\u9762\u603B\u6570\uFF0C\u8BF7\u91CD\u8BD5`);
        if (seen.size === group.expected) break;
        if (scope.kind === "range") {
          const dates = [...seen.values()].map((i) => i.processedAt);
          if (!hasDescendingDates(dates))
            throw new Error(
              `\u201C${group.name}\u201D\u672A\u6309\u5904\u7406\u65F6\u95F4\u5012\u5E8F\u6392\u5217\uFF0C\u65E0\u6CD5\u63D0\u524D\u505C\u6B62\uFF1B\u8BF7\u4F7F\u7528\u201C\u6293\u53D6\u5168\u90E8\u5386\u53F2\u201D\u6838\u5BF9`
            );
          if (dates.length && dates.at(-1).slice(0, 10) < scope.period.start) {
            result.bounded = true;
            break;
          }
        }
        const lastRow = container.locator("tr[workspace_id][type]").last();
        if (await lastRow.count()) await lastRow.scrollIntoViewIfNeeded();
        await settle();
        const more = container.locator(".load-more").filter({ hasText: "\u5C55\u5F00\u66F4\u591A" });
        try {
          await more.waitFor({ state: "visible", timeout: 3e4 });
        } catch {
          throw new Error(
            `\u201C${group.name}\u201D\u5C1A\u672A\u8BFB\u5230\u65E5\u671F\u8FB9\u754C\u6216\u5168\u90E8\u8BB0\u5F55\uFF0C\u4F46\u52A0\u8F7D\u5165\u53E3\u672A\u51FA\u73B0\uFF0C\u8BF7\u91CD\u8BD5`
          );
        }
        check();
        const before = await container.locator("tr[workspace_id][type]").evaluateAll((es) => es.map((e) => e.id).join("|"));
        await more.click({ timeout: 15e3 });
        await settle();
        await page.waitForFunction(
          ({ index, before: before2 }) => [
            ...document.querySelectorAll(".item-head")[index]?.parentElement?.querySelectorAll(
              "tr[workspace_id][type]"
            ) ?? []
          ].map((e) => e.id).join("|") !== before2,
          { index: group.index, before },
          { timeout: 15e3 }
        ).catch(() => {
        });
        const after = await container.locator("tr[workspace_id][type]").evaluateAll((es) => es.map((e) => e.id).join("|"));
        stagnant = after === before ? stagnant + 1 : 0;
        if (stagnant >= 3)
          throw new Error("\u8FDE\u7EED\u4E09\u6B21\u52A0\u8F7D\u6CA1\u6709\u65B0\u589E\u8BB0\u5F55\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u65B0\u6293\u53D6");
        if (pass === 1999)
          throw new Error("\u52A0\u8F7D\u6B21\u6570\u8FBE\u5230\u4E0A\u9650\uFF0C\u5C1A\u672A\u8BFB\u5230\u65E5\u671F\u8FB9\u754C");
      }
    }
    const final = await page.evaluate(readTapdDOM);
    verify(final);
    if (final.total !== first.total)
      throw new Error("\u91C7\u96C6\u671F\u95F4\u9875\u9762\u603B\u6570\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6293\u53D6");
    if (scope.kind === "all" && byKey.size !== final.total)
      throw new Error(`\u9875\u9762\u663E\u793A ${final.total} \u6761\uFF0C\u5B9E\u9645\u8BFB\u53D6 ${byKey.size} \u6761`);
    if (capture.groups.some(
      (g) => !g.skipped && !g.bounded && g.loaded !== g.expected
    ))
      throw new Error("\u6240\u9009\u8303\u56F4\u5185\u4ECD\u6709\u672A\u5B8C\u6574\u8BFB\u53D6\u7684\u5206\u7EC4");
    capture.complete = true;
    capture.total = scope.kind === "all" ? final.total : byKey.size;
  } catch (error) {
    if (!capture.account) throw error;
    capture.issues.push(error instanceof Error ? error.message : "\u91C7\u96C6\u5931\u8D25");
    capture.total = scope.kind === "all" ? capture.pageTotal ?? null : null;
  }
  capture.items = [...byKey.values()].sort(
    (a, b) => a.processedAt.localeCompare(b.processedAt) || a.key.localeCompare(b.key)
  );
  capture.loaded = capture.items.length;
  capture.scanned = scanned.size;
  progress({
    phase: capture.complete ? "complete" : "incomplete",
    message: capture.complete ? `\u5DF2\u5B8C\u6210${label}\u91C7\u96C6\uFF0C\u5171 ${capture.loaded} \u6761\u5DF2\u529E` : `\u5DF2\u4FDD\u5B58 ${capture.loaded} \u6761\u8349\u7A3F\uFF1A${capture.issues[0]}`,
    loaded: capture.loaded,
    total: capture.total
  });
  return capture;
}

// integrations/tapd-report/src/main/bug-images.ts
import { createHash as createHash2, randomUUID as randomUUID2 } from "node:crypto";
import { lookup } from "node:dns/promises";
import { constants, existsSync as existsSync2 } from "node:fs";
import { copyFile, mkdir, open as open2, readFile as readFile2, readdir as readdir2, realpath as realpath2, rm, stat as stat2, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import path2 from "node:path";
import sharp2 from "sharp";
var MAX_BUGS = 200;
var MAX_IMAGES_PER_BUG = 200;
var MAX_IMAGE_BYTES2 = 50 * 1024 * 1024;
var MAX_VIDEO_BYTES2 = 250 * 1024 * 1024;
var TAPD_ORIGIN = "https://tapd.tencent.com";
var PREVIEW_EXTENSIONS = /* @__PURE__ */ new Set([
  ".avif",
  ".bmp",
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".tif",
  ".tiff",
  ".webp"
]);
var MAX_PREVIEW_FILES = 1e3;
function asMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function sanitizePathPart(value, fallback = "\u672A\u547D\u540D", maxLength = 80) {
  let result = String(value ?? "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ").replace(/[. ]+$/g, "").trim();
  if (!result) result = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(result))
    result = `_${result}`;
  return result.slice(0, maxLength).replace(/[. ]+$/g, "") || fallback;
}
function unusedBugImageDirectory(parent, period) {
  const base = `TAPD-Bug\u56FE\u7247--${period.start}\u81F3${period.end}`;
  let candidate = path2.join(parent, base);
  for (let index = 2; existsSync2(candidate); index++)
    candidate = path2.join(parent, `${base} (${index})`);
  return candidate;
}
function registeredBugImageExport(state, period) {
  dateRange(period?.start, period?.end);
  const base = `TAPD-Bug\u56FE\u7247--${period.start}\u81F3${period.end}`;
  return state.exports.find((entry) => {
    if (entry.kind !== "bug-images") return false;
    const name = path2.basename(entry.path);
    return name === base || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(\\d+\\)$`).test(name);
  });
}
function inside2(root, target) {
  const relative = path2.relative(root, target);
  return !!relative && !relative.startsWith("..") && !path2.isAbsolute(relative);
}
async function scanBugImagePreviews(state, period) {
  const entry = registeredBugImageExport(state, period);
  if (!entry) return [];
  const root = await realpath2(entry.path).catch(() => "");
  if (!root) return [];
  const folders = await readdir2(root, { withFileTypes: true }).catch(() => []);
  const previews = [];
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    const bugId = folder.name.match(/^(\d+)-/)?.[1];
    if (!bugId) continue;
    const folderPath = path2.join(root, folder.name);
    const files = await readdir2(folderPath, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile() || !PREVIEW_EXTENSIONS.has(path2.extname(file.name).toLowerCase()))
        continue;
      const candidate = path2.join(folderPath, file.name);
      const absolutePath = await realpath2(candidate).catch(() => "");
      if (!absolutePath || !inside2(root, absolutePath)) continue;
      const details = await stat2(absolutePath).catch(() => null);
      if (!details?.isFile() || details.size <= 0 || details.size > MAX_IMAGE_BYTES2)
        continue;
      const metadata = await sharp2(absolutePath, {
        animated: false,
        limitInputPixels: 25e7
      }).metadata().catch(() => null);
      const width = metadata?.width ?? 0;
      const height = metadata?.height ?? 0;
      if (!metadata?.format || width > 0 && height > 0 && width < 48 && height < 48)
        continue;
      const relative = path2.relative(root, absolutePath).replace(/\\/g, "/");
      const source = file.name.match(/^\d+-(描述|评论|附件)-/)?.[1] ?? "\u56FE\u7247";
      previews.push({
        id: createHash2("sha256").update(`${relative}\0${details.size}\0${Math.trunc(details.mtimeMs)}`).digest("hex").slice(0, 32),
        bugId,
        source,
        fileName: file.name,
        width,
        height,
        absolutePath
      });
      if (previews.length >= MAX_PREVIEW_FILES) return previews;
    }
  }
  return previews;
}
async function listBugImagePreviews(state, period) {
  const groups = /* @__PURE__ */ new Map();
  for (const { absolutePath: _absolutePath, ...preview } of await scanBugImagePreviews(
    state,
    period
  )) {
    const images = groups.get(preview.bugId) ?? [];
    images.push(preview);
    groups.set(preview.bugId, images);
  }
  return [...groups.entries()].map(([bugId, images]) => ({ bugId, images }));
}
async function getBugImagePreview(state, input) {
  if (!/^\d{1,30}$/.test(input?.bugId ?? "") || !/^[a-f0-9]{32}$/.test(input?.imageId ?? ""))
    throw new Error("\u56FE\u7247\u6807\u8BC6\u65E0\u6548");
  const preview = (await scanBugImagePreviews(state, input.period)).find(
    (item) => item.bugId === input.bugId && item.id === input.imageId
  );
  if (!preview) throw new Error("\u56FE\u7247\u4E0D\u5B58\u5728\u6216\u5DF2\u88AB\u79FB\u52A8");
  const output = await sharp2(preview.absolutePath, {
    animated: false,
    limitInputPixels: 25e7
  }).rotate().resize({
    width: 1600,
    height: 1200,
    fit: "inside",
    withoutEnlargement: true
  }).webp({ quality: 84 }).toBuffer();
  const data = output.buffer.slice(
    output.byteOffset,
    output.byteOffset + output.byteLength
  );
  return { mimeType: "image/webp", data };
}
function selectBugImageTickets(state, period) {
  dateRange(period?.start, period?.end);
  if (!state.capture) throw new Error("\u8BF7\u5148\u6293\u53D6\u6240\u9009\u65E5\u671F\uFF0C\u518D\u63D0\u53D6 Bug \u5355\u56FE\u7247");
  if (!state.capture.complete)
    throw new Error("\u5F53\u524D\u91C7\u96C6\u5C1A\u672A\u5B8C\u6210\uFF0C\u8BF7\u91CD\u65B0\u6293\u53D6\u6240\u9009\u65E5\u671F\u540E\u518D\u63D0\u53D6\u56FE\u7247");
  if (!captureCovers(state.capture, period))
    throw new Error("\u6240\u9009\u65E5\u671F\u8D85\u51FA\u5F53\u524D\u91C7\u96C6\u8303\u56F4\uFF0C\u8BF7\u5148\u6293\u53D6\u6240\u9009\u65E5\u671F");
  const tickets = selectImageTickets(state, period, false);
  if (!tickets.length) throw new Error("\u5F53\u524D\u65E5\u671F\u8303\u56F4\u6CA1\u6709 Bug \u5355");
  if (tickets.length > MAX_BUGS)
    throw new Error(`\u5F53\u524D\u8303\u56F4\u6709 ${tickets.length} \u4E2A Bug\uFF0C\u5355\u6B21\u6700\u591A\u63D0\u53D6 ${MAX_BUGS} \u4E2A`);
  return tickets;
}
function selectMonthlyImageTickets(state, period) {
  dateRange(period?.start, period?.end);
  return state.capture ? selectImageTickets(state, period, true) : [];
}
function selectImageTickets(state, period, monthly) {
  const report = buildReport(state, period);
  const included = new Set(report.entries.flatMap((entry) => entry.sourceKeys));
  const tickets = /* @__PURE__ */ new Map();
  for (const item of report.items) {
    const type = item.type.toLowerCase();
    if (monthly ? !included.has(item.key) || !["bug", "story", "task"].includes(type) : type !== "bug") continue;
    const parsed = new URL(item.url, TAPD_ORIGIN);
    const match = parsed.pathname.match(
      /^\/tapd_fe\/(\d+)\/(bug|story|task)\/(?:detail\/)?(\d+)\/?$/i
    );
    if (parsed.protocol !== "https:" || parsed.hostname !== "tapd.tencent.com" || !match || match[1] !== item.workspaceId || match[2].toLowerCase() !== type || match[3] !== item.id)
      throw new Error(`\u5355\u636E #${item.shortId} \u7684 TAPD \u94FE\u63A5\u65E0\u6548\uFF0C\u8BF7\u91CD\u65B0\u6293\u53D6`);
    const key = `${item.workspaceId}:${type}:${item.id}`;
    if (!tickets.has(key))
      tickets.set(key, {
        id: item.id,
        shortId: item.shortId,
        workspaceId: item.workspaceId,
        title: item.cleanTitle || item.title,
        url: parsed.href,
        ...monthly ? { sourceKey: item.key } : {}
      });
  }
  return [...tickets.values()];
}
function readBugImagesDOM() {
  const records = [];
  const globalHelperSelector = ".ai-helper-guide-wrapper,.ai-helper-btn__popover,.ai-helper-button";
  const absolute = (raw) => {
    if (!raw) return "";
    try {
      return new URL(raw, location.href).href;
    } catch {
      return "";
    }
  };
  const hints = (element) => {
    if (!element) return "";
    return [
      element.tagName,
      element.id,
      element.className,
      element.getAttribute("role"),
      element.getAttribute("aria-label"),
      element.getAttribute("data-field"),
      element.getAttribute("data-testid")
    ].filter((value) => typeof value === "string").join(" ");
  };
  const ancestors = (element) => {
    const values = [];
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 8; depth++, parent = parent.parentElement)
      values.push(hints(parent));
    return values.join(" ");
  };
  const srcset = (value) => (value ?? "").split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean).reverse();
  const unique = (values) => [...new Set(values.map(absolute).filter(Boolean))];
  const imageLink = (value) => /(?:attach|download|file|capture)|\.(?:png|jpe?g|gif|webp|bmp|tiff?|avif|svg)(?:$|[?#])/i.test(value) ? value : "";
  const attachmentName = (element) => {
    for (const selector of [".attachment-list__item-wrapper", ".attachment-item"]) {
      const label = element?.closest(selector)?.querySelector(".attachment-list__filename");
      const value = label?.getAttribute("title")?.trim() || label?.textContent?.trim();
      if (value) return value;
    }
    return "";
  };
  document.querySelectorAll("img").forEach((image) => {
    const img = image;
    if (img.closest(globalHelperSelector)) return;
    const link = img.closest("a[href]");
    const linkHref = link?.getAttribute("href") ?? "";
    const urls = unique([
      imageLink(img.getAttribute("href") ?? ""),
      img.getAttribute("original_src") ?? "",
      imageLink(linkHref),
      img.getAttribute("data-original") ?? "",
      img.getAttribute("data-origin") ?? "",
      img.getAttribute("data-src") ?? "",
      img.getAttribute("data-lazy-src") ?? "",
      ...srcset(img.getAttribute("srcset")),
      img.currentSrc,
      img.getAttribute("src") ?? ""
    ]);
    if (!urls.length) return;
    const rect = img.getBoundingClientRect();
    records.push({
      kind: "image",
      urls,
      fileName: link?.getAttribute("download") || attachmentName(link || img) || img.getAttribute("data-filename") || img.alt || "\u56FE\u7247",
      ownHints: hints(img),
      ancestorHints: ancestors(img),
      inMain: !!img.closest(
        "main,[role='main'],.main-content,.bug-detail,.bug-content,.workitem-detail"
      ),
      visible: rect.width > 0 && rect.height > 0,
      width: Math.max(img.naturalWidth || 0, Math.round(rect.width)),
      height: Math.max(img.naturalHeight || 0, Math.round(rect.height))
    });
  });
  document.querySelectorAll("video").forEach((element) => {
    const video = element;
    if (video.closest(globalHelperSelector)) return;
    const rect = video.getBoundingClientRect();
    const urls = unique([
      video.currentSrc,
      video.getAttribute("src") ?? "",
      video.getAttribute("data-src") ?? "",
      ...Array.from(video.querySelectorAll("source")).map((source) => source.getAttribute("src") ?? "")
    ]);
    if (!urls.length) return;
    records.push({
      kind: "video",
      urls,
      fileName: video.getAttribute("title") || "\u89C6\u9891",
      ownHints: hints(video),
      ancestorHints: ancestors(video),
      inMain: !!video.closest("main,[role='main'],.main-content,.bug-detail,.bug-content,.workitem-detail"),
      visible: rect.width > 0 && rect.height > 0,
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    });
  });
  document.querySelectorAll("a[href]").forEach((element) => {
    const link = element;
    if (link.closest(globalHelperSelector)) return;
    if (link.querySelector("img")) return;
    const href = link.getAttribute("href") ?? "";
    const name = link.getAttribute("download") || attachmentName(link) || link.getAttribute("title") || link.textContent?.trim() || "\u56FE\u7247\u9644\u4EF6";
    const imageName = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|avif|svg|mp4|webm|mov|m4v|m3u8|mpd)(?:$|[?#\s])/i.test(
      `${name} ${href}`
    );
    const attachment = /(?:attach|download|file)/i.test(
      `${href} ${hints(link)} ${ancestors(link)}`
    );
    if (!imageName && !attachment) return;
    const rect = link.getBoundingClientRect();
    records.push({
      kind: "attachment",
      urls: unique([href]),
      fileName: name,
      ownHints: hints(link),
      ancestorHints: ancestors(link),
      inMain: !!link.closest(
        "main,[role='main'],.main-content,.bug-detail,.bug-content,.workitem-detail"
      ),
      visible: rect.width > 0 && rect.height > 0,
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    });
  });
  document.querySelectorAll("richtext-preview[value]").forEach((host) => {
    if (host.closest(globalHelperSelector)) return;
    const markup = host.getAttribute("value");
    if (!markup || typeof DOMParser === "undefined") return;
    const content = new DOMParser().parseFromString(markup, "text/html");
    const context = `${hints(host)} ${ancestors(host)} richtext description`;
    const inMain = !!host.closest("main,[role='main'],.main-content,.bug-detail,.bug-content,.workitem-detail");
    const visible = host.getBoundingClientRect().width > 0;
    content.querySelectorAll("video").forEach((element) => {
      const video = element;
      const urls = unique([
        video.getAttribute("src") ?? "",
        ...Array.from(video.querySelectorAll("source")).map((source) => source.getAttribute("src") ?? "")
      ]);
      if (!urls.length) return;
      records.push({
        kind: "video",
        urls,
        fileName: video.getAttribute("title") || "\u89C6\u9891",
        ownHints: hints(video),
        ancestorHints: context,
        inMain,
        visible,
        width: Number(video.getAttribute("video_original_width") || video.getAttribute("width") || 0),
        height: Number(video.getAttribute("video_original_height") || video.getAttribute("height") || 0)
      });
    });
    content.querySelectorAll("img").forEach((element) => {
      const img = element;
      const link = img.closest("a[href]");
      const href = link?.getAttribute("href") ?? "";
      const urls = unique([
        imageLink(img.getAttribute("href") ?? ""),
        img.getAttribute("original_src") ?? "",
        imageLink(href),
        img.getAttribute("data-original") ?? "",
        img.getAttribute("data-origin") ?? "",
        img.getAttribute("data-src") ?? "",
        img.getAttribute("src") ?? ""
      ]);
      if (!urls.length) return;
      records.push({
        kind: "image",
        urls,
        fileName: link?.getAttribute("download") || img.getAttribute("data-filename") || img.alt || "\u56FE\u7247",
        ownHints: hints(img),
        ancestorHints: context,
        inMain,
        visible,
        width: Number(img.getAttribute("width") || 0),
        height: Number(img.getAttribute("height") || 0)
      });
    });
  });
  return records;
}
function nonMediaFilename(value, url = false) {
  let filename = value;
  try {
    filename = url ? new URL(value).pathname : value;
  } catch {
    return false;
  }
  try {
    filename = decodeURIComponent(filename);
  } catch {
  }
  const extension = filename.split("/").at(-1)?.match(/\.([a-z0-9]{1,12})(?:$|[?#\s)])/i)?.[1]?.toLowerCase();
  if (!extension || /^\d+$/.test(extension)) return false;
  if (url && /^(php|aspx?|jsp|cgi)$/.test(extension)) return false;
  return !/^(avif|bmp|gif|jpe?g|png|svg|tiff?|webp|mp4|m4v|mov|webm|m3u8|mpd)$/.test(extension);
}
function normalizeBugImageCandidates(records, pageUrl) {
  const candidates = [];
  const seen = /* @__PURE__ */ new Set();
  for (const record of records) {
    const own = record.ownHints.toLowerCase();
    const context = `${record.ownHints} ${record.ancestorHints}`.toLowerCase();
    if (/(?:^|\s)ai-helper-(?:guide-wrapper|btn__popover|button)(?:[\s_-]|$)/i.test(record.ancestorHints)) continue;
    if (nonMediaFilename(record.fileName) || record.urls.some((url) => nonMediaFilename(url, true))) continue;
    if (/avatar|user[-_ ]?logo|user[-_ ]?photo|head[-_ ]?photo|头像/.test(context)) continue;
    const attachment = record.kind === "attachment" || /attach|attachment|download|file-list|file-item|附件|下载/.test(context);
    const excluded = /avatar|head[-_ ]?photo|user[-_ ]?photo|logo|emoji|emoticon|loading|spinner|captcha/.test(
      own
    ) || /navbar|navigation|breadcrumb|side[-_ ]?bar|global[-_ ]?header|top[-_ ]?bar/.test(
      context
    );
    if (excluded && !attachment) continue;
    if (!attachment && record.kind !== "video" && record.width > 0 && record.height > 0 && record.width < 48 && record.height < 48)
      continue;
    const comment = /comment|reply|activity|timeline|record|log-list|评论|回复|处理记录/.test(
      context
    );
    const description = /description|detail|content|rich|editor|markdown|正文|描述/.test(
      context
    );
    if (!attachment && !comment && !description && !record.inMain) continue;
    const video = record.kind === "video" || /\.(?:mp4|webm|mov|m4v|m3u8|mpd)(?:$|[?#\s])/i.test(`${record.fileName} ${record.urls.join(" ")}`);
    const urls = record.urls.map((raw) => {
      try {
        return new URL(raw, pageUrl).href;
      } catch {
        return "";
      }
    }).filter((url) => !/\/(?:user_logo|avatar)\//i.test(url)).filter((url) => url.startsWith("https://") || video && url.startsWith("blob:"));
    if (!urls.length) continue;
    if (attachment && record.width > 0 && record.height > 0 && record.width <= 32 && record.height <= 32 && urls.every((url) => /\.svg(?:$|[?#])/i.test(url)))
      continue;
    const source = attachment ? "\u9644\u4EF6" : comment ? "\u8BC4\u8BBA" : "\u63CF\u8FF0";
    const key = `${source}\0${urls.join("\0")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ source, urls, fileName: record.fileName, ...video ? { mediaType: "video" } : {} });
    if (candidates.length >= MAX_IMAGES_PER_BUG) break;
  }
  return candidates;
}
function privateAddress(address) {
  const value = address.toLowerCase();
  if (value === "::1" || value === "::" || value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe8") || value.startsWith("fe9") || value.startsWith("fea") || value.startsWith("feb"))
    return true;
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  const ipv4 = mapped ?? (isIP(value) === 4 ? value : "");
  if (!ipv4) return false;
  const [a, b] = ipv4.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a >= 224;
}
async function assertSafeImageUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("\u4EC5\u5141\u8BB8\u4E0B\u8F7D HTTPS \u56FE\u7247");
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".local"))
    throw new Error("\u5DF2\u62D2\u7EDD\u672C\u673A\u6216\u5185\u7F51\u56FE\u7247\u5730\u5740");
  if (isIP(hostname)) {
    if (privateAddress(hostname)) throw new Error("\u5DF2\u62D2\u7EDD\u672C\u673A\u6216\u5185\u7F51\u56FE\u7247\u5730\u5740");
  } else {
    const addresses = await lookup(hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some((entry) => privateAddress(entry.address)))
      throw new Error("\u5DF2\u62D2\u7EDD\u672C\u673A\u6216\u5185\u7F51\u56FE\u7247\u5730\u5740");
  }
  return url;
}
function extensionFor(format, contentType) {
  const value = (format || contentType.split(";")[0].split("/")[1] || "image").toLowerCase().replace(/^x-/, "");
  const normalized = { jpeg: "jpg", svgxml: "svg", "svg+xml": "svg", tiff: "tif" }[value] ?? value.replace(/[^a-z0-9]/g, "");
  return normalized || "image";
}
function dispositionName(value) {
  const encoded = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
    }
  }
  return value.match(/filename="?([^";]+)"?/i)?.[1] ?? "";
}
async function fetchOnce(context, rawUrl, referer, temporaryDirectory, signal) {
  if (/^blob:/i.test(rawUrl)) throw new Error("\u6682\u4E0D\u652F\u6301 blob \u89C6\u9891\uFF0C\u8BF7\u4F7F\u7528\u539F\u59CB\u89C6\u9891\u9644\u4EF6");
  if (/\.(?:m3u8|mpd)(?:$|[?#])/i.test(rawUrl)) throw new Error("\u6682\u4E0D\u652F\u6301 HLS/DASH \u6D41\u5A92\u4F53\uFF0C\u8BF7\u4F7F\u7528 MP4/WebM \u89C6\u9891\u9644\u4EF6");
  let current = (await assertSafeImageUrl(rawUrl)).href;
  for (let redirect = 0; redirect <= 5; redirect++) {
    signal.throwIfAborted();
    const cookies = await context.cookies(current);
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12e4)]),
      headers: { Referer: referer, Cookie: cookies.map((cookie) => cookie.name + "=" + cookie.value).join("; ") }
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      const next = new URL(response.headers.get("location"), current).href;
      await response.body?.cancel();
      current = (await assertSafeImageUrl(next)).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("\u4E0B\u8F7D\u8FD4\u56DE HTTP " + response.status);
    }
    const contentType = response.headers.get("content-type") ?? "";
    const fileName = dispositionName(response.headers.get("content-disposition") ?? "");
    if (nonMediaFilename(fileName) || /^application\/(?:zip|x-rar-compressed|vnd\.rar|x-7z-compressed|pdf|msword|vnd\.openxmlformats-officedocument\.[^;]+)(?:;|$)/i.test(contentType)) {
      await response.body?.cancel();
      return { body: Buffer.alloc(0), url: current, format: "", contentType, fileName, skipped: true };
    }
    if (/mpegurl|dash\+xml/i.test(contentType)) {
      await response.body?.cancel();
      throw new Error("\u6682\u4E0D\u652F\u6301 HLS/DASH \u6D41\u5A92\u4F53");
    }
    if (!response.body) throw new Error("\u5A92\u4F53\u5185\u5BB9\u4E3A\u7A7A");
    const temporaryPath = path2.join(temporaryDirectory, randomUUID2() + ".partial");
    let file;
    try {
      file = await open2(temporaryPath, "wx");
      const hash = createHash2("sha256");
      let size = 0;
      let prefix = Buffer.alloc(0);
      let detected = null;
      const declared = Number(response.headers.get("content-length") ?? 0);
      if (declared > MAX_VIDEO_BYTES2) throw new Error("\u89C6\u9891\u8D85\u8FC7 250 MB");
      for await (const value of response.body) {
        signal.throwIfAborted();
        const chunk = Buffer.from(value);
        size += chunk.length;
        if (prefix.length < 65536) prefix = Buffer.concat([prefix, chunk.subarray(0, 65536 - prefix.length)]);
        detected = detectVideoFormat(prefix);
        const limit = detected ? MAX_VIDEO_BYTES2 : MAX_IMAGE_BYTES2;
        if (size > limit || prefix.length >= 16 && declared > limit)
          throw new Error(detected ? "\u89C6\u9891\u8D85\u8FC7 250 MB" : "\u56FE\u7247\u8D85\u8FC7 50 MB");
        hash.update(chunk);
        await file.writeFile(chunk);
      }
      await file.close();
      file = void 0;
      if (!size) throw new Error("\u5A92\u4F53\u5185\u5BB9\u4E3A\u7A7A");
      let format;
      if (detected) format = detected.format;
      else {
        try {
          const metadata = await sharp2(await readFile2(temporaryPath), { animated: false, limitInputPixels: 25e7 }).metadata();
          if (!metadata.format) throw new Error();
          format = metadata.format;
        } catch {
          throw new Error("\u54CD\u5E94\u5185\u5BB9\u4E0D\u662F\u6709\u6548\u56FE\u7247\u6216\u652F\u6301\u7684\u89C6\u9891");
        }
      }
      return {
        body: Buffer.alloc(0),
        url: current,
        format,
        contentType: detected?.mimeType ?? contentType,
        fileName: dispositionName(response.headers.get("content-disposition") ?? ""),
        temporaryPath,
        mediaType: detected ? "video" : "image",
        sha256: hash.digest("hex")
      };
    } catch (error) {
      await response.body.cancel().catch(() => {
      });
      await file?.close().catch(() => {
      });
      await rm(temporaryPath, { force: true });
      throw error;
    }
  }
  throw new Error("\u5A92\u4F53\u91CD\u5B9A\u5411\u6B21\u6570\u8FC7\u591A");
}
async function fetchCandidate(context, candidate, referer, temporaryDirectory, signal) {
  let lastError = "\u5A92\u4F53\u4E0B\u8F7D\u5931\u8D25";
  for (const url of candidate.urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      try {
        return await fetchOnce(context, url, referer, temporaryDirectory, signal);
      } catch (error) {
        signal.throwIfAborted();
        lastError = asMessage(error);
        if (/仅允许|已拒绝|不是有效|超过|内容为空|暂不支持/.test(lastError)) break;
      }
    }
  }
  throw new Error(lastError);
}
async function revealAllImageContent(page, stopped) {
  const records = /* @__PURE__ */ new Map();
  const collect = async () => {
    for (const record of await page.evaluate(readBugImagesDOM))
      records.set(record.kind + "\0" + record.urls.join("\0"), record);
  };
  let stable = 0;
  let lastSignature = "";
  await collect();
  for (let round = 0; round < 100 && stable < 2 && !stopped(); round++) {
    const snapshot = await page.evaluate(() => {
      const pattern = /^(展开|展开全部|查看更多|加载更多|更多评论|全部评论|更多记录|查看全部)(?:\s*\(?.*\)?)?$/;
      const elements = [...document.querySelectorAll("button,a,[role='button']")].filter((element) => {
        const rect = element.getBoundingClientRect();
        return pattern.test(element.textContent?.trim() ?? "") && rect.width > 0 && rect.height > 0;
      });
      elements.slice(0, 8).forEach((element) => element.click());
      const candidates = [.../* @__PURE__ */ new Set([
        ...document.querySelectorAll(".detail-container-left__scroll-wrapper"),
        ...document.querySelectorAll(".detail-container-left"),
        ...document.querySelectorAll(".detail-container-content,.detail-item__content-wrapper")
      ])];
      const scrolling = candidates.filter((element) => element.scrollHeight > element.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(element).overflowY));
      const containers = scrolling.length ? scrolling : [document.scrollingElement || document.documentElement];
      for (const container of containers)
        container.scrollTop = Math.min(
          container.scrollHeight - container.clientHeight,
          container.scrollTop + Math.max(1, Math.floor(container.clientHeight * 0.8))
        );
      return { clicked: elements.length, atBottom: containers.every((container) => container.scrollTop + container.clientHeight >= container.scrollHeight - 2) };
    });
    await page.waitForTimeout(350);
    await collect();
    const signature2 = await page.evaluate(() => [
      document.body.innerText.length,
      ...Array.from(document.querySelectorAll(".detail-container-left__scroll-wrapper,.detail-container-left,.detail-container-content,.detail-item__content-wrapper")).map((element) => [element.scrollTop, element.scrollHeight, element.clientHeight].join(":")),
      document.scrollingElement?.scrollTop ?? 0,
      document.scrollingElement?.scrollHeight ?? document.documentElement.scrollHeight,
      ...Array.from(document.querySelectorAll("img,video,source")).map((element) => element.getAttribute("src") || element.getAttribute("data-src") || "")
    ].join("|"));
    stable = snapshot.atBottom && !snapshot.clicked && signature2 === lastSignature ? stable + 1 : 0;
    lastSignature = signature2;
  }
  await page.evaluate(() => {
    for (const element of document.querySelectorAll(".detail-container-left__scroll-wrapper,.detail-container-left,.detail-container-content,.detail-item__content-wrapper"))
      element.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  return [...records.values()];
}
function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
async function writeManifest(root, rows) {
  const header2 = [
    "Bug\u5355\u53F7",
    "\u6807\u9898",
    "\u6765\u6E90\u4F4D\u7F6E",
    "\u539F\u5730\u5740",
    "\u4FDD\u5B58\u6587\u4EF6",
    "SHA-256",
    "\u72B6\u6001",
    "\u5931\u8D25\u539F\u56E0"
  ];
  const lines = [
    header2,
    ...rows.map((row) => [
      row.bugId,
      row.title,
      row.source,
      row.originalUrl,
      row.savedFile,
      row.sha256,
      row.status,
      row.error
    ])
  ];
  await writeFile(
    path2.join(root, "\u63D0\u53D6\u6E05\u5355.csv"),
    `\uFEFF${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}\r
`,
    "utf8"
  );
}
function availableFilePath(directory, stem, extension) {
  let candidate = path2.join(directory, `${stem}.${extension}`);
  for (let index = 2; existsSync2(candidate); index++)
    candidate = path2.join(directory, `${stem} (${index}).${extension}`);
  return candidate;
}
async function extractBugImagesToDirectory(input) {
  const { context, page, tickets, outputPath, progress, stopped } = input;
  const readCandidates = input.readCandidates ?? (async (targetPage, ticket, isStopped2) => {
    await targetPage.goto(ticket.url, { waitUntil: "domcontentloaded", timeout: 45e3 });
    const checkLogin = () => {
      if (/\/ptlogin\/|\/login(?:[/?]|$)/i.test(targetPage.url()))
        throw new Error("TAPD \u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u540E\u518D\u8BD5");
    };
    const checkTicket = () => {
      const route = (url) => {
        const { origin, pathname } = new URL(url);
        return origin + pathname.replace(/\/(bug|story|task)\/detail\//, "/$1/").replace(/\/$/, "");
      };
      if (route(targetPage.url()) !== route(ticket.url)) throw new Error("TAPD \u6253\u5F00\u4E86\u5176\u4ED6\u5355\u636E\uFF0C\u5DF2\u8DF3\u8FC7");
    };
    checkLogin();
    try {
      await targetPage.locator(".bug-detail .detail-container-content,.bug-detail .detail-item__content-wrapper,.detail-container-content,.detail-item__content-wrapper").first().waitFor({ state: "visible", timeout: 15e3 });
      await targetPage.locator(".bug-detail .el-loading-mask:visible,.bug-detail .el-loading-spinner:visible,.bug-detail [aria-busy='true']:visible,.detail-container-content .el-loading-mask:visible").first().waitFor({ state: "hidden", timeout: 15e3 });
    } catch (error) {
      checkLogin();
      throw error;
    }
    checkLogin();
    try {
      await targetPage.waitForFunction(() => {
        const description = document.querySelector(".detail-container-left richtext-preview[value],.bug-detail richtext-preview[value],.detail-container-content richtext-preview[value]");
        return !description || Boolean(description.getAttribute("value")?.trim());
      }, void 0, { timeout: 12e3, polling: 100 });
    } catch (error) {
      checkLogin();
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    }
    if (isStopped2()) return [];
    checkLogin();
    checkTicket();
    const records = await revealAllImageContent(targetPage, isStopped2);
    if (isStopped2()) return [];
    checkLogin();
    checkTicket();
    return normalizeBugImageCandidates(records, targetPage.url());
  });
  await mkdir(outputPath, { recursive: false });
  const temporaryDirectory = path2.join(outputPath, ".partial-downloads");
  await mkdir(temporaryDirectory);
  const controller = new AbortController();
  let canceled = stopped();
  let halted = false;
  let resultMessage = "";
  const isStopped = () => canceled || halted || stopped();
  const timer = setInterval(() => {
    if (stopped()) {
      canceled = true;
      controller.abort();
    }
  }, 100);
  const downloadLimit = pLimit(4);
  const urlCache = /* @__PURE__ */ new Map();
  const rowsByTicket = tickets.map(() => []);
  let imageCount = 0, videoCount = 0, duplicateCount = 0, failedCount = 0, nextTicket = 0, completed = 0;
  const emit = (message) => progress({
    phase: "extracting-images",
    message,
    current: completed,
    total: tickets.length,
    imageCount,
    videoCount,
    failedCount
  });
  const downloadCandidate = input.downloadCandidate ?? ((candidate, referer) => fetchCandidate(context, candidate, referer, temporaryDirectory, controller.signal));
  async function processTicket(targetPage, ticketIndex) {
    const ticket = tickets[ticketIndex];
    const rows = rowsByTicket[ticketIndex];
    const storageId = ticket.storageId ?? ticket.shortId;
    const ticketDir = path2.join(outputPath, sanitizePathPart(storageId, "Bug") + "-" + sanitizePathPart(ticket.title, "\u672A\u547D\u540D", 70));
    await mkdir(ticketDir, { recursive: false });
    const row = (source, originalUrl, values) => ({
      bugId: storageId,
      title: ticket.title,
      source,
      originalUrl,
      savedFile: "",
      sha256: "",
      status: "\u5931\u8D25",
      error: "",
      ...values
    });
    let candidates;
    try {
      emit("\u6B63\u5728\u8BFB\u53D6\u5355\u636E #" + ticket.shortId + "\uFF08\u5B8C\u6210 " + completed + "/" + tickets.length + "\uFF09");
      candidates = await readCandidates(targetPage, ticket, isStopped);
      if (input.imagesOnly) candidates = candidates.filter((candidate) => candidate.mediaType !== "video");
    } catch (error) {
      if (isStopped()) return;
      failedCount++;
      rows.push(row("\u5355\u636E", ticket.url, { error: asMessage(error) }));
      if (/登录已失效/.test(asMessage(error))) {
        resultMessage = asMessage(error);
        halted = true;
        controller.abort();
      }
      return;
    }
    if (isStopped()) return;
    if (!candidates.length) {
      rows.push(row("\u5355\u636E", ticket.url, { status: "\u65E0\u56FE\u7247\u6216\u89C6\u9891" }));
      return;
    }
    const hashes = /* @__PURE__ */ new Map();
    const pending = candidates.map((candidate) => {
      const key = candidate.urls.join("\0");
      let promise = urlCache.get(key);
      if (!promise) {
        promise = downloadLimit(async () => {
          if (isStopped()) throw new Error("\u5DF2\u53D6\u6D88\u5A92\u4F53\u4E0B\u8F7D");
          return downloadCandidate(candidate, ticket.url);
        });
        urlCache.set(key, promise);
      }
      return promise.then((value) => ({ value, error: null }), (error) => ({ value: null, error }));
    });
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      const result = await pending[index];
      if (!result.value) {
        if (isStopped()) continue;
        failedCount++;
        rows.push(row(candidate.source, candidate.urls[0], { error: asMessage(result.error) }));
        continue;
      }
      const downloaded = result.value;
      if (downloaded.skipped || input.imagesOnly && (downloaded.mediaType === "video" || /^video\//i.test(downloaded.contentType))) {
        rows.push(row(candidate.source, candidate.urls[0], { status: "\u8DF3\u8FC7\u975E\u5A92\u4F53\u9644\u4EF6" }));
        continue;
      }
      try {
        const hash = downloaded.sha256 || createHash2("sha256").update(downloaded.body).digest("hex");
        const duplicate = hashes.get(hash);
        if (duplicate) {
          duplicateCount++;
          rows.push(row(candidate.source, candidate.urls[0], { status: "\u91CD\u590D", savedFile: duplicate, sha256: hash }));
          continue;
        }
        const extension = extensionFor(downloaded.format, downloaded.contentType);
        const supplied = downloaded.fileName || candidate.fileName;
        const stem = String(index + 1).padStart(2, "0") + "-" + candidate.source + "-" + sanitizePathPart(supplied.replace(/\.[a-z0-9]{1,8}$/i, ""), "\u5A92\u4F53", 70);
        const filename = availableFilePath(ticketDir, stem, extension);
        if (downloaded.temporaryPath) await copyFile(downloaded.temporaryPath, filename, constants.COPYFILE_EXCL);
        else await writeFile(filename, downloaded.body, { flag: "wx" });
        const relative = path2.relative(outputPath, filename).replace(/\\/g, "/");
        hashes.set(hash, relative);
        if (downloaded.mediaType === "video" || /^video\//i.test(downloaded.contentType)) videoCount++;
        else imageCount++;
        rows.push(row(candidate.source, candidate.urls[0], { status: "\u6210\u529F", savedFile: relative, sha256: hash }));
      } catch (error) {
        failedCount++;
        rows.push(row(candidate.source, candidate.urls[0], { error: asMessage(error) }));
      }
      emit("\u6B63\u5728\u63D0\u53D6\u5355\u636E #" + ticket.shortId + " \u5A92\u4F53\uFF08" + (index + 1) + "/" + candidates.length + "\uFF09");
    }
  }
  try {
    const workers = await Promise.allSettled((input.pages?.length ? input.pages : [page]).slice(0, 2).map(async (targetPage) => {
      while (!isStopped()) {
        const index = nextTicket++;
        if (index >= tickets.length) break;
        try {
          await processTicket(targetPage, index);
        } catch (error) {
          failedCount++;
          const ticket = tickets[index];
          rowsByTicket[index].push({
            bugId: ticket.storageId ?? ticket.shortId,
            title: ticket.title,
            source: "\u5355\u636E",
            originalUrl: ticket.url,
            savedFile: "",
            sha256: "",
            status: "\u5931\u8D25",
            error: asMessage(error)
          });
        }
        completed++;
      }
    }));
    for (const worker of workers) if (worker.status === "rejected") {
      failedCount++;
      resultMessage = `\u90E8\u5206\u5A92\u4F53\u63D0\u53D6\u5931\u8D25\uFF1A${asMessage(worker.reason)}`;
    }
  } finally {
    canceled = canceled || stopped();
    clearInterval(timer);
    controller.abort();
    await Promise.allSettled([...urlCache.values()]);
    await rm(temporaryDirectory, { recursive: true, force: true });
    await writeManifest(outputPath, rowsByTicket.flat());
  }
  progress({
    phase: canceled || failedCount ? "incomplete" : "ready",
    message: resultMessage || (canceled ? "\u5DF2\u505C\u6B62\u63D0\u53D6\uFF0C\u4FDD\u7559 " : "\u5A92\u4F53\u63D0\u53D6\u5B8C\u6210\uFF1A") + imageCount + " \u5F20\u56FE\u7247\u3001" + videoCount + " \u4E2A\u89C6\u9891\uFF0C\u91CD\u590D " + duplicateCount + " \u9879\uFF0C\u5931\u8D25 " + failedCount + " \u9879",
    current: completed,
    total: tickets.length,
    imageCount,
    videoCount,
    failedCount
  });
  return {
    outputPath,
    bugCount: tickets.length,
    imageCount,
    videoCount,
    duplicateCount,
    failedCount,
    canceled,
    ...resultMessage ? { message: resultMessage } : {}
  };
}

// integrations/tapd-report/src/main/collector.ts
var WORK_URL = "https://tapd.tencent.com/tapd_fe/my/work";
var TapdCollector = class {
  constructor(profilePath, progress) {
    this.profilePath = profilePath;
    this.progress = progress;
  }
  context = null;
  page = null;
  stopped = false;
  running = false;
  mediaPages = /* @__PURE__ */ new Set();
  async login() {
    if (this.running) throw new Error("\u6B63\u5728\u91C7\u96C6\uFF0C\u8BF7\u7B49\u5F85\u5B8C\u6210\u6216\u505C\u6B62");
    await this.browser();
    await this.page.bringToFront();
    this.progress({
      phase: "login",
      message: "\u4E13\u7528 Chrome \u5DF2\u6253\u5F00\u3002\u5B8C\u6210\u767B\u5F55\u540E\uFF0C\u9009\u62E9\u65E5\u671F\u5E76\u70B9\u51FB\u201C\u6293\u53D6\u6240\u9009\u65E5\u671F\u201D\u3002"
    });
    const page = this.page;
    void page.locator(".avatar-nav[title]").waitFor({ state: "attached", timeout: 18e5 }).then(() => {
      this.progress({
        phase: "ready",
        message: "\u767B\u5F55\u5DF2\u5C31\u7EEA\uFF0C\u53EF\u4EE5\u6293\u53D6\u5DF2\u529E\u3002"
      });
    }).catch(() => {
    });
  }
  async browser() {
    if (!this.context) {
      mkdirSync2(this.profilePath, { recursive: true });
      try {
        this.context = await chromium.launchPersistentContext(
          this.profilePath,
          {
            channel: "chrome",
            headless: false,
            viewport: null,
            acceptDownloads: false
          }
        );
      } catch {
        throw new Error(
          "\u65E0\u6CD5\u542F\u52A8\u4E13\u7528 Chrome\u3002\u8BF7\u786E\u8BA4\u5DF2\u5B89\u88C5 Chrome\uFF0C\u4E14\u4E0A\u4E00\u6B21\u91C7\u96C6\u7A97\u53E3\u5DF2\u5173\u95ED\u3002"
        );
      }
      this.context.on("close", () => {
        this.context = null;
        this.page = null;
      });
    }
    if (!this.page || this.page.isClosed()) {
      this.page = this.context.pages()[0] ?? await this.context.newPage();
      await this.page.goto(WORK_URL, {
        waitUntil: "domcontentloaded",
        timeout: 45e3
      });
    }
    return this.page;
  }
  cancel() {
    this.stopped = true;
    for (const page of this.mediaPages) void page.close().catch(() => {
    });
  }
  check() {
    if (this.stopped) throw new Error("\u5DF2\u505C\u6B62\u91C7\u96C6\uFF0C\u5F53\u524D\u8BB0\u5F55\u4FDD\u5B58\u4E3A\u4E0D\u5B8C\u6574\u8349\u7A3F");
  }
  async settle(page) {
    await page.waitForTimeout(900);
    await page.locator(".el-loading-mask:visible").first().waitFor({ state: "hidden", timeout: 15e3 }).catch(() => {
    });
  }
  async authenticatedPage() {
    const page = await this.browser();
    if (/\/ptlogin\/|\/login(?:[/?]|$)/i.test(page.url())) {
      await page.bringToFront();
      throw new Error("TAPD \u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u5728\u4E13\u7528 Chrome \u5B8C\u6210\u767B\u5F55\u540E\u91CD\u8BD5");
    }
    try {
      await page.locator(".avatar-nav[title]").waitFor({ state: "attached", timeout: 15e3 });
    } catch {
      await page.bringToFront();
      throw new Error("\u672A\u68C0\u6D4B\u5230 TAPD \u767B\u5F55\u72B6\u6001\uFF0C\u8BF7\u5728\u4E13\u7528 Chrome \u5B8C\u6210\u767B\u5F55\u540E\u91CD\u8BD5");
    }
    return page;
  }
  async prepareBugImageExtraction() {
    if (this.running) throw new Error("\u5DF2\u6709\u91C7\u96C6\u6216\u56FE\u7247\u63D0\u53D6\u6B63\u5728\u8FDB\u884C");
    await this.authenticatedPage();
  }
  async extractBugImages(tickets, outputPath, options = {}) {
    if (this.running) throw new Error("\u5DF2\u6709\u91C7\u96C6\u6216\u56FE\u7247\u63D0\u53D6\u6B63\u5728\u8FDB\u884C");
    this.running = true;
    this.stopped = false;
    const detailPages = [];
    try {
      const page = await this.authenticatedPage();
      if (options.account && await page.locator(".avatar-nav[title]").first().getAttribute("title") !== options.account)
        throw new Error("TAPD \u767B\u5F55\u8D26\u53F7\u5DF2\u53D8\u5316\uFF0C\u8BF7\u7528\u5F53\u524D\u8D26\u53F7\u91CD\u65B0\u6293\u53D6\u540E\u518D\u5BFC\u51FA");
      for (let index = 0; index < Math.min(2, tickets.length) && !this.stopped; index++) {
        const detailPage = await this.context.newPage();
        detailPages.push(detailPage);
        this.mediaPages.add(detailPage);
        if (this.stopped) await detailPage.close().catch(() => {
        });
      }
      return await extractBugImagesToDirectory({
        context: this.context,
        page,
        pages: detailPages,
        tickets,
        outputPath,
        progress: (progress) => this.progress(progress),
        stopped: () => this.stopped,
        imagesOnly: options.imagesOnly
      });
    } finally {
      await Promise.allSettled(detailPages.map((page) => page.close()));
      detailPages.forEach((page) => this.mediaPages.delete(page));
      this.running = false;
    }
  }
  async resetScope(page) {
    const done = page.locator(".worktable-tab-left:not(.new-tab-left) .list-item").filter({ hasText: /^\s*已办\s*$/ });
    try {
      await done.waitFor({ state: "visible", timeout: 3e4 });
    } catch {
      throw new Error(
        "\u672A\u80FD\u6253\u5F00\u6211\u7684\u5DE5\u4F5C\uFF0C\u8BF7\u5728\u4E13\u7528 Chrome \u4E2D\u786E\u8BA4\u767B\u5F55\u548C\u7F51\u7EDC\u540E\u91CD\u8BD5"
      );
    }
    if (!(await done.getAttribute("class"))?.includes("list-item--active")) {
      await done.click();
      await this.settle(page);
    }
    const space = page.locator(".item-value__space");
    if ((await space.locator(":scope > .tapd-select-tag").innerText()).trim() !== "\u6240\u6709") {
      await space.click();
      await space.getByText("\u6240\u6709\u7A7A\u95F4", { exact: true }).click();
      await page.locator(".worktable-tab-left:not(.new-tab-left)").click();
      await this.settle(page);
    }
    const category = page.locator(".item-value__category");
    if ((await category.locator(":scope > .tapd-select-tag").innerText()).trim() !== "\u6240\u6709") {
      await category.click();
      for (let i = 0; i < 20; i++) {
        const unselected = category.locator(
          ".tapd-select-dropmenu__item:not(.selected):visible"
        );
        if (!await unselected.count()) break;
        await unselected.first().click();
      }
      await page.locator(".worktable-tab-left:not(.new-tab-left)").click();
      await this.settle(page);
    }
    if (!await page.locator(".tapd-filter__body").isVisible())
      await page.locator(".list-item__filter").click();
    const keyword = page.locator(".tapd-filter-item--keyword input");
    if (await keyword.count() && await keyword.inputValue()) {
      await keyword.fill("");
      await keyword.press("Enter");
      await this.settle(page);
    }
    for (let i = 0; i < 100; i++) {
      const active = page.locator(".tapd-filter-item").filter({
        has: page.locator(
          ".tapd-filter-item__value:not(.tapd-filter-item__value--empty)"
        )
      });
      const { filters, account } = await page.evaluate(readTapdDOM);
      const index = filters.findIndex((filter) => !isCurrentOwnerFilter(filter, account));
      if (index < 0) break;
      await active.nth(index).locator(".close-field").click();
      await this.settle(page);
    }
    if (await page.locator(".tapd-filter__body").isVisible())
      await page.locator(".list-item__filter").click();
    await this.settle(page);
  }
  async enrichFixBranches(capture) {
    const missing = capture.items.filter(
      (item) => item.type.toLowerCase() === "bug" && !validLevel(cleanTitle(item.title, defaultSettings).level)
    );
    if (!missing.length || !this.context) return capture;
    let next = 0;
    let completed = 0;
    const workers = Array.from({ length: Math.min(2, missing.length) }, async () => {
      const detailPage = await this.context.newPage().catch(() => null);
      if (!detailPage) return;
      try {
        while (next < missing.length && !this.stopped) {
          const item = missing[next++];
          try {
            const url = new URL(item.url, WORK_URL);
            if (url.protocol !== "https:" || url.hostname !== "tapd.tencent.com" || !/^\/tapd_fe\/\d+\/bug\/detail\/\d+\/?$/.test(url.pathname)) throw new Error("Bug \u8BE6\u60C5\u5730\u5740\u65E0\u6548");
            await detailPage.goto(url.href, { waitUntil: "domcontentloaded", timeout: 3e4 });
            const field = detailPage.locator(".entity-detail-right-col").filter({
              has: detailPage.locator(".entity-detail-right-col__key").getByText("\u4FEE\u590D\u5206\u652F", { exact: true })
            }).first().locator(".entity-detail-right-col__value");
            const deadline = Date.now() + 12e3;
            await field.waitFor({ state: "attached", timeout: 12e3 });
            while (!this.stopped && Date.now() < deadline) {
              const value = field.locator("[field]").first();
              const hasValue = await value.count() > 0;
              if (this.stopped || Date.now() >= deadline) break;
              let branch = (hasValue ? await value.getAttribute("value", { timeout: Math.max(1, deadline - Date.now()) }) : "")?.trim() || "";
              if (this.stopped || Date.now() >= deadline) break;
              if (!branch) branch = (await field.innerText({ timeout: Math.max(1, deadline - Date.now()) })).trim();
              if (this.stopped || Date.now() >= deadline) break;
              if (branch && !/^(?:加载中|正在加载|loading)[.\s…]*$/i.test(branch)) {
                item.fixBranch = branch;
                break;
              }
              await detailPage.waitForTimeout(100);
            }
          } catch {
          }
          completed++;
          this.progress({ phase: "collecting", message: `\u6B63\u5728\u8BFB\u53D6 Bug \u4FEE\u590D\u5206\u652F ${completed}/${missing.length}`, current: completed, total: missing.length });
        }
      } finally {
        await detailPage.close().catch(() => {
        });
      }
    });
    await Promise.all(workers);
    const recognized = missing.filter((item) => validLevel(levelFromFixBranch(item.fixBranch ?? ""))).length;
    this.progress({
      phase: capture.complete ? "complete" : "incomplete",
      message: `Bug \u4FEE\u590D\u5206\u652F\u8BC6\u522B S \u7B49\u7EA7\uFF1A${recognized}/${missing.length}${recognized < missing.length ? "\uFF1B\u5176\u4F59\u8BF7\u4EBA\u5DE5\u9009\u62E9" : ""}`,
      loaded: capture.loaded,
      total: capture.total
    });
    return capture;
  }
  async collect(scope = {
    kind: "range",
    period: monthPeriod(todayShanghai().slice(0, 7))
  }) {
    if (this.running) throw new Error("\u5DF2\u6709\u91C7\u96C6\u6B63\u5728\u8FDB\u884C");
    if (!scope || !["range", "all"].includes(scope.kind))
      throw new Error("\u8BF7\u9009\u62E9\u91C7\u96C6\u65E5\u671F\u6216\u5168\u90E8\u5386\u53F2");
    if (scope.kind === "range")
      dateRange(scope.period?.start, scope.period?.end);
    this.running = true;
    this.stopped = false;
    this.progress({
      phase: "preparing",
      message: scope.kind === "all" ? "\u6B63\u5728\u51C6\u5907\u91C7\u96C6\u5168\u90E8\u5386\u53F2\u2026" : `\u6B63\u5728\u51C6\u5907\u91C7\u96C6 ${scope.period.start} \u81F3 ${scope.period.end}\u2026`
    });
    try {
      const reusePage = !!this.page && !this.page.isClosed();
      const page = await this.browser();
      if (!page.url().startsWith(WORK_URL))
        await page.goto(WORK_URL, {
          waitUntil: "domcontentloaded",
          timeout: 45e3
        });
      else if (reusePage)
        await page.reload({ waitUntil: "domcontentloaded", timeout: 45e3 });
      await this.resetScope(page);
      this.check();
      const capture = await collectPage(
        page,
        scope,
        () => this.check(),
        (p) => this.progress(p),
        () => this.settle(page)
      );
      return await this.enrichFixBranches(capture);
    } finally {
      this.running = false;
    }
  }
  async close() {
    this.cancel();
    await this.context?.close().catch(() => {
    });
  }
};

// integrations/tapd-report/src/main/exporter.ts
import ExcelJS from "exceljs";
import { existsSync as existsSync3 } from "node:fs";
import { writeFile as writeFile2 } from "node:fs/promises";
import { dirname as dirname2, extname, basename, join as join2 } from "node:path";

// integrations/tapd-report/src/main/monthly-images.ts
import { execFile } from "node:child_process";
import { createHash as createHash3 } from "node:crypto";
import { readFile as readFile3 } from "node:fs/promises";
import path3 from "node:path";
import sharp3 from "sharp";
var imageOptions = { animated: false, limitInputPixels: 25e7 };
var supportCaptureName = /(?:^|[-_\s])(?:p4v|perforce|changelist|版本号|构建号|提交记录)(?:[-_.\s]|$)/i;
var toolCaptureText = /\b(?:p4v|perforce|helix\s+core|changelists?|swarm|unreal\s+editor|current depot or workspace)\b|提交的更改|仓库路径|内容浏览器|企业微信|修改历史|当前处理人|创建时间.{0,35}处理人/is;
var recognizeDesktop = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
  $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
} | Select-Object -First 1
function Wait-Runtime($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$paths = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$result = foreach ($filePath in $paths) {
  $stream = $null
  $bitmap = $null
  try {
    $file = Wait-Runtime ([Windows.Storage.StorageFile]::GetFileFromPathAsync($filePath)) ([Windows.Storage.StorageFile])
    $stream = Wait-Runtime ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Wait-Runtime ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    if ($decoder.PixelWidth -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension -or $decoder.PixelHeight -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) { '' ; continue }
    $bitmap = Wait-Runtime ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    (Wait-Runtime ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])).Text
  } catch { '' }
  finally {
    if ($bitmap) { $bitmap.Dispose() }
    if ($stream) { $stream.Dispose() }
  }
}
[Console]::Write((ConvertTo-Json -InputObject @($result) -Compress))
`;
async function readDesktopText(files) {
  if (!files.length || process.platform !== "win32" || !process.env.SystemRoot) return [];
  const executable = path3.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(recognizeDesktop, "utf16le").toString("base64");
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 4e4, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve([]);
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve([]);
        }
      }
    );
    child.stdin?.on("error", () => {
    });
    child.stdin?.end(JSON.stringify(files));
  });
}
async function inspect(source) {
  const pipeline = sharp3(await readFile3(source.absolutePath), imageOptions);
  const metadata = await pipeline.metadata();
  const { width, height } = metadata.autoOrient;
  if (!width || !height) throw new Error("\u56FE\u7247\u5C3A\u5BF8\u65E0\u6548");
  const ratio = Math.max(width / height, height / width);
  if (Math.min(width, height) <= 145 && ratio >= 5.5 || supportCaptureName.test(source.fileName))
    return null;
  const sample = await pipeline.rotate().flatten({ background: "white" }).toColourspace("srgb").resize(96, 54, { fit: "fill" }).removeAlpha().raw().toBuffer();
  let white = 0, bright = 0, colorful = 0, darkTop = 0, darkBottom = 0;
  for (let i = 0; i < sample.length; i += 3) {
    const max2 = Math.max(sample[i], sample[i + 1], sample[i + 2]);
    const min = Math.min(sample[i], sample[i + 1], sample[i + 2]);
    if (min >= 225 && max2 - min < 24) white++;
    if (min >= 170 && max2 - min < 80) bright++;
    if (max2 - min > 33 && max2 > 75) colorful++;
    if (max2 <= 90 && max2 - min <= 28) {
      if (i < 96 * 3 * 5) darkTop++;
      else if (i >= 96 * 3 * 49) darkBottom++;
    }
  }
  const pixels = sample.length / 3;
  if (white / pixels > 0.78 && colorful / pixels < 0.12) return null;
  const lightBackground = bright / pixels > 0.6;
  const desktopFrame = darkTop > 96 * 3.5 && darkBottom > 96 * 3.5;
  return { source, width, height, sample, lightBackground, needsOcr: colorful / pixels < 0.33 || lightBackground || desktopFrame || height <= 145 && ratio >= 4 };
}
function nearlyIdentical(a, b) {
  let difference = 0, changed = 0;
  for (let i = 0; i < a.length; i += 3) {
    const r = Math.abs(a[i] - b[i]), g = Math.abs(a[i + 1] - b[i + 1]), blue = Math.abs(a[i + 2] - b[i + 2]);
    difference += r + g + blue;
    if (Math.max(r, g, blue) > 34) changed++;
    if (difference > a.length * 1.35 || changed > a.length / 3 * 0.012) return false;
  }
  return difference / a.length <= 1.35 && changed / (a.length / 3) <= 0.012;
}
async function prepareMonthlyImages(sources) {
  const limit = pLimit(3);
  const inspected = await Promise.all(sources.map((source) => limit(async () => {
    try {
      return await inspect(source);
    } catch {
      return void 0;
    }
  })));
  let failedCount = inspected.filter((image) => image === void 0).length;
  const candidates = inspected.filter((image) => !!image);
  const uncertain = candidates.filter((image) => image.needsOcr);
  const texts = await readDesktopText(uncertain.map(({ source }) => source.absolutePath));
  const toolImages = new Set(uncertain.filter((candidate, i) => {
    const text = (texts[i] ?? "").replace(new RegExp("(?<=\\p{Script=Han})\\s+(?=\\p{Script=Han})", "gu"), "");
    const paths = text.match(/\/\s*\/\s*[\w.-]+\s*\/\s*[\w.-]+/g) ?? [];
    const editorTools = text.match(/\b(?:DataTable|CookedAsset|FX_editor|PixUI|AudioMenu|NGRTools|PXDevHub)\b/gi) ?? [];
    const designSheet = /子活动主页.{0,250}(?:角色名字七个字|角色名七个字)/s.test(text);
    const conversation = candidate.lightBackground && /tapd\.tencent\.com\/|\bPM\s*@|聊天记录|群聊成员/i.test(text);
    const versionCrop = candidate.height <= 145 && /\bk8s[-\s]operator\b|构建号/i.test(text);
    return toolCaptureText.test(text) || paths.length >= 2 || editorTools.length >= 2 || designSheet || conversation || versionCrop;
  }));
  const seen = /* @__PURE__ */ new Set();
  const kept = [];
  const images = [];
  for (const candidate of candidates) {
    if (toolImages.has(candidate)) continue;
    const { sample, width, height, source } = candidate;
    const hash = createHash3("sha256").update(`${width}x${height}\0`).update(sample).digest("hex");
    if (seen.has(hash) || kept.some((image) => Math.abs(width / height / (image.width / image.height) - 1) <= 0.035 && nearlyIdentical(sample, image.sample))) continue;
    try {
      const data = await sharp3(await readFile3(source.absolutePath), imageOptions).rotate().flatten({ background: "white" }).resize({ width: 2560, height: 2560, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 91, chromaSubsampling: "4:4:4" }).toBuffer();
      images.push({ source, data });
      seen.add(hash);
      kept.push(candidate);
    } catch {
      failedCount++;
    }
  }
  return { images, failedCount };
}

// node_modules/fflate/esm/index.mjs
import { createRequire as createRequire2 } from "module";
var require3 = createRequire2("/");
var _a;
var Worker;
var isMarkedAsUntransferable;
try {
  _a = require3("worker_threads"), Worker = _a.Worker, isMarkedAsUntransferable = _a.isMarkedAsUntransferable;
} catch (e) {
}
var u8 = Uint8Array;
var u16 = Uint16Array;
var i32 = Int32Array;
var fleb = new u8([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
  /* unused */
  0,
  0,
  /* impossible */
  0
]);
var fdeb = new u8([
  0,
  0,
  0,
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  4,
  4,
  5,
  5,
  6,
  6,
  7,
  7,
  8,
  8,
  9,
  9,
  10,
  10,
  11,
  11,
  12,
  12,
  13,
  13,
  /* unused */
  0,
  0
]);
var clim = new u8([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
var freb = function(eb, start) {
  var b = new u16(31);
  for (var i = 0; i < 31; ++i) {
    b[i] = start += 1 << eb[i - 1];
  }
  var r = new i32(b[30]);
  for (var i = 1; i < 30; ++i) {
    for (var j = b[i]; j < b[i + 1]; ++j) {
      r[j] = j - b[i] << 5 | i;
    }
  }
  return { b, r };
};
var _a = freb(fleb, 2);
var fl = _a.b;
var revfl = _a.r;
fl[28] = 258, revfl[258] = 28;
var _b = freb(fdeb, 0);
var fd = _b.b;
var revfd = _b.r;
var rev = new u16(32768);
for (i = 0; i < 32768; ++i) {
  x = (i & 43690) >> 1 | (i & 21845) << 1;
  x = (x & 52428) >> 2 | (x & 13107) << 2;
  x = (x & 61680) >> 4 | (x & 3855) << 4;
  rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
}
var x;
var i;
var hMap = (function(cd, mb, r) {
  var s = cd.length;
  var i = 0;
  var l = new u16(mb);
  for (; i < s; ++i) {
    if (cd[i])
      ++l[cd[i] - 1];
  }
  var le = new u16(mb);
  for (i = 1; i < mb; ++i) {
    le[i] = le[i - 1] + l[i - 1] << 1;
  }
  var co;
  if (r) {
    co = new u16(1 << mb);
    var rvb = 15 - mb;
    for (i = 0; i < s; ++i) {
      if (cd[i]) {
        var sv = i << 4 | cd[i];
        var r_1 = mb - cd[i];
        var v = le[cd[i] - 1]++ << r_1;
        for (var m = v | (1 << r_1) - 1; v <= m; ++v) {
          co[rev[v] >> rvb] = sv;
        }
      }
    }
  } else {
    co = new u16(s);
    for (i = 0; i < s; ++i) {
      if (cd[i]) {
        co[i] = rev[le[cd[i] - 1]++] >> 15 - cd[i];
      }
    }
  }
  return co;
});
var flt = new u8(288);
for (i = 0; i < 144; ++i)
  flt[i] = 8;
var i;
for (i = 144; i < 256; ++i)
  flt[i] = 9;
var i;
for (i = 256; i < 280; ++i)
  flt[i] = 7;
var i;
for (i = 280; i < 288; ++i)
  flt[i] = 8;
var i;
var fdt = new u8(32);
for (i = 0; i < 32; ++i)
  fdt[i] = 5;
var i;
var flm = /* @__PURE__ */ hMap(flt, 9, 0);
var flrm = /* @__PURE__ */ hMap(flt, 9, 1);
var fdm = /* @__PURE__ */ hMap(fdt, 5, 0);
var fdrm = /* @__PURE__ */ hMap(fdt, 5, 1);
var max = function(a) {
  var m = a[0];
  for (var i = 1; i < a.length; ++i) {
    if (a[i] > m)
      m = a[i];
  }
  return m;
};
var bits = function(d, p, m) {
  var o = p / 8 | 0;
  return (d[o] | d[o + 1] << 8) >> (p & 7) & m;
};
var bits16 = function(d, p) {
  var o = p / 8 | 0;
  return (d[o] | d[o + 1] << 8 | d[o + 2] << 16) >> (p & 7);
};
var shft = function(p) {
  return (p + 7) / 8 | 0;
};
var slc = function(v, s, e) {
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  return new u8(v.subarray(s, e));
};
var ec = [
  "unexpected EOF",
  "invalid block type",
  "invalid length/literal",
  "invalid distance",
  "stream finished",
  "no stream handler",
  ,
  // determined by compression function
  "no callback",
  "invalid UTF-8 data",
  "extra field too long",
  "date not in range 1980-2099",
  "filename too long",
  "stream finishing",
  "invalid zip data"
  // determined by unknown compression method
];
var err = function(ind, msg, nt) {
  var e = new Error(msg || ec[ind]);
  e.code = ind;
  if (Error.captureStackTrace)
    Error.captureStackTrace(e, err);
  if (!nt)
    throw e;
  return e;
};
var inflt = function(dat, st, buf, dict) {
  var sl = dat.length, dl = dict ? dict.length : 0;
  if (!sl || st.f && !st.l)
    return buf || new u8(0);
  var noBuf = !buf;
  var resize = noBuf || st.i != 2;
  var noSt = st.i;
  if (noBuf)
    buf = new u8(sl * 3);
  var cbuf = function(l2) {
    var bl = buf.length;
    if (l2 > bl) {
      var nbuf = new u8(Math.max(bl * 2, l2));
      nbuf.set(buf);
      buf = nbuf;
    }
  };
  var final = st.f || 0, pos = st.p || 0, bt = st.b || 0, lm = st.l, dm = st.d, lbt = st.m, dbt = st.n;
  var tbts = sl * 8;
  do {
    if (!lm) {
      final = bits(dat, pos, 1);
      var type = bits(dat, pos + 1, 3);
      pos += 3;
      if (!type) {
        var s = shft(pos) + 4, l = dat[s - 4] | dat[s - 3] << 8, t = s + l;
        if (t > sl) {
          if (noSt)
            err(0);
          break;
        }
        if (resize)
          cbuf(bt + l);
        buf.set(dat.subarray(s, t), bt);
        st.b = bt += l, st.p = pos = t * 8, st.f = final;
        continue;
      } else if (type == 1)
        lm = flrm, dm = fdrm, lbt = 9, dbt = 5;
      else if (type == 2) {
        var hLit = bits(dat, pos, 31) + 257, hcLen = bits(dat, pos + 10, 15) + 4;
        var tl = hLit + bits(dat, pos + 5, 31) + 1;
        pos += 14;
        var ldt = new u8(tl);
        var clt = new u8(19);
        for (var i = 0; i < hcLen; ++i) {
          clt[clim[i]] = bits(dat, pos + i * 3, 7);
        }
        pos += hcLen * 3;
        var clb = max(clt), clbmsk = (1 << clb) - 1;
        var clm = hMap(clt, clb, 1);
        for (var i = 0; i < tl; ) {
          var r = clm[bits(dat, pos, clbmsk)];
          pos += r & 15;
          var s = r >> 4;
          if (s < 16) {
            ldt[i++] = s;
          } else {
            var c = 0, n = 0;
            if (s == 16)
              n = 3 + bits(dat, pos, 3), pos += 2, c = ldt[i - 1];
            else if (s == 17)
              n = 3 + bits(dat, pos, 7), pos += 3;
            else if (s == 18)
              n = 11 + bits(dat, pos, 127), pos += 7;
            while (n--)
              ldt[i++] = c;
          }
        }
        var lt = ldt.subarray(0, hLit), dt = ldt.subarray(hLit);
        lbt = max(lt);
        dbt = max(dt);
        lm = hMap(lt, lbt, 1);
        dm = hMap(dt, dbt, 1);
      } else
        err(1);
      if (pos > tbts) {
        if (noSt)
          err(0);
        break;
      }
    }
    if (resize)
      cbuf(bt + 131072);
    var lms = (1 << lbt) - 1, dms = (1 << dbt) - 1;
    var lpos = pos;
    for (; ; lpos = pos) {
      var c = lm[bits16(dat, pos) & lms], sym = c >> 4;
      pos += c & 15;
      if (pos > tbts) {
        if (noSt)
          err(0);
        break;
      }
      if (!c)
        err(2);
      if (sym < 256)
        buf[bt++] = sym;
      else if (sym == 256) {
        lpos = pos, lm = null;
        break;
      } else {
        var add = sym - 254;
        if (sym > 264) {
          var i = sym - 257, b = fleb[i];
          add = bits(dat, pos, (1 << b) - 1) + fl[i];
          pos += b;
        }
        var d = dm[bits16(dat, pos) & dms], dsym = d >> 4;
        if (!d)
          err(3);
        pos += d & 15;
        var dt = fd[dsym];
        if (dsym > 3) {
          var b = fdeb[dsym];
          dt += bits16(dat, pos) & (1 << b) - 1, pos += b;
        }
        if (pos > tbts) {
          if (noSt)
            err(0);
          break;
        }
        if (resize)
          cbuf(bt + 131072);
        var end = bt + add;
        if (bt < dt) {
          var shift = dl - dt, dend = Math.min(dt, end);
          if (shift + bt < 0)
            err(3);
          for (; bt < dend; ++bt)
            buf[bt] = dict[shift + bt];
        }
        for (; bt < end; ++bt)
          buf[bt] = buf[bt - dt];
      }
    }
    st.l = lm, st.p = lpos, st.b = bt, st.f = final;
    if (lm)
      final = 1, st.m = lbt, st.d = dm, st.n = dbt;
  } while (!final);
  return bt != buf.length && noBuf ? slc(buf, 0, bt) : buf.subarray(0, bt);
};
var wbits = function(d, p, v) {
  v <<= p & 7;
  var o = p / 8 | 0;
  d[o] |= v;
  d[o + 1] |= v >> 8;
};
var wbits16 = function(d, p, v) {
  v <<= p & 7;
  var o = p / 8 | 0;
  d[o] |= v;
  d[o + 1] |= v >> 8;
  d[o + 2] |= v >> 16;
};
var hTree = function(d, mb) {
  var t = [];
  for (var i = 0; i < d.length; ++i) {
    if (d[i])
      t.push({ s: i, f: d[i] });
  }
  var s = t.length;
  var t2 = t.slice();
  if (!s)
    return { t: et, l: 0 };
  if (s == 1) {
    var v = new u8(t[0].s + 1);
    v[t[0].s] = 1;
    return { t: v, l: 1 };
  }
  t.sort(function(a, b) {
    return a.f - b.f;
  });
  t.push({ s: -1, f: 25001 });
  var l = t[0], r = t[1], i0 = 0, i1 = 1, i2 = 2;
  t[0] = { s: -1, f: l.f + r.f, l, r };
  while (i1 != s - 1) {
    l = t[t[i0].f < t[i2].f ? i0++ : i2++];
    r = t[i0 != i1 && t[i0].f < t[i2].f ? i0++ : i2++];
    t[i1++] = { s: -1, f: l.f + r.f, l, r };
  }
  var maxSym = t2[0].s;
  for (var i = 1; i < s; ++i) {
    if (t2[i].s > maxSym)
      maxSym = t2[i].s;
  }
  var tr = new u16(maxSym + 1);
  var mbt = ln(t[i1 - 1], tr, 0);
  if (mbt > mb) {
    var i = 0, dt = 0;
    var lft = mbt - mb, cst = 1 << lft;
    t2.sort(function(a, b) {
      return tr[b.s] - tr[a.s] || a.f - b.f;
    });
    for (; i < s; ++i) {
      var i2_1 = t2[i].s;
      if (tr[i2_1] > mb) {
        dt += cst - (1 << mbt - tr[i2_1]);
        tr[i2_1] = mb;
      } else
        break;
    }
    dt >>= lft;
    while (dt > 0) {
      var i2_2 = t2[i].s;
      if (tr[i2_2] < mb)
        dt -= 1 << mb - tr[i2_2]++ - 1;
      else
        ++i;
    }
    for (; i >= 0 && dt; --i) {
      var i2_3 = t2[i].s;
      if (tr[i2_3] == mb) {
        --tr[i2_3];
        ++dt;
      }
    }
    mbt = mb;
  }
  return { t: new u8(tr), l: mbt };
};
var ln = function(n, l, d) {
  return n.s == -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : l[n.s] = d;
};
var lc = function(c) {
  var s = c.length;
  while (s && !c[--s])
    ;
  var cl = new u16(++s);
  var cli = 0, cln = c[0], cls = 1;
  var w = function(v) {
    cl[cli++] = v;
  };
  for (var i = 1; i <= s; ++i) {
    if (c[i] == cln && i != s)
      ++cls;
    else {
      if (!cln && cls > 2) {
        for (; cls > 138; cls -= 138)
          w(32754);
        if (cls > 2) {
          w(cls > 10 ? cls - 11 << 5 | 28690 : cls - 3 << 5 | 12305);
          cls = 0;
        }
      } else if (cls > 3) {
        w(cln), --cls;
        for (; cls > 6; cls -= 6)
          w(8304);
        if (cls > 2)
          w(cls - 3 << 5 | 8208), cls = 0;
      }
      while (cls--)
        w(cln);
      cls = 1;
      cln = c[i];
    }
  }
  return { c: cl.subarray(0, cli), n: s };
};
var clen = function(cf, cl) {
  var l = 0;
  for (var i = 0; i < cl.length; ++i)
    l += cf[i] * cl[i];
  return l;
};
var wfblk = function(out, pos, dat) {
  var s = dat.length;
  var o = shft(pos + 2);
  out[o] = s & 255;
  out[o + 1] = s >> 8;
  out[o + 2] = out[o] ^ 255;
  out[o + 3] = out[o + 1] ^ 255;
  for (var i = 0; i < s; ++i)
    out[o + i + 4] = dat[i];
  return (o + 4 + s) * 8;
};
var wblk = function(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
  wbits(out, p++, final);
  ++lf[256];
  var _a2 = hTree(lf, 15), dlt = _a2.t, mlb = _a2.l;
  var _b2 = hTree(df, 15), ddt = _b2.t, mdb = _b2.l;
  var _c = lc(dlt), lclt = _c.c, nlc = _c.n;
  var _d = lc(ddt), lcdt = _d.c, ndc = _d.n;
  var lcfreq = new u16(19);
  for (var i = 0; i < lclt.length; ++i)
    ++lcfreq[lclt[i] & 31];
  for (var i = 0; i < lcdt.length; ++i)
    ++lcfreq[lcdt[i] & 31];
  var _e = hTree(lcfreq, 7), lct = _e.t, mlcb = _e.l;
  var nlcc = 19;
  for (; nlcc > 4 && !lct[clim[nlcc - 1]]; --nlcc)
    ;
  var flen = bl + 5 << 3;
  var ftlen = clen(lf, flt) + clen(df, fdt) + eb;
  var dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
  if (bs >= 0 && flen <= ftlen && flen <= dtlen)
    return wfblk(out, p, dat.subarray(bs, bs + bl));
  var lm, ll, dm, dl;
  wbits(out, p, 1 + (dtlen < ftlen)), p += 2;
  if (dtlen < ftlen) {
    lm = hMap(dlt, mlb, 0), ll = dlt, dm = hMap(ddt, mdb, 0), dl = ddt;
    var llm = hMap(lct, mlcb, 0);
    wbits(out, p, nlc - 257);
    wbits(out, p + 5, ndc - 1);
    wbits(out, p + 10, nlcc - 4);
    p += 14;
    for (var i = 0; i < nlcc; ++i)
      wbits(out, p + 3 * i, lct[clim[i]]);
    p += 3 * nlcc;
    var lcts = [lclt, lcdt];
    for (var it = 0; it < 2; ++it) {
      var clct = lcts[it];
      for (var i = 0; i < clct.length; ++i) {
        var len = clct[i] & 31;
        wbits(out, p, llm[len]), p += lct[len];
        if (len > 15)
          wbits(out, p, clct[i] >> 5 & 127), p += clct[i] >> 12;
      }
    }
  } else {
    lm = flm, ll = flt, dm = fdm, dl = fdt;
  }
  for (var i = 0; i < li; ++i) {
    var sym = syms[i];
    if (sym > 255) {
      var len = sym >> 18 & 31;
      wbits16(out, p, lm[len + 257]), p += ll[len + 257];
      if (len > 7)
        wbits(out, p, sym >> 23 & 31), p += fleb[len];
      var dst = sym & 31;
      wbits16(out, p, dm[dst]), p += dl[dst];
      if (dst > 3)
        wbits16(out, p, sym >> 5 & 8191), p += fdeb[dst];
    } else {
      wbits16(out, p, lm[sym]), p += ll[sym];
    }
  }
  wbits16(out, p, lm[256]);
  return p + ll[256];
};
var deo = /* @__PURE__ */ new i32([65540, 131080, 131088, 131104, 262176, 1048704, 1048832, 2114560, 2117632]);
var et = /* @__PURE__ */ new u8(0);
var dflt = function(dat, lvl, plvl, pre, post, st) {
  var s = st.z || dat.length;
  var o = new u8(pre + s + 5 * (1 + Math.ceil(s / 7e3)) + post);
  var w = o.subarray(pre, o.length - post);
  var lst = st.l;
  var pos = (st.r || 0) & 7;
  if (lvl) {
    if (pos)
      w[0] = st.r >> 3;
    var opt = deo[lvl - 1];
    var n = opt >> 13, c = opt & 8191;
    var msk_1 = (1 << plvl) - 1;
    var prev = st.p || new u16(32768), head = st.h || new u16(msk_1 + 1);
    var bs1_1 = Math.ceil(plvl / 3), bs2_1 = 2 * bs1_1;
    var hsh = function(i2) {
      return (dat[i2] ^ dat[i2 + 1] << bs1_1 ^ dat[i2 + 2] << bs2_1) & msk_1;
    };
    var syms = new i32(25e3);
    var lf = new u16(288), df = new u16(32);
    var lc_1 = 0, eb = 0, i = st.i || 0, li = 0, wi = st.w || 0, bs = 0;
    for (; i + 2 < s; ++i) {
      var hv = hsh(i);
      var imod = i & 32767, pimod = head[hv];
      prev[imod] = pimod;
      head[hv] = imod;
      if (wi <= i) {
        var rem = s - i;
        if ((lc_1 > 7e3 || li > 24576) && (rem > 423 || !lst)) {
          pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i - bs, pos);
          li = lc_1 = eb = 0, bs = i;
          for (var j = 0; j < 286; ++j)
            lf[j] = 0;
          for (var j = 0; j < 30; ++j)
            df[j] = 0;
        }
        var l = 2, d = 0, ch_1 = c, dif = imod - pimod & 32767;
        if (rem > 2 && hv == hsh(i - dif)) {
          var maxn = Math.min(n, rem) - 1;
          var maxd = Math.min(32767, i);
          var ml = Math.min(258, rem);
          while (dif <= maxd && --ch_1 && imod != pimod) {
            if (dat[i + l] == dat[i + l - dif]) {
              var nl = 0;
              for (; nl < ml && dat[i + nl] == dat[i + nl - dif]; ++nl)
                ;
              if (nl > l) {
                l = nl, d = dif;
                if (nl > maxn)
                  break;
                var mmd = Math.min(dif, nl - 2);
                var md = 0;
                for (var j = 0; j < mmd; ++j) {
                  var ti = i - dif + j & 32767;
                  var pti = prev[ti];
                  var cd = ti - pti & 32767;
                  if (cd > md)
                    md = cd, pimod = ti;
                }
              }
            }
            imod = pimod, pimod = prev[imod];
            dif += imod - pimod & 32767;
          }
        }
        if (d) {
          syms[li++] = 268435456 | revfl[l] << 18 | revfd[d];
          var lin = revfl[l] & 31, din = revfd[d] & 31;
          eb += fleb[lin] + fdeb[din];
          ++lf[257 + lin];
          ++df[din];
          wi = i + l;
          ++lc_1;
        } else {
          syms[li++] = dat[i];
          ++lf[dat[i]];
        }
      }
    }
    for (i = Math.max(i, wi); i < s; ++i) {
      syms[li++] = dat[i];
      ++lf[dat[i]];
    }
    pos = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i - bs, pos);
    if (!lst) {
      st.r = pos & 7 | w[pos / 8 | 0] << 3;
      pos -= 7;
      st.h = head, st.p = prev, st.i = i, st.w = wi;
    }
  } else {
    for (var i = st.w || 0; i < s + lst; i += 65535) {
      var e = i + 65535;
      if (e >= s) {
        w[pos / 8 | 0] = lst;
        e = s;
      }
      pos = wfblk(w, pos + 1, dat.subarray(i, e));
    }
    st.i = s;
  }
  return slc(o, 0, pre + shft(pos) + post);
};
var crct = /* @__PURE__ */ (function() {
  var t = new Int32Array(256);
  for (var i = 0; i < 256; ++i) {
    var c = i, k = 9;
    while (--k)
      c = (c & 1 && -306674912) ^ c >>> 1;
    t[i] = c;
  }
  return t;
})();
var crc = function() {
  var c = -1;
  return {
    p: function(d) {
      var cr = c;
      for (var i = 0; i < d.length; ++i)
        cr = crct[cr & 255 ^ d[i]] ^ cr >>> 8;
      c = cr;
    },
    d: function() {
      return ~c;
    }
  };
};
var dopt = function(dat, opt, pre, post, st) {
  if (!st) {
    st = { l: 1 };
    if (opt.dictionary) {
      var dict = opt.dictionary.subarray(-32768);
      var newDat = new u8(dict.length + dat.length);
      newDat.set(dict);
      newDat.set(dat, dict.length);
      dat = newDat;
      st.w = dict.length;
    }
  }
  return dflt(dat, opt.level == null ? 6 : opt.level, opt.mem == null ? st.l ? Math.ceil(Math.max(8, Math.min(13, Math.log(dat.length))) * 1.5) : 20 : 12 + opt.mem, pre, post, st);
};
var mrg = function(a, b) {
  var o = {};
  for (var k in a)
    o[k] = a[k];
  for (var k in b)
    o[k] = b[k];
  return o;
};
var b2 = function(d, b) {
  return d[b] | d[b + 1] << 8;
};
var b4 = function(d, b) {
  return (d[b] | d[b + 1] << 8 | d[b + 2] << 16 | d[b + 3] << 24) >>> 0;
};
var b8 = function(d, b) {
  return b4(d, b) + b4(d, b + 4) * 4294967296;
};
var wbytes = function(d, b, v) {
  for (; v; ++b)
    d[b] = v, v >>>= 8;
};
function deflateSync(data, opts) {
  return dopt(data, opts || {}, 0, 0);
}
function inflateSync(data, opts) {
  return inflt(data, { i: 2 }, opts && opts.out, opts && opts.dictionary);
}
var fltn = function(d, p, t, o) {
  for (var k in d) {
    var val = d[k], n = p + k, op = o;
    if (Array.isArray(val))
      op = mrg(o, val[1]), val = val[0];
    if (ArrayBuffer.isView(val))
      t[n] = [val, op];
    else {
      t[n += "/"] = [new u8(0), op];
      fltn(val, n, t, o);
    }
  }
};
var te = typeof TextEncoder != "undefined" && /* @__PURE__ */ new TextEncoder();
var td = typeof TextDecoder != "undefined" && /* @__PURE__ */ new TextDecoder();
var tds = 0;
try {
  td.decode(et, { stream: true });
  tds = 1;
} catch (e) {
}
var dutf8 = function(d) {
  for (var r = "", i = 0; ; ) {
    var c = d[i++];
    var eb = (c > 127) + (c > 223) + (c > 239);
    if (i + eb > d.length)
      return { s: r, r: slc(d, i - 1) };
    if (!eb)
      r += String.fromCharCode(c);
    else if (eb == 3) {
      c = ((c & 15) << 18 | (d[i++] & 63) << 12 | (d[i++] & 63) << 6 | d[i++] & 63) - 65536, r += String.fromCharCode(55296 | c >> 10, 56320 | c & 1023);
    } else if (eb & 1)
      r += String.fromCharCode((c & 31) << 6 | d[i++] & 63);
    else
      r += String.fromCharCode((c & 15) << 12 | (d[i++] & 63) << 6 | d[i++] & 63);
  }
};
function strToU8(str, latin1) {
  if (latin1) {
    var ar_1 = new u8(str.length);
    for (var i = 0; i < str.length; ++i)
      ar_1[i] = str.charCodeAt(i);
    return ar_1;
  }
  if (te)
    return te.encode(str);
  var l = str.length;
  var ar = new u8(str.length + (str.length >> 1));
  var ai = 0;
  var w = function(v) {
    ar[ai++] = v;
  };
  for (var i = 0; i < l; ++i) {
    if (ai + 5 > ar.length) {
      var n = new u8(ai + 8 + (l - i << 1));
      n.set(ar);
      ar = n;
    }
    var c = str.charCodeAt(i);
    if (c < 128 || latin1)
      w(c);
    else if (c < 2048)
      w(192 | c >> 6), w(128 | c & 63);
    else if (c > 55295 && c < 57344)
      c = 65536 + (c & 1023 << 10) | str.charCodeAt(++i) & 1023, w(240 | c >> 18), w(128 | c >> 12 & 63), w(128 | c >> 6 & 63), w(128 | c & 63);
    else
      w(224 | c >> 12), w(128 | c >> 6 & 63), w(128 | c & 63);
  }
  return slc(ar, 0, ai);
}
function strFromU8(dat, latin1) {
  if (latin1) {
    var r = "";
    for (var i = 0; i < dat.length; i += 16384)
      r += String.fromCharCode.apply(null, dat.subarray(i, i + 16384));
    return r;
  } else if (td) {
    return td.decode(dat);
  } else {
    var _a2 = dutf8(dat), s = _a2.s, r = _a2.r;
    if (r.length)
      err(8);
    return s;
  }
}
var slzh = function(d, b) {
  return b + 30 + b2(d, b + 26) + b2(d, b + 28);
};
var zh = function(d, b, z) {
  var fnl = b2(d, b + 28), efl = b2(d, b + 30), fn = strFromU8(d.subarray(b + 46, b + 46 + fnl), !(b2(d, b + 8) & 2048)), es = b + 46 + fnl;
  var _a2 = z64hs(d, es, efl, z, b4(d, b + 20), b4(d, b + 24), b4(d, b + 42)), sc = _a2[0], su = _a2[1], off = _a2[2];
  return [b2(d, b + 10), sc, su, fn, es + efl + b2(d, b + 32), off];
};
var z64hs = function(d, b, l, z, sc, su, off) {
  var nsc = sc == 4294967295, nsu = su == 4294967295, noff = off == 4294967295, e = b + l;
  var nf = nsc + nsu + noff;
  if (z && nf) {
    for (; b + 4 < e; b += 4 + b2(d, b + 2)) {
      if (b2(d, b) == 1) {
        return [
          nsc ? b8(d, b + 4 + 8 * nsu) : sc,
          nsu ? b8(d, b + 4) : su,
          noff ? b8(d, b + 4 + 8 * (nsu + nsc)) : off,
          1
        ];
      }
    }
    if (z < 2)
      err(13);
  }
  return [sc, su, off, 0];
};
var exfl = function(ex) {
  var le = 0;
  if (ex) {
    for (var k in ex) {
      var l = ex[k].length;
      if (l > 65535)
        err(9);
      le += l + 4;
    }
  }
  return le;
};
var wzh = function(d, b, f, fn, u, c, ce, co) {
  var fl2 = fn.length, ex = f.extra, col = co && co.length;
  var exl = exfl(ex);
  wbytes(d, b, ce != null ? 33639248 : 67324752), b += 4;
  if (ce != null)
    d[b++] = 20, d[b++] = f.os;
  d[b] = 20, b += 2;
  d[b++] = f.flag << 1 | (c < 0 && 8), d[b++] = u && 8;
  d[b++] = f.compression & 255, d[b++] = f.compression >> 8;
  var dt = new Date(f.mtime == null ? Date.now() : f.mtime), y = dt.getFullYear() - 1980;
  if (y < 0 || y > 119)
    err(10);
  wbytes(d, b, y << 25 | dt.getMonth() + 1 << 21 | dt.getDate() << 16 | dt.getHours() << 11 | dt.getMinutes() << 5 | dt.getSeconds() >> 1), b += 4;
  if (c != -1) {
    wbytes(d, b, f.crc);
    wbytes(d, b + 4, c < 0 ? -c - 2 : c);
    wbytes(d, b + 8, f.size);
  }
  wbytes(d, b + 12, fl2);
  wbytes(d, b + 14, exl), b += 16;
  if (ce != null) {
    wbytes(d, b, col);
    wbytes(d, b + 6, f.attrs);
    wbytes(d, b + 10, ce), b += 14;
  }
  d.set(fn, b);
  b += fl2;
  if (exl) {
    for (var k in ex) {
      var exf = ex[k], l = exf.length;
      wbytes(d, b, +k);
      wbytes(d, b + 2, l);
      d.set(exf, b + 4), b += 4 + l;
    }
  }
  if (col)
    d.set(co, b), b += col;
  return b;
};
var wzf = function(o, b, c, d, e) {
  wbytes(o, b, 101010256);
  wbytes(o, b + 8, c);
  wbytes(o, b + 10, c);
  wbytes(o, b + 12, d);
  wbytes(o, b + 16, e);
};
function zipSync(data, opts) {
  if (!opts)
    opts = {};
  var r = {};
  var files = [];
  fltn(data, "", r, opts);
  var o = 0;
  var tot = 0;
  for (var fn in r) {
    var _a2 = r[fn], file = _a2[0], p = _a2[1];
    var compression = p.level == 0 ? 0 : 8;
    var f = strToU8(fn), s = f.length;
    var com = p.comment, m = com && strToU8(com), ms = m && m.length;
    var exl = exfl(p.extra);
    if (s > 65535)
      err(11);
    var d = compression ? deflateSync(file, p) : file, l = d.length;
    var c = crc();
    c.p(file);
    files.push(mrg(p, {
      size: file.length,
      crc: c.d(),
      c: d,
      f,
      m,
      u: s != fn.length || m && com.length != ms,
      o,
      compression
    }));
    o += 30 + s + exl + l;
    tot += 76 + 2 * (s + exl) + (ms || 0) + l;
  }
  var out = new u8(tot + 22), oe = o, cdl = tot - o;
  for (var i = 0; i < files.length; ++i) {
    var f = files[i];
    wzh(out, f.o, f, f.f, f.u, f.c.length);
    var badd = 30 + f.f.length + exfl(f.extra);
    out.set(f.c, f.o + badd);
    wzh(out, o, f, f.f, f.u, f.c.length, f.o, f.m), o += 16 + badd + (f.m ? f.m.length : 0);
  }
  wzf(out, o, files.length, cdl, oe);
  return out;
}
function unzipSync(data, opts) {
  var files = {};
  var e = data.length - 22;
  for (; b4(data, e) != 101010256; --e) {
    if (!e || data.length - e > 65558)
      err(13);
  }
  ;
  var c = b2(data, e + 8);
  if (!c)
    return {};
  var o = b4(data, e + 16);
  var z = b4(data, e - 20) == 117853008;
  if (z) {
    var ze = b4(data, e - 12);
    z = b4(data, ze) == 101075792;
    if (z) {
      c = b4(data, ze + 32);
      o = b4(data, ze + 48);
    }
  }
  var fltr = opts && opts.filter;
  for (var i = 0; i < c; ++i) {
    var _a2 = zh(data, o, z), c_2 = _a2[0], sc = _a2[1], su = _a2[2], fn = _a2[3], no = _a2[4], off = _a2[5], b = slzh(data, off);
    o = no;
    if (!fltr || fltr({
      name: fn,
      size: sc,
      originalSize: su,
      compression: c_2
    })) {
      if (!c_2)
        files[fn] = slc(data, b, b + sc);
      else if (c_2 == 8)
        files[fn] = inflateSync(data.subarray(b, b + sc), { out: new u8(su) });
      else
        err(14, "unknown compression type " + c_2);
    }
  }
  return files;
}

// integrations/tapd-report/src/main/xlsx-cell-images.ts
var spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
var officeRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
var packageRel = "http://schemas.openxmlformats.org/package/2006/relationships";
var rich = "http://schemas.microsoft.com/office/spreadsheetml/2017/richdata";
var richRel = "http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel";
var header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
function embedCellImages(input, images) {
  if (!images.length) return input;
  const parts = unzipSync(input);
  const zip = { ...parts };
  const set = (name, xml) => {
    zip[name] = strToU8(xml);
  };
  const patch = (name, end, addition) => {
    const xml = strFromU8(parts[name]);
    if (!xml.includes(end)) throw new Error("\u65E0\u6CD5\u5199\u5165\u6708\u62A5\u56FE\u7247");
    set(name, xml.replace(end, addition + end));
  };
  const byAddress = new Map(images.map((image, i) => [image.address, i + 1]));
  const sheet = "xl/worksheets/sheet1.xml";
  let linked = 0;
  set(sheet, strFromU8(parts[sheet]).replace(/<c r="([A-Z]+\d+)"[^>]*>/g, (tag, address) => {
    const index = byAddress.get(address);
    if (!index) return tag;
    linked++;
    return tag.replace(/>$/, ` vm="${index}">`);
  }));
  if (linked !== images.length) throw new Error("\u6708\u62A5\u56FE\u7247\u4E0E\u884C\u672A\u80FD\u5BF9\u5E94");
  const richParts = [
    ["metadata.xml", `${officeRel}/sheetMetadata`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"],
    ["richData/richValueRel.xml", "http://schemas.microsoft.com/office/2022/10/relationships/richValueRel", "application/vnd.ms-excel.richvaluerel+xml"],
    ["richData/rdrichvalue.xml", "http://schemas.microsoft.com/office/2017/06/relationships/rdRichValue", "application/vnd.ms-excel.rdrichvalue+xml"],
    ["richData/rdrichvaluestructure.xml", "http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueStructure", "application/vnd.ms-excel.rdrichvaluestructure+xml"],
    ["richData/rdRichValueTypes.xml", "http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueTypes", "application/vnd.ms-excel.rdrichvaluetypes+xml"]
  ];
  patch("xl/_rels/workbook.xml.rels", "</Relationships>", richParts.map(([target, type], i) => `<Relationship Id="rIdTapdImage${i + 1}" Type="${type}" Target="${target}"/>`).join(""));
  patch("[Content_Types].xml", "</Types>", '<Default Extension="jpeg" ContentType="image/jpeg"/>' + richParts.map(([name, , type]) => `<Override PartName="/xl/${name}" ContentType="${type}"/>`).join(""));
  const indexed = (fn) => images.map((_, i) => fn(i)).join("");
  const count = images.length;
  set("xl/metadata.xml", header + `<metadata xmlns="${spreadsheet}" xmlns:xlrd="${rich}"><metadataTypes count="1"><metadataType name="XLRICHVALUE" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1"/></metadataTypes><futureMetadata name="XLRICHVALUE" count="${count}">` + indexed((i) => `<bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="${i}"/></ext></extLst></bk>`) + `</futureMetadata><valueMetadata count="${count}">` + indexed((i) => `<bk><rc t="1" v="${i}"/></bk>`) + "</valueMetadata></metadata>");
  set("xl/richData/richValueRel.xml", header + `<richValueRels xmlns="${richRel}" xmlns:r="${officeRel}">` + indexed((i) => `<rel r:id="rId${i + 1}"/>`) + "</richValueRels>");
  set("xl/richData/_rels/richValueRel.xml.rels", header + `<Relationships xmlns="${packageRel}">` + indexed((i) => `<Relationship Id="rId${i + 1}" Type="${officeRel}/image" Target="../media/image${i + 1}.jpeg"/>`) + "</Relationships>");
  set("xl/richData/rdrichvalue.xml", header + `<rvData xmlns="${rich}" count="${count}">` + indexed((i) => `<rv s="0"><v>${i}</v><v>5</v><v>\u6E38\u620F\u622A\u56FE</v></rv>`) + "</rvData>");
  set("xl/richData/rdrichvaluestructure.xml", header + `<rvStructures xmlns="${rich}" count="1"><s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/><k n="Text" t="s"/></s></rvStructures>`);
  const keyFlags = ["_Self", "_DisplayString", "_Flags", "_Format", "_SubLabel", "_Attribution", "_Icon", "_Display", "_CanonicalPropertyNames", "_ClassificationId"];
  set("xl/richData/rdRichValueTypes.xml", header + `<rvTypesInfo xmlns="${rich}2" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x="${spreadsheet}" mc:Ignorable="x"><global><keyFlags>` + keyFlags.map((key) => `<key name="${key}">${key === "_Self" ? '<flag name="ExcludeFromFile" value="1"/>' : ""}<flag name="ExcludeFromCalcComparison" value="1"/></key>`).join("") + "</keyFlags></global></rvTypesInfo>");
  images.forEach(({ data }, i) => {
    zip[`xl/media/image${i + 1}.jpeg`] = [data, { level: 0 }];
  });
  return zipSync(zip, { level: 6 });
}

// integrations/tapd-report/src/main/exporter.ts
var safeFilename = (text) => text.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "").slice(0, 120) || "\u62A5\u8868";
function suggestedName(kind, period, state, draft) {
  const prefix = draft ? "\u8349\u7A3F--" : "";
  return kind === "xlsx" ? `${prefix}\u57FA\u5730--${Number(period.start.slice(5, 7))}\u6708UI\u63D0\u5355--${safeFilename(state.settings.person)}.xlsx` : `${prefix}${kind === "csv" ? "TAPD\u539F\u59CB\u6E05\u5355" : "\u5468\u62A5"}--${period.start}\u81F3${period.end}.${kind}`;
}
function unusedPath(path4) {
  const ext = extname(path4), stem = basename(path4, ext);
  let n = 2, next = path4;
  while (existsSync3(next)) next = join2(dirname2(path4), `${stem} (${n++})${ext}`);
  return next;
}
function csvCell2(value) {
  const text = /^[\s]*[=+@-]/.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}
function rawCsv(state, period) {
  const header2 = [
    "\u5B8C\u6574ID",
    "\u77EDID",
    "\u9879\u76EEID",
    "\u9879\u76EE",
    "\u7C7B\u578B",
    "\u539F\u59CB\u6807\u9898",
    "\u72B6\u6001",
    "\u5F53\u524D\u5904\u7406\u4EBA",
    "\u5904\u7406\u65F6\u95F4\uFF08\u5317\u4EAC\u65F6\u95F4\uFF09",
    "\u94FE\u63A5",
    "\u91C7\u96C6\u65F6\u95F4",
    "\u91C7\u96C6\u5B8C\u6574\u6027",
    "\u91C7\u96C6\u8303\u56F4"
  ];
  const rows = (state.capture?.items ?? []).filter((i) => inPeriod(i.processedAt.slice(0, 10), period)).map((i) => [
    i.id,
    i.shortId,
    i.workspaceId,
    i.workspaceName,
    i.type,
    i.title,
    i.status,
    i.owner,
    i.processedAt,
    i.url,
    state.capture.capturedAt,
    state.capture.complete && captureCovers(state.capture, period) ? "\u5B8C\u6574" : "\u6240\u9009\u8303\u56F4\u672A\u5B8C\u6574\u91C7\u96C6",
    captureScopeLabel(state.capture)
  ]);
  return "\uFEFF" + [header2, ...rows].map((row) => row.map(csvCell2).join(",")).join("\r\n");
}
function exportProblems(state, period) {
  const report = buildReport(state, period);
  const issues = [...report.issues];
  if (!state.capture) issues.unshift("\u5C1A\u672A\u91C7\u96C6 TAPD");
  else if (!state.capture.complete) issues.unshift("\u91C7\u96C6\u4E0D\u5B8C\u6574\uFF0C\u8BF7\u91CD\u65B0\u6293\u53D6");
  if (!report.entries.length) issues.push("\u6240\u9009\u65E5\u671F\u6CA1\u6709\u7EB3\u5165\u7684\u4E8B\u9879");
  return issues;
}
function selectReportBugImages(state, period, groups) {
  const mediaByBug = new Map(groups.map((group) => [group.bugId, group]));
  const rawByKey = new Map((state.capture?.items ?? []).map((item) => [item.key, item]));
  const seen = /* @__PURE__ */ new Set();
  const selected = [];
  for (const entry of buildReport(state, period).entries) {
    for (const key of entry.sourceKeys) {
      const raw = rawByKey.get(key);
      if (!raw || seen.has(raw.shortId)) continue;
      seen.add(raw.shortId);
      const group = mediaByBug.get(raw.shortId);
      for (const item of group?.items ?? []) {
        if (item.kind !== "image") continue;
        selected.push({
          bugId: raw.shortId,
          mediaId: item.id,
          title: entry.title,
          source: item.source,
          fileName: item.fileName,
          width: item.width,
          height: item.height,
          url: raw.url
        });
      }
    }
  }
  return selected;
}
async function writeExport(path4, kind, state, period, draft, template, images = []) {
  const problems = exportProblems(state, period);
  if (kind !== "csv" && problems.length && !draft)
    throw new Error(
      `\u8BF7\u5148\u5B8C\u6210\u6574\u7406\uFF0C\u6216\u9009\u62E9\u5BFC\u51FA\u8349\u7A3F\uFF1A${problems.slice(0, 3).join("\uFF1B")}`
    );
  const report = buildReport(state, period);
  if (kind === "csv") {
    await writeFile2(path4, rawCsv(state, period), {
      encoding: "utf8",
      flag: "wx"
    });
    return { imageCount: 0, failedCount: 0 };
  }
  if (kind !== "xlsx") {
    await writeFile2(
      path4,
      kind === "md" ? weeklyMarkdown(report, draft, state.settings.weeklyContent) : weeklyText(report, draft, state.settings.weeklyContent),
      { encoding: "utf8", flag: "wx" }
    );
    return { imageCount: 0, failedCount: 0 };
  }
  const source = new ExcelJS.Workbook();
  await source.xlsx.readFile(template);
  const original = source.worksheets[0];
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(original.name, {
    pageSetup: structuredClone(original.pageSetup),
    properties: structuredClone(original.properties)
  });
  for (let col = 1; col <= 12; col++) {
    sheet.getColumn(col).width = original.getColumn(col).width;
    sheet.getCell(1, col).value = original.getCell(1, col).value;
    sheet.getCell(1, col).style = structuredClone(
      original.getCell(1, col).style
    );
  }
  sheet.getRow(1).height = original.getRow(1).height;
  const styles = Array.from(
    { length: 12 },
    (_, i) => structuredClone(original.getCell(2, i + 1).style)
  );
  const defaultHeight = original.getRow(2).height ?? 80;
  const rawByKey = new Map((state.capture?.items ?? []).map((item) => [item.key, item]));
  const rowsByTicket = /* @__PURE__ */ new Map();
  const rowsBySource = /* @__PURE__ */ new Map();
  for (const group of reportGroups(report.entries)) {
    group.entries.forEach((entry, index) => {
      const prefix = index === 0 ? `${group.label}${effortText(group.units)}\u4EBA\u5929` : "";
      const name = `${draft ? "\u3010\u8349\u7A3F\u3011" : ""}${prefix}\u3010${entry.category || "\u5F85\u5206\u7C7B"}\u3011${entry.title}`;
      const s = state.settings;
      const row = sheet.addRow([
        name,
        s.unit,
        /* @__PURE__ */ new Date(`${entry.dates.at(-1)}T00:00:00Z`),
        s.productionLevel || null,
        s.supplier,
        s.testOrder,
        s.content,
        s.width,
        s.height,
        s.method,
        entry.units / 100,
        s.person
      ]);
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        if (col <= 12) cell.style = structuredClone(styles[col - 1]);
      });
      row.getCell(3).numFmt = "yyyy/m/d";
      row.getCell(11).numFmt = "0.##";
      const textUnits = [...name].reduce(
        (sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 2 : 1),
        0
      );
      row.height = Math.max(defaultHeight, Math.ceil(textUnits / 58) * 15 + 12);
      for (const key of entry.sourceKeys) {
        rowsBySource.set(key, row.number);
        const id = rawByKey.get(key)?.shortId;
        if (id && !rowsByTicket.has(id)) rowsByTicket.set(id, row.number);
      }
    });
  }
  const rowOf = (image) => image.sourceKey ? rowsBySource.get(image.sourceKey) : rowsByTicket.get(image.bugId);
  const selected = images.filter((image) => rowOf(image) !== void 0).sort((a, b) => rowOf(a) - rowOf(b));
  const prepared = await prepareMonthlyImages(selected);
  const nextByRow = /* @__PURE__ */ new Map();
  let lastColumn = 12;
  const cells = prepared.images.map(({ source: source2, data }) => {
    const number = rowOf(source2);
    const row = sheet.getRow(number);
    const column = nextByRow.get(number) ?? 13;
    nextByRow.set(number, column + 1);
    lastColumn = Math.max(lastColumn, column);
    row.height = Math.max(row.height ?? 0, 148);
    const cell = row.getCell(column);
    cell.value = { error: "#VALUE!" };
    return { address: cell.address, data };
  });
  for (let i = 13; i <= lastColumn; i++) {
    sheet.getColumn(i).width = 36;
    const header2 = sheet.getCell(1, i);
    header2.style = structuredClone(sheet.getCell(1, 12).style);
    header2.value = i === 13 ? "\u6E38\u620F\u622A\u56FE" : `\u6E38\u620F\u622A\u56FE ${i - 12}`;
  }
  sheet.pageSetup.printArea = `A1:${sheet.getCell(1, lastColumn).address.replace(/1$/, "")}${Math.max(1, sheet.rowCount)}`;
  workbook.creator = "TAPD\u6708\u62A5\u5DE5\u5177";
  workbook.modified = /* @__PURE__ */ new Date();
  const buffer = await workbook.xlsx.writeBuffer();
  await writeFile2(path4, embedCellImages(Buffer.from(buffer), cells), { flag: "wx" });
  return { imageCount: cells.length, failedCount: prepared.failedCount };
}
export {
  BugMediaLibrary,
  LocalStore,
  TapdCollector,
  assertSafeImageUrl,
  buildReport,
  captureCovers,
  dateRange,
  exportProblems,
  extractBugImagesToDirectory,
  getBugImagePreview,
  listBugImagePreviews,
  normalizeBugImageCandidates,
  readBugImagesDOM,
  sanitizePathPart,
  selectBugImageTickets,
  selectMonthlyImageTickets,
  selectReportBugImages,
  suggestedName,
  unusedBugImageDirectory,
  unusedPath,
  weeklyHtml,
  weeklyText,
  writeExport
};

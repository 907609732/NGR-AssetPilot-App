import { useEffect, useMemo, useState } from "react";
import { LevelEditor } from "./LevelEditor";
import { ActionMenu } from "./ActionMenu";
import { BugMediaBrowser } from "./BugMediaBrowser";
import {
  buildReport,
  captureCovers,
  dateRange,
  defaultSettings,
  effortText,
  monthPeriod,
  previousWeekPeriod,
  signature,
  todayShanghai,
  validDate,
  validLevel,
  weeklyText,
  weekPeriod,
} from "../shared/report";
import type {
  Bridge,
  BugMediaGroup,
  ExportKind,
  LocalState,
  Override,
  Period,
  PreparedItem,
  Progress,
  WeeklyContentOptions,
} from "../shared/types";
declare global {
  interface Window {
    tapd: Bridge;
  }
}

const empty: LocalState = {
  capture: null,
  overrides: {},
  budgets: {},
  settings: defaultSettings,
  history: [],
  exports: [],
};
function loadSelection() {
  const fallback = {
    mode: "week" as "month" | "week" | "custom",
    month: todayShanghai().slice(0, 7),
    week: weekPeriod(),
    custom: weekPeriod(),
  };
  try {
    const saved = JSON.parse(
      localStorage.getItem("tapd-report-date-selection") ?? "null",
    );
    if (!saved || !["month", "week", "custom"].includes(saved.mode))
      return fallback;
    monthPeriod(saved.month);
    dateRange(saved.week.start, saved.week.end);
    dateRange(saved.custom.start, saved.custom.end);
    // Every launch starts with this week's report; retain other date choices
    // for when the user explicitly switches to a month or custom range.
    return { ...saved, mode: "week", week: weekPeriod() } as typeof fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [initial] = useState(loadSelection);
  const [state, setState] = useState<LocalState>(empty);
  const [mode, setMode] = useState<"month" | "week" | "custom">(initial.mode);
  const [view, setView] = useState<"monthly" | "weekly" | "media">(
    initial.mode === "week" ? "weekly" : "monthly",
  );
  const [month, setMonth] = useState(initial.month);
  const [week, setWeek] = useState<Period>(initial.week);
  const [custom, setCustom] = useState<Period>(initial.custom);
  const [busyTask, setBusyTask] = useState<"collect" | "images" | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [showAllLevels, setShowAllLevels] = useState(false);
  const [tapdReady, setTapdReady] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(false);
  const [includeBugImages, setIncludeBugImages] = useState(true);
  const [savedPath, setSavedPath] = useState("");
  useEffect(() => {
    if (!notice || savedPath) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice, savedPath]);
  const [openBugId, setOpenBugId] = useState("");
  const [mediaGroups, setMediaGroups] = useState<BugMediaGroup[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [mediaRefresh, setMediaRefresh] = useState(0);
  const exportsKey = JSON.stringify(state.exports);
  const capturedAt = state.capture?.capturedAt;
  const captureTime = capturedAt && Number.isFinite(Date.parse(capturedAt))
    ? new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).format(new Date(capturedAt))
    : capturedAt ? "时间未知" : "尚未抓取";
  const period = useMemo(
    () =>
      mode === "month" ? monthPeriod(month) : mode === "week" ? week : custom,
    [mode, month, week, custom],
  );
  const invalidPeriod =
    !validDate(period.start) ||
    !validDate(period.end) ||
    period.start > period.end ||
    (Date.parse(period.end) - Date.parse(period.start)) / 86400000 >= 370;
  const busy = busyTask !== null;
  const report = useMemo(
    () =>
      buildReport(
        invalidPeriod ? empty : state,
        invalidPeriod ? monthPeriod(todayShanghai().slice(0, 7)) : period,
      ),
    [state, period, invalidPeriod],
  );
  const covered = captureCovers(state.capture, period);
  const needsCapture = !state.capture?.complete || !covered;
  const included = report.items.filter((item) => item.included);
  const bugCount = new Set(
    report.items
      .filter((item) => String(item.type).toLowerCase() === "bug")
      .map((item) => `${item.workspaceId}:${item.id}`),
  ).size;
  const pending = included.filter(
    (item) => !validLevel(item.level) || !item.category.trim() || item.changed,
  );
  const confirmationItems = showAllLevels ? included : pending;
  const categories = [
    ...new Set([
      "运营活动",
      "商业化",
      ...state.settings.rules.map((rule) => rule.category),
      ...included.map((item) => item.category).filter(Boolean),
    ]),
  ];
  const issues = [
    ...(!state.capture?.complete ? ["采集尚未完成"] : []),
    ...report.issues,
  ];
  const exportDisabled =
    busy ||
    saving ||
    invalidPeriod ||
    !report.entries.length ||
    (!draft && issues.length > 0);
  const canConfirm = included.length > 0 && !invalidPeriod;
  const confirmationsVisible = view !== "media" && confirmOpen && confirmationItems.length > 0;
  const nextStep = /登录|账号发生变化/.test(error) || (!state.capture && !tapdReady)
    ? 1
    : needsCapture || !canConfirm
      ? 2
      : pending.length ? 3 : 4;
  const exportLabel = mode === "month" ? "下载月报 Excel" : "复制周报";
  async function run<T>(fn: () => Promise<T>, message?: string) {
    setError("");
    try {
      const result = await fn();
      if (message) setNotice(message);
      return result;
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : String(e),
      );
      return undefined;
    }
  }
  useEffect(() => {
    void run(async () => setState(await window.tapd.load()));
    return window.tapd.onProgress((update) => {
      if (update.phase === "ready" && update.message.startsWith("登录已就绪")) setTapdReady(true);
      setProgress(update);
    });
  }, []);
  useEffect(() => {
    if (!invalidPeriod)
      localStorage.setItem(
        "tapd-report-date-selection",
        JSON.stringify({ mode, month, week, custom }),
      );
  }, [mode, month, week, custom, invalidPeriod]);
  useEffect(() => {
    let active = true;
    setMediaGroups([]);
    setMediaError("");
    if (invalidPeriod) {
      setMediaLoading(false);
      return () => {
        active = false;
      };
    }
    setMediaLoading(true);
    void window.tapd
      .listBugMedia({ period })
      .then((groups) => {
        if (active) setMediaGroups(groups);
      })
      .catch((error) => {
        if (active) setMediaError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => { if (active) setMediaLoading(false); });
    return () => {
      active = false;
    };
  }, [period.start, period.end, invalidPeriod, exportsKey, mediaRefresh]);
  async function collect(all = false) {
    setBusyTask("collect");
    setConfirmOpen(false);
    setShowAllLevels(false);
    setNotice("");
    setSavedPath("");
    try {
      await run(async () =>
        setState(
          await window.tapd.collect(
            all ? { kind: "all" } : { kind: "range", period },
          ),
        ),
      );
    } finally {
      setBusyTask(null);
    }
  }
  async function extractBugImages() {
    setBusyTask("images");
    setNotice("");
    setSavedPath("");
    try {
      const result = await run(() => window.tapd.extractBugImages({ period }));
      if (!result) return;
      setSavedPath(result.outputPath);
      const refreshed = await run(() => window.tapd.load());
      if (refreshed) setState(refreshed);
      setView("media");
      setMediaRefresh((value) => value + 1);
      setNotice(
        result.message
          ? `${result.message}；已保留 ${result.imageCount} 张图片、${result.videoCount ?? 0} 个视频，失败 ${result.failedCount} 项`
          : result.canceled
          ? `已停止提取：保留 ${result.imageCount} 张图片、${result.videoCount ?? 0} 个视频，失败 ${result.failedCount} 项`
          : `Bug 媒体提取完成：${result.imageCount} 张图片、${result.videoCount ?? 0} 个视频，重复 ${result.duplicateCount} 项，失败 ${result.failedCount} 项`,
      );
    } finally {
      setBusyTask(null);
    }
  }
  async function output(kind: ExportKind) {
    const withImages = kind === "xlsx" && includeBugImages;
    setNotice("");
    setSavedPath("");
    if (withImages) setProgress(null);
    setSaving(true);
    try {
      await run(async () => {
        const path = await window.tapd.export({
          kind,
          period,
          draft: kind === "csv" ? !state.capture?.complete || !covered : draft,
          includeBugImages: withImages,
        });
        if (path) {
          setSavedPath(path);
          setState(await window.tapd.load());
          setNotice(kind === "xlsx" ? "月报已保存" : "报表已保存");
        }
      });
    } finally { setSaving(false); }
  }
  async function clearAllData() {
    setNotice("");
    setSavedPath("");
    const cleared = await run(() => window.tapd.clearAllData());
    if (!cleared) return;
    localStorage.removeItem("tapd-report-date-selection");
    const currentWeek = weekPeriod();
    setState(cleared);
    setMode("week");
    setView("weekly");
    setMonth(todayShanghai().slice(0, 7));
    setWeek(currentWeek);
    setCustom(currentWeek);
    setDraft(false);
    setIncludeBugImages(true);
    setProgress(null);
    setConfirmOpen(false);
    setShowAllLevels(false);
    setMediaGroups([]);
    setOpenBugId("");
    setNotice("所有报表数据已清除");
  }
  async function saveWeeklyContent(patch: WeeklyContentOptions) {
    setSaving(true);
    const settings = {
      ...state.settings,
      weeklyContent: { ...state.settings.weeklyContent, ...patch },
    };
    const previous = state;
    setState({ ...state, settings });
    const saved = await run(() => window.tapd.save({ settings }));
    setState(saved ?? previous);
    setSaving(false);
  }
  async function confirmItem(item: PreparedItem, patch: Override) {
    setSaving(true);
    setNotice("");
    setSavedPath("");
    const saved = await run(
      async () => {
        // A merged item must keep a single grade/category across all its source
        // rows, including captured dates outside the selected week.
        const keys =
          item.mergeId &&
          (patch.level !== undefined || patch.category !== undefined)
            ? state
                .capture!.items.filter(
                  (raw) => state.overrides[raw.key]?.mergeId === item.mergeId,
                )
                .map((raw) => raw.key)
            : [item.key];
        setState(
          await window.tapd.save({
            overrides: Object.fromEntries(keys.map((key) => [key, patch])),
          }),
        );
        return true;
      },
      patch.level !== undefined
        ? "S 等级已保存，报表已更新"
        : patch.category !== undefined
          ? "分类已保存，报表已更新"
          : "原始信息已核对",
    );
    setSaving(false);
    return saved === true;
  }
  function levelSelect(item: PreparedItem) {
    return (
      <LevelEditor
        key={item.key}
        shortId={item.shortId}
        value={item.level}
        disabled={busy || saving}
        onSave={(level) => confirmItem(item, { level })}
      />
    );
  }
  const copyWeekly = () =>
    run(
      () => window.tapd.copy({ period, html: false, draft }),
      "周报纯文本已复制",
    );

  return (
    <main className="report-app">
      <header className="app-header">
        <h1>报表预览</h1>
        <div className="header-actions">
          <span>{state.settings.person}</span>
        </div>
      </header>
      <div className="content">
        <div className="period-toolbar">
          <div className="period-left">
            <div className="segmented">
              <button
                aria-pressed={mode === "week"}
                className={mode === "week" ? "selected" : ""}
                onClick={() => {
                  setMode("week");
                  setView("weekly");
                }}
                disabled={busy || saving}
              >
                周报
              </button>
              <button
                aria-pressed={mode === "month"}
                className={mode === "month" ? "selected" : ""}
                onClick={() => {
                  setMode("month");
                  setView("monthly");
                }}
                disabled={busy || saving}
              >
                月报
              </button>
            </div>
            <ActionMenu
              label={mode === "month"
                ? month || "选择月份"
                : period.start && period.end
                  ? `${period.start} 至 ${period.end}`
                  : "选择日期"}
              className="period-menu"
            >
              {mode === "month" ? (
                <label className="date-field">
                  报告月份
                  <input
                    aria-label="报告月份"
                    type="month"
                    disabled={busy || saving}
                    value={month}
                    onChange={(e) => {
                      if (e.target.value) setMonth(e.target.value);
                    }}
                  />
                </label>
              ) : (
                <div className="week-inputs">
                  <input
                    aria-label={mode === "week" ? "周报开始日期" : "采集开始日期"}
                    type="date"
                    disabled={busy || saving}
                    value={period.start}
                    onChange={(e) =>
                      mode === "week"
                        ? setWeek({ ...week, start: e.target.value })
                        : setCustom({ ...custom, start: e.target.value })
                    }
                  />
                  <span>至</span>
                  <input
                    aria-label={mode === "week" ? "周报结束日期" : "采集结束日期"}
                    type="date"
                    disabled={busy || saving}
                    value={period.end}
                    onChange={(e) =>
                      mode === "week"
                        ? setWeek({ ...week, end: e.target.value })
                        : setCustom({ ...custom, end: e.target.value })
                    }
                  />
                  {mode === "week" && (
                    <>
                      <button disabled={busy || saving} onClick={() => setWeek(weekPeriod())}>
                        本周
                      </button>
                      <button disabled={busy || saving} onClick={() => setWeek(previousWeekPeriod())}>
                        上周
                      </button>
                      <button disabled={busy || saving} onClick={() => {
                        const today = todayShanghai();
                        setWeek({ start: today, end: today });
                      }}>
                        今天
                      </button>
                    </>
                  )}
                </div>
              )}
            </ActionMenu>
          </div>
          <div className="report-actions">
            <ol className="report-steps" aria-label="报表操作步骤">
              <li aria-current={nextStep === 1 ? "step" : undefined}>
                <button
                  className={nextStep === 1 ? "primary" : "secondary"}
                  onClick={() => run(() => window.tapd.login())}
                  disabled={busy || saving}
                >
                  <span className="step-number" aria-hidden="true">1</span>
                  登录 TAPD
                </button>
              </li>
              <li aria-current={nextStep === 2 ? "step" : undefined}>
                <button
                  className={nextStep === 2 ? "primary" : "secondary"}
                  onClick={() => collect()}
                  disabled={busy || saving || invalidPeriod}
                >
                  <span className="step-number" aria-hidden="true">2</span>
                  {busyTask === "collect" ? "正在抓取…" : "抓取所选日期"}
                </button>
              </li>
              <li aria-current={nextStep === 3 ? "step" : undefined}>
                <button
                  className={nextStep === 3 ? "primary" : "secondary"}
                  aria-label="确认等级 / 分类"
                  aria-describedby={canConfirm ? "report-confirmation-status" : undefined}
                  aria-expanded={confirmationsVisible}
                  aria-controls="report-confirmations"
                  disabled={busy || saving || !canConfirm}
                  onClick={() => {
                    if (confirmationsVisible) {
                      setConfirmOpen(false);
                      return;
                    }
                    if (view === "media") setView(mode === "week" ? "weekly" : "monthly");
                    setShowAllLevels(pending.length === 0);
                    setConfirmOpen(true);
                  }}
                >
                  <span className="step-number" aria-hidden="true">3</span>
                  确认等级 / 分类
                  {canConfirm && (
                    <span className="step-state" id="report-confirmation-status">
                      {pending.length ? `${pending.length} 项待确认` : "已确认"}
                    </span>
                  )}
                </button>
              </li>
              <li className="report-export-step" aria-current={nextStep === 4 ? "step" : undefined}>
                <button
                  className={nextStep === 4 ? "primary" : "secondary"}
                  aria-label={mode === "month" ? undefined : "复制周报纯文本"}
                  disabled={exportDisabled}
                  onClick={mode === "month" ? () => output("xlsx") : copyWeekly}
                >
                  <span className="step-number" aria-hidden="true">4</span>
                  {exportLabel}
                </button>
                <ActionMenu label="导出" align="right" className="step-export-options">
                  <button
                    disabled={exportDisabled}
                    onClick={mode === "month" ? copyWeekly : () => output("xlsx")}
                  >
                    {mode === "month" ? "复制周报" : "下载月报 Excel"}
                  </button>
                  <button
                    disabled={exportDisabled}
                    onClick={() =>
                      run(
                        () => window.tapd.copy({ period, html: true, draft }),
                        "单列表格已复制，可粘贴到 Word 或在线文档",
                      )
                    }
                  >
                    复制周报单列表格
                  </button>
                  <button disabled={exportDisabled} onClick={() => output("txt")}>
                    下载 TXT
                  </button>
                  <button disabled={exportDisabled} onClick={() => output("md")}>
                    下载 Markdown
                  </button>
                  <button
                    disabled={busy || saving || invalidPeriod || !state.capture}
                    onClick={() => output("csv")}
                  >
                    原始清单 CSV
                  </button>
                  <label className="checkline report-image-option" title="自动提取并筛选游戏截图，插入对应月报行">
                    <input
                      type="checkbox"
                      checked={includeBugImages}
                      disabled={busy || saving}
                      onChange={(e) => setIncludeBugImages(e.target.checked)}
                    />
                    月报附带游戏截图
                  </label>
                  <label className="checkline">
                    <input
                      type="checkbox"
                      checked={draft}
                      onChange={(e) => setDraft(e.target.checked)}
                    />
                导出草稿
              </label>
                </ActionMenu>
              </li>
            </ol>
            <ActionMenu label="更多" align="right">
              <button
                className="secondary"
                onClick={() => void extractBugImages()}
                disabled={
                  busy ||
                  saving ||
                  invalidPeriod ||
                  !state.capture?.complete ||
                  !covered ||
                  bugCount === 0
                }
                title={
                  !state.capture
                    ? "请先抓取所选日期"
                    : !state.capture.complete
                      ? "当前采集尚未完成，请重新抓取"
                      : !covered
                        ? "所选日期超出当前采集范围"
                        : bugCount === 0
                          ? "当前日期范围没有 Bug 单"
                          : `提取当前范围内 ${bugCount} 个 Bug 单描述、评论和附件中的图片和视频`
                }
              >
                {busyTask === "images" ? "正在提取媒体…" : "提取 Bug 图片和视频"}
              </button>
              <button disabled={busy || saving} onClick={() => collect(true)}>
                抓取全部历史
              </button>
              <button
                className="danger-action"
                disabled={busy || saving}
                onClick={() => void clearAllData()}
              >
                清除所有数据
              </button>
            </ActionMenu>
          </div>
        </div>
        <div className="report-status">
          <p className="capture-snapshot">上次抓取：{captureTime}</p>
          {progress && !busy && !saving && progress.phase !== "incomplete" && (
            <span role="status">{progress.message}</span>
          )}
        </div>
        {invalidPeriod && (
          <p className="warning">请选择有效日期，单次最多 370 天</p>
        )}

        {progress && (busy || saving || progress.phase === "incomplete") && (
          <div
            role="status"
            className={`progress-line ${progress.phase === "incomplete" ? "warning" : ""}`}
          >
            <span className={busy || saving ? "spinner" : "status-dot"} />
            <span>{progress.message}</span>
            {(busy || (saving && progress.phase === "extracting-images")) && (
              <button onClick={() => run(() => window.tapd.cancel())}>
                {busyTask === "images" || saving ? "停止提取" : "停止并保存草稿"}
              </button>
            )}
          </div>
        )}
        {(error || notice) && (
          <div
            role="status"
            className={`notice ${error ? "error" : savedPath ? "success" : "success report-toast"}`}
          >
            <span>{error || notice}</span>
            {savedPath && !error && (
              <button
                onClick={() => run(() => window.tapd.openPath(savedPath))}
              >
                打开文件位置 ↗
              </button>
            )}
            <button
              aria-label="关闭提示"
              onClick={() => {
                setError("");
                setNotice("");
              }}
            >
              ×
            </button>
          </div>
        )}
        {state.capture && !covered && (
          <p className="warning">
            所选日期超出已采集范围。点击“抓取所选日期”获取相应数据。
          </p>
        )}
        {state.capture && !state.capture.complete && (
          <p className="warning">
            采集未完成：{state.capture.issues.join("；")}
            。当前数据可预览和导出草稿。
          </p>
        )}
        {confirmationsVisible && (
          <section
            id="report-confirmations"
            className="confirmation-section"
            aria-label="确认 S 等级与分类"
          >
            <div className="confirmation-heading">
              <h2>{showAllLevels ? "等级与分类" : "待确认项"}</h2>
              <button
                disabled={busy || saving}
                onClick={() => setShowAllLevels(!showAllLevels)}
              >
                {showAllLevels ? "只看待确认" : "查看全部等级"}
              </button>
            </div>
            <p className="confirmation-help">
              选择 S1、S2、S3 自动保存；其他等级点“自定义”，输入如 S4 或 4
              后点“保存等级”。Bug 单可在单号后点击“查看媒体”核对。
            </p>
            <ul className="confirmation-list">
              {confirmationItems.map((item) => (
                <li key={item.key}>
                  <div className="confirmation-item">
                    <div className="confirmation-meta-row">
                      <span className="confirmation-meta">
                        {item.dates[0]} · #{item.shortId}
                      </span>
                      {String(item.type).toLowerCase() === "bug" && (() => {
                        const media = mediaGroups.find((group) => group.bugId === item.shortId)?.items ?? [];
                        return (
                          <button
                            className="bug-image-toggle"
                            disabled={!media.length}
                            title={
                              media.length
                                ? `查看 Bug #${item.shortId} 的 ${media.length} 个媒体文件`
                                : "请在“更多”中选择“提取 Bug 图片和视频”"
                            }
                            onClick={() => { setOpenBugId(item.shortId); setView("media"); }}
                          >
                            查看媒体{media.length ? ` (${media.length})` : ""}
                          </button>
                        );
                      })()}
                    </div>
                    <p>{item.cleanTitle}</p>
                    <details>
                      <summary>
                        查看原始标题{item.changed ? "（内容已变化）" : ""}
                      </summary>
                      <p>{item.title}</p>
                      <p>
                        {item.processedAt} · {item.status}
                      </p>
                      {item.changed && (
                        <button
                          disabled={busy || saving}
                          onClick={() =>
                            confirmItem(item, {
                              acknowledgedSignature: signature(item),
                            })
                          }
                        >
                          已核对原始信息
                        </button>
                      )}
                    </details>
                  </div>
                  <div className="confirmation-field">
                    <span>S 等级</span>
                    {levelSelect(item)}
                  </div>
                  <label>
                    分类
                    <select
                      aria-label={`分类 ${item.shortId}`}
                      className={!item.category ? "needs-confirmation" : ""}
                      value={item.category}
                      disabled={busy || saving}
                      onChange={(e) =>
                        confirmItem(item, { category: e.target.value })
                      }
                    >
                      <option value="">待分类</option>
                      {categories.map((category) => (
                        <option key={category}>{category}</option>
                      ))}
                    </select>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        )}
        {state.capture && issues.length > 0 && (
          <details className="report-issues">
            <summary>尚有未确认内容，确认后可正式导出（查看详情）</summary>
            <p>在上方选择缺失的等级或分类；也可勾选“导出草稿”先复制或下载。</p>
            <ul>
              {issues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          </details>
        )}
        <div className="preview-heading">
          <div className="preview-tabs" role="tablist" aria-label="预览格式">
            <button
              role="tab"
              aria-selected={view === "weekly"}
              aria-controls="weekly-preview"
              id="weekly-tab"
              onClick={() => setView("weekly")}
            >
              周报内容
            </button>
            <button
              role="tab"
              aria-selected={view === "monthly"}
              aria-controls="monthly-preview"
              id="monthly-tab"
              onClick={() => setView("monthly")}
            >
              月报行预览
            </button>
            <button
              role="tab"
              aria-selected={view === "media"}
              aria-controls="bug-media-preview"
              id="bug-media-tab"
              onClick={() => setView("media")}
            >Bug 媒体</button>
          </div>
          {state.capture && (
            <span className="report-summary">
              <span>
                <strong>{report.includedCount}</strong> 单
              </span>
              <span>
                <strong>{report.dayCount}</strong> 天
              </span>
              <span>
                <strong>{effortText(report.totalUnits)}</strong> 人天
              </span>
            </span>
          )}
        </div>
        {view === "weekly" && (
          <div className="weekly-options" role="group" aria-label="周报正文格式">
            <span>正文附加：</span>
            <label className="checkline">
              <input
                type="checkbox"
                aria-label="正文添加日期"
                checked={state.settings.weeklyContent?.includeDate === true}
                disabled={busy || saving}
                onChange={(event) => void saveWeeklyContent({ includeDate: event.target.checked })}
              />
              日期
            </label>
            <label className="checkline">
              <input
                type="checkbox"
                aria-label="正文添加人天"
                checked={state.settings.weeklyContent?.includeEffort === true}
                disabled={busy || saving}
                onChange={(event) => void saveWeeklyContent({ includeEffort: event.target.checked })}
              />
              人天
            </label>
            <span className="weekly-options-hint">每条内容显示 S 等级，上方每日汇总保持原样</span>
          </div>
        )}
        {view === "media" ? (
          <section id="bug-media-preview" role="tabpanel" aria-labelledby="bug-media-tab">
            <BugMediaBrowser period={period} groups={mediaGroups} loading={mediaLoading}
              error={mediaError} selectedBugId={openBugId} onSelect={setOpenBugId}
              onRefresh={() => setMediaRefresh((value) => value + 1)} />
          </section>
        ) : !state.capture ? (
          <p className="empty-state">
            抓取所选日期后，在这里预览报表。
          </p>
        ) : !report.entries.length ? (
          <p className="empty-state">所选日期暂无事项。</p>
        ) : view === "weekly" ? (
          <section
            id="weekly-preview"
            role="tabpanel"
            aria-labelledby="weekly-tab"
          >
            <pre className="weekly-text">
              {weeklyText(report, draft, state.settings.weeklyContent)
                .split(
                  /(^\d{1,2}\/\d{1,2}(?:-\d{1,2}\/\d{1,2})?（[^）\n]+）[\d.]+人天$)/gm,
                )
                .map((part, i) =>
                  i % 2 ? (
                    <strong className="week-group-label" key={i}>
                      {part}
                    </strong>
                  ) : (
                    part
                  ),
                )}
            </pre>
          </section>
        ) : (
          <section
            id="monthly-preview"
            role="tabpanel"
            aria-labelledby="monthly-tab"
            className="table-scroll"
          >
            <table className="preview-table">
              <thead>
                <tr>
                  <th>工作日期</th>
                  <th>物件内容</th>
                  <th>S 等级</th>
                  <th>人天</th>
                  <th>制作人员</th>
                </tr>
              </thead>
              <tbody>
                {report.entries.map((e) => (
                  <tr key={e.key}>
                    <td>
                      {e.dates[0]}
                      {e.dates.length > 1 && <> 至 {e.dates.at(-1)}</>}
                    </td>
                    <td>
                      <span className="item-category">
                        【{e.category || "待分类"}】
                      </span>
                      {e.title}
                    </td>
                    <td>
                      {levelSelect(
                        report.items.find(
                          (item) => item.key === e.sourceKeys[0],
                        )!,
                      )}
                    </td>
                    <td>{effortText(e.units)}</td>
                    <td>{state.settings.person}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </div>
      <footer>
        <span>TAPD 报表 · 内置模块</span>
      </footer>
    </main>
  );
}

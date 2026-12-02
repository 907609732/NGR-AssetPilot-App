import electron from "electron";
import { bundledFinderComponentRoot } from "../services/bundled-finder-components.mjs";
import electronLog from "electron-log/main.js";
import { appendFileSync, cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_URL } from "../shared/constants.mjs";
import { DesktopError, errorCodeOnly } from "../shared/core.mjs";
import { BackupFileService } from "../services/backup-files.mjs";
import { CredentialStore } from "../services/credential-store.mjs";
import { DirectoryTokenStore } from "../services/directory-tokens.mjs";
import { ExternalAppRegistry } from "../services/external-app-registry.mjs";
import { InterfaceFinderExtension } from "../services/interface-finder-extension.mjs";
import { InstallationNotice } from "../services/installation-notice.mjs";
import { LocalToolsServer } from "../services/local-tools-server.mjs";
import { createLocalAssetTools } from "../services/local-asset-tools.mjs";
import { createLocalAssetRendererRpc } from "../services/local-asset-renderer-rpc.mjs";
import { createBundledFinder } from "../services/finder-builtin.mjs";
import { ArtHubFolders } from "../services/arthub-folders.mjs";
import { NetworkClient } from "../services/network-client.mjs";
import { NetworkDiagnosticsService } from "../services/network-diagnostics-service.mjs";
import { OfflineTranslationService } from "../services/offline-translation/service.mjs";
import { createOnnxInstaller } from "../services/onnx-installer.mjs";
import { createHostAiBundleComponents } from "../services/host-ai-bundle.mjs";
import { createTranslationInstaller } from "../services/offline-translation/installer.mjs";
import { ProviderRegistry } from "../services/provider-registry.mjs";
import { RuntimeLogger } from "../services/runtime-logger.mjs";
import { UpdaterController } from "../services/updater-controller.mjs";
import { LocalImageSearchController } from "../services/local-image-search/controller.mjs";
import { loadManagedProviderConfig } from "../services/managed-provider-config.mjs";
import { registerDesktopIpc } from "./ipc.mjs";
import { KeepAwakeService } from "../services/keep-awake.mjs";
import { AutoStartService } from "../services/auto-start.mjs";
import { DailyReportExportService } from "../services/daily-report-export.mjs";
import { TapdReportWindowService } from "../services/tapd-report-window.mjs";
import { QuitCoordinator } from "./lifecycle.mjs";
import { createDevelopmentRestartHandler } from "./development-restart.mjs";
import { TrayController } from "./tray-controller.mjs";
import { installAppProtocol, registerAppScheme } from "./protocol.mjs";
import { createSecureWindowOptions, hardenSession, hardenWindow } from "./security.mjs";
import channels from "../shared/ipc-channels.cjs";

const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  net,
  nativeImage,
  protocol,
  safeStorage,
  session,
  shell,
  Tray,
  utilityProcess,
} = electron;
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(moduleDirectory, "../../app");
const preloadPath = path.resolve(moduleDirectory, "../preload/index.cjs");

function writeStartupLog(app, stage, details = {}) {
  try {
    const userDataPath = app.getPath("userData");
    mkdirSync(userDataPath, { recursive: true });
    const logPath = path.join(userDataPath, "desktop-startup.log");
    if (existsSync(logPath) && statSync(logPath).size >= 1024 * 1024) {
      const previousPath = `${logPath}.1`;
      rmSync(previousPath, { force: true });
      renameSync(logPath, previousPath);
    }
    appendFileSync(logPath, `${JSON.stringify({
      at: new Date().toISOString(),
      stage,
      ...details,
    })}\n`, "utf8");
  } catch {
    // Startup diagnostics must never prevent the application from opening.
  }
}

async function resolveAutoUpdater(enabled) {
  if (!enabled) return null;
  try {
    const module = await import("electron-updater");
    return module.autoUpdater ?? module.default?.autoUpdater ?? null;
  } catch {
    return null;
  }
}

function migrateLegacyLocalImageSearch(appDataPath, userDataPath, legacyNames) {
  const target = path.join(userDataPath, "local-image-search");
  if (existsSync(target)) return null;
  for (const legacyName of legacyNames) {
    const source = path.join(appDataPath, legacyName, "local-image-search");
    if (!existsSync(source)) continue;
    const staging = `${target}.migrating`;
    mkdirSync(userDataPath, { recursive: true });
    rmSync(staging, { recursive: true, force: true });
    try {
      cpSync(source, staging, { recursive: true, force: false, errorOnExist: true });
      renameSync(staging, target);
      return legacyName;
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }
  return null;
}

export async function runDesktopApp({ edition = "dev" } = {}) {
  if (!["prod", "dev", "test"].includes(edition)) throw new Error("桌面版本必须是 prod、dev 或 test");
  const isTestEdition = edition === "test";
  const isProductionEdition = edition === "prod";
  const applicationName = isProductionEdition
    ? "NGR AssetPilot"
    : isTestEdition ? "NGR AssetPilot Test" : "NGR AssetPilot Dev";
  const applicationId = isProductionEdition
    ? "com.chenyuecai.ngrassetpilot"
    : `com.chenyuecai.ngrassetpilot.${edition}`;
  const appDataPath = app.getPath("appData");
  const e2eUserDataPath = process.env.NGR_E2E_USER_DATA;
  const userDataPath = typeof e2eUserDataPath === "string" && path.isAbsolute(e2eUserDataPath)
    ? path.resolve(e2eUserDataPath)
    : path.join(appDataPath, applicationName);
  registerAppScheme(protocol);
  app.setName(applicationName);
  app.setPath("userData", userDataPath);
  let migratedLocalSearchFrom = null;
  let migrationError = null;
  if (!e2eUserDataPath) {
    try {
      const migrationSources = isProductionEdition
        ? ["NGR AssetPilot Dev", "NGR AssetPilot Public Test"]
        : isTestEdition
          ? ["NGR AssetPilot Dev", "NGR AssetPilot", "NGR AssetPilot Public Test"]
          : ["NGR AssetPilot", "NGR AssetPilot Public Test"];
      migratedLocalSearchFrom = migrateLegacyLocalImageSearch(appDataPath, userDataPath, migrationSources);
    } catch (error) {
      migrationError = errorCodeOnly(error);
    }
  }
  writeStartupLog(app, "bootstrap-start", { edition, migratedLocalSearchFrom, migrationError });

  const sourceRoot = path.resolve(moduleDirectory, "../..");
  const developmentRestartData = !app.isPackaged && edition === "dev"
    && process.argv.includes("--ngr-restart-development")
    ? { developmentRestartRoot: sourceRoot } : {};
  const hasSingleInstanceLock = app.requestSingleInstanceLock(developmentRestartData);
  writeStartupLog(app, "single-instance", { acquired: hasSingleInstanceLock });
  if (!hasSingleInstanceLock) {
    app.quit();
    return;
  }

  let mainWindow = null;
  let trayController = null;
  let handleDevelopmentRestart = null;
  let queuedDevelopmentRestart = null;
  app.on("second-instance", (_event, _argv, _cwd, data) => {
    if (!app.isPackaged && edition === "dev" && typeof data?.developmentRestartRoot === "string") {
      if (!handleDevelopmentRestart) {
        queuedDevelopmentRestart = data;
        return;
      }
      if (handleDevelopmentRestart(data)) return;
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (trayController?.showMainWindow()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.setSkipTaskbar?.(false);
    mainWindow.show();
    mainWindow.focus();
  });

  await app.whenReady();
  writeStartupLog(app, "app-ready");
  const runtimeLogger = new RuntimeLogger({ app, logger: electronLog, edition });
  await runtimeLogger.initialize().catch((error) => writeStartupLog(app, "runtime-log-failed", {
    code: errorCodeOnly(error),
  }));
  app.setAppUserModelId(applicationId);
  let tapdReport;
  await installAppProtocol({ protocol, appRoot, mediaHandler: (request) => tapdReport?.serveMedia(request) ?? new Response(null, { status: 404 }) });
  writeStartupLog(app, "protocol-ready");
  hardenSession(session.defaultSession);
  const managedProviderConfigPath = app.isPackaged
    ? path.join(process.resourcesPath, "managed-provider-config.json")
    : path.resolve(moduleDirectory, "../../.local/build/managed-provider-config.json");
  const managedProviderConfig = await loadManagedProviderConfig(managedProviderConfigPath).catch((error) => {
    writeStartupLog(app, "managed-provider-config-failed", { code: errorCodeOnly(error) });
    return null;
  });
  const credentialStore = new CredentialStore({ safeStorage, userDataPath: app.getPath("userData") });
  const providerRegistry = new ProviderRegistry({
    credentialStore,
    userDataPath: app.getPath("userData"),
    managedProviderConfig,
  });
  await providerRegistry.initialize();
  writeStartupLog(app, "credentials-ready", { managedTranslation: Boolean(managedProviderConfig?.baiduCfc?.enabled) });

  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
  const installationNotice = new InstallationNotice({
    enabled: app.isPackaged && !isPortable,
    resourcesPath: process.resourcesPath,
    userDataPath,
    version: app.getVersion(),
  });
  const updateChannel = isProductionEdition ? "latest" : isTestEdition ? "test" : "dev";
  const updaterRequested = app.isPackaged && isProductionEdition;
  const autoUpdater = await resolveAutoUpdater(updaterRequested);
  const updater = new UpdaterController({
    historyFetch: net.fetch.bind(net),
    autoUpdater,
    enabled: updaterRequested && Boolean(autoUpdater),
    currentVersion: app.getVersion(),
    channel: updateChannel,
    feed: isProductionEdition
      ? {
          provider: "github",
          owner: "907609732",
          repo: "NGR-AssetPilot-App",
        }
      : null,
  });
  const directoryTokens = new DirectoryTokenStore();
  const externalApps = new ExternalAppRegistry({
    getFileIcon: app.getFileIcon.bind(app),
    userDataPath: app.getPath("userData"),
    dialog,
    shell,
    getWindow: () => mainWindow,
  });
  await externalApps.initialize();
  const bundledFinderRoot = app.isPackaged
    ? path.join(process.resourcesPath, "finder-builtin")
    : path.join(app.getAppPath(), ".local", "build", "finder-builtin");
  const bundledFinderLock = await import("../../build/finder-builtin.lock.json", { with: { type: "json" } })
    .then(module => module.default)
    .catch(error => { if (error.code !== "ERR_MODULE_NOT_FOUND") throw error; });
  const finderExtension = new InterfaceFinderExtension({
    componentRoot: app.isPackaged ? bundledFinderComponentRoot(userDataPath, process.resourcesPath) : e2eUserDataPath ? path.join(userDataPath, "finder-component-test") : undefined,
    bundledFinder: app.isPackaged || existsSync(path.join(bundledFinderRoot, "resources", "app.asar"))
      ? createBundledFinder(bundledFinderRoot, bundledFinderLock)
      : undefined,
    appDataPath: e2eUserDataPath ? path.join(userDataPath, "extension-test-appdata") : app.getPath("appData"),
    userDataPath,
    dialog,
    getWindow: () => mainWindow,
    sessionFactory: () => session.fromPartition("persist:ngr-finder-extension"),
  });
  const artHubFolders = new ArtHubFolders({
    store: new CredentialStore({ safeStorage, userDataPath: app.getPath("userData"), fileName: "arthub-connection.v2.json", legacyFileName: "arthub-connection.v1.json" }),
    fetchImpl: net.fetch.bind(net),
  });
  const networkClient = new NetworkClient({
    fetchImpl: net.fetch.bind(net),
    providerRegistry,
  });
  const diagnosticsDirectSession = session.fromPartition("ngr-network-diagnostics-direct", { cache: false });
  const networkDiagnostics = new NetworkDiagnosticsService({
    userDataPath: app.getPath("userData"),
    netModule: net,
    defaultSession: session.defaultSession,
    directSession: diagnosticsDirectSession,
    dialog,
    getWindow: () => mainWindow,
    managedProviderConfig,
    onProgress: (payload) => {
      if (payload?.type === "result" && payload.result) {
        runtimeLogger.info("network-diagnostics:result", {
          operationId: payload.requestId,
          targetId: payload.result.targetId,
          resultCode: payload.result.resultCode,
          latencyMs: payload.result.latencyMs,
          route: payload.result.route,
        });
      }
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send(channels.diagnosticsProgress, payload);
    },
  });
  await networkDiagnostics.initialize();
  const onnxComponent = app.isPackaged ? createOnnxInstaller(
    path.join(process.resourcesPath, "rt", "onnxruntime"),
    net.fetch.bind(net),
  ) : undefined;
  if (onnxComponent) process.env.NGR_ONNX_COMPONENT_DIRECTORY = onnxComponent.directory;
  else delete process.env.NGR_ONNX_COMPONENT_DIRECTORY;
  const offlineTranslationInstaller = createTranslationInstaller(
    path.join(userDataPath, "components", "offline-translation"),
    { fetcher: net.fetch.bind(net) },
  );
  const offlineTranslation = new OfflineTranslationService({
    modelLibraryRoot: offlineTranslationInstaller.library,
  });
  offlineTranslation.installModel = offlineTranslationInstaller.install;
  finderExtension.additionalAiComponents = createHostAiBundleComponents({ onnxComponent, offlineTranslationInstaller });
  const lifecycle = new QuitCoordinator({ app, channel: channels.appBeforeQuit });
  const localAssetRpc = createLocalAssetRendererRpc({ getWindow: () => mainWindow });
  const localAssets = createLocalAssetTools({ dialog, getWindow: () => mainWindow, runRenderer: localAssetRpc.run });
  const localTools = new LocalToolsServer({
    webRoot: path.join(appRoot, "local-web"),
    assets: localAssets,
    getFinder: () => finderExtension.getLocalRuntime(),
    onAccessChanged: async state => {
      const enabled = state.webEnabled || state.mcpEnabled;
      if (!enabled) localAssets.reset?.();
      await finderExtension.setLocalAccess(enabled);
    },
  });
  const localToolsAction = async (request = {}) => {
    try {
      switch (request?.action) {
        case "status": return localTools.status();
        case "translationUsage": {
          const endpoint = managedProviderConfig?.baiduCfc?.endpoint;
          if (!endpoint) return null;
          try {
            const response = await net.fetch(endpoint, { redirect: "error", signal: AbortSignal.timeout(5000) });
            if (!response.ok) return null;
            const { usage } = await response.json();
            if (!Number.isSafeInteger(usage?.count) || usage.count < 0
              || typeof usage.asOf !== "string" || !Number.isFinite(Date.parse(usage.asOf))) return null;
            return { count: usage.count, asOf: usage.asOf };
          } catch {
            return null;
          }
        }
        case "set": return await localTools.setEnabled(request.feature, request.enabled);
        case "openBrowser":
          if (!localTools.status().webEnabled) await localTools.setEnabled("web", true);
          await shell.openExternal(localTools.browserLink());
          break;
        case "copyUrl": clipboard.writeText(localTools.status().mcpUrl); break;
        case "copyToken": clipboard.writeText(localTools.getToken()); break;
        case "copyMcpGuide": clipboard.writeText(await localTools.mcpGuide()); break;
        case "rotateToken": localTools.rotateToken(); break;
        default: throw new DesktopError("LOCAL_TOOLS_ACTION_INVALID", "未知的本机服务操作");
      }
      return localTools.status();
    } catch (error) {
      if (error.status) throw new DesktopError("LOCAL_TOOLS_ACTION_FAILED", error.message);
      throw error;
    }
  };
  lifecycle.addFinalizer("local-tools-and-finder", async () => {
    await localTools.dispose();
    localAssetRpc.dispose();
    await Promise.allSettled([localAssets.dispose(), finderExtension.dispose()]);
  });
  await localTools.setEnabled("mcp", true).catch(error => {
    runtimeLogger.warn("mcp-start-failed", { code: errorCodeOnly(error) });
  });
  const keepAwake = new KeepAwakeService({ userDataPath, powerSaveBlocker: electron.powerSaveBlocker, powerMonitor: electron.powerMonitor });
  keepAwake.initialize();
  const autoStart = new AutoStartService({ app });
  const dailyReport = new DailyReportExportService({ dialog, getWindow: () => mainWindow });
  tapdReport = new TapdReportWindowService({
    app,
    BrowserWindow,
    clipboard,
    nativeImage,
    dialog,
    ipcMain,
    shell,
    createWindowOptions: (childPreloadPath) => createSecureWindowOptions({
      preloadPath: childPreloadPath,
      isPackaged: app.isPackaged,
    }),
    hardenWindow: (window) => hardenWindow(window, { shell }),
    getMainWindow: () => mainWindow,
    preloadPath: path.resolve(moduleDirectory, "../preload/tapd-report.cjs"),
    pageUrl: `${APP_URL}tapd-report/index.html`,
    templatePath: path.join(appRoot, "tapd-report", "monthly-template.xlsx"),
  });
  lifecycle.addFinalizer("tapd-report", () => tapdReport.close());
  const backupService = new BackupFileService({
    dialog,
    getWindow: () => mainWindow,
    userDataPath: app.getPath("userData"),
    providerRegistry,
  });
  await backupService.initialize();
  const localImageSearch = new LocalImageSearchController({
    userDataPath: app.getPath("userData"),
    dialog,
    shell,
    netFetch: net.fetch.bind(net),
    getWindow: () => mainWindow,
    utilityProcess,
    sharedInference: input => finderExtension.inferWithFinder(input),
    onEngineEvent: (event = {}) => {
      const stage = `local-search:${String(event.stage || "engine-event")}`;
      const details = {
        operationId: event.requestId,
        jobId: event.jobId,
        workerExitCode: event.exitCode,
        reason: event.role,
        errorCode: event.errorCode,
      };
      if (["worker-exit", "request-timeout", "index-failed"].includes(event.stage)) {
        runtimeLogger.warn(stage, { code: event.errorCode || event.stage }, details);
      } else {
        runtimeLogger.info(stage, details);
      }
    },
  });
  finderExtension.additionalAiComponents.activateSharedRtx = async () => {
    try {
      await localImageSearch.activateSharedRtx();
    } catch (error) {
      runtimeLogger.warn("offline-ai:shared-model-not-activated", { code: error?.code || "SHARED_RTX_UNAVAILABLE" });
    }
  };
  lifecycle.addFinalizer("desktop-services", async () => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => localImageSearch.dispose()),
      Promise.resolve().then(() => networkClient.dispose()),
      Promise.resolve().then(() => networkDiagnostics.dispose()),
      Promise.resolve().then(() => offlineTranslation.dispose()),
      Promise.resolve().then(() => backupService.dispose?.()),
      Promise.resolve().then(() => updater.dispose()),
      Promise.resolve().then(() => keepAwake.dispose()),
    ]);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) {
      runtimeLogger.warn("quit-finalizer-failed", failed.reason);
      return;
    }
    await runtimeLogger.markCleanShutdown();
  });

  mainWindow = new BrowserWindow(createSecureWindowOptions({ preloadPath, isPackaged: app.isPackaged }));
  writeStartupLog(app, "window-created");
  const rendererOwnerId = mainWindow.webContents.id;
  hardenWindow(mainWindow, { shell });
  const trayIconPath = app.isPackaged
    ? path.join(process.resourcesPath, "tray-icon.ico")
    : path.resolve(moduleDirectory, "../../app/assets/brand/icon.ico");
  try {
    trayController = new TrayController({
      app,
      Tray,
      Menu,
      iconPath: trayIconPath,
      applicationName,
      getWindow: () => mainWindow,
      shouldHideOnClose: () => !lifecycle.allowQuit,
    });
    trayController.initialize();
    trayController.attachWindow(mainWindow);
    lifecycle.attachWindow(mainWindow, { interceptClose: false });
  } catch (error) {
    trayController?.dispose();
    trayController = null;
    lifecycle.attachWindow(mainWindow);
    runtimeLogger.warn("tray-initialize-failed", { code: errorCodeOnly(error) });
  }

  const environmentInfo = () => ({
    platform: process.platform,
    arch: process.arch,
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    isPortable,
    edition,
    distribution: isPortable ? "portable" : app.isPackaged ? "installer" : "development",
    updaterEnabled: updater.getState().enabled,
    updaterChannel: updateChannel,
    credentialProtection: "windows-dpapi",
    migratedLocalSearchFrom,
  });
  const disposeIpc = registerDesktopIpc({
    ipcMain,
    dialog,
    shell,
    getWindow: () => mainWindow,
    credentialStore,
    providerRegistry,
    networkClient,
    networkDiagnostics,
    offlineTranslation,
    onnxComponent,
    isOnline: () => net.isOnline(),
    directoryTokens,
    backupService,
    updater,
    lifecycle,
    environmentInfo,
    localImageSearch,
    externalApps,
    artHubFolders,
    keepAwake,
    autoStart,
    dailyReport,
    tapdReport,
    finderExtension,
    installationNotice,
    localToolsAction,
    localAssetRpc,
    runtimeLogger,
  });

  const showMainWindowMaximized = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isMaximized()) mainWindow.maximize();
    if (!mainWindow.isVisible()) mainWindow.show();
  };
  mainWindow.once("ready-to-show", showMainWindowMaximized);
  mainWindow.on("closed", () => {
    if (rendererRecoveryTimer) clearTimeout(rendererRecoveryTimer);
    rendererRecoveryTimer = null;
    networkClient.cancelOwner(rendererOwnerId);
    networkDiagnostics.cancelOwner(rendererOwnerId);
    void backupService.disposeOwner(rendererOwnerId);
    directoryTokens.revokeOwner(rendererOwnerId);
    mainWindow = null;
  });
  let rendererReloadAttempts = 0;
  let rendererRecoveryTimer = null;
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    networkClient.cancelOwner(rendererOwnerId);
    networkDiagnostics.cancelOwner(rendererOwnerId);
    void backupService.disposeOwner(rendererOwnerId);
    if (rendererRecoveryTimer) clearTimeout(rendererRecoveryTimer);
    rendererRecoveryTimer = null;
    const reason = String(details?.reason || "unknown");
    runtimeLogger.error("renderer-process-gone", { code: reason }, {
      reason,
      workerExitCode: Number(details?.exitCode || 0),
      reloadAttempt: rendererReloadAttempts,
    });
    if (lifecycle.allowQuit || !mainWindow || mainWindow.isDestroyed()) return;
    if (rendererReloadAttempts < 1) {
      rendererReloadAttempts += 1;
      setImmediate(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.once("did-finish-load", () => {
          showMainWindowMaximized();
          rendererRecoveryTimer = setTimeout(() => {
            rendererReloadAttempts = 0;
            rendererRecoveryTimer = null;
          }, 30_000);
          rendererRecoveryTimer.unref?.();
        });
        mainWindow.reload();
      });
      return;
    }
    void dialog.showMessageBox(mainWindow, {
      type: "error",
      title: "NGR AssetPilot 需要重新启动",
      message: "界面进程连续异常退出。为保护当前数据，软件已停止自动恢复。",
      detail: "请关闭并重新打开软件；本地素材和图库原文件不会被删除。",
      buttons: ["知道了"],
      noLink: true,
    });
  });
  try {
    await mainWindow.loadURL(APP_URL);
    showMainWindowMaximized();
    writeStartupLog(app, "renderer-loaded");
  } catch (error) {
    writeStartupLog(app, "renderer-load-failed", { code: errorCodeOnly(error) });
    throw error;
  }

  app.on("activate", () => {
    if (trayController?.showMainWindow()) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setSkipTaskbar?.(false);
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.once("will-quit", () => {
    trayController?.dispose();
    keepAwake.dispose();
    disposeIpc();
    void tapdReport.dispose();
    void finderExtension.dispose();
    lifecycle.dispose();
  });
  handleDevelopmentRestart = createDevelopmentRestartHandler({
    app, edition, sourceRoot,
    showConflict: ({ runningRoot, requestedRoot }) => {
      dialog.showMessageBoxSync({
        type: "warning",
        title: "开发版源码目录不同",
        message: "另一个源码目录的开发版正在运行，本次未切换代码。",
        detail: `正在运行：${runningRoot}\n本次请求：${requestedRoot}\n\n请先从托盘退出开发版，再打开所需目录的开发入口。`,
        buttons: ["知道了"], noLink: true,
      });
    },
  });
  if (queuedDevelopmentRestart) handleDevelopmentRestart(queuedDevelopmentRestart);
}

export function reportStartupFailure(error) {
  const code = errorCodeOnly(error, "DESKTOP_STARTUP_FAILED");
  process.stderr.write(`[desktop] startup failed (${code})\n`);
  process.exitCode = 1;
}

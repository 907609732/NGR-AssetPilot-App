import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopError, isPlainRecord } from "../shared/core.mjs";

export const DAILY_ACTIVE_RETRY_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_RESPONSE_BYTES = 4096;
const DEFAULT_CONFIG = fileURLToPath(new URL("../shared/daily-active-config.json", import.meta.url));
const seedPattern = /^[a-f0-9]{64}$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function dailyActiveDay(now) {
  return new Date(Number(now) + 8 * 60 * 60_000).toISOString().slice(0, 10);
}

function validDay(day, now) {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    day >= dailyActiveDay(now - 6 * DAY_MS) && day <= dailyActiveDay(now) &&
    Number.isFinite(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
}

export function normalizeDailyActiveEndpoint(value) {
  try {
    if (typeof value !== "string" || value.length > 2048) return "";
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
      url.pathname !== "/v1/active" || !url.hostname.includes(".") || /^(localhost|127\.|0\.|\[)/i.test(url.hostname)) return "";
    return url.href;
  } catch { return ""; }
}

async function readAck(response) {
  if (!response?.ok || response.redirected || Number(response.headers?.get("content-length")) > MAX_RESPONSE_BYTES) throw new Error("DAILY_ACTIVE_RESPONSE_INVALID");
  if (!response.body?.getReader) throw new Error("DAILY_ACTIVE_RESPONSE_INVALID");
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error("DAILY_ACTIVE_RESPONSE_TOO_LARGE");
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export class DailyActiveService {
  constructor({ userDataPath, isPackaged = false, edition = "dev", e2eUserDataPath = "", version = "", fetchImpl = globalThis.fetch,
    configPath = DEFAULT_CONFIG, endpoint, now = () => Date.now(), randomSeed = () => randomBytes(32).toString("hex"), timeoutMs = 8000 }) {
    this.file = path.join(userDataPath, "daily-active.json");
    this.supported = isPackaged && edition === "prod" && !e2eUserDataPath;
    Object.assign(this, { version, fetchImpl, configPath, now, randomSeed, timeoutMs });
    this.endpointOverride = endpoint;
    this.endpoint = "";
    this.enabled = true;
    this.seed = "";
    this.records = [];
    this.nextAttemptAt = 0;
    this.storageReady = false;
    this.disposed = false;
    this.queue = Promise.resolve();
    this.flushPromise = null;
    this.abortController = null;
    this.generation = 0;
  }

  async initialize() {
    if (this.initializing) return this.initializing;
    this.initializing = this.load();
    return this.initializing;
  }

  async load() {
    try {
      const config = this.endpointOverride === undefined ? JSON.parse(await readFile(this.configPath, "utf8")) : { schema: 1, endpoint: this.endpointOverride };
      if (config.schema === 1) this.endpoint = normalizeDailyActiveEndpoint(config.endpoint);
    } catch { /* Missing deployment configuration must not prevent startup. */ }
    try {
      const raw = await readFile(this.file, "utf8");
      if (Buffer.byteLength(raw) > 16 * 1024) throw new Error("DAILY_ACTIVE_STORAGE_INVALID");
      const saved = JSON.parse(raw);
      if (!isPlainRecord(saved) || saved.schema !== 1 || typeof saved.enabled !== "boolean" || !seedPattern.test(saved.seed)) throw new Error("DAILY_ACTIVE_STORAGE_INVALID");
      this.enabled = saved.enabled;
      this.seed = saved.seed;
      this.records = Array.isArray(saved.records) ? saved.records.filter((record) => isPlainRecord(record) && validDay(record.day, this.now()) &&
        typeof record.version === "string" && record.version.length <= 48 && versionPattern.test(record.version) && typeof record.acknowledged === "boolean")
        .map(({ day, version, acknowledged }) => ({ day, version, acknowledged })).filter((record, index, rows) => rows.findIndex((candidate) => candidate.day === record.day) === index) : [];
      if (!this.enabled) this.records = this.records.filter((record) => record.acknowledged);
      if (Number.isFinite(saved.nextAttemptAt)) this.nextAttemptAt = Math.min(Math.max(0, saved.nextAttemptAt), this.now() + DAILY_ACTIVE_RETRY_MS);
    } catch (error) {
      if (error?.code !== "ENOENT") return this.getState();
      this.seed = this.randomSeed();
      if (!seedPattern.test(this.seed)) return this.getState();
    }
    try { await this.persist(); this.storageReady = true; } catch { /* A stable seed must be on disk before any report. */ }
    return this.getState();
  }

  persist() {
    const saved = JSON.stringify({ schema: 1, enabled: this.enabled, seed: this.seed, records: this.records, nextAttemptAt: this.nextAttemptAt });
    return mkdir(path.dirname(this.file), { recursive: true }).then(() => writeFile(`${this.file}.tmp`, saved, { encoding: "utf8", mode: 0o600 })).then(() => rename(`${this.file}.tmp`, this.file));
  }

  enqueue(operation) {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  prune() { this.records = this.records.filter((record) => validDay(record.day, this.now())); }

  getState() {
    const current = this.records.filter((record) => validDay(record.day, this.now()));
    const pendingDays = current.filter((record) => !record.acknowledged).length;
    const lastReportedDay = current.filter((record) => record.acknowledged).map((record) => record.day).sort().at(-1) || null;
    const configured = Boolean(this.endpoint);
    return { enabled: this.enabled, supported: this.supported, configured, lastReportedDay, pendingDays,
      status: !this.enabled ? "disabled" : !this.supported || !configured || !this.storageReady ? "unavailable" : pendingDays ? "pending" : lastReportedDay ? "sent" : "idle" };
  }

  async setSettings(request) {
    if (!isPlainRecord(request) || typeof request.enabled !== "boolean" || Object.keys(request).some((key) => key !== "enabled")) {
      throw new DesktopError("DAILY_ACTIVE_SETTINGS_INVALID", "日活统计设置无效");
    }
    await this.initialize();
    if (this.disposed) return this.getState();
    const previous = { enabled: this.enabled, records: this.records.map((record) => ({ ...record })), nextAttemptAt: this.nextAttemptAt, storageReady: this.storageReady };
    this.generation += 1;
    const generation = this.generation;
    this.abortController?.abort();
    this.enabled = request.enabled;
    if (!request.enabled) this.records = this.records.filter((record) => record.acknowledged);
    this.nextAttemptAt = 0;
    try {
      await this.enqueue(async () => {
        if (!seedPattern.test(this.seed)) throw new DesktopError("DAILY_ACTIVE_STORAGE_UNAVAILABLE", "日活统计设置文件无法读取");
        await this.persist();
        this.storageReady = true;
      });
    } catch (error) {
      // Keep a failed settings change consistent with the last persisted state.
      // The generation stays advanced so an aborted request cannot acknowledge it.
      if (generation === this.generation) Object.assign(this, previous);
      throw error;
    }
    return this.getState();
  }

  async markActive() {
    await this.initialize();
    if (this.disposed || !this.enabled || !this.supported || !this.endpoint || !this.storageReady || !versionPattern.test(this.version) || this.version.length > 48) return this.getState();
    await this.enqueue(async () => {
      if (this.disposed || !this.enabled) return;
      this.prune();
      const day = dailyActiveDay(this.now());
      if (!this.records.some((record) => record.day === day)) {
        this.records.push({ day, version: this.version, acknowledged: false });
        try { await this.persist(); } catch { this.storageReady = false; }
      }
    });
    if (this.disposed || !this.enabled || !this.storageReady) return this.getState();
    if (!this.flushPromise && this.now() >= this.nextAttemptAt) {
      this.flushPromise = this.flush().finally(() => { this.flushPromise = null; });
    }
    if (this.flushPromise) await this.flushPromise;
    return this.getState();
  }

  async flush() {
    const generation = this.generation;
    while (!this.disposed && this.enabled && generation === this.generation) {
      const record = this.records.filter((candidate) => !candidate.acknowledged && validDay(candidate.day, this.now())).sort((a, b) => a.day.localeCompare(b.day))[0];
      if (!record) return;
      const payload = { schema: 1, day: record.day, deviceDayId: createHash("sha256").update(`${this.seed}:${record.day}`).digest("hex"), version: record.version, edition: "prod" };
      const controller = new AbortController();
      this.abortController = controller;
      let abortListener;
      const aborted = new Promise((_, reject) => {
        abortListener = () => reject(new Error("DAILY_ACTIVE_ABORTED"));
        controller.signal.addEventListener("abort", abortListener, { once: true });
      });
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      timeout.unref?.();
      try {
        const ack = await Promise.race([aborted, (async () => readAck(await this.fetchImpl(this.endpoint, {
          method: "POST", redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
          headers: { "content-type": "application/json", "accept": "application/json" }, body: JSON.stringify(payload), signal: controller.signal,
        })))()]);
        if (!isPlainRecord(ack) || ack.ok !== true || ack.day !== record.day) throw new Error("DAILY_ACTIVE_ACK_INVALID");
        if (this.disposed || !this.enabled || generation !== this.generation) return;
        await this.enqueue(async () => {
          if (this.disposed || !this.enabled || generation !== this.generation || !this.records.includes(record)) return;
          record.acknowledged = true;
          this.nextAttemptAt = 0;
          try { await this.persist(); } catch { this.storageReady = false; }
        });
        if (!this.storageReady) return;
      } catch {
        if (!this.disposed && this.enabled && generation === this.generation) await this.enqueue(async () => {
          this.nextAttemptAt = this.now() + DAILY_ACTIVE_RETRY_MS;
          try { await this.persist(); } catch { this.storageReady = false; }
        });
        return;
      } finally {
        clearTimeout(timeout);
        controller.signal.removeEventListener("abort", abortListener);
        if (this.abortController === controller) this.abortController = null;
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.generation += 1;
    this.abortController?.abort();
  }
}

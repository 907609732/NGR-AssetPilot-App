import { createHash, timingSafeEqual } from "node:crypto";

const TIMEZONE = "Asia/Shanghai";
const SERVICE = "ngr-assetpilot-daily-active";
const MAX_BODY_BYTES = 1024;
const DAY_MS = 86_400_000;
const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
});
const allowedFields = new Set(["schema", "day", "deviceDayId", "version", "edition"]);
const staticPaths = new Set(["/", "/dashboard", "/dashboard.js", "/dashboard.css"]);
const SECURITY_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

class RequestError extends Error {
  constructor(status, code, headers = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  // Assets and API responses never grant cross-origin reads.
  for (const key of [...headers.keys()]) if (key.startsWith("access-control-")) headers.delete(key);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function todayAt(now) {
  const date = new Date(now());
  if (!Number.isFinite(date.getTime())) throw new Error("clock_unavailable");
  return dayFormatter.format(date);
}

function shiftDay(day, amount) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + amount * DAY_MS).toISOString().slice(0, 10);
}

function isCalendarDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function isSemver(version) {
  if (typeof version !== "string" || version.length > 48) return false;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
  return Boolean(match && (!match[4] || match[4].split(".").every((part) => !/^\d+$/.test(part) || part === "0" || part[0] !== "0")));
}

function checkOrigin(request, url) {
  const origin = request.headers.get("Origin");
  if (origin !== null && origin !== url.origin) throw new RequestError(403, "origin_not_allowed");
}

async function enforceLimit(request, limiter, prefix) {
  if (!limiter || typeof limiter.limit !== "function") throw new Error("limiter_unavailable");
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip || ip.length > 128) throw new Error("request_source_unavailable");
  // Cloudflare's edge rate-limit key is temporary; this value is never persisted or logged here.
  const result = await limiter.limit({ key: `${prefix}:${ip}` });
  if (result?.success === false) throw new RequestError(429, "rate_limited", { "Retry-After": "60" });
  if (result?.success !== true) throw new Error("limiter_unavailable");
}

async function readJson(request) {
  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new RequestError(415, "unsupported_media_type");
  const length = request.headers.get("Content-Length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw new RequestError(400, "invalid_request");
    if (Number(length) > MAX_BODY_BYTES) throw new RequestError(413, "payload_too_large");
  }
  if (!request.body) throw new RequestError(400, "invalid_request");
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        // Do not buffer the rest of an unbounded/chunked upload.
        await reader.cancel().catch(() => {});
        throw new RequestError(413, "payload_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new RequestError(400, "invalid_request");
  }
}

function validateActivity(value, today) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).length !== allowedFields.size
    || Object.keys(value).some((key) => !allowedFields.has(key))
    || value.schema !== 1 || value.edition !== "prod"
    || !isCalendarDay(value.day) || !isSemver(value.version)
    || typeof value.deviceDayId !== "string" || !/^[0-9a-f]{64}$/.test(value.deviceDayId)
    || value.day < shiftDay(today, -6) || value.day > today) {
    throw new RequestError(400, "invalid_request");
  }
  return value;
}

function database(env) {
  if (!env.DB || typeof env.DB.prepare !== "function" || typeof env.DB.batch !== "function") throw new Error("database_unavailable");
  return env.DB;
}

function checkedResult(result) {
  if (!result || result.success === false) throw new Error("database_unavailable");
  return result;
}

function resultRows(result) {
  const rows = checkedResult(result).results;
  if (!Array.isArray(rows)) throw new Error("database_unavailable");
  return rows;
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("database_unavailable");
  return value;
}

function checkAdminConfiguration(env) {
  // A missing/weak server secret disables administration; no default or shared client secret exists.
  if (typeof env.ADMIN_TOKEN !== "string" || env.ADMIN_TOKEN.length < 32) throw new Error("admin_unavailable");
}

function checkAdmin(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = /^Bearer ([^\s]{1,4096})$/.exec(authorization);
  const candidate = match?.[1] || "";
  const expected = createHash("sha256").update(env.ADMIN_TOKEN, "utf8").digest();
  const supplied = createHash("sha256").update(candidate, "utf8").digest();
  const equal = timingSafeEqual(expected, supplied);
  if (!match || !equal) throw new RequestError(401, "unauthorized", { "WWW-Authenticate": "Bearer" });
}

function statsDays(url) {
  if ([...url.searchParams.keys()].some((key) => key !== "days") || url.searchParams.getAll("days").length > 1) throw new RequestError(400, "invalid_request");
  const value = url.searchParams.get("days") ?? "30";
  if (!/^[1-9]\d?$/.test(value) || Number(value) > 90) throw new RequestError(400, "invalid_request");
  return Number(value);
}

export function createHandler({ now = () => Date.now() } = {}) {
  async function fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (staticPaths.has(url.pathname)) {
        if (request.method !== "GET" && request.method !== "HEAD") throw new RequestError(405, "method_not_allowed", { Allow: "GET, HEAD" });
        if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") throw new Error("assets_unavailable");
        const assetUrl = new URL(url);
        if (assetUrl.pathname === "/" || assetUrl.pathname === "/dashboard") assetUrl.pathname = "/index.html";
        return withSecurityHeaders(await env.ASSETS.fetch(new Request(assetUrl, request)));
      }
      if (url.pathname === "/v1/active") {
        if (request.method !== "POST") throw new RequestError(405, "method_not_allowed", { Allow: "POST" });
        checkOrigin(request, url);
        await enforceLimit(request, env.USAGE_LIMITER, "active");
        const value = validateActivity(await readJson(request), todayAt(now));
        const result = await database(env).prepare("INSERT OR IGNORE INTO daily_active_visitors (day, device_day_id, version) VALUES (?, ?, ?)").bind(value.day, value.deviceDayId, value.version).run();
        checkedResult(result);
        return json({ ok: true, day: value.day });
      }
      if (url.pathname === "/v1/stats") {
        if (request.method !== "GET") throw new RequestError(405, "method_not_allowed", { Allow: "GET" });
        checkOrigin(request, url);
        checkAdminConfiguration(env);
        await enforceLimit(request, env.ADMIN_LIMITER, "admin");
        checkAdmin(request, env);
        const days = statsDays(url);
        const today = todayAt(now);
        const yesterday = shiftDay(today, -1);
        const start = shiftDay(today, 1 - days);
        const readStart = start < yesterday ? start : yesterday;
        const db = database(env);
        const results = await db.batch([
          db.prepare("SELECT day, active_devices FROM daily_active_totals WHERE day >= ? AND day <= ? ORDER BY day").bind(readStart, today),
          db.prepare("SELECT version, SUM(active_devices) AS active_devices FROM daily_active_versions WHERE day >= ? AND day <= ? GROUP BY version ORDER BY active_devices DESC, version ASC").bind(start, today),
        ]);
        const totals = new Map(resultRows(results[0]).map((row) => [row.day, count(row.active_devices)]));
        const series = Array.from({ length: days }, (_, index) => {
          const day = shiftDay(start, index);
          return { day, activeDevices: totals.get(day) || 0 };
        });
        const versions = resultRows(results[1]).map((row) => ({ version: row.version, activeDevices: count(row.active_devices) }));
        return json({ timezone: TIMEZONE, today, todayActive: totals.get(today) || 0, yesterdayActive: totals.get(yesterday) || 0, series, versions });
      }
      if (url.pathname === "/health") {
        if (request.method !== "GET") throw new RequestError(405, "method_not_allowed", { Allow: "GET" });
        await enforceLimit(request, env.USAGE_LIMITER, "health");
        const db = database(env);
        const probes = await db.batch([
          db.prepare("SELECT day FROM daily_active_totals LIMIT 1"),
          db.prepare("SELECT day FROM daily_active_versions LIMIT 1"),
          db.prepare("SELECT day FROM daily_active_visitors LIMIT 1"),
        ]);
        probes.forEach(checkedResult);
        return json({ ok: true, service: SERVICE, schema: 1, timezone: TIMEZONE, today: todayAt(now) });
      }
      throw new RequestError(404, "not_found");
    } catch (error) {
      if (error instanceof RequestError) return json({ ok: false, error: error.code }, error.status, error.headers);
      // Never serialize exception text, request data, credentials, IP addresses or stack traces.
      return json({ ok: false, error: "service_unavailable" }, 503, { "Retry-After": "60" });
    }
  }

  async function scheduled(_event, env) {
    try {
      const today = todayAt(now);
      const db = database(env);
      const results = await db.batch([
        db.prepare("DELETE FROM daily_active_visitors WHERE day < ?").bind(shiftDay(today, -6)),
        db.prepare("DELETE FROM daily_active_totals WHERE day < ?").bind(shiftDay(today, -399)),
        db.prepare("DELETE FROM daily_active_versions WHERE day < ?").bind(shiftDay(today, -399)),
      ]);
      results.forEach(checkedResult);
    } catch {
      // A sanitized failure lets Cloudflare mark maintenance unsuccessful without exposing its cause.
      throw new Error("Daily active maintenance unavailable");
    }
  }

  return { fetch, scheduled };
}

export default createHandler();

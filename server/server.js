// 所有按本地日期生成的服务器数据（如上传目录）统一使用中国标准时间。
process.env.TZ = "Asia/Shanghai";

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const http2 = require("http2");
const path = require("path");
const { URL } = require("url");
const { requestAddress, createRequestBudget } = require("./request-budget");
const { appUpdatePolicy } = require("./app-update-policy");
const { createMarketRankPager } = require("./market-ranking");
const marketInquiry = require("../assets/market-inquiry");
const { MysqlRecordStore, assertLegacyMode, acquireWriter } = require("./mysql-record-store");
const { reviewHash, advertisingRisk, createDailyCommunityDispatcher } = require("./community-daily-push");
const marketRankPage = createMarketRankPager();
const { createTeamService, recordAccountChange } = require('./team-space');
const { createApplePurchases } = require('./apple-team-purchases');
const { createAlipayPurchases } = require('./alipay-team-purchases');
const { createBackupStorage } = require('./backup-storage');
const TurtleCare = require('../assets/care-records');
const { normalizeSettings: normalizeWeatherSettings, publicWeather, createWeatherProvider, createWeatherDispatcher } = require('./weather-reminders');
const { mediaUrl: validatedMediaUrl } = require('./media-url');
const { createPasswordRecovery } = require('./password-recovery');
const { createMediationService } = require('./mediation-service');
const { createMarketAlerts, quotaAvailable: recommendationQuotaAvailable, reserveQuota: reserveRecommendationQuota } = require('./market-alerts');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.resolve(__dirname, ".env"));

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const STATIC_ROOT = path.resolve(__dirname, "..");
const SPECIES_CATALOG_FILE = path.resolve(STATIC_ROOT, "species-data.js");
// Production keeps runtime files beside the server.  Tests can opt into an
// isolated runtime root so regression checks never read or write real users'
// accounts, uploads, or backups.
const RUNTIME_ROOT = path.resolve(process.env.TURTLE_RUNTIME_DIR || __dirname);
const DATA_DIR = path.resolve(RUNTIME_ROOT, "data");
const DATA_FILE = path.resolve(DATA_DIR, "app-data.json");
const MYSQL_URL = String(process.env.MYSQL_URL || "").trim();
const MYSQL_HOST = String(process.env.MYSQL_HOST || "").trim();
const MYSQL_ENABLED = Boolean(MYSQL_URL || MYSQL_HOST);
const MYSQL_STORAGE_MODE = String(process.env.MYSQL_STORAGE_MODE || "legacy").trim();
const SMS_STATE_FILE = path.resolve(DATA_DIR, "sms-state.json");
const TEST_SMS_ENABLED = process.env.NODE_ENV === "test" && process.env.SMS_MOCK === "true" &&
  Boolean(process.env.TURTLE_RUNTIME_DIR) && RUNTIME_ROOT !== __dirname && ["127.0.0.1", "::1"].includes(HOST);
const TRUST_LOCAL_PROXY = process.env.TRUST_LOCAL_PROXY === "true";
const authBudget = createRequestBudget();
const loginAttempts = createRequestBudget();
const marketReadBudget = createRequestBudget();
const marketMetricBudget = createRequestBudget({ capacity: 100000 });
const rateLimited = (res, seconds = 60) => {
  res.setHeader("Retry-After", String(seconds));
  return sendJson(res, 429, { ok: false, code: "RATE_LIMITED", message: "操作太频繁，请稍后再试" });
};
const UPLOAD_DIR = path.resolve(RUNTIME_ROOT, "uploads");
const BACKUP_DIR = path.resolve(RUNTIME_ROOT, "backups");
// Per-account recovery snapshots are separate from the daily full backup.
// They are written before records are removed or replaced, so an
// accidental client-side wipe can be restored without rolling back anyone
// else's account.
const ACCOUNT_SNAPSHOT_DIR = path.resolve(BACKUP_DIR, "account-snapshots");
const ACCOUNT_SNAPSHOT_LIMIT = Math.min(200, Math.max(20, Math.floor(Number(process.env.ACCOUNT_SNAPSHOT_LIMIT || 100))));
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 2 * 1024 * 1024);
// Public media sends original images up to 10 MiB, including released build 119.
// Archive/avatar uploads use the separate, pre-existing MAX_UPLOAD_BYTES limit.
const configuredMediaImageLimit = Number(process.env.MAX_MEDIA_IMAGE_UPLOAD_BYTES || 10 * 1024 * 1024);
const MAX_MEDIA_IMAGE_UPLOAD_BYTES = Number.isSafeInteger(configuredMediaImageLimit) && configuredMediaImageLimit > 0
  ? configuredMediaImageLimit : 10 * 1024 * 1024;
const configuredMediaLimit = Number(process.env.MAX_MEDIA_UPLOAD_BYTES || 128 * 1024 * 1024);
const MAX_MEDIA_UPLOAD_BYTES = Number.isSafeInteger(configuredMediaLimit) && configuredMediaLimit > 0
  ? configuredMediaLimit : 128 * 1024 * 1024;
const OSS_REGION = String(process.env.OSS_REGION || "").trim();
const OSS_BUCKET = String(process.env.OSS_BUCKET || "").trim();
const OSS_ACCESS_KEY_ID = String(process.env.OSS_ACCESS_KEY_ID || "").trim();
const OSS_ACCESS_KEY_SECRET = String(process.env.OSS_ACCESS_KEY_SECRET || "").trim();
const OSS_PUBLIC_BASE_URL = String(process.env.OSS_PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
const OSS_ENABLED = Boolean(OSS_REGION && OSS_BUCKET && OSS_ACCESS_KEY_ID && OSS_ACCESS_KEY_SECRET && OSS_PUBLIC_BASE_URL);
// A separate public delivery host keeps uploads on the API/OSS side while
// letting both new and historical media be served through the CDN.
const MEDIA_CDN_BASE_URL = String(process.env.MEDIA_CDN_BASE_URL || "").trim().replace(/\/+$/, "");
// Bump this value after a media-delivery fix to make iOS WebViews retry an
// image that they cached as a failed request during a temporary outage.
const MEDIA_CACHE_VERSION = String(process.env.MEDIA_CACHE_VERSION || "20260825.2").trim();
const REVIEW_ADMIN_PHONE = process.env.ADMIN_PHONE || "18652082378";
const RESERVED_PLATFORM_NICKNAME = "龟友手账";
// Retain the previous official name to prevent impersonation after the rename.
const RESERVED_PLATFORM_NICKNAMES = [RESERVED_PLATFORM_NICKNAME, "壳友手账"];
const POLICY_VERSION = "2026-09-01";
const LEGACY_POLICY_VERSION = "2026-08-12";
const SUPPORTED_POLICY_VERSIONS = new Set([LEGACY_POLICY_VERSION, POLICY_VERSION]);

function clientPolicyVersion(body = {}, fallback = POLICY_VERSION) {
  const requested = String(body.termsVersion || "").trim();
  return SUPPORTED_POLICY_VERSIONS.has(requested) ? requested : fallback;
}

function publicUserForPolicyClient(user, token, db, body = {}) {
  const result = publicUser(user, token, db);
  // App Store 1.0.3 (84) predates the policy-version field on /account/load.
  // Do not return a newer version to that immutable client: it would compare
  // it with its bundled 2026-08-12 value and show the consent overlay forever.
  if (!String(body.termsVersion || "").trim()) result.termsVersion = LEGACY_POLICY_VERSION;
  return result;
}
// Apple Push Notification service (APNs) credentials are configured only on the server.
const APNS_TEAM_ID = String(process.env.APNS_TEAM_ID || "").trim();
const APNS_KEY_ID = String(process.env.APNS_KEY_ID || "").trim();
const APNS_BUNDLE_ID = String(process.env.APNS_BUNDLE_ID || "com.turtlekeeper.app").trim();
const APNS_HOST = String(process.env.APNS_HOST || "api.push.apple.com").trim();
const APNS_KEY_PATH = String(process.env.APNS_KEY_PATH || "").trim();
const APNS_KEY_BASE64 = String(process.env.APNS_KEY_BASE64 || "").trim();
const CARE_REMINDER_TIME_ZONE = String(process.env.CARE_REMINDER_TIME_ZONE || "Asia/Shanghai").trim();
const weatherProvider = createWeatherProvider();
const weatherRequestLimits = new Map();
const MARKET_SALE_METHODS = ["自有客户成交", "闲鱼成交", "壳友手账成交", "龟友手账成交"];
const DEFAULT_ACCOUNT_AVATARS = Array.from({ length: 10 }, (_, index) => `/assets/default-avatars/avatar-${index + 1}.png`);

function randomDefaultAccountAvatar() {
  return DEFAULT_ACCOUNT_AVATARS[crypto.randomInt(DEFAULT_ACCOUNT_AVATARS.length)];
}

function loadMarketSpeciesCatalog() {
  try {
    // species-data.js is a local, version-controlled browser catalog rather than JSON.
    // Evaluate it only with an isolated `window` object and read its catalog result.
    const source = fs.readFileSync(SPECIES_CATALOG_FILE, "utf8");
    const items = Function("window", `"use strict";\n${source}\nreturn window.TURTLE_SPECIES;`)({});
    return Array.isArray(items) ? items : [];
  } catch (error) {
    console.error("读取品种库失败，龟集市发布将暂时关闭：", error.message);
    return [];
  }
}

const MARKET_SPECIES_CATALOG = loadMarketSpeciesCatalog();
const MARKET_SPECIES_BY_CODE = new Map(MARKET_SPECIES_CATALOG.map(item => [String(item.code || "").toUpperCase(), item]));
const MARKET_SPECIES_BY_NAME = new Map(MARKET_SPECIES_CATALOG.map(item => [String(item.name || "").trim(), item]));

// 平台自动禁售名单：不采用人工审核。名单覆盖国家重点保护海龟、闭壳龟及
// 平台暂不提供合规凭证核验的高风险陆龟/水龟；新增或调整品种时只需维护此处代码。
const MARKET_PROHIBITED_SPECIES_CODES = new Set([
  "ABQ", "ALD", "ANG", "BWG", "CBQ", "CSG", "DBG", "DHG", "EBQ", "GBG", "GJG", "HBQ", "HET", "HJG", "HNT", "HYG",
  "JDG", "JQG", "JTG", "JYG", "KBT", "KNG", "LHG", "LJG", "LKG", "MBG", "MDG", "MJG", "MLG", "MNG", "PDG", "PGG", "PHG",
  "PTG", "QBT", "QYG", "RTG", "SBQ", "SDG", "SGG", "SHG", "SLG", "SSG", "STG", "XGG", "XPG", "YBG", "YHG", "YLG", "YNT",
  "YSG", "YTG", "ZRG"
]);

function resolveMarketSpecies(speciesCode, speciesName) {
  const code = String(speciesCode || "").trim().toUpperCase();
  const name = String(speciesName || "").trim();
  return MARKET_SPECIES_BY_CODE.get(code) || MARKET_SPECIES_BY_NAME.get(name) || null;
}

function isMarketProhibitedSpecies(speciesCode, speciesName) {
  const species = resolveMarketSpecies(speciesCode, speciesName);
  return Boolean(species && MARKET_PROHIBITED_SPECIES_CODES.has(String(species.code || "").toUpperCase()));
}

function marketSpeciesRestrictionMessage() {
  return "该品种属于龟集市平台禁售范围，无法发布";
}
const smsCodes = new Map();
let lastServerBackupDate = "";
let apnsPrivateKey = null;
let apnsJwtCache = { token: "", createdAt: 0 };
let ossClient = null;

function getOssClient() {
  if (!OSS_ENABLED) return null;
  if (ossClient) return ossClient;
  let OSS;
  try { OSS = require("ali-oss"); } catch { throw new Error("已设置 OSS 配置，但未安装 ali-oss；请先执行 npm install"); }
  ossClient = new OSS({
    region: OSS_REGION,
    bucket: OSS_BUCKET,
    accessKeyId: OSS_ACCESS_KEY_ID,
    accessKeySecret: OSS_ACCESS_KEY_SECRET,
    authorizationV4: true,
    // The API server and bucket are both in Hangzhou. Use Alibaba Cloud's
    // internal endpoint for faster, non-public upload traffic.
    internal: process.env.OSS_INTERNAL !== "false",
    timeout: "10m",
    retryMax: 3
  });
  return ossClient;
}

function ossObjectKey(year, month, filename) {
  return `uploads/${year}/${month}/${filename}`;
}

function ossPublicUrl(objectKey) {
  return `${OSS_PUBLIC_BASE_URL}/${objectKey.split("/").map(encodeURIComponent).join("/")}`;
}

async function copyUploadToOss(localPath, objectKey, mime) {
  const client = getOssClient();
  if (!client) return null;
  await client.put(objectKey, localPath, {
    headers: {
      "Content-Type": mime || "application/octet-stream",
      // iOS WebView refuses to render OSS objects declared as attachments.
      "Content-Disposition": "inline",
      "Cache-Control": "public, max-age=31536000, immutable"
    }
  });
  console.log(`OSS 上传成功：${objectKey}`);
  return ossPublicUrl(objectKey);
}

async function publishUpload(localPath, year, month, filename, mime) {
  const localUrl = `/uploads/${year}/${month}/${filename}`;
  if (!OSS_ENABLED) return localUrl;
  try {
    return await copyUploadToOss(localPath, ossObjectKey(year, month, filename), mime);
  } catch (error) {
    // Keep the local copy and preserve a usable response if OSS is temporarily
    // unavailable. This is deliberately a fallback, not silent data loss.
    console.error(`OSS 上传失败，已保留本地媒体 ${filename}：`, error.message);
    return localUrl;
  }
}

function persistSmsState() {
  const now = Date.now();
  for (const [phone, item] of smsCodes) {
    if (!item || now > Number(item.expiresAt || 0)) smsCodes.delete(phone);
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempFile = `${SMS_STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify({
    mode: TEST_SMS_ENABLED ? "test" : "production",
    codes: Object.fromEntries(smsCodes)
  }), "utf8");
  fs.renameSync(tempFile, SMS_STATE_FILE);
}

function loadSmsState() {
  try {
    if (!fs.existsSync(SMS_STATE_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(SMS_STATE_FILE, "utf8"));
    if (saved.mode !== (TEST_SMS_ENABLED ? "test" : "production")) return;
    for (const [phone, item] of Object.entries(saved.codes || {})) smsCodes.set(phone, item);
    persistSmsState();
  } catch (error) {
    console.warn("读取短信验证状态失败，将使用新的验证状态", error.message);
  }
}

loadSmsState();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml; charset=utf-8",
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".webm": "video/webm",
  ".mov": "video/quicktime"
};

function cacheBustedMediaUrl(value) {
  const url = String(value || "");
  if (!MEDIA_CACHE_VERSION || !/(?:^|https?:\/\/[^/]+)\/uploads\//i.test(url)) return value;
  try {
    const isAbsoluteUrl = /^https?:\/\//i.test(url);
    const parsed = new URL(url, "http://turtlekeeper.local");
    if (!parsed.pathname.startsWith("/uploads/")) return value;
    if (!parsed.searchParams.has("media-v")) parsed.searchParams.set("media-v", MEDIA_CACHE_VERSION);

    // Stored records may contain a relative path, the API host, or the old
    // OSS default endpoint.  Those are all first-party media and can safely
    // be switched to the configured CDN delivery domain.  Do not rewrite an
    // unrelated third-party URL merely because it happens to contain /uploads/.
    const hostname = parsed.hostname.toLowerCase();
    const isFirstPartyMedia = !isAbsoluteUrl
      || hostname === "api.turtleworld.cn"
      || hostname.endsWith(".aliyuncs.com");
    if (MEDIA_CDN_BASE_URL && isFirstPartyMedia) {
      return `${MEDIA_CDN_BASE_URL}${parsed.pathname}${parsed.search}`;
    }
    return isAbsoluteUrl ? parsed.toString() : `${parsed.pathname}${parsed.search}`;
  } catch {
    return value;
  }
}

function cacheBustMediaUrls(value) {
  if (typeof value === "string") return cacheBustedMediaUrl(value);
  if (Array.isArray(value)) return value.map(cacheBustMediaUrls);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cacheBustMediaUrls(item)]));
  }
  return value;
}

function sendJson(res, status, body) {
  if (status === 401) {
    const auth = res.req?.accountAuth || { phone: res.req?.headers?.["x-auth-phone"], token: res.req?.headers?.["x-auth-token"] };
    const user = auth.phone && auth.token ? readDatabase().users[String(auth.phone).trim()] : null;
    if (user?.replacedSessions?.some(item => item.hash === hashValue(String(auth.token)))) {
      body = { ...body, code: "ACCOUNT_SESSION_REPLACED", message: "账号已在其他设备登录，请重新登录" };
    }
  }
  // Capture this response before another request mutates shared records. A
  // successful API response must wait for the queued database commit.
  const payload = JSON.stringify(cacheBustMediaUrls(body));
  const finish = (code, text) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(code, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Range, X-Auth-Phone, X-Auth-Token, X-Media-Duration",
      "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range"
    });
    res.end(text);
  };
  if (MYSQL_ENABLED && status < 400) {
    return Promise.resolve().then(() => mysqlRecordStore ? mysqlRecordStore.flush() : mysqlWriteQueue)
      .then(() => finish(status, payload), error => {
        console.error("数据库未确认保存：", error.message);
        finish(503, JSON.stringify({ ok: false, message: "数据库暂时无法保存，本次操作未确认成功，请保留本机数据后重试" }));
      });
  }
  finish(status, payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let failed = false;
    req.on("data", chunk => {
      if (failed) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 25 * 1024 * 1024) {
        failed = true;
        chunks.length = 0;
        reject(Object.assign(new Error("请求内容过大"), { status: 413 }));
        return;
      }
      chunks.push(buffer);
    });
    req.on("end", () => {
      if (failed) return;
      try {
        // A UTF-8 character may span TCP chunks. Decode only after joining
        // the bytes; coercing each chunk to text corrupts Chinese and emoji.
        const raw = Buffer.concat(chunks, bytes).toString("utf8");
        const body = raw ? JSON.parse(raw) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected a JSON object');
        req.accountAuth = { phone: body?.phone, token: body?.token };
        resolve(body);
      } catch {
        reject(Object.assign(new Error("请求格式不正确"), { status: 400 }));
      }
    });
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("请求已中断")));
  });
}

function emptyAccountData() {
  return {
    careRecords: [],
    careCustomItems: [],
    carePlans: [],
    turtles: [],
    keptSpecies: [],
    customSpecies: [],
    memos: [],
    ledgerRecords: [],
    breedingRecords: [],
    satisfactionRating: 5,
    satisfactionReviews: [],
    feedbackItems: [],
    marketFavoriteIds: [],
    marketHistoryIds: [],
    pinnedConversationPhones: [],
    hiddenConversationPhones: [],
    turtlePools: [],
    syncEnabled: true,
    subscriptionPlan: "free",
    subscriptionCycle: "",
    subscriptionStartedAt: "",
    subscriptionExpiresAt: "",
    professionalOutput: "",
    activityLogs: [],
    themeColor: "teal"
  };
}

function normalizeCustomSpecies(items = []) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).slice(0, 100).map(item => {
    const code = String(item?.code || "");
    const name = String(item?.name || "").replace(/[<>&"'\x00-\x1f]/g, "").trim().slice(0, 40);
    if (!/^CUS-[a-f0-9-]{36}$/i.test(code) || !name || seen.has(code)) return null;
    seen.add(code);
    const photo = String(item?.photo || "");
    return { code, name, letter: "自建", isCustom: true,
      photo: /^(https?:\/\/|\/uploads\/)/i.test(photo) ? photo : "",
      createdAt: String(item?.createdAt || "") };
  }).filter(Boolean);
}

function normalizeAccountData(data = {}) {
  // Loss accounting migration belongs to the newer client. 1.0.7 removes
  // lost turtles and keeps user-entered ledger amounts; migrating here would
  // silently change its archives, costs and reminders on both load and save.
  // Preserve newer clients' loss metadata through the same JSON API.
  const next = { ...emptyAccountData(), ...(data || {}) };
  return {
    turtles: Array.isArray(next.turtles) ? next.turtles : [],
    keptSpecies: Array.isArray(next.keptSpecies) ? next.keptSpecies : [],
    customSpecies: normalizeCustomSpecies(next.customSpecies),
    careRecords: TurtleCare.normalizeRecords(next.careRecords),
    careCustomItems: TurtleCare.normalizeItems(next.careCustomItems),
    carePlans: TurtleCare.normalizePlans(next.carePlans),
    memos: Array.isArray(next.memos) ? next.memos : [],
    ledgerRecords: Array.isArray(next.ledgerRecords) ? next.ledgerRecords : [],
    breedingRecords: Array.isArray(next.breedingRecords) ? next.breedingRecords : [],
    satisfactionRating: Number(next.satisfactionRating || 5),
    satisfactionReviews: Array.isArray(next.satisfactionReviews) ? next.satisfactionReviews : [],
    feedbackItems: Array.isArray(next.feedbackItems) ? next.feedbackItems : [],
    marketFavoriteIds: Array.isArray(next.marketFavoriteIds) ? next.marketFavoriteIds.map(String).slice(0, 500) : [],
    marketHistoryIds: Array.isArray(next.marketHistoryIds) ? next.marketHistoryIds.map(String).slice(0, 100) : [],
    pinnedConversationPhones: Array.isArray(next.pinnedConversationPhones) ? next.pinnedConversationPhones.map(String).slice(0, 200) : [],
    hiddenConversationPhones: Array.isArray(next.hiddenConversationPhones) ? next.hiddenConversationPhones.map(String).slice(0, 200) : [],
    turtlePools: Array.isArray(next.turtlePools) ? next.turtlePools.map(pool => ({
      ...pool,
      id: String(pool?.id || crypto.randomUUID()),
      name: String(pool?.name || "").trim().slice(0, 24),
      type: ["hatchling", "juvenile", "breeder"].includes(pool?.type) ? pool.type : "",
      length: String(pool?.length ?? "").slice(0, 16),
      width: String(pool?.width ?? "").slice(0, 16),
      height: String(pool?.height ?? "").slice(0, 16),
      count: Math.max(0, Math.floor(Number.isFinite(Number(pool?.count)) ? Number(pool.count) : 0)),
      note: String(pool?.note || "").trim().slice(0, 200),
      createdAt: String(pool?.createdAt || ""),
      updatedAt: String(pool?.updatedAt || "")
    })).filter(pool => pool.name && pool.type) : [],
    syncEnabled: Boolean(next.syncEnabled),
    // Keep the legacy response shape. Paid team access uses verified purchases.
    subscriptionPlan: "free",
    subscriptionCycle: "",
    subscriptionStartedAt: "",
    subscriptionExpiresAt: "",
    professionalOutput: next.professionalOutput || "",
    activityLogs: Array.isArray(next.activityLogs) ? next.activityLogs : [],
    themeColor: next.themeColor || "teal"
  };
}

function accountDataHasContent(data = {}) {
  const account = normalizeAccountData(data);
  return [
    account.turtles,
    account.keptSpecies,
    account.customSpecies,
    account.careRecords,
    account.careCustomItems,
    account.carePlans,
    account.memos,
    account.ledgerRecords,
    account.breedingRecords,
    account.satisfactionReviews,
    account.feedbackItems,
    account.marketFavoriteIds,
    account.marketHistoryIds,
    account.turtlePools,
    account.activityLogs
  ].some(items => Array.isArray(items) && items.length > 0);
}

function accountRecordCounts(data = {}) {
  const account = normalizeAccountData(data);
  const fields = ["turtles", "keptSpecies", "memos", "careRecords", "careCustomItems", "carePlans", "ledgerRecords", "breedingRecords", "turtlePools"];
  return Object.fromEntries(fields.map(field => [field, Array.isArray(account[field]) ? account[field].length : 0]));
}

function accountDataWasReduced(before = {}, after = {}) {
  const previous = accountRecordCounts(before);
  const next = accountRecordCounts(after);
  return Object.keys(previous).some(field => {
    if (next[field] < previous[field]) return true;
    const id = record => typeof record === "string" ? record : String(record?.id || "");
    const remaining = new Set((Array.isArray(after[field]) ? after[field] : []).map(id));
    return (Array.isArray(before[field]) ? before[field] : []).some(record => id(record) && !remaining.has(id(record)));
  });
}

function nestedGrowthHistoryWasReduced(before = {}, after = {}) {
  const previous = normalizeAccountData(before);
  const next = normalizeAccountData(after);
  const nextTurtles = new Map((next.turtles || []).map(turtle => [String(turtle?.id || ""), turtle]));

  // A turtle that was intentionally deleted is handled by the existing
  // account-level deletion safeguards.  This guard is specifically for a
  // stale device submitting an older copy of a turtle that still exists.
  for (const oldTurtle of previous.turtles || []) {
    const turtleId = String(oldTurtle?.id || "");
    const nextTurtle = turtleId ? nextTurtles.get(turtleId) : null;
    if (!nextTurtle) continue;

    const oldHistory = Array.isArray(oldTurtle.measureHistory) ? oldTurtle.measureHistory : [];
    const nextHistory = Array.isArray(nextTurtle.measureHistory) ? nextTurtle.measureHistory : [];
    if (nextHistory.length < oldHistory.length) return true;

    // Newer clients give every measurement a UUID.  Check that a stale
    // client has not silently dropped a specific known measurement even when
    // another record happens to keep the array length unchanged.
    const oldIds = oldHistory.map(item => String(item?.id || "")).filter(Boolean);
    if (oldIds.length) {
      const nextIds = new Set(nextHistory.map(item => String(item?.id || "")).filter(Boolean));
      if (oldIds.some(id => !nextIds.has(id))) return true;
    }
  }

  return false;
}

function applyGrowthSnapshotToTurtle(turtle, snapshot = {}, photo = "") {
  const next = { ...turtle };
  ["code", "weight", "carapaceLength", "status", "health", "poolId"].forEach(field => {
    if (snapshot[field] !== undefined && snapshot[field] !== null && snapshot[field] !== "") next[field] = snapshot[field];
  });
  if (photo) next.photo = photo;
  return next;
}

function deleteGrowthRecordAndRebuild(turtle, historyId) {
  const newestFirst = Array.isArray(turtle?.measureHistory) ? turtle.measureHistory : [];
  const chronological = [...newestFirst].reverse();
  const removedIndex = chronological.findIndex(item => String(item?.id || "") === String(historyId || ""));
  if (removedIndex < 0) return null;
  const removed = chronological[removedIndex];
  const baseline = { ...(removedIndex === 0 ? removed.oldSnapshot : chronological[0]?.oldSnapshot || {}) };
  let previousSnapshot = baseline;
  let previousPhoto = removedIndex === 0 ? removed.oldPhoto || "" : chronological[0]?.oldPhoto || "";
  const rebuilt = [];

  chronological.forEach(item => {
    if (String(item?.id || "") === String(historyId || "")) return;
    const next = {
      ...item,
      oldSnapshot: { ...previousSnapshot },
      oldLength: Number(previousSnapshot.carapaceLength || 0),
      oldPhoto: previousPhoto || item.oldPhoto || ""
    };
    rebuilt.push(next);
    previousSnapshot = { ...(next.newSnapshot || previousSnapshot) };
    previousPhoto = next.newPhoto || previousPhoto;
  });

  return {
    removed,
    turtle: {
      ...applyGrowthSnapshotToTurtle(turtle, previousSnapshot, previousPhoto),
      measureHistory: rebuilt.reverse()
    }
  };
}

function isSuspiciousAccountDataLoss(before = {}, after = {}) {
  const previous = accountRecordCounts(before);
  const next = accountRecordCounts(after);
  const beforeTotal = Object.values(previous).reduce((total, count) => total + count, 0);
  const afterTotal = Object.values(next).reduce((total, count) => total + count, 0);
  const emptiedCollections = Object.keys(previous)
    .filter(field => previous[field] > 0 && next[field] === 0).length;

  // A normal edit/deletion may reduce one list by a little. A client that
  // failed to hydrate, however, looks like a near-total loss across the
  // account. Refuse that write rather than risking silent data loss.
  return beforeTotal >= 3
    && afterTotal <= Math.max(1, Math.floor(beforeTotal * 0.2))
    && emptiedCollections >= 1;
}

function emptyDatabase() {
  return { users: {}, reviews: [], feedbacks: [], communityPosts: [], communityNotifications: [], marketListings: [], mediationApplications: [], friendships: [], messages: [], follows: [], reports: [], systemAnnouncements: [], careReminderDeliveries: {}, appAnalytics: { days: {} }, adminAuditLogs: [] };
}

class DatabaseIntegrityError extends Error {
  constructor(cause) {
    // Do not return an empty database after an unreadable/corrupted data file:
    // a subsequent write could otherwise overwrite every user's records.
    super("数据库暂时无法读取；为保护现有数据，已停止本次操作，请联系平台客服处理恢复");
    this.name = "DatabaseIntegrityError";
    this.cause = cause;
  }
}

let mysqlPool = null;
let mysqlDatabase = null;
let mysqlWriteQueue = Promise.resolve();
let mysqlRecordStore = null;
let mysqlWriterConnection = null;
let shuttingDown = false;

function normalizeDatabase(data = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("数据库根节点无效");
  return {
    users: data.users || {}, reviews: Array.isArray(data.reviews) ? data.reviews : [], feedbacks: Array.isArray(data.feedbacks) ? data.feedbacks : [],
    communityPosts: Array.isArray(data.communityPosts) ? data.communityPosts : [], communityNotifications: Array.isArray(data.communityNotifications) ? data.communityNotifications : [], marketListings: Array.isArray(data.marketListings) ? data.marketListings : [],
    friendships: Array.isArray(data.friendships) ? data.friendships : [], messages: Array.isArray(data.messages) ? data.messages : [],
    follows: Array.isArray(data.follows) ? data.follows : [], reports: Array.isArray(data.reports) ? data.reports : [],
    systemAnnouncements: Array.isArray(data.systemAnnouncements) ? data.systemAnnouncements : [],
    communityDailyDeliveries: data.communityDailyDeliveries && typeof data.communityDailyDeliveries === "object" ? data.communityDailyDeliveries : {},
    careReminderDeliveries: data.careReminderDeliveries && typeof data.careReminderDeliveries === "object" ? data.careReminderDeliveries : {},
    appAnalytics: data.appAnalytics && typeof data.appAnalytics === "object" ? data.appAnalytics : { days: {} },
    adminAuditLogs: Array.isArray(data.adminAuditLogs) ? data.adminAuditLogs : [],
    mediationApplications: Array.isArray(data.mediationApplications) ? data.mediationApplications : []
  };
}

async function initializeMysqlDatabase() {
  if (!MYSQL_ENABLED) return;
  if (!["legacy", "records"].includes(MYSQL_STORAGE_MODE)) throw new Error("MYSQL_STORAGE_MODE 必须为 legacy 或 records");
  let mysql;
  try { mysql = require("mysql2/promise"); } catch { throw new Error("已设置 MySQL 配置，但未安装 mysql2；请先执行 npm install"); }
  mysqlPool = mysql.createPool(MYSQL_URL || {
    host: MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: String(process.env.MYSQL_USER || "").trim(),
    password: String(process.env.MYSQL_PASSWORD || ""),
    database: String(process.env.MYSQL_DATABASE || "turtlekeeper").trim(),
    charset: "utf8mb4",
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  });
  mysqlWriterConnection = await mysqlPool.getConnection();
  if (MYSQL_STORAGE_MODE === "records") {
    mysqlRecordStore = await MysqlRecordStore.open(mysqlWriterConnection);
    mysqlDatabase = mysqlRecordStore.data;
    // Older snapshots may predate newer modules. Add only absent defaults;
    // preserve all existing and unknown fields from the verified migration.
    for (const [field, value] of Object.entries(normalizeDatabase(mysqlDatabase))) {
      if (!Object.hasOwn(mysqlDatabase, field)) mysqlDatabase[field] = value;
    }
    await mysqlRecordStore.write();
    console.log("数据库模式：MySQL 分记录增量写入（单 API 实例）");
    return;
  }
  await acquireWriter(mysqlWriterConnection);
  await assertLegacyMode(mysqlWriterConnection);
  await mysqlPool.query("CREATE TABLE IF NOT EXISTS turtlekeeper_app_state (id TINYINT UNSIGNED NOT NULL PRIMARY KEY, payload JSON NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  const [rows] = await mysqlPool.query("SELECT payload FROM turtlekeeper_app_state WHERE id = 1");
  mysqlDatabase = rows.length ? normalizeDatabase(typeof rows[0].payload === "string" ? JSON.parse(rows[0].payload) : rows[0].payload) : emptyDatabase();
  console.log(`数据库模式：MySQL（${rows.length ? "已加载迁移数据" : "空数据库"}）`);
}

function readDatabase() {
  if (MYSQL_ENABLED) {
    if (!mysqlDatabase) throw new DatabaseIntegrityError(new Error("MySQL 尚未完成初始化"));
    mysqlRecordStore?.assertHealthy();
    return mysqlDatabase;
  }
  if (!fs.existsSync(DATA_FILE)) return emptyDatabase();
  try {
    return normalizeDatabase(JSON.parse(fs.readFileSync(DATA_FILE, "utf8")));
  } catch (error) {
    console.error("数据库读取保护已触发：", error.message);
    throw new DatabaseIntegrityError(error);
  }
}

function writeDatabase(db) {
  if (MYSQL_ENABLED) {
    if (!mysqlPool || !mysqlDatabase) throw new DatabaseIntegrityError(new Error("MySQL 尚未完成初始化"));
    if (mysqlRecordStore) return mysqlRecordStore.write(db);
    mysqlDatabase = normalizeDatabase(db);
    const payload = JSON.stringify(mysqlDatabase);
    mysqlWriteQueue = mysqlWriteQueue.then(() => mysqlWriterConnection.execute(
      "INSERT INTO turtlekeeper_app_state (id, payload) VALUES (1, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload)", [payload]
    ));
    mysqlWriteQueue.catch(error => console.error("MySQL 写入失败；请立即检查 RDS：", error.message));
    return mysqlWriteQueue;
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempFile = `${DATA_FILE}.${process.pid}.tmp`;
  // Write and flush the new file before its atomic rename. If storage reports
  // an error or the process is interrupted before the rename, the previous
  // complete database remains in place rather than being partially replaced.
  const descriptor = fs.openSync(tempFile, "w");
  try {
    fs.writeFileSync(descriptor, JSON.stringify(db, null, 2), "utf8");
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fs.renameSync(tempFile, DATA_FILE);
}

function accountSnapshotFolder(phone) {
  // Do not expose phone numbers in server backup paths.
  return path.resolve(ACCOUNT_SNAPSHOT_DIR, crypto.createHash("sha256").update(String(phone)).digest("hex").slice(0, 32));
}

function pruneAccountSnapshots(folder) {
  if (!fs.existsSync(folder)) return;
  const files = fs.readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".json"))
    .map(entry => ({ path: path.resolve(folder, entry.name), mtimeMs: fs.statSync(path.resolve(folder, entry.name)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  files.slice(ACCOUNT_SNAPSHOT_LIMIT).forEach(file => fs.rmSync(file.path, { force: true }));
}

function createAccountRecoverySnapshot(user, reason = "before-record-reduction") {
  if (!user?.phone || !accountDataHasContent(user.data || {})) return "";
  const folder = accountSnapshotFolder(user.phone);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(ACCOUNT_SNAPSHOT_DIR).isSymbolicLink() || fs.lstatSync(folder).isSymbolicLink()) throw new Error("恢复目录不能是符号链接");
  const now = new Date();
  const file = path.resolve(folder, `${backupTimeKey(now)}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.json`);
  const snapshot = {
    createdAt: now.toISOString(),
    reason,
    phoneHash: crypto.createHash("sha256").update(String(user.phone)).digest("hex"),
    account: {
      accountName: user.accountName || "",
      accountAvatar: user.accountAvatar || "",
      data: normalizeAccountData(user.data || {}),
      updatedAt: user.updatedAt || "",
      dataRevision: accountDataRevision(user)
    }
  };
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    const descriptor = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(snapshot), "utf8");
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
    fs.renameSync(temporary, file);
    if (process.platform !== "win32") {
      const directory = fs.openSync(folder, "r");
      try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    }
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
  try { pruneAccountSnapshots(folder); }
  catch (error) { console.warn("旧账户恢复快照清理失败：", error.name); }
  return file;
}

function backupDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function backupTimeKey(date = new Date()) {
  return `${backupDateKey(date)}-${String(date.getHours()).padStart(2, "0")}${String(date.getMinutes()).padStart(2, "0")}${String(date.getSeconds()).padStart(2, "0")}`;
}

const backupStorage = createBackupStorage({
  directory: BACKUP_DIR,
  uploads: UPLOAD_DIR,
  readData: () => MYSQL_ENABLED ? readDatabase() : fs.existsSync(DATA_FILE) ? fs.readFileSync(DATA_FILE, "utf8") : null
});

function hasBackupForDate(day = backupDateKey()) {
  return backupStorage.hasDate(day);
}

function createServerBackup(reason = "scheduled") {
  return backupStorage.create(reason);
}

function runScheduledBackup() {
  const today = backupDateKey();
  if (today === lastServerBackupDate) return;
  try {
    backupStorage.maintain();
    if (!hasBackupForDate(today)) createServerBackup("daily");
    lastServerBackupDate = today;
  } catch (error) {
    console.error("自动备份失败：", error.message);
  }
}

function hashValue(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, user) {
  const stored = /^[a-f0-9]{128}$/i.test(user?.passwordHash || "") && user.passwordSalt ? user.passwordHash : "";
  const { hash } = hashPassword(password, stored ? user.passwordSalt : "unregistered-login");
  return Boolean(stored) && crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(stored, "hex"));
}

function makeAuthToken() {
  return crypto.randomBytes(32).toString("hex");
}

function accountDataRevision(user) {
  // Only data written by /account/save belongs to its concurrency boundary.
  // Device registration, login and notifications also change user.updatedAt.
  const snapshot = { accountName: user.accountName || maskPhone(user.phone), accountAvatar: user.accountAvatar || "", data: normalizeAccountData(user.data || {}) };
  const canonical = JSON.stringify(snapshot, (key, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(name => [name, value[name]])) : value);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function publicUser(user, token = "", db = null) {
  return {
    phone: user.phone,
    accountName: user.accountName || maskPhone(user.phone),
    accountAvatar: user.accountAvatar || "",
    data: normalizeAccountData(user.data || {}),
    updatedAt: user.updatedAt || "",
    dataRevision: accountDataRevision(user),
    termsAcceptedAt: user.termsAcceptedAt || "",
    termsVersion: user.termsVersion || "",
    blockedUsers: [...new Set([...(Array.isArray(user.blockedPhones) ? user.blockedPhones : []), ...(Array.isArray(user.blacklistedPhones) ? user.blacklistedPhones : [])])].map(phone => ({
      id: communityUserId(phone),
      name: db?.users?.[phone]?.accountName || "已屏蔽用户",
      avatar: db?.users?.[phone]?.accountAvatar || "",
      type: (Array.isArray(user.blacklistedPhones) ? user.blacklistedPhones : []).includes(phone) ? "blacklist" : "screen"
    })),
    isCommunityAdmin: isAdminUser(user),
    token
  };
}

function blockedPhoneSet(user) {
  return new Set([...(Array.isArray(user?.blockedPhones) ? user.blockedPhones : []), ...(Array.isArray(user?.blacklistedPhones) ? user.blacklistedPhones : [])]);
}

function usersBlockEachOther(userA, userB) {
  if (!userA?.phone || !userB?.phone) return false;
  return blockedPhoneSet(userA).has(userB.phone) || blockedPhoneSet(userB).has(userA.phone);
}

function maskPhone(phone) {
  return phone ? `${phone.slice(0, 3)}****${phone.slice(7)}` : "未登录用户";
}

function authenticate(db, phone, token) {
  const user = db.users[phone];
  if (!user || !token) return null;
  const tokenHash = hashValue(token);
  const tokens = Array.isArray(user.tokens) ? user.tokens : [];
  return tokens.some(item => item.hash === tokenHash) ? user : null;
}

function validPhone(phone) {
  return /^1[3-9]\d{9}$/.test(String(phone || ""));
}

function accountNameForPhone(value, phone, fallback = "") {
  const name = String(value || "").normalize("NFKC").trim();
  if (RESERVED_PLATFORM_NICKNAMES.includes(name) && String(phone) !== REVIEW_ADMIN_PHONE) {
    throw new Error(`“${RESERVED_PLATFORM_NICKNAME}”仅供龟友手账官方账号使用`);
  }
  return name || fallback;
}

function makeCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function storeCode(phone, code, purpose, mode) {
  const salt = crypto.randomBytes(16).toString("hex");
  smsCodes.set(phone, {
    codeHash: hashValue(`${salt}:${phone}:${code}`),
    salt,
    purpose,
    mode,
    attempts: 0,
    expiresAt: Date.now() + 5 * 60 * 1000,
    lastSentAt: Date.now()
  });
  persistSmsState();
}

function forgetCode(phone) {
  smsCodes.delete(phone);
  persistSmsState();
}

function storedCodeMatches(phone, item, code) {
  if (!item?.codeHash || !item?.salt) return false;
  return item.codeHash === hashValue(`${item.salt}:${phone}:${code}`);
}

function percentEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/\+/g, "%20")
    .replace(/\*/g, "%2A")
    .replace(/%7E/g, "~");
}

function aliyunSignedUrl(params, endpoint = "dysmsapi.aliyuncs.com") {
  const accessKeyId = process.env.ALIYUN_ACCESS_KEY_ID;
  const accessKeySecret = process.env.ALIYUN_ACCESS_KEY_SECRET;
  const allParams = {
    ...params,
    AccessKeyId: accessKeyId,
    Format: "JSON",
    SignatureMethod: "HMAC-SHA1",
    SignatureNonce: crypto.randomUUID(),
    SignatureVersion: "1.0",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Version: "2017-05-25"
  };
  const canonical = Object.keys(allParams)
    .sort()
    .map(key => `${percentEncode(key)}=${percentEncode(allParams[key])}`)
    .join("&");
  const stringToSign = `GET&%2F&${percentEncode(canonical)}`;
  const signature = crypto
    .createHmac("sha1", `${accessKeySecret}&`)
    .update(stringToSign)
    .digest("base64");
  return `https://${endpoint}/?Signature=${percentEncode(signature)}&${canonical}`;
}

function requestJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, response => {
        let raw = "";
        response.on("data", chunk => (raw += chunk));
        response.on("end", () => {
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error("短信服务返回格式不正确"));
          }
        });
      })
      .setTimeout(10000, function () { this.destroy(new Error("短信服务请求超时")); })
      .on("error", reject);
  });
}

function normalizeApnsDeviceToken(value) {
  const token = String(value || "").trim().replace(/[<>{}\s-]/g, "").toLowerCase();
  return /^[a-f0-9]{32,512}$/.test(token) ? token : "";
}

function normalizedPushDevices(devices) {
  const seen = new Set();
  return (Array.isArray(devices) ? devices : [])
    .map(item => ({
      token: item?.platform === 'android' ? normalizeAndroidDeviceId(item?.token) : (!item?.platform || item.platform === 'ios') ? normalizeApnsDeviceToken(item?.token || item) : '',
      platform: item?.platform === 'android' ? 'android' : 'ios',
      updatedAt: String(item?.updatedAt || ""),
      ...(item?.marketAlerts === true ? { marketAlerts: true } : {}),
      ...(item?.sessionHash ? { sessionHash: String(item.sessionHash) } : {})
    }))
    .filter(item => item.token && !seen.has(item.platform + ':' + item.token) && Boolean(seen.add(item.platform + ':' + item.token)))
    .slice(0, 8);
}

const { createAndroidPush, normalizeDeviceId: normalizeAndroidDeviceId } = require('./android-push');
const androidPush = createAndroidPush();
function pushConfigured() { return apnsConfigured() || androidPush.configured(); }
function availablePushDevices(user) {
  return normalizedPushDevices(user?.pushDevices)
    .filter(d => d.platform === 'android' ? androidPush.configured() : apnsConfigured())
    .map(d => ({ ...d, recipientPhone: user.phone }));
}
async function sendDeviceNotification(device, payload) {
  // Recheck ownership/session after any previous asynchronous delivery.
  const user = readDatabase().users?.[device.recipientPhone];
  if (!user || !normalizedPushDevices(user.pushDevices).some(d => d.platform === device.platform && d.token === device.token && d.sessionHash === device.sessionHash)) return { ok: false, skipped: true };
  if (device.sessionHash && !(user.tokens || []).some(t => t.hash === device.sessionHash)) return { ok: false, skipped: true };
  if (payload.route === 'marketAlerts' && !marketAlertsService.canSend(readDatabase(), user, payload)) return { ok: false, skipped: true };
  const addressedPayload = { ...payload, recipientId: communityUserId(user.phone) };
  return device.platform === 'android' ? androidPush.send(device.token, addressedPayload) : sendApnsNotification(device.token, addressedPayload);
}

function apnsConfigured() {
  return Boolean(APNS_TEAM_ID && APNS_KEY_ID && APNS_BUNDLE_ID && (APNS_KEY_PATH || APNS_KEY_BASE64));
}

function getApnsPrivateKey() {
  if (apnsPrivateKey) return apnsPrivateKey;
  let key = "";
  if (APNS_KEY_BASE64) key = Buffer.from(APNS_KEY_BASE64, "base64").toString("utf8");
  else if (APNS_KEY_PATH) key = fs.readFileSync(path.resolve(APNS_KEY_PATH), "utf8");
  if (!key.includes("BEGIN PRIVATE KEY")) throw new Error("APNs 私钥格式无效");
  apnsPrivateKey = crypto.createPrivateKey(key);
  return apnsPrivateKey;
}

function base64Url(value) {
  return Buffer.from(value).toString("base64url");
}

function apnsAuthorizationToken() {
  const now = Date.now();
  if (apnsJwtCache.token && now - apnsJwtCache.createdAt < 50 * 60 * 1000) return apnsJwtCache.token;
  const encodedHeader = base64Url(JSON.stringify({ alg: "ES256", kid: APNS_KEY_ID }));
  const encodedClaims = base64Url(JSON.stringify({ iss: APNS_TEAM_ID, iat: Math.floor(now / 1000) }));
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const signature = crypto.sign("sha256", Buffer.from(signingInput), {
    key: getApnsPrivateKey(),
    dsaEncoding: "ieee-p1363"
  });
  const token = `${signingInput}.${signature.toString("base64url")}`;
  apnsJwtCache = { token, createdAt: now };
  return token;
}

function sendApnsNotification(deviceToken, payload) {
  return new Promise(resolve => {
    if (!apnsConfigured()) return resolve({ ok: false, skipped: true });
    const token = normalizeApnsDeviceToken(deviceToken);
    if (!token) return resolve({ ok: false, invalid: true, reason: "BadDeviceToken" });
    let client;
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      try { client?.close(); } catch {}
      resolve(result);
    };
    try {
      client = http2.connect(`https://${APNS_HOST}`);
      if (["communityDaily", "weather", "marketAlerts"].includes(payload.route)) client.setTimeout(10000, () => finish({ ok: false, reason: "Reminder push timeout" }));
      client.once("error", error => finish({ ok: false, reason: error.message || "APNs connection error" }));
      const request = client.request({
        ":method": "POST",
        ":path": `/3/device/${token}`,
        authorization: `bearer ${apnsAuthorizationToken()}`,
        "apns-topic": APNS_BUNDLE_ID,
        "apns-push-type": "alert",
        "apns-priority": "10",
        ...(["communityDaily", "weather", "marketAlerts"].includes(payload.route) ? { "apns-expiration": "0", "apns-collapse-id": payload.route === "weather" ? "weather-reminder" : payload.route === 'marketAlerts' ? 'market-alerts' : "community-daily" } : {})
      });
      let status = 0;
      let responseBody = "";
      request.setEncoding("utf8");
      request.on("response", headers => { status = Number(headers[":status"] || 0); });
      request.on("data", chunk => { responseBody += chunk; });
      request.on("end", () => {
        let reason = "";
        try { reason = JSON.parse(responseBody || "{}").reason || ""; } catch {}
        // APNs tokens are tied to the app's signing environment. Remove a token
        // rejected for an environment mismatch as well, so the next app launch
        // registers its current production token instead of retrying a stale one.
        const invalid = status === 410 || ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered", "BadEnvironmentKeyInToken"].includes(reason);
        finish({ ok: status >= 200 && status < 300, invalid, reason, status });
      });
      request.on("error", error => finish({ ok: false, reason: error.message || "APNs request error" }));
      request.end(JSON.stringify(payload));
    } catch (error) {
      finish({ ok: false, reason: error.message || "APNs setup error" });
    }
  });
}

function removeInvalidPushDevice(phone, deviceToken, platform = 'ios') {
  const token = platform === 'android' ? normalizeAndroidDeviceId(deviceToken) : normalizeApnsDeviceToken(deviceToken);
  if (!token || !phone) return;
  const db = readDatabase();
  const user = db.users?.[phone];
  if (!user) return;
  const devices = normalizedPushDevices(user.pushDevices);
  const next = devices.filter(item => item.platform !== platform || item.token !== token);
  if (next.length === devices.length) return;
  user.pushDevices = next;
  user.updatedAt = new Date().toISOString();
  writeDatabase(db);
}

function communityUnreadMessageCount(db, user) {
  if (!user?.phone) return 0;
  return (Array.isArray(db.messages) ? db.messages : [])
    .filter(item => item.toPhone === user.phone && !item.readAt && communityMessageVisibleTo(item, user.phone))
    .length;
}

function communityUnreadActivityCount(db, user) {
  if (!user?.phone) return 0;
  return (Array.isArray(db.communityNotifications) ? db.communityNotifications : [])
    .filter(item => item.recipientPhone === user.phone && !item.readAt)
    .length;
}

function communityTotalUnreadCount(db, user) {
  return communityUnreadMessageCount(db, user) + communityUnreadActivityCount(db, user);
}

function addCommunityNotification(db, { type, recipientPhone, actorPhone, postId = "", commentId = "", replyToYou = false, postTitle = "", preview = "", uniqueKey = "" }) {
  if (!recipientPhone || !actorPhone || recipientPhone === actorPhone) return null;
  db.communityNotifications = Array.isArray(db.communityNotifications) ? db.communityNotifications : [];
  if (uniqueKey && db.communityNotifications.some(item => item.recipientPhone === recipientPhone && item.uniqueKey === uniqueKey)) return null;
  const notification = {
    id: crypto.randomUUID(),
    type: ["like", "comment", "follow"].includes(type) ? type : "comment",
    recipientPhone,
    actorPhone,
    postId: trimPublicText(postId, 100),
    commentId: trimPublicText(commentId, 100),
    replyToYou: Boolean(replyToYou),
    postTitle: trimPublicText(postTitle, 80),
    preview: trimPublicText(preview, 160),
    uniqueKey: trimPublicText(uniqueKey, 180),
    createdAt: new Date().toISOString(),
    readAt: ""
  };
  db.communityNotifications.unshift(notification);
  db.communityNotifications = db.communityNotifications.slice(0, 5000);
  return notification;
}

function publicCommunityNotifications(db, user, { group, offset = 0, limit = 100 } = {}) {
  if (!user?.phone) return [];
  return (Array.isArray(db.communityNotifications) ? db.communityNotifications : [])
    .filter(item => item.recipientPhone === user.phone && (!group || (group === "follows" ? item.type === "follow" : item.type !== "follow")))
    .sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0) || String(right.id).localeCompare(String(left.id)))
    .slice(offset, offset + limit)
    .map(item => {
      const actor = db.users?.[item.actorPhone];
      const post = item.postId
        ? (Array.isArray(db.communityPosts) ? db.communityPosts : []).find(postItem => postItem.id === item.postId)
        : null;
      const firstMedia = communityMediaItemsFromPost(post)[0];
      return {
        id: item.id,
        type: item.type,
        actorId: communityUserId(item.actorPhone),
        actorName: actor?.accountName || maskPhone(item.actorPhone),
        actorAvatar: actor?.accountAvatar || "",
        actorIsAdmin: isAdminUser(actor),
        postId: item.postId || "",
        commentId: item.commentId || "",
        replyToYou: Boolean(item.replyToYou),
        postTitle: item.postTitle || "",
        preview: item.preview || "",
        postThumbnail: firstMedia?.posterUrl || firstMedia?.url || "",
        createdAt: item.createdAt || "",
        read: Boolean(item.readAt)
      };
    });
}

function communityNotificationSummary(db, user) {
  const items = (db.communityNotifications || []).filter(item => item.recipientPhone === user.phone);
  const summary = {};
  for (const group of ["interactions", "follows"]) {
    const rows = items.filter(item => group === "follows" ? item.type === "follow" : item.type !== "follow");
    summary[group] = {
      total: rows.length,
      unread: rows.filter(item => !item.readAt).length,
      likeCount: rows.filter(item => item.type === "like").length,
      commentCount: rows.filter(item => item.type === "comment").length,
      latest: publicCommunityNotifications(db, user, { group, limit: 1 })[0] || null
    };
  }
  return summary;
}

async function handleCommunityNotifications(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const group = body.group === "follows" ? "follows" : "interactions";
  const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(body.limit) || 50)));
  const total = communityNotificationSummary(db, user)[group].total;
  const notifications = publicCommunityNotifications(db, user, { group, offset, limit });
  const nextOffset = offset + notifications.length;
  return sendJson(res, 200, { ok: true, notifications, total, nextOffset, hasMore: nextOffset < total });
}

// A badge-only APNs payload updates the app-icon number without displaying a
// banner.  It keeps the system badge in step with messages that were marked
// read from another device or inside the app.
async function syncCommunityUnreadBadge(db, user) {
  if (!apnsConfigured() || !user) return;
  const devices = normalizedPushDevices(user.pushDevices).filter(d => d.platform === "ios");
  if (!devices.length) return;
  const badge = Math.min(99, Math.max(0, communityTotalUnreadCount(db, user)));
  const payload = { aps: { badge } };
  const results = await Promise.all(devices.map(item => sendApnsNotification(item.token, payload)));
  results.forEach((result, index) => {
    if (result.invalid) removeInvalidPushDevice(user.phone, devices[index].token);
    else if (!result.ok && !result.skipped) console.warn("APNs badge sync failed:", result.reason || result.status || "unknown");
  });
}

async function notifyCommunityMessage(db, message, sender, recipient) {
  if (!pushConfigured() || !recipient) return;
  const devices = availablePushDevices(recipient);
  if (!devices.length) return;
  const unreadCount = communityUnreadMessageCount(db, recipient);
  const preview = communityMessagePreview(message) || "发来一条新消息";
  const payload = {
    aps: {
      alert: {
        title: sender?.accountName || maskPhone(sender?.phone || "") || "壳友",
        body: preview.slice(0, 120)
      },
      badge: Math.min(99, Math.max(1, unreadCount)),
      sound: "default"
    },
    senderId: communityUserId(sender?.phone || ""),
    route: "communityChat"
  };
  const results = await Promise.all(devices.map(item => sendDeviceNotification(item, payload)));
  results.forEach((result, index) => {
    if (result.invalid) removeInvalidPushDevice(recipient.phone, devices[index].token, devices[index].platform);
    else if (!result.ok && !result.skipped) console.warn("APNs push failed:", result.reason || result.status || "unknown");
  });
}

async function notifyCommunityActivity(db, notification) {
  // 点赞和评论只进入应用内的互动消息，不弹出 iOS 系统通知。
  // 关注仍保留系统通知，私聊通知由独立流程处理，不受这里影响。
  if (["like", "comment"].includes(notification?.type)) return;
  const recipient = db.users?.[notification?.recipientPhone];
  const actor = db.users?.[notification?.actorPhone];
  if (!pushConfigured() || !recipient || !actor) return;
  const devices = availablePushDevices(recipient);
  if (!devices.length) return;
  const actorName = actor.accountName || maskPhone(actor.phone) || "壳友";
  const body = notification.type === "like"
    ? `${actorName}赞了你的帖子《${notification.postTitle || "壳友交流帖"}》`
    : notification.type === "follow"
      ? `${actorName}关注了你`
      : `${actorName}评论了你的帖子：${notification.preview || "查看新评论"}`;
  const payload = {
    aps: {
      alert: { title: "龟友圈新互动", body: body.slice(0, 120) },
      badge: Math.min(99, Math.max(1, communityTotalUnreadCount(db, recipient))),
      sound: "default"
    },
    route: "messages",
    postId: notification.postId || "",
    commentId: notification.commentId || ""
  };
  const results = await Promise.all(devices.map(item => sendDeviceNotification(item, payload)));
  results.forEach((result, index) => {
    if (result.invalid) removeInvalidPushDevice(recipient.phone, devices[index].token, devices[index].platform);
    else if (!result.ok && !result.skipped) console.warn("APNs activity push failed:", result.reason || result.status || "unknown");
  });
}

function careReminderClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: CARE_REMINDER_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short"
  }).formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  const weekdays = { Sun: "0", Mon: "1", Tue: "2", Wed: "3", Thu: "4", Fri: "5", Sat: "6" };
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    weekday: weekdays[parts.weekday] || "",
    occurrence: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
  };
}

function careReminderDue(memo, clock, turtles = []) {
  if (!memo || memo.reminderEnabled === false || memo.lastCompletedDate === clock.date || (!memo.repeat && memo.completedAt) || !/^\d{2}:\d{2}$/.test(String(memo.remindTime || ""))) return false;
  const turtleId = String(memo.turtleId || "").trim();
  if ((memo.growthReminder || turtleId) && (!turtleId || !Array.isArray(turtles) || !turtles.some(turtle => String(turtle?.id || "").trim() === turtleId))) return false;
  if (String(memo.remindTime) !== clock.time) return false;
  if (memo.dueDate && String(memo.dueDate) !== clock.date) return false;
  if (!memo.repeat) return true;
  const weekdays = Array.isArray(memo.weekdays) ? memo.weekdays.map(String) : [];
  return !weekdays.length || weekdays.includes(clock.weekday);
}

async function notifyCareReminder(user, memo) {
  const devices = availablePushDevices(user);
  if (!devices.length) return false;
  const payload = {
    aps: {
      alert: {
        title: "龟友手账养护提醒",
        body: String(memo.title || "养护事项").slice(0, 120)
      },
      sound: "default"
    },
    route: "memos",
    memoId: String(memo.id || "")
  };
  const results = await Promise.all(devices.map(item => sendDeviceNotification(item, payload)));
  let delivered = false;
  results.forEach((result, index) => {
    if (result.ok) delivered = true;
    if (result.invalid) removeInvalidPushDevice(user.phone, devices[index].token, devices[index].platform);
    else if (!result.ok && !result.skipped) console.warn("Care reminder push failed:", result.reason || result.status || "unknown");
  });
  return delivered;
}

let careReminderDispatching = false;
async function dispatchDueCareReminders() {
  if (careReminderDispatching || !pushConfigured()) return;
  careReminderDispatching = true;
  try {
    const db = readDatabase();
    const clock = careReminderClock();
    const deliveries = db.careReminderDeliveries || {};
    let changed = false;
    for (const user of Object.values(db.users || {})) {
      const memos = Array.isArray(user?.data?.memos) ? user.data.memos : [];
      for (const memo of memos) {
        if (!careReminderDue(memo, clock, user.data?.turtles)) continue;
        const revision = String(memo.updatedAt || memo.createdAt || "");
        const deliveryKey = memo.repeat
          ? `repeat:${user.phone}:${memo.id}:${revision}:${clock.occurrence}`
          : `once:${user.phone}:${memo.id}:${revision}`;
        if (deliveries[deliveryKey]) continue;
        if (await notifyCareReminder(user, memo)) {
          deliveries[deliveryKey] = new Date().toISOString();
          changed = true;
        }
      }
    }
    if (changed) {
      const cutoff = Date.now() - (45 * 24 * 60 * 60 * 1000);
      for (const [key, deliveredAt] of Object.entries(deliveries)) {
        if (key.startsWith("repeat:") && Date.parse(deliveredAt) < cutoff) delete deliveries[key];
      }
      db.careReminderDeliveries = deliveries;
      writeDatabase(db);
    }
  } catch (error) {
    console.warn("Care reminder dispatch failed:", error.message || error);
  } finally {
    careReminderDispatching = false;
  }
}

function aliyunConfigured() {
  return Boolean(
    process.env.ALIYUN_ACCESS_KEY_ID &&
      process.env.ALIYUN_ACCESS_KEY_SECRET &&
      process.env.ALIYUN_SMS_SIGN_NAME &&
      process.env.ALIYUN_SMS_TEMPLATE_CODE
  );
}

function aliyunPnvsConfigured() {
  return Boolean(
    process.env.ALIYUN_ACCESS_KEY_ID &&
      process.env.ALIYUN_ACCESS_KEY_SECRET &&
      process.env.ALIYUN_SMS_SIGN_NAME &&
      process.env.ALIYUN_SMS_TEMPLATE_CODE
  );
}

async function sendAliyunSms(phone, code) {
  const paramKey = process.env.ALIYUN_SMS_TEMPLATE_PARAM_KEY || "code";
  const url = aliyunSignedUrl({
    Action: "SendSms",
    PhoneNumbers: phone,
    SignName: process.env.ALIYUN_SMS_SIGN_NAME,
    TemplateCode: process.env.ALIYUN_SMS_TEMPLATE_CODE,
    TemplateParam: JSON.stringify({ [paramKey]: code })
  });
  const result = await requestJson(url);
  if (result.Code !== "OK") {
    throw new Error(result.Message || "短信发送失败");
  }
  return result;
}

function pnvsCommonParams(phone) {
  const params = {
    PhoneNumber: phone,
    CountryCode: process.env.ALIYUN_SMS_COUNTRY_CODE || "86"
  };
  if (process.env.ALIYUN_SMS_SCHEME_NAME) params.SchemeName = process.env.ALIYUN_SMS_SCHEME_NAME;
  return params;
}

async function sendAliyunPnvsSms(phone) {
  const paramKey = process.env.ALIYUN_SMS_TEMPLATE_PARAM_KEY || "code";
  const minutes = process.env.ALIYUN_SMS_TEMPLATE_MINUTES || "5";
  const templateParam = process.env.ALIYUN_SMS_TEMPLATE_PARAM_JSON
    ? process.env.ALIYUN_SMS_TEMPLATE_PARAM_JSON
    : JSON.stringify({ [paramKey]: "##code##", min: minutes });
  const url = aliyunSignedUrl(
    {
      Action: "SendSmsVerifyCode",
      ...pnvsCommonParams(phone),
      SignName: process.env.ALIYUN_SMS_SIGN_NAME,
      TemplateCode: process.env.ALIYUN_SMS_TEMPLATE_CODE,
      TemplateParam: templateParam,
      CodeType: Number(process.env.ALIYUN_SMS_CODE_TYPE || 1),
      CodeLength: Number(process.env.ALIYUN_SMS_CODE_LENGTH || 6),
      ValidTime: Number(process.env.ALIYUN_SMS_VALID_TIME || 300),
      DuplicatePolicy: Number(process.env.ALIYUN_SMS_DUPLICATE_POLICY || 1),
      Interval: Number(process.env.ALIYUN_SMS_INTERVAL || 60),
      ReturnVerifyCode: process.env.ALIYUN_SMS_RETURN_VERIFY_CODE === "true",
      AutoRetry: Number(process.env.ALIYUN_SMS_AUTO_RETRY || 1)
    },
    "dypnsapi.aliyuncs.com"
  );
  const result = await requestJson(url);
  if (result.Code !== "OK" || result.Success === false) {
    throw new Error(result.Message || "号码认证短信发送失败");
  }
  return result;
}

async function checkAliyunPnvsSms(phone, code) {
  const url = aliyunSignedUrl(
    {
      Action: "CheckSmsVerifyCode",
      ...pnvsCommonParams(phone),
      VerifyCode: code,
      CaseAuthPolicy: Number(process.env.ALIYUN_SMS_CASE_AUTH_POLICY || 1)
    },
    "dypnsapi.aliyuncs.com"
  );
  const result = await requestJson(url);
  if (result.Code !== "OK" || result.Success === false) {
    throw new Error(result.Message || "号码认证验证码核验失败");
  }
  return result.Model && result.Model.VerifyResult === "PASS";
}

function smsDeliveryMode() {
  if (TEST_SMS_ENABLED) return "mock";
  if (process.env.SMS_MOCK === "true") return "";
  if (process.env.SMS_PROVIDER === "aliyun-pnvs" && aliyunPnvsConfigured()) return "aliyun-pnvs";
  if (process.env.SMS_PROVIDER === "aliyun" && aliyunConfigured()) return "aliyun";
  return "";
}

const smsSending = new Set();
const registrationChecks = new Set();
const sms = {
  mode: smsDeliveryMode,
  send: (phone, code, mode) => mode === "aliyun-pnvs" ? sendAliyunPnvsSms(phone) : mode === "aliyun" ? sendAliyunSms(phone, code) : Promise.resolve(),
  check: checkAliyunPnvsSms
};
const passwordRecovery = createPasswordRecovery({
  smsCodes, readDatabase, writeDatabase, validPhone, sendJson, forgetCode,
  persistSmsState, hashPassword,
  sms
});

async function handleSendSms(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  if (!validPhone(phone)) return sendJson(res, 400, { ok: false, message: "手机号格式不正确" });
  const purpose = body.purpose || "register";
  if (!["register", "reset_password"].includes(purpose)) return sendJson(res, 400, { ok: false, message: "短信申请类型无效" });
  const mode = sms.mode();
  if (!mode) return sendJson(res, 503, { ok: false, code: "SMS_UNAVAILABLE", message: "短信服务暂不可用，请稍后再试" });
  if (!authBudget.take("sms:ip:" + requestAddress(req, TRUST_LOCAL_PROXY), 20, 3600000) ||
      !authBudget.take("sms:phone:" + phone, 5, 3600000)) return rateLimited(res, 3600);
  const previous = smsCodes.get(phone);
  if (smsSending.has(phone) || Date.now() - Number(previous?.lastSentAt || 0) < 60000 ||
    !authBudget.take("sms:cooldown:" + phone, 1, 60000)) return rateLimited(res);
  const registered = Boolean(readDatabase().users[phone]);
  const accepted = { ok: true, mode, expiresIn: 300 };
  if (registered !== (purpose === "reset_password")) return sendJson(res, 200, accepted);
  smsSending.add(phone);
  const code = makeCode();
  const deliver = async () => {
    try {
      await sms.send(phone, code, mode);
      storeCode(phone, mode === "aliyun-pnvs" ? "__aliyun_pnvs__" : code, purpose, mode);
      return true;
    } catch {
      console.warn("短信服务商未确认本次发送");
      return false;
    } finally { smsSending.delete(phone); }
  };
  if (mode === "mock") return sendJson(res, 200, await deliver() ? { ...accepted, code } : accepted);
  // Do not reflect the provider's latency or response in the public result.
  void deliver();
  return sendJson(res, 200, accepted);
}

async function handleVerifySms(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  const code = String(body.code || "").trim();
  if (!validPhone(phone)) return sendJson(res, 400, { ok: false, message: "手机号格式不正确" });
  if (!authBudget.take("sms:verify:" + requestAddress(req, TRUST_LOCAL_PROXY), 60, 600000)) return rateLimited(res, 600);
  try {
    await verifyRegistrationCode(phone, code);
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    return sendJson(res, 400, { ok: false, message: error.message || "验证码核对失败" });
  }
}

async function verifyRegistrationCode(phone, code) {
  const mode = sms.mode();
  if (!mode) throw new Error("短信服务暂不可用，请稍后再试");
  if (!/^\d{6}$/.test(code)) throw new Error("请输入 6 位短信验证码");

  const item = smsCodes.get(phone);
  if (!item || item.purpose !== "register" || item.mode !== mode) throw new Error("请先获取注册验证码");
  if (Date.now() > Number(item.expiresAt || 0)) {
    forgetCode(phone);
    throw new Error("验证码已过期，请重新获取");
  }

  if (Number(item.attempts || 0) >= 5) throw new Error("验证码错误次数过多，请重新获取");
  if (registrationChecks.has(phone)) throw new Error("正在核对验证码，请稍后再试");
  registrationChecks.add(phone);
  try {
    item.attempts = Number(item.attempts || 0) + 1;
    persistSmsState();
    let passed;
    try {
      passed = mode === "aliyun-pnvs" ? await sms.check(phone, code) : storedCodeMatches(phone, item, code);
    } catch {
      throw new Error("短信服务暂不可用，请稍后再试");
    }
    if (!passed || smsCodes.get(phone) !== item || Date.now() > item.expiresAt) throw new Error("验证码不正确或已失效");
  } finally { registrationChecks.delete(phone); }
}

function addAccountSession(user, token, body, now) {
  const deviceId = String(body.deviceId || "");
  const platform = String(body.devicePlatform || "");
  const identified = /^[A-Za-z0-9_-]{16,128}$/.test(deviceId) && ["ios", "android", "web"].includes(platform);
  const deviceHash = identified ? hashValue(`session-device:${user.phone}:${deviceId}`) : "";
  const current = (Array.isArray(user.tokens) ? user.tokens : []).filter(item => item?.hash);
  const limit = isAdminUser(user) ? 3 : 1;
  // Renewing one installation replaces its credential, not another device's
  // slot. Legacy clients without an ID each occupy one slot. New logins evict
  // the oldest login once the account's device limit is reached.
  const retained = limit > 1 ? current.filter(item => !deviceHash || item.deviceHash !== deviceHash).slice(-(limit - 1)) : [];
  const retainedHashes = new Set(retained.map(item => item.hash));
  user.replacedSessions = [...(Array.isArray(user.replacedSessions) ? user.replacedSessions : []),
    ...current.filter(item => !retainedHashes.has(item.hash)).map(item => ({ hash: item.hash, replacedAt: now }))].slice(-32);
  user.tokens = [...retained, { hash: hashValue(token), createdAt: now, ...(identified ? { deviceHash, platform } : {}) }];
  // The newly signed-in installation registers its notification token again.
  // Keep notifications for retained devices, but stop them for evicted ones.
  // An unbound legacy push token can only be attributed when there was one login.
  user.pushDevices = normalizedPushDevices(user.pushDevices)
    .map(item => ({ ...item, sessionHash: item.sessionHash || (current.length === 1 ? current[0].hash : "") }))
    .filter(item => retainedHashes.has(item.sessionHash));
}

async function handleRegister(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  const password = String(body.password || "");
  const code = String(body.code || "").trim();
  if (!validPhone(phone)) return sendJson(res, 400, { ok: false, message: "手机号格式不正确" });
  if (password.length < 6 || password.length > 128) return sendJson(res, 400, { ok: false, message: "密码需要 6～128 位" });
  if (body.termsAccepted !== true) return sendJson(res, 400, { ok: false, message: "请先阅读并同意服务规则和隐私政策" });

  if (!authBudget.take("sms:verify:" + requestAddress(req, TRUST_LOCAL_PROXY), 60, 600000)) return rateLimited(res, 600);
  try {
    await verifyRegistrationCode(phone, code);
  } catch (error) {
    return sendJson(res, 400, { ok: false, message: error.message || "验证码核对失败" });
  }

  // Remote SMS verification yields to other requests. JSON storage returns a
  // snapshot, so retaining it here could overwrite saves/registrations made
  // while the provider was responding. Re-read immediately before mutation.
  const db = readDatabase();
  if (db.users[phone]) return sendJson(res, 409, { ok: false, message: '手机号已注册，请直接登录' });

  const passwordInfo = hashPassword(password);
  const token = makeAuthToken();
  const now = new Date().toISOString();
  let accountName;
  try {
    accountName = accountNameForPhone(body.accountName, phone, maskPhone(phone));
  } catch (error) {
    return sendJson(res, 400, { ok: false, message: error.message || "昵称不可使用" });
  }
  const user = {
    id: crypto.randomUUID(),
    phone,
    passwordSalt: passwordInfo.salt,
    passwordHash: passwordInfo.hash,
    accountName,
    accountAvatar: randomDefaultAccountAvatar(),
    data: normalizeAccountData(body.data || {}),
    termsAcceptedAt: now,
    // App Store 1.0.3 (84) does not include termsVersion while registering.
    // Keep those new legacy accounts on the version bundled in that app.
    termsVersion: clientPolicyVersion(body, LEGACY_POLICY_VERSION),
    tokens: [],
    createdAt: now,
    updatedAt: now
  };
  addAccountSession(user, token, body, now);
  db.users[phone] = user;
  await writeDatabase(db);
  forgetCode(phone);
  return sendJson(res, 200, { ok: true, user: publicUserForPolicyClient(user, token, db, body) });
}

async function handleLogin(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  const password = String(body.password || "");
  if (!validPhone(phone)) return sendJson(res, 400, { ok: false, message: "手机号格式不正确" });
  if (!password || password.length > 4096) return sendJson(res, 400, { ok: false, message: "密码格式不正确" });
  if (body.termsAccepted !== true) return sendJson(res, 400, { ok: false, message: "请先阅读并同意服务规则和隐私政策" });
  const address = requestAddress(req, TRUST_LOCAL_PROXY);
  const accountKey = "login:phone:" + phone;
  const addressAccountKey = "login:pair:" + address + ":" + phone;
  if (!loginAttempts.take("login:ip:" + address, 120, 600000) ||
      !loginAttempts.take(accountKey, 20, 600000) ||
      !loginAttempts.take(addressAccountKey, 8, 600000)) return rateLimited(res, 600);
  const db = readDatabase();
  const user = db.users[phone];
  if (!verifyPassword(password, user)) {
    return sendJson(res, 401, { ok: false, message: "手机号或密码不正确" });
  }
  loginAttempts.clear(accountKey);
  loginAttempts.clear(addressAccountKey);
  const token = makeAuthToken();
  const now = new Date().toISOString();
  addAccountSession(user, token, body, now);
  // Keep a server-side audit trail for the agreement accepted at login.
  user.termsAcceptedAt = now;
  // Older App Store builds do not send termsVersion. Keep their server-side
  // record on the agreement bundled with that build; otherwise a later
  // account-save response can make the immutable client show the update gate
  // again on every launch.
  user.termsVersion = clientPolicyVersion(body, LEGACY_POLICY_VERSION);
  user.updatedAt = now;
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, user: publicUserForPolicyClient(user, token, db, body) });
}

async function handleLogout(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  const token = String(body.token || "");
  const db = readDatabase();
  const user = authenticate(db, phone, token);
  // Idempotent: an already expired credential cannot revoke another session.
  if (user) {
    user.tokens = user.tokens.filter(item => item.hash !== hashValue(token));
    const activeHashes = new Set(user.tokens.map(item => item.hash));
    user.pushDevices = normalizedPushDevices(user.pushDevices).filter(item => activeHashes.has(item.sessionHash));
    writeDatabase(db);
  }
  return sendJson(res, 200, { ok: true });
}

async function handleAccountSession(req, res) {
  const body = await readJson(req);
  const user = authenticate(readDatabase(), String(body.phone || "").trim(), String(body.token || ""));
  if (!user) return sendJson(res, 401, { ok: false, message: "登录已过期，请重新登录" });
  return sendJson(res, 200, { ok: true });
}

async function handleLoadAccount(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  const token = String(body.token || "");
  const db = readDatabase();
  const user = authenticate(db, phone, token);
  if (!user) return sendJson(res, 401, { ok: false, message: "登录已过期，请重新登录" });
  return sendJson(res, 200, { ok: true, user: publicUserForPolicyClient(user, token, db, body) });
}

async function handleCreateCustomSpecies(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = authenticate(db, String(body.phone || "").trim(), String(body.token || ""));
  if (!user) return sendJson(res, 401, { ok: false, message: "请先登录账号" });
  if (/\uFFFD/.test(String(body.name || ""))) return sendJson(res, 400, { ok: false, message: "品种名称含乱码，请重新输入" });
  const species = normalizeCustomSpecies([{ code: body.code, name: body.name, photo: body.photo, createdAt: new Date().toISOString() }])[0];
  if (!species) return sendJson(res, 400, { ok: false, message: "请填写有效的品种名称" });
  user.data = normalizeAccountData(user.data || {});
  const existing = user.data.customSpecies.find(item => item.code === species.code || item.name.toLowerCase() === species.name.toLowerCase());
  const publicSpecies = MARKET_SPECIES_CATALOG.find(item => item.name === species.name);
  if (publicSpecies) return sendJson(res, 409, { ok: false, message: "公共品种库已有该品种，请搜索后加入" });
  if (!existing && user.data.customSpecies.length >= 100) return sendJson(res, 400, { ok: false, message: "自建品种最多保存 100 个" });
  const selected = existing || species;
  if (!existing) user.data.customSpecies.push(species);
  user.data.keptSpecies = [...new Set([...user.data.keptSpecies, selected.code])];
  user.updatedAt = new Date().toISOString();
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, species: selected, customSpecies: user.data.customSpecies });
}

async function handleSaveAccount(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  const token = String(body.token || "");
  const db = readDatabase();
  const user = authenticate(db, phone, token);
  if (!user) return sendJson(res, 401, { ok: false, message: "登录已过期，请重新登录" });
  if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) {
    return sendJson(res, 400, { ok: false, code: "INVALID_ACCOUNT_DATA", message: "账号数据格式不正确，未覆盖云端记录" });
  }
  const accountAvatar = Object.hasOwn(body, "accountAvatar")
    ? validatedMediaUrl(body.accountAvatar, { allowImageData: true })
    : user.accountAvatar || "";
  const incomingData = normalizeAccountData(body.data || {});
  if (user.teamSpace && typeof body.baseDataRevision !== 'string') {
    return sendJson(res, 409, { ok: false, message: '团队共享已启用，请更新客户端并刷新云端数据后再保存' });
  }
  // New clients identify the cloud snapshot they edited. Legacy 1.0.7 does
  // not send this field, so its existing request contract remains supported.
  const staleAccount = typeof body.baseDataRevision === "string"
    ? body.baseDataRevision !== accountDataRevision(user)
    : typeof body.baseUpdatedAt === "string" && body.baseUpdatedAt !== String(user.updatedAt || "");
  if (staleAccount) {
    return sendJson(res, 409, { ok: false, code: "ACCOUNT_DATA_CONFLICT", message: "其他设备已更新云端，本次保存未覆盖云端数据，请保留本机备份后核对" });
  }
  const existingData = normalizeAccountData(user.data || {});
  // An omitted collection is not a deletion. Legacy clients can still
  // update the fields they know, including explicit empty arrays.
  for (const field of Object.keys(existingData)) {
    if (!Object.hasOwn(body.data, field)) incomingData[field] = existingData[field];
    else if (Array.isArray(existingData[field]) && !Array.isArray(body.data[field])) {
      return sendJson(res, 400, { ok: false, code: "INVALID_ACCOUNT_DATA", message: "记录列表格式不正确，未覆盖云端记录" });
    }
  }
  // Older care clients omit individual turtle links. Explicit [] from newer
  // clients still clears them; omission preserves the historical associations.
  const rawCareRecords = new Map((Array.isArray(body.data?.careRecords) ? body.data.careRecords : []).map(record => [record?.id, record]));
  const previousCareRecords = new Map(existingData.careRecords.map(record => [record.id, record]));
  incomingData.careRecords = incomingData.careRecords.map(record => rawCareRecords.has(record.id)
    && !Object.prototype.hasOwnProperty.call(rawCareRecords.get(record.id), "turtleRefs")
    ? { ...record, turtleRefs: previousCareRecords.get(record.id)?.turtleRefs || [] } : record);
  incomingData.careRecords = incomingData.careRecords.map(record => rawCareRecords.has(record.id)
    && !Object.prototype.hasOwnProperty.call(rawCareRecords.get(record.id), "sourceMemoId")
    ? { ...record, sourceMemoId: previousCareRecords.get(record.id)?.sourceMemoId || "" } : record);
  const incomingTurtleIds = new Set(incomingData.turtles.map(item => String(item?.id || "")));
  // A full snapshot is not a delete command, even with a current revision.
  // Require explicit intent for every removed identity; counts cannot detect
  // replacing two newly entered turtles with two stale records.
  const removedTurtleIds = existingData.turtles.filter(item => item?.id && !incomingTurtleIds.has(String(item.id))).map(item => String(item.id));
  const requestedRemovals = body.removedTurtleIds;
  const validRemovalIntent = typeof body.baseDataRevision === "string" && body.baseDataRevision.length > 0
    && Array.isArray(requestedRemovals) && requestedRemovals.length <= 10000
    && requestedRemovals.every(id => typeof id === "string" && id.length > 0 && id.length <= 256)
    && removedTurtleIds.every(id => requestedRemovals.includes(id));
  if (removedTurtleIds.length && !validRemovalIntent) {
    return sendJson(res, 409, { ok: false, code: "ARCHIVE_REMOVAL_NOT_CONFIRMED", message: "保存内容缺少已有档案，已停止覆盖云端；请更新应用后确认删除或售出操作，本机新增记录请保留" });
  }
  const incomingHasContent = accountDataHasContent(incomingData);
  // Older clients and stale devices must not erase private catalogue entries.
  incomingData.customSpecies = normalizeCustomSpecies([...new Map([
    ...existingData.customSpecies, ...incomingData.customSpecies
  ].map(item => [item.code, item])).values()]);
  // Never allow a cold-start client shell (all empty arrays) to erase an
  // account that already has real data. This is deliberately server-side so
  // older app builds are protected too.
  if (accountDataHasContent(existingData) && (!incomingHasContent || !Object.keys(body.data).length)) {
    return sendJson(res, 409, {
      ok: false,
      code: "ACCOUNT_DATA_CONFLICT",
      message: "检测到空数据写入请求，已保护云端数据；请重新打开应用后再试"
    });
  }
  if (isSuspiciousAccountDataLoss(existingData, incomingData)) {
    return sendJson(res, 409, {
      ok: false,
      code: "ACCOUNT_DATA_CONFLICT",
      message: "检测到异常的大幅数据减少，已停止保存以保护档案和账本；请重新打开应用后再试"
    });
  }
  if (nestedGrowthHistoryWasReduced(existingData, incomingData)) {
    return sendJson(res, 409, {
      ok: false,
      code: "GROWTH_HISTORY_CONFLICT",
      message: "检测到本机成长记录早于云端，已停止保存以保护最新更新；请刷新数据后再修改"
    });
  }
  if (accountDataWasReduced(existingData, incomingData)) {
    try {
      createAccountRecoverySnapshot(user);
    } catch (error) {
      // A backup failure must never turn into a destructive write. Refuse the
      // save so the existing server data remains the source of truth.
      console.error("账户恢复快照创建失败：", error.message);
      return sendJson(res, 503, { ok: false, message: "数据保护备份暂不可用，未保存本次修改，请稍后重试" });
    }
  }
  try {
    user.accountName = accountNameForPhone(body.accountName, phone, user.accountName || maskPhone(phone));
  } catch (error) {
    return sendJson(res, 400, { ok: false, message: error.message || "昵称不可使用" });
  }
  user.accountAvatar = accountAvatar;
  recordAccountChange(user, existingData, incomingData);
  user.data = incomingData;
  user.updatedAt = new Date(Math.max(Date.now(), (Date.parse(user.updatedAt) || 0) + 1)).toISOString();
  const reply = JSON.parse(JSON.stringify(publicUserForPolicyClient(user, token, db, body)));
  try {
    await writeDatabase(db);
  } catch (error) {
    console.error("档案保存未确认提交：", error.name);
    return sendJson(res, 503, { ok: false, message: "数据库暂未确认保存，请保留本机记录后重试同步" });
  }
  // A legacy client does not send termsVersion when saving. Return the same
  // compatible version as /account/load so its background auto-save cannot
  // reintroduce a newer agreement version into local state.
  return sendJson(res, 200, { ok: true, user: reply });
}

async function handleDeleteGrowthRecord(req, res) {
  const body = await readJson(req);
  const phone = String(body.phone || "").trim();
  const token = String(body.token || "");
  const turtleId = String(body.turtleId || "");
  const historyId = String(body.historyId || "");
  const db = readDatabase();
  const user = authenticate(db, phone, token);
  if (!user) return sendJson(res, 401, { ok: false, message: "登录已过期，请重新登录" });
  if (!turtleId || !historyId) return sendJson(res, 400, { ok: false, message: "缺少成长记录标识，未执行删除" });
  if (Object.hasOwn(body, 'baseDataRevision')) {
    if (typeof body.baseDataRevision !== 'string' || !body.baseDataRevision) {
      return sendJson(res, 400, { ok: false, message: '数据版本无效，请刷新后重试' });
    }
    if (body.baseDataRevision !== accountDataRevision(user)) {
      return sendJson(res, 409, { ok: false, code: 'ACCOUNT_DATA_CONFLICT', message: '云端数据已更新，请刷新后再删除成长记录' });
    }
  }

  const account = normalizeAccountData(user.data || {});
  const turtle = account.turtles.find(item => String(item?.id || "") === turtleId);
  if (!turtle) return sendJson(res, 404, { ok: false, message: "未找到对应的乌龟档案" });
  const history = Array.isArray(turtle.measureHistory) ? turtle.measureHistory : [];
  if (!history.some(item => String(item?.id || "") === historyId)) {
    return sendJson(res, 404, { ok: false, message: "这条成长记录已不存在" });
  }

  // This is an intentional, confirmed deletion. Snapshot first so an
  // operator can still recover an account if the user later reports a
  // mistaken tap. Normal full-account saves remain blocked from shrinking
  // nested measurement history.
  try {
    createAccountRecoverySnapshot(user);
  } catch (error) {
    console.error("成长记录删除前备份失败：", error.message);
    return sendJson(res, 503, { ok: false, message: "数据保护备份暂不可用，未删除这条成长记录，请稍后重试" });
  }
  const rebuilt = deleteGrowthRecordAndRebuild(turtle, historyId);
  if (!rebuilt) return sendJson(res, 404, { ok: false, message: "这条成长记录已不存在" });
  const turtleIndex = account.turtles.findIndex(item => String(item?.id || "") === turtleId);
  account.turtles[turtleIndex] = rebuilt.turtle;
  user.data = account;
  user.updatedAt = new Date(Math.max(Date.now(), (Date.parse(user.updatedAt) || 0) + 1)).toISOString();
  try {
    await writeDatabase(db);
  } catch (error) {
    console.error('成长记录删除未确认保存：', error.message);
    return sendJson(res, 503, { ok: false, message: '数据库暂时无法保存，未确认删除成功，请保留本机数据后重试' });
  }
  return sendJson(res, 200, { ok: true, user: publicUser(user, token, db) });
}

async function handleAcceptTerms(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (body.accepted !== true) return sendJson(res, 400, { ok: false, message: "请先确认已阅读服务规则和隐私政策" });
  user.termsAcceptedAt = new Date().toISOString();
  user.termsVersion = clientPolicyVersion(body, LEGACY_POLICY_VERSION);
  user.updatedAt = user.termsAcceptedAt;
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, user: publicUser(user, String(body.token || ""), db) });
}

async function handleDeleteAccount(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (String(body.confirmation || "") !== "DELETE") {
    return sendJson(res, 400, { ok: false, message: "请确认永久注销账号" });
  }
  if (!verifyPassword(String(body.password || ""), user)) {
    return sendJson(res, 401, { ok: false, message: "登录密码不正确" });
  }

  const phone = user.phone;
  db.communityPosts = (Array.isArray(db.communityPosts) ? db.communityPosts : [])
    .filter(item => item.authorPhoneRaw !== phone)
    .map(item => ({
      ...item,
      likes: (Array.isArray(item.likes) ? item.likes : []).filter(value => value !== phone),
      comments: (Array.isArray(item.comments) ? item.comments : []).filter(comment => comment.authorPhoneRaw !== phone)
    }));
  db.marketListings = (Array.isArray(db.marketListings) ? db.marketListings : []).filter(item => item.sellerPhoneRaw !== phone);
  db.friendships = (Array.isArray(db.friendships) ? db.friendships : []).filter(item => !item.phones?.includes(phone));
  db.messages = (Array.isArray(db.messages) ? db.messages : []).filter(item => item.fromPhone !== phone && item.toPhone !== phone);
  db.communityNotifications = (Array.isArray(db.communityNotifications) ? db.communityNotifications : [])
    .filter(item => item.recipientPhone !== phone && item.actorPhone !== phone);
  db.follows = (Array.isArray(db.follows) ? db.follows : []).filter(item => item.followerPhone !== phone && item.targetPhone !== phone);
  db.reviews = (Array.isArray(db.reviews) ? db.reviews : []).filter(item => item.authorPhoneRaw !== phone).map(item => ({
    ...item,
    comments: (Array.isArray(item.comments) ? item.comments : []).filter(comment => comment.authorPhoneRaw !== phone)
  }));
  db.feedbacks = (Array.isArray(db.feedbacks) ? db.feedbacks : []).filter(item => item.authorPhoneRaw !== phone).map(item => ({
    ...item,
    likes: (Array.isArray(item.likes) ? item.likes : []).filter(value => value !== phone),
    comments: (Array.isArray(item.comments) ? item.comments : []).filter(comment => comment.authorPhoneRaw !== phone)
  }));
  db.reports = (Array.isArray(db.reports) ? db.reports : []).filter(item => item.reporterPhone !== phone && item.targetOwnerPhone !== phone);
  Object.values(db.users || {}).forEach(account => {
    if (account?.phone === phone) return;
    account.blockedPhones = (Array.isArray(account.blockedPhones) ? account.blockedPhones : []).filter(value => value !== phone);
    account.blacklistedPhones = (Array.isArray(account.blacklistedPhones) ? account.blacklistedPhones : []).filter(value => value !== phone);
  });
  db.mediationApplications = (db.mediationApplications || []).filter(item => item.ownerId !== user.mediationOwnerId);
  delete db.users[phone];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, deleted: true });
}

function trimPublicText(value, maxLength = 500) {
  return String(value || "").trim().slice(0, maxLength);
}

// User-generated text is checked on the server, rather than trusting only a
// client-side prompt.  Keep the list deliberately narrow: it blocks clearly
// objectionable, illegal, or unsafe material without preventing normal turtle
// care discussions.  Separators are removed before matching to catch simple
// attempts to evade the filter (for example, "色-情" or "诈 骗").
const UGC_BLOCKED_PATTERNS = [
  { pattern: /(?:色情|黄色网站|黄色直播|裸聊|约炮|招嫖|卖淫)/u, label: "色情或招嫖" },
  { pattern: /(?:网赌|赌博平台|博彩平台|代赌|私彩)/u, label: "赌博" },
  { pattern: /(?:刷单返利|杀猪盘|电信诈骗|贷款诈骗|冒充客服|虚假投资)/u, label: "诈骗" },
  { pattern: /(?:爆炸物|自制炸弹|制作炸弹|恐怖袭击|极端组织)/u, label: "暴力或危险活动" },
  { pattern: /(?:人肉搜索|开盒|出售身份证|买卖身份证|银行卡四件套)/u, label: "个人信息或违法交易" },
  { pattern: /(?:象牙|犀牛角|穿山甲|虎骨|熊胆)/u, label: "非法野生动物交易" }
];

function normalizeModerationText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_.·•,，。!！?？:：;；/\\|]/g, "");
}

function objectionableContentReason(...values) {
  const text = normalizeModerationText(values.filter(Boolean).join("\n"));
  if (!text) return "";
  const hit = UGC_BLOCKED_PATTERNS.find(item => item.pattern.test(text));
  return hit ? hit.label : "";
}

function rejectObjectionableContent(res, ...values) {
  const reason = objectionableContentReason(...values);
  if (!reason) return false;
  sendJson(res, 400, { ok: false, message: `内容包含可能违规的${reason}信息，无法发布。请修改后重试；如有疑问可在“意见反馈”联系平台。` });
  return true;
}

function canManuallySetMarketCity(user) {
  return Boolean(user && (user.phone === "17302554044" || isAdminUser(user)));
}

function verifiedMarketLocation(body, user) {
  const city = trimPublicText(body.city, 24);
  if (body.locationSource === "manual" && canManuallySetMarketCity(user)) {
    return city ? { city } : null;
  }
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (body.locationSource !== "device" || !city || !Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { city, latitude, longitude };
}

function publicReviewAuthor(user) {
  return {
    name: user.accountName || maskPhone(user.phone),
    phone: maskPhone(user.phone),
    avatar: user.accountAvatar || ""
  };
}

function isAdminUser(user) {
  return user?.phone === REVIEW_ADMIN_PHONE;
}

function publicReviews(db, viewer) {
  const admin = isAdminUser(viewer);
  return (Array.isArray(db.reviews) ? db.reviews : [])
    .filter(review => admin || review.authorPhoneRaw === viewer?.phone)
    .map(review => ({
      id: review.id,
      rating: Number(review.rating || 5),
      comment: review.comment || "",
      authorName: review.authorName || "壳友",
      authorPhone: review.authorPhone || "",
      authorAvatar: review.authorAvatar || "",
      createdAt: review.createdAt,
      canDelete: admin || review.authorPhoneRaw === viewer?.phone,
      comments: (Array.isArray(review.comments) ? review.comments : []).map(item => ({
        id: item.id,
        content: item.content || "",
        authorName: item.authorName || "壳友",
        authorPhone: item.authorPhone || "",
        authorAvatar: item.authorAvatar || "",
        createdAt: item.createdAt,
        canDelete: admin || item.authorPhoneRaw === viewer?.phone
      }))
    }));
}

function requireReviewUser(db, body, res) {
  const phone = String(body.phone || "").trim();
  const token = String(body.token || "");
  const user = authenticate(db, phone, token);
  if (!user) {
    sendJson(res, 401, { ok: false, message: "请先登录账号" });
    return null;
  }
  return user;
}

function optionalReviewUser(db, body) {
  const phone = String(body.phone || "").trim();
  const token = String(body.token || "");
  return phone && token ? authenticate(db, phone, token) : null;
}

async function handlePushDeviceRegister(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const platform = body.platform || 'ios';
  if (!['ios', 'android'].includes(platform)) return sendJson(res, 400, { ok: false, message: '不支持的通知平台' });
  const deviceToken = platform === 'android' ? normalizeAndroidDeviceId(body.deviceToken) : normalizeApnsDeviceToken(body.deviceToken);
  if (!deviceToken) return sendJson(res, 400, { ok: false, message: "通知设备信息无效" });
  const now = new Date().toISOString();
  // A physical iPhone may be used by a different account after logout. Keep the
  // token with exactly one user so messages are never delivered to the old one.
  Object.values(db.users || {}).forEach(account => {
    const devices = normalizedPushDevices(account.pushDevices);
    account.pushDevices = devices.filter(item => item.platform !== platform || item.token !== deviceToken);
  });
  user.pushDevices = [
    ...normalizedPushDevices(user.pushDevices),
    { token: deviceToken, platform, updatedAt: now, sessionHash: hashValue(String(body.token || "")), marketAlerts: body.marketAlerts === true }
  ].filter((item, index, list) => list.findIndex(other => other.token === item.token && other.platform === item.platform) === index).slice(-8);
  user.updatedAt = now;
  await writeDatabase(db);
  // Correct an icon badge left by a previous session as soon as this iPhone
  // registers again, even before the user opens a conversation.
  void syncCommunityUnreadBadge(db, user);
  return sendJson(res, 200, { ok: true, registered: true, platform, recipientId: communityUserId(user.phone) });
}

async function handlePushDeviceUnregister(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const platform = body.platform || 'ios';
  if (!['ios', 'android'].includes(platform)) return sendJson(res, 400, { ok: false, message: '不支持的通知平台' });
  const deviceToken = platform === 'android' ? normalizeAndroidDeviceId(body.deviceToken) : normalizeApnsDeviceToken(body.deviceToken);
  const sessionHash = hashValue(String(body.token || ''));
  if (deviceToken) user.pushDevices = normalizedPushDevices(user.pushDevices).filter(item => item.platform !== platform || item.token !== deviceToken || Boolean(item.sessionHash && item.sessionHash !== sessionHash));
  user.updatedAt = new Date().toISOString();
  await writeDatabase(db);
  return sendJson(res, 200, { ok: true });
}

async function handlePushNotificationTest(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "仅平台管理员可发送推送测试" });
  if (!pushConfigured()) {
    return sendJson(res, 503, { ok: false, message: "服务器尚未完成通知推送配置" });
  }
  const devices = availablePushDevices(user);
  if (!devices.length) {
    return sendJson(res, 400, { ok: false, message: "当前设备尚未注册通知。请使用真机登录并允许通知后重试" });
  }
  const payload = {
    aps: {
      alert: { title: "龟友手账", body: "这是一条推送通知实机测试消息。" },
      badge: 1,
      sound: "default"
    },
    route: "messages",
    test: "push"
  };
  const delayMs = Math.min(10_000, Math.max(0, Number(body.delayMs || 0)));
  const deliver = async () => {
    const results = await Promise.all(devices.map(item => sendDeviceNotification(item, payload)));
    results.forEach((result, index) => {
      if (result.invalid) removeInvalidPushDevice(user.phone, devices[index].token, devices[index].platform);
    });
    const delivered = results.filter(item => item.ok).length;
    if (!delivered) {
      const reason = results.find(item => item.reason)?.reason || "推送服务未接受请求";
      console.warn("APNs test push failed:", reason);
    } else {
      console.log(`APNs test push accepted for ${delivered} device(s).`);
    }
    return { delivered, results };
  };
  if (delayMs) {
    setTimeout(() => { void deliver(); }, delayMs);
    return sendJson(res, 200, {
      ok: true,
      message: `测试通知将在 ${Math.ceil(delayMs / 1000)} 秒后发送，请立即把 App 切到后台。`
    });
  }
  const result = await deliver();
  if (!result.delivered) {
    const reason = result.results.find(item => item.reason)?.reason || "推送服务未接受请求";
    return sendJson(res, 502, { ok: false, message: `测试通知未送达：${reason}` });
  }
  return sendJson(res, 200, { ok: true, message: `已向 ${result.delivered} 台本机设备发送测试通知。` });
}

function publicSystemAnnouncements(db, includeInactive = false) {
  const now = Date.now();
  return (Array.isArray(db.systemAnnouncements) ? db.systemAnnouncements : [])
    .filter(item => includeInactive || (item.status === "active" && (!item.expiresAt || new Date(item.expiresAt).getTime() > now)))
    .slice()
    .sort((left, right) => (Number(Boolean(right.pinned)) - Number(Boolean(left.pinned))) || (new Date(right.createdAt || 0) - new Date(left.createdAt || 0)))
    .slice(0, includeInactive ? 100 : 20)
    .map(item => ({
      id: item.id,
      title: item.title || "系统公告",
      content: item.content || "",
      pinned: Boolean(item.pinned),
      status: item.status === "active" ? "active" : "ended",
      createdAt: item.createdAt || "",
      expiresAt: item.expiresAt || "",
      endedAt: item.endedAt || ""
    }));
}

async function notifySystemAnnouncement(db, announcement) {
  if (!pushConfigured()) return 0;
  const recipients = Object.values(db.users || {}).filter(user => availablePushDevices(user).length);
  const payload = {
    aps: {
      alert: {
        title: String(announcement.title || "龟友手账").slice(0, 80),
        body: String(announcement.content || "您有一条新的系统公告").replace(/\s+/g, " ").slice(0, 120)
      },
      sound: "default"
    },
    route: "announcement",
    announcementId: String(announcement.id || "")
  };
  let delivered = 0;
  await Promise.all(recipients.map(async user => {
    const devices = availablePushDevices(user);
    const results = await Promise.all(devices.map(item => sendDeviceNotification(item, payload)));
    results.forEach((result, index) => {
      if (result.ok) delivered += 1;
      if (result.invalid) removeInvalidPushDevice(user.phone, devices[index].token, devices[index].platform);
      else if (!result.ok && !result.skipped) console.warn("System announcement push failed:", result.reason || result.status || "unknown");
    });
  }));
  return delivered;
}

async function handleSystemAnnouncementList(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = optionalReviewUser(db, body);
  return sendJson(res, 200, {
    ok: true,
    announcements: publicSystemAnnouncements(db),
    adminAnnouncements: user && isAdminUser(user) ? publicSystemAnnouncements(db, true) : undefined
  });
}

async function handleSystemAnnouncementCreate(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "仅平台管理员可发布公告" });
  const title = trimPublicText(body.title, 48);
  const content = trimPublicText(body.content, 1200);
  const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
  if (!title || !content) return sendJson(res, 400, { ok: false, message: "请填写公告标题和内容" });
  if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now())) return sendJson(res, 400, { ok: false, message: "结束时间需晚于当前时间" });
  const announcement = {
    id: crypto.randomUUID(), title, content, pinned: Boolean(body.pinned), status: "active",
    createdAt: new Date().toISOString(), expiresAt: expiresAt ? expiresAt.toISOString() : "", createdBy: user.phone
  };
  db.systemAnnouncements = [announcement, ...(Array.isArray(db.systemAnnouncements) ? db.systemAnnouncements : [])].slice(0, 100);
  await writeDatabase(db);
  void notifySystemAnnouncement(db, announcement);
  return sendJson(res, 200, { ok: true, message: "公告已发布，用户下次打开 App 会看到该公告", announcements: publicSystemAnnouncements(db, true) });
}

async function handleSystemAnnouncementAction(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "仅平台管理员可管理公告" });
  const announcementId = String(body.announcementId || "");
  const action = body.action === "delete" ? "delete" : "end";
  const list = Array.isArray(db.systemAnnouncements) ? db.systemAnnouncements : [];
  const index = list.findIndex(item => item.id === announcementId);
  if (index < 0) return sendJson(res, 404, { ok: false, message: "公告不存在或已删除" });
  if (action === "delete") list.splice(index, 1);
  else {
    list[index].status = "ended";
    list[index].endedAt = new Date().toISOString();
  }
  db.systemAnnouncements = list;
  await writeDatabase(db);
  return sendJson(res, 200, { ok: true, message: action === "delete" ? "公告已删除" : "公告已结束展示", announcements: publicSystemAnnouncements(db, true) });
}

function parseImageDataUrl(value) {
  const dataUrl = String(value || "");
  const match = dataUrl.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const type = match[1].toLowerCase();
  const ext = type === "jpeg" || type === "jpg" ? "jpg" : type;
  const base64 = match[2].replace(/\s/g, "");
  if (!base64) return null;
  const buffer = Buffer.from(base64, "base64");
  const mime = mimeTypes[`.${ext}`] || "application/octet-stream";
  return { buffer, ext, mime };
}

function cleanUploadKind(value) {
  return String(value || "image")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 24) || "image";
}

async function handleUploadImage(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;

  const image = parseImageDataUrl(body.image);
  if (!image) return sendJson(res, 400, { ok: false, message: "图片格式不正确" });
  if (image.buffer.length > MAX_UPLOAD_BYTES) {
    return sendJson(res, 413, { ok: false, message: "图片太大，请重新选择较小图片" });
  }

  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const kind = cleanUploadKind(body.kind);
  const folder = path.resolve(UPLOAD_DIR, year, month);
  const filename = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}-${kind}.${image.ext}`;
  const target = path.resolve(folder, filename);

  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(target, image.buffer);

  const url = await publishUpload(target, year, month, filename, image.mime);
  return sendJson(res, 200, {
    ok: true,
    url
  });
}

function parseMediaDataUrl(value) {
  const dataUrl = String(value || "");
  const match = dataUrl.match(/^data:(image\/(?:png|jpe?g|webp)|video\/(?:mp4|webm|quicktime|x-m4v));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const base64 = match[2].replace(/\s/g, "");
  if (!base64) return null;
  const ext = mime.includes("jpeg") || mime.includes("jpg") ? "jpg" : mime.includes("quicktime") ? "mov" : mime.includes("x-m4v") ? "m4v" : mime.split("/")[1];
  return { buffer: Buffer.from(base64, "base64"), ext, mime, mediaType: mime.startsWith("video/") ? "video" : "image" };
}

const generateVideoPoster = require('./video-poster').createPosterService({ uploadRoot: UPLOAD_DIR, publish: publishUpload });
const mediaVariants = require('./media-variants').createMediaVariantService({ uploadRoot: UPLOAD_DIR, publish: publishUpload });

async function handleUploadMedia(req, res) {
  const requestType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (requestType && requestType !== "application/json") return await handleUploadMediaStream(req, res, requestType);
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const media = parseMediaDataUrl(body.media);
  if (!media) return sendJson(res, 400, { ok: false, message: "仅支持 JPG、PNG、WebP、MP4、WebM 或 MOV" });
  const limit = media.mediaType === 'image' ? MAX_MEDIA_IMAGE_UPLOAD_BYTES : MAX_MEDIA_UPLOAD_BYTES;
  if (media.buffer.length > limit) {
    return sendJson(res, 413, { ok: false, message: mediaUploadLimitMessage(media.mediaType, limit) });
  }
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const folder = path.resolve(UPLOAD_DIR, year, month);
  const filename = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}-community.${media.ext}`;
  fs.mkdirSync(folder, { recursive: true });
  const target = path.resolve(folder, filename);
  fs.writeFileSync(target, media.buffer);
  const url = await publishUpload(target, year, month, filename, media.mime);
  const posterUrl = media.mediaType === "video" ? await generateVideoPoster(url) : "";
  void mediaVariants.ensure(url);
  return sendJson(res, 200, { ok: true, url, mediaType: media.mediaType, posterUrl });
}

function streamMediaInfo(mime) {
  const types = {
    "image/jpeg": { ext: "jpg", mediaType: "image" },
    "image/png": { ext: "png", mediaType: "image" },
    "image/webp": { ext: "webp", mediaType: "image" },
    "video/mp4": { ext: "mp4", mediaType: "video" },
    "video/x-m4v": { ext: "m4v", mediaType: "video" },
    "video/webm": { ext: "webm", mediaType: "video" },
    "video/quicktime": { ext: "mov", mediaType: "video" }
  };
  return types[mime] || null;
}

function mediaUploadLimitMessage(mediaType, limit) {
  return `${mediaType === 'image' ? '图片' : '视频'}不能超过 ${Math.ceil(limit / (1024 * 1024))}MB，请压缩后重新上传`;
}

function handleUploadMediaStream(req, res, mime) {
  return new Promise(resolve => {
    const db = readDatabase();
    const user = requireReviewUser(db, {
      phone: req.headers["x-auth-phone"],
      token: req.headers["x-auth-token"]
    }, res);
    if (!user) {
      req.resume();
      resolve();
      return;
    }
    const media = streamMediaInfo(mime);
    if (!media) {
      req.resume();
      sendJson(res, 400, { ok: false, message: "仅支持 JPG、PNG、WebP、MP4、WebM 或 MOV" });
      resolve();
      return;
    }
    const duration = Number(req.headers["x-media-duration"] || 0);
    if (media.mediaType === "video" && (!Number.isFinite(duration) || duration <= 0 || duration > 30)) {
      req.resume();
      sendJson(res, 400, { ok: false, message: "视频时长不能超过30秒" });
      resolve();
      return;
    }
    const limit = media.mediaType === 'image' ? MAX_MEDIA_IMAGE_UPLOAD_BYTES : MAX_MEDIA_UPLOAD_BYTES;
    if (Number(req.headers['content-length'] || 0) > limit) {
      req.resume();
      sendJson(res, 413, { ok: false, message: mediaUploadLimitMessage(media.mediaType, limit) });
      resolve();
      return;
    }
    const now = new Date();
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const folder = path.resolve(UPLOAD_DIR, year, month);
    const filename = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}-media.${media.ext}`;
    const target = path.resolve(folder, filename);
    fs.mkdirSync(folder, { recursive: true });
    const output = fs.createWriteStream(target, { flags: "wx" });
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (status = 500) => {
      if (settled) return;
      settled = true;
      req.unpipe(output);
      output.once('close', () => fs.rm(target, { force: true }, () => {}));
      if (!output.destroyed) output.destroy();
      req.resume();
      if (!res.headersSent) sendJson(res, status, { ok: false, message: status === 413 ? mediaUploadLimitMessage(media.mediaType, limit) : '视频上传失败，请重试' });
      resolve();
    };
    let bytes = 0;
    req.on('data', chunk => { bytes += chunk.length; if (bytes > limit) fail(413); });
    req.on("aborted", () => fail());
    req.on("error", () => fail());
    output.on("error", () => fail());
    output.on("finish", async () => {
      if (settled) return;
      try {
        const url = await publishUpload(target, year, month, filename, mime);
        const posterUrl = media.mediaType === "video" ? await generateVideoPoster(url) : "";
        void mediaVariants.ensure(url);
        if (!res.headersSent) sendJson(res, 200, { ok: true, url, mediaType: media.mediaType, posterUrl });
      } catch (error) {
        if (!res.headersSent) sendJson(res, 500, { ok: false, message: "视频上传失败，请重试" });
      }
      finish();
    });
    req.pipe(output);
  });
}

async function handleListReviews(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  return sendJson(res, 200, { ok: true, reviews: publicReviews(db, user), isAdmin: isAdminUser(user) });
}

async function handleCreateReview(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const rating = Math.max(1, Math.min(5, Number(body.rating || 5)));
  const comment = trimPublicText(body.comment, 800);
  if (!comment) return sendJson(res, 400, { ok: false, message: "请填写评价内容" });
  const author = publicReviewAuthor(user);
  const review = {
    id: crypto.randomUUID(),
    rating,
    comment,
    authorName: author.name,
    authorPhone: author.phone,
    authorPhoneRaw: user.phone,
    authorAvatar: author.avatar,
    comments: [],
    createdAt: new Date().toISOString()
  };
  db.reviews = [review, ...(Array.isArray(db.reviews) ? db.reviews : [])];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, review, reviews: publicReviews(db, user) });
}

async function handleCreateReviewComment(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const reviewId = String(body.reviewId || "");
  const content = trimPublicText(body.content, 500);
  if (!content) return sendJson(res, 400, { ok: false, message: "请填写评论内容" });
  const reviews = Array.isArray(db.reviews) ? db.reviews : [];
  const review = reviews.find(item => item.id === reviewId);
  if (!review) return sendJson(res, 404, { ok: false, message: "评价不存在" });
  if (!isAdminUser(user) && review.authorPhoneRaw !== user.phone) return sendJson(res, 403, { ok: false, message: "没有权限评论这条评价" });
  const author = publicReviewAuthor(user);
  review.comments = [
    {
      id: crypto.randomUUID(),
      content,
      authorName: author.name,
      authorPhone: author.phone,
      authorPhoneRaw: user.phone,
      authorAvatar: author.avatar,
      createdAt: new Date().toISOString()
    },
    ...(Array.isArray(review.comments) ? review.comments : [])
  ];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, reviews: publicReviews(db, user) });
}

async function handleDeleteReview(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const reviewId = String(body.reviewId || "");
  const reviews = Array.isArray(db.reviews) ? db.reviews : [];
  const review = reviews.find(item => item.id === reviewId);
  if (!review) return sendJson(res, 404, { ok: false, message: "评价不存在" });
  if (!isAdminUser(user) && review.authorPhoneRaw !== user.phone) return sendJson(res, 403, { ok: false, message: "没有权限删除这条评价" });
  db.reviews = reviews.filter(item => item.id !== reviewId);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, reviews: publicReviews(db, user) });
}

async function handleDeleteReviewComment(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const reviewId = String(body.reviewId || "");
  const commentId = String(body.commentId || "");
  const review = (Array.isArray(db.reviews) ? db.reviews : []).find(item => item.id === reviewId);
  if (!review) return sendJson(res, 404, { ok: false, message: "评价不存在" });
  const comment = (Array.isArray(review.comments) ? review.comments : []).find(item => item.id === commentId);
  if (!comment) return sendJson(res, 404, { ok: false, message: "评论不存在" });
  if (!isAdminUser(user) && comment.authorPhoneRaw !== user.phone) return sendJson(res, 403, { ok: false, message: "没有权限删除这条评论" });
  review.comments = (Array.isArray(review.comments) ? review.comments : []).filter(item => item.id !== commentId);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, reviews: publicReviews(db, user) });
}

function publicFeedbackAuthor(user) {
  return {
    name: user.accountName || maskPhone(user.phone),
    phone: maskPhone(user.phone),
    avatar: user.accountAvatar || ""
  };
}

function publicFeedbackItems(db, viewer) {
  const admin = isAdminUser(viewer);
  return (Array.isArray(db.feedbacks) ? db.feedbacks : []).filter(item => canReadFeedback(item, viewer)).map(item => {
    const likes = Array.isArray(item.likes) ? item.likes : [];
    return {
      id: item.id,
      type: item.type || "反馈",
      content: item.content || "",
      authorName: item.authorName || "壳友",
      authorPhone: item.authorPhone || "",
      authorAvatar: item.authorAvatar || "",
      createdAt: item.createdAt,
      likeCount: likes.length,
      liked: likes.includes(viewer?.phone),
      canDelete: admin || item.authorPhoneRaw === viewer?.phone,
      adminStatus: ["pending", "processing", "resolved", "declined"].includes(item.adminStatus) ? item.adminStatus : "pending",
      adminReply: admin || item.authorPhoneRaw === viewer?.phone ? String(item.adminReply || "") : "",
      processedAt: item.processedAt || "",
      comments: (Array.isArray(item.comments) ? item.comments : []).filter(comment =>
        admin || comment.authorPhoneRaw === viewer.phone || comment.authorPhoneRaw === REVIEW_ADMIN_PHONE
      ).map(comment => ({
        id: comment.id,
        content: comment.content || "",
        authorName: comment.authorName || "壳友",
        authorPhone: comment.authorPhone || "",
        authorAvatar: comment.authorAvatar || "",
        createdAt: comment.createdAt,
        canDelete: admin || comment.authorPhoneRaw === viewer?.phone
      }))
    };
  });
}

function canReadFeedback(item, user) {
  return Boolean(user && (isAdminUser(user) || item.authorPhoneRaw === user.phone));
}

async function handleListFeedback(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  return sendJson(res, 200, { ok: true, feedbacks: publicFeedbackItems(db, user), isAdmin: isAdminUser(user) });
}

async function handleCreateFeedback(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const type = trimPublicText(body.type, 30) || "反馈";
  const content = trimPublicText(body.content, 1200);
  if (!content) return sendJson(res, 400, { ok: false, message: "请填写反馈内容" });
  const author = publicFeedbackAuthor(user);
  const feedback = {
    id: crypto.randomUUID(),
    type,
    content,
    authorName: author.name,
    authorPhone: author.phone,
    authorPhoneRaw: user.phone,
    authorAvatar: author.avatar,
    likes: [],
    comments: [],
    adminStatus: "pending",
    adminReply: "",
    processedAt: "",
    createdAt: new Date().toISOString()
  };
  db.feedbacks = [feedback, ...(Array.isArray(db.feedbacks) ? db.feedbacks : [])];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, feedbacks: publicFeedbackItems(db, user) });
}

async function handleToggleFeedbackLike(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const feedbackId = String(body.feedbackId || "");
  const feedback = (Array.isArray(db.feedbacks) ? db.feedbacks : []).find(item => item.id === feedbackId);
  if (!feedback || !canReadFeedback(feedback, user)) return sendJson(res, 404, { ok: false, message: "反馈不存在" });
  const likes = Array.isArray(feedback.likes) ? feedback.likes : [];
  feedback.likes = likes.includes(user.phone) ? likes.filter(phone => phone !== user.phone) : [...likes, user.phone];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, feedbacks: publicFeedbackItems(db, user) });
}

async function handleCreateFeedbackComment(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const feedbackId = String(body.feedbackId || "");
  const content = trimPublicText(body.content, 600);
  if (!content) return sendJson(res, 400, { ok: false, message: "请填写评论内容" });
  const feedback = (Array.isArray(db.feedbacks) ? db.feedbacks : []).find(item => item.id === feedbackId);
  if (!feedback || !canReadFeedback(feedback, user)) return sendJson(res, 404, { ok: false, message: "反馈不存在" });
  const author = publicFeedbackAuthor(user);
  feedback.comments = [
    ...(Array.isArray(feedback.comments) ? feedback.comments : []),
    {
      id: crypto.randomUUID(),
      content,
      authorName: author.name,
      authorPhone: author.phone,
      authorPhoneRaw: user.phone,
      authorAvatar: author.avatar,
      createdAt: new Date().toISOString()
    }
  ];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, feedbacks: publicFeedbackItems(db, user) });
}

async function handleDeleteFeedback(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const feedbackId = String(body.feedbackId || "");
  const feedbacks = Array.isArray(db.feedbacks) ? db.feedbacks : [];
  const feedback = feedbacks.find(item => item.id === feedbackId);
  if (!feedback || !canReadFeedback(feedback, user)) return sendJson(res, 404, { ok: false, message: "反馈不存在" });
  db.feedbacks = feedbacks.filter(item => item.id !== feedbackId);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, feedbacks: publicFeedbackItems(db, user) });
}

async function handleDeleteFeedbackComment(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const feedbackId = String(body.feedbackId || "");
  const commentId = String(body.commentId || "");
  const feedback = (Array.isArray(db.feedbacks) ? db.feedbacks : []).find(item => item.id === feedbackId);
  if (!feedback || !canReadFeedback(feedback, user)) return sendJson(res, 404, { ok: false, message: "反馈不存在" });
  const comment = (Array.isArray(feedback.comments) ? feedback.comments : []).find(item => item.id === commentId);
  if (!comment) return sendJson(res, 404, { ok: false, message: "评论不存在" });
  if (!isAdminUser(user) && comment.authorPhoneRaw !== user.phone) return sendJson(res, 403, { ok: false, message: "没有权限删除这条评论" });
  feedback.comments = (Array.isArray(feedback.comments) ? feedback.comments : []).filter(item => item.id !== commentId);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, feedbacks: publicFeedbackItems(db, user) });
}

function communityUserId(phone) {
  return hashValue(`community:${phone}`).slice(0, 20);
}

function communityUserById(db, id) {
  return Object.values(db.users || {}).find(user => communityUserId(user.phone) === String(id || ""));
}

function friendshipKey(phoneA, phoneB) {
  return [String(phoneA), String(phoneB)].sort().join(":");
}

function communityMessagePreview(message) {
  if (!message) return "";
  if (message.recalledAt) return "已撤回一条消息";
  if (message.systemType === "platform_transaction_warning") return "平台官方提醒";
  const content = String(message.content || message.text || message.message || "").trim();
  if (content) return content;
  if (message.marketListing?.title || message.marketListing?.speciesName) {
    return `咨询商品：${message.marketListing.title || message.marketListing.speciesName}`;
  }
  return message.mediaUrl ? (message.mediaType === "video" ? "[视频]" : "[图片]") : "";
}

const PLATFORM_TRANSACTION_WARNING = "私下直款交易有风险，请联系平台客服";
function isPriceNegotiationMessage(content) {
  const text = String(content || "").trim();
  if (!text) return false;
  return /(?:价格|价钱|报价|多少钱|多少米|砍价|便宜|优惠|包邮|到手价|一口价|直款|转账|付款|收款|定金|尾款|￥|¥|\d+(?:\.\d{1,2})?\s*(?:元|块))/i.test(text);
}

function hasRecentPlatformTransactionWarning(db, phoneA, phoneB) {
  const cutoff = Date.now() - (12 * 60 * 60 * 1000);
  return (Array.isArray(db.messages) ? db.messages : []).some(item =>
    item.systemType === "platform_transaction_warning" &&
    ((item.fromPhone === phoneA && item.toPhone === phoneB) || (item.fromPhone === phoneB && item.toPhone === phoneA)) &&
    new Date(item.createdAt || 0).getTime() >= cutoff
  );
}

function marketChatListingSnapshot(db, listingId, sellerPhone = "") {
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : [])
    .find(item => item.id === String(listingId || ""));
  if (!listing || (sellerPhone && listing.sellerPhoneRaw !== sellerPhone)) return null;
  const status = ["active", "inactive", "sold"].includes(listing.status) ? listing.status : "active";
  const seller = db.users?.[listing.sellerPhoneRaw];
  const mediaItems = (Array.isArray(listing.mediaItems) ? listing.mediaItems : [])
    .slice(0, 9)
    .map(media => ({
      url: String(media?.url || ""),
      posterUrl: String(media?.posterUrl || media?.poster || ""),
      type: media?.type === "video" ? "video" : "image"
    }))
    .filter(media => media.url);
  const primaryMedia = mediaItems[0] || {
    url: String(listing.photoUrl || ""),
    posterUrl: "",
    type: "image"
  };
  return {
    id: listing.id,
    turtleId: listing.turtleId || "",
    title: listing.title || listing.speciesName || "龟集市商品",
    speciesCode: listing.speciesCode || "",
    speciesName: listing.speciesName || "",
    stage: listing.stage || "hatchling",
    gender: listing.gender || "未知",
    weight: listing.weight || "",
    shellLength: listing.shellLength || "",
    price: Math.max(0, Number(listing.price || 0)),
    negotiable: Boolean(listing.negotiable),
    city: listing.city || "",
    delivery: listing.delivery || "",
    description: listing.description || "",
    impressionCount: Math.max(0, Number(listing.impressionCount || 0)),
    viewCount: Math.max(0, Number(listing.viewCount || 0)),
    wantCount: marketWantCount(listing),
    mediaUrl: primaryMedia.url || "",
    mediaPosterUrl: primaryMedia.posterUrl || "",
    mediaType: primaryMedia.type === "video" ? "video" : "image",
    photoUrl: listing.photoUrl || primaryMedia.url || "",
    mediaItems,
    status,
    unavailable: status !== "active",
    unavailableReason: status === "sold" ? "sold" : "offline",
    sellerId: communityUserId(listing.sellerPhoneRaw),
    sellerName: seller?.accountName || listing.sellerName || "壳友卖家",
    sellerAvatar: seller?.accountAvatar || listing.sellerAvatar || "",
    sellerIsAdmin: isAdminUser(seller)
  };
}

function resolveCommunityChatListing(db, snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  const listingId = String(snapshot.id || "");
  if (!listingId) return { ...snapshot, unavailable: true, unavailableReason: "removed", status: "removed" };
  const current = marketChatListingSnapshot(db, listingId);
  if (current) return current;
  return {
    ...snapshot,
    status: "removed",
    unavailable: true,
    unavailableReason: "removed"
  };
}

function communityMessageVisibleTo(message, phone) {
  return !(Array.isArray(message.deletedForPhones) && message.deletedForPhones.includes(phone));
}

function communityConversationState(user) {
  const versions = user?.communityConversationClearVersions || {};
  return {
    clearVersions: Object.fromEntries(Object.entries(versions).map(([phone, version]) => [communityUserId(phone), version])),
    hiddenIds: [...new Set([...(Array.isArray(user?.data?.hiddenConversationPhones) ? user.data.hiddenConversationPhones : []), ...(Array.isArray(user?.communityConversationHiddenPhones) ? user.communityConversationHiddenPhones : [])])].map(communityUserId)
  };
}

function clearCommunityConversationHistory(db, user, targetPhone) {
  // Each participant owns a copy. Remove the shared record only after both
  // participants have cleared it; new messages never restore an older copy.
  db.messages = (Array.isArray(db.messages) ? db.messages : []).flatMap(message => {
    if (!((message.fromPhone === user.phone && message.toPhone === targetPhone) || (message.fromPhone === targetPhone && message.toPhone === user.phone))) return [message];
    const deletedForPhones = [...new Set([...(Array.isArray(message.deletedForPhones) ? message.deletedForPhones : []), user.phone])];
    if ([message.fromPhone, message.toPhone].every(phone => deletedForPhones.includes(phone))) return [];
    return [{ ...message, deletedForPhones }];
  });
  user.communityConversationClearVersions = { ...(user.communityConversationClearVersions || {}), [targetPhone]: crypto.randomUUID() };
  // Keep server-owned deletion state outside the full-account upload payload.
  user.communityConversationHiddenPhones = [...new Set([...(user.communityConversationHiddenPhones || []), targetPhone])];
}

function communityConversationMessages(db, phoneA, phoneB, source = db.messages) {
  return (Array.isArray(source) ? source : [])
    .filter(item => [item.fromPhone, item.toPhone].includes(phoneA) && [item.fromPhone, item.toPhone].includes(phoneB) && communityMessageVisibleTo(item, phoneA))
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0))
    .map(item => {
      const recalled = Boolean(item.recalledAt);
      const rawContent = recalled ? "" : String(item.content || item.text || item.message || "").trim();
      const marketListing = resolveCommunityChatListing(db, item.marketListing);
      return {
        id: item.id,
        content: communityMessagePreview(item),
        rawContent,
      mediaUrl: item.mediaUrl || "",
      posterUrl: item.posterUrl || "",
      mediaType: item.mediaType === "video" ? "video" : "image",
      recalled,
      official: item.systemType === "platform_transaction_warning",
        mine: item.fromPhone === phoneA,
        senderId: communityUserId(item.fromPhone),
        senderAvatar: db.users?.[item.fromPhone]?.accountAvatar || "",
        senderIsAdmin: isAdminUser(db.users?.[item.fromPhone]),
        createdAt: item.createdAt,
        marketListing,
        marketReferenceOnly: Boolean(marketListing && !rawContent && !item.mediaUrl)
      };
    });
}

function latestConversationMarketListing(messages = []) {
  return [...messages].reverse().find(item => item.marketListing)?.marketListing || null;
}

function adminCommunityChatConversations(db) {
  const messages = Array.isArray(db.messages) ? db.messages : [];
  const conversations = new Map();
  messages.forEach(message => {
    if (!message?.fromPhone || !message?.toPhone) return;
    if (String(message.fromPhone) === REVIEW_ADMIN_PHONE || String(message.toPhone) === REVIEW_ADMIN_PHONE) return;
    const phones = [String(message.fromPhone), String(message.toPhone)].sort();
    const key = phones.join(":");
    const current = conversations.get(key) || { phones, messages: [] };
    current.messages.push(message);
    conversations.set(key, current);
  });
  return [...conversations.values()]
    .filter(conversation => conversation.messages.some(message => message.systemType !== "platform_transaction_warning"))
    .map(conversation => {
      const users = conversation.phones.map(phone => {
        const user = db.users?.[phone] || {};
        return { id: communityUserId(phone), name: user.accountName || maskPhone(phone), avatar: user.accountAvatar || "", isAdmin: isAdminUser(user) };
      });
      const publicMessages = communityConversationMessages(db, conversation.phones[0], conversation.phones[1], conversation.messages);
      const latest = publicMessages[publicMessages.length - 1] || {};
      const marketListings = [...new Map(publicMessages
        .filter(message => message.marketListing?.id)
        .map(message => [message.marketListing.id, message.marketListing])).values()];
      return {
        id: hashValue(`admin-chat:${conversation.phones.join(":")}`).slice(0, 20),
        users,
        messageCount: publicMessages.length,
        latestMessage: communityMessagePreview(latest),
        latestAt: latest.createdAt || "",
        marketListing: latestConversationMarketListing(publicMessages),
        marketListings,
        messages: publicMessages.slice(-100)
      };
    })
    .sort((left, right) => new Date(right.latestAt || 0) - new Date(left.latestAt || 0));
}

const analyticsDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"
});

function analyticsDateKey(date = new Date()) {
  const parts = analyticsDateFormatter.formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function analyticsRecordDateKey(value) {
  const date = new Date(value || 0);
  return Number.isFinite(date.getTime()) ? analyticsDateKey(date) : "";
}

function analyticsDay(db, key = analyticsDateKey()) {
  db.appAnalytics = db.appAnalytics && typeof db.appAnalytics === "object" ? db.appAnalytics : { days: {} };
  db.appAnalytics.days = db.appAnalytics.days && typeof db.appAnalytics.days === "object" ? db.appAnalytics.days : {};
  const days = db.appAnalytics.days;
  const cutoff = analyticsDateKey(new Date(Date.now() - 400 * 24 * 60 * 60 * 1000));
  Object.keys(days).forEach(dateKey => {
    if (dateKey < cutoff) delete days[dateKey];
  });
  if (!days[key] || typeof days[key] !== "object") days[key] = { sessions: {} };
  days[key].sessions = days[key].sessions && typeof days[key].sessions === "object" ? days[key].sessions : {};
  return days[key];
}

function isAdministratorAnalyticsSession(session) {
  const administratorHash = hashValue(`account:${REVIEW_ADMIN_PHONE}`).slice(0, 48);
  return String(session?.accountHash || "") === administratorHash;
}

function publicAnalyticsSessions(day) {
  return Object.values(day?.sessions || {}).filter(session => !isAdministratorAnalyticsSession(session));
}

const ANALYTICS_MODULES = ["看板", "账本", "龟集市", "壳友圈", "消息", "空间"];
const ANALYTICS_MAX_INTERVAL_MS = 70 * 1000;

function analyticsModule(value) {
  return ANALYTICS_MODULES.includes(value) ? value : "";
}

function sessionDwellMs(session) {
  const stored = Number(session?.dwellMs);
  if (Number.isFinite(stored) && stored >= 0) return stored;
  const startedAt = new Date(session?.startedAt || 0).getTime();
  const lastSeenAt = new Date(session?.lastSeenAt || session?.startedAt || 0).getTime();
  return Number.isFinite(startedAt) && Number.isFinite(lastSeenAt) ? Math.max(0, lastSeenAt - startedAt) : 0;
}

function sessionModuleDwellMs(session) {
  const recorded = session?.moduleDwellMs && typeof session.moduleDwellMs === "object" ? session.moduleDwellMs : {};
  return Object.fromEntries(ANALYTICS_MODULES.map(name => [name, Math.max(0, Number(recorded[name]) || 0)]));
}

function settleAnalyticsSession(session, nowMs) {
  const lastSeenAt = new Date(session?.lastSeenAt || 0).getTime();
  if (!Number.isFinite(lastSeenAt)) return;
  const elapsed = Math.max(0, Math.min(ANALYTICS_MAX_INTERVAL_MS, nowMs - lastSeenAt));
  if (!elapsed) return;
  const module = analyticsModule(session.activeModule);
  const modules = sessionModuleDwellMs(session);
  if (module) modules[module] += elapsed;
  session.moduleDwellMs = modules;
  session.dwellMs = sessionDwellMs(session) + elapsed;
}

function operationsUserUsage(db, sessions) {
  const usersByHash = new Map(Object.values(db.users || {})
    .filter(user => !isAdminUser(user))
    .map(user => [hashValue(`account:${user.phone}`).slice(0, 48), user]));
  const rows = new Map();
  sessions.forEach(session => {
    const account = usersByHash.get(String(session.accountHash || ""));
    const key = account ? `account:${session.accountHash}` : `visitor:${session.visitorHash || "unknown"}`;
    if (!rows.has(key)) {
      rows.set(key, {
        name: account ? (account.accountName || maskPhone(account.phone)) : "匿名访客",
        identity: account ? maskPhone(account.phone) : `匿名标识 ${String(session.visitorHash || "").slice(-6) || "未知"}`,
        visitCount: 0,
        totalDwellMs: 0,
        modules: Object.fromEntries(ANALYTICS_MODULES.map(name => [name, 0]))
      });
    }
    const row = rows.get(key);
    row.visitCount += 1;
    row.totalDwellMs += sessionDwellMs(session);
    const modules = sessionModuleDwellMs(session);
    ANALYTICS_MODULES.forEach(name => { row.modules[name] += modules[name]; });
  });
  return [...rows.values()].map(row => ({
    ...row,
    totalDwellSeconds: Math.round(row.totalDwellMs / 1000),
    modules: Object.fromEntries(ANALYTICS_MODULES.map(name => [name, Math.round(row.modules[name] / 1000)]))
  })).sort((left, right) => right.totalDwellSeconds - left.totalDwellSeconds || right.visitCount - left.visitCount).slice(0, 200);
}

function publicTodayAnalytics(db, selectedDate = analyticsDateKey()) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(selectedDate || "")) ? String(selectedDate) : analyticsDateKey();
  const day = db.appAnalytics?.days?.[safeDate];
  const sessions = publicAnalyticsSessions(day);
  const dwellMs = sessions.reduce((total, session) => total + sessionDwellMs(session), 0);
  const visitors = new Set(sessions.map(session => session.visitorHash).filter(Boolean));
  const priorVisitorHashes = new Set();
  const selectedTime = new Date(`${safeDate}T12:00:00+08:00`).getTime();
  for (let offset = 1; offset <= 7; offset += 1) {
    const priorDay = db.appAnalytics?.days?.[analyticsDateKey(new Date(selectedTime - offset * 24 * 60 * 60 * 1000))];
    publicAnalyticsSessions(priorDay).forEach(session => { if (session.visitorHash) priorVisitorHashes.add(session.visitorHash); });
  }
  const sources = {};
  sessions.forEach(session => { const source = session.source || "直接打开"; sources[source] = (sources[source] || 0) + 1; });
  return {
    date: safeDate,
    visitCount: sessions.length,
    uniqueVisitorCount: visitors.size,
    returningVisitorCount: [...visitors].filter(hash => priorVisitorHashes.has(hash)).length,
    sources,
    totalDwellSeconds: Math.round(dwellMs / 1000),
    averageDwellSeconds: sessions.length ? Math.round(dwellMs / sessions.length / 1000) : 0,
    updatedAt: new Date().toISOString()
  };
}

function analyticsMarketMetrics(db, key = analyticsDateKey()) {
  const day = analyticsDay(db, key);
  day.market = day.market && typeof day.market === "object" ? day.market : {};
  ["impressions", "views", "wants"].forEach(name => { day.market[name] = Math.max(0, Number(day.market[name]) || 0); });
  return day.market;
}

function incrementAnalyticsMarketMetric(db, name) {
  const metrics = analyticsMarketMetrics(db);
  if (Object.prototype.hasOwnProperty.call(metrics, name)) metrics[name] += 1;
}

function recentAnalyticsMonths(count = 13) {
  const result = [];
  const now = new Date();
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    result.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`);
  }
  return result;
}

function operationsMonthlyGrowth(db, users) {
  const months = new Map(recentAnalyticsMonths().map(month => [month, {
    count: 0, dwellMs: 0, visitors: new Set(), accounts: new Set(), registered: 0
  }]));
  for (const [key, day] of Object.entries(db.appAnalytics?.days || {})) {
    if (key[7] !== "-") continue;
    const row = months.get(key.slice(0, 7));
    if (!row) continue;
    for (const session of publicAnalyticsSessions(day)) {
      row.count++;
      row.dwellMs += sessionDwellMs(session);
      if (session.visitorHash) row.visitors.add(session.visitorHash);
      if (session.accountHash) row.accounts.add(session.accountHash);
    }
  }
  for (const user of users) {
    const row = months.get(analyticsRecordDateKey(user.createdAt).slice(0, 7));
    if (row) row.registered++;
  }
  return [...months].map(([month, row]) => ({
    month, visitCount: row.count, uniqueVisitorCount: row.visitors.size, activeAccountCount: row.accounts.size,
    registeredCount: row.registered, totalDwellSeconds: Math.round(row.dwellMs / 1000),
    averageDwellSeconds: row.count ? Math.round(row.dwellMs / row.count / 1000) : 0
  }));
}

function operationsMonthlyMarket(db, listings) {
  const months = new Map(recentAnalyticsMonths().map(month => [month, {
    month, publishedCount: 0, impressions: 0, views: 0, wants: 0, chats: new Set()
  }]));
  for (const [key, day] of Object.entries(db.appAnalytics?.days || {})) {
    if (key[7] !== "-") continue;
    const row = months.get(key.slice(0, 7));
    if (!row) continue;
    for (const name of ["impressions", "views", "wants"]) row[name] += Math.max(0, Number(day.market?.[name]) || 0);
  }
  for (const listing of listings) {
    const row = months.get(analyticsRecordDateKey(listing.createdAt).slice(0, 7));
    if (row) row.publishedCount++;
  }
  for (const message of Array.isArray(db.messages) ? db.messages : []) {
    if (!message.marketListing?.id || !message.fromPhone || !message.toPhone) continue;
    if (String(message.fromPhone) === REVIEW_ADMIN_PHONE || String(message.toPhone) === REVIEW_ADMIN_PHONE) continue;
    const row = months.get(analyticsRecordDateKey(message.createdAt).slice(0, 7));
    if (row) row.chats.add(`${message.marketListing.id}:${[message.fromPhone, message.toPhone].sort().join(":")}`);
  }
  return [...months.values()].map(row => ({ ...row, chats: row.chats.size }));
}

function recordAdminAudit(db, user, action, detail = "") {
  db.adminAuditLogs = Array.isArray(db.adminAuditLogs) ? db.adminAuditLogs : [];
  db.adminAuditLogs.unshift({ id: crypto.randomUUID(), adminPhone: user.phone, action, detail: trimPublicText(detail, 160), createdAt: new Date().toISOString() });
  db.adminAuditLogs = db.adminAuditLogs.slice(0, 1000);
}

function operationsDateKey(selectedDate) {
  const earliest = analyticsDateKey(new Date(Date.now() - 399 * 24 * 60 * 60 * 1000));
  const todayKey = analyticsDateKey();
  const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(selectedDate || "")) ? String(selectedDate) : todayKey;
  return requestedDate < earliest || requestedDate > todayKey || !Number.isFinite(Date.parse(requestedDate)) ? todayKey : requestedDate;
}

function operationsGrowth(db, today) {
  const analytics = publicTodayAnalytics(db, today);
  const users = Object.values(db.users || {}).filter(user => !isAdminUser(user));
  const sessions = publicAnalyticsSessions(db.appAnalytics?.days?.[today]);
  const registeredToday = users.filter(user => {
    const createdAt = new Date(user.createdAt || 0);
    return Number.isFinite(createdAt.getTime()) && analyticsDateKey(createdAt) === today;
  }).length;
  const activeAccounts = new Set(sessions.map(session => session.accountHash).filter(Boolean));
  return {
    analytics: { ...analytics, registeredToday, totalUserCount: users.length, activeAccountCount: activeAccounts.size },
    userUsage: operationsUserUsage(db, sessions),
    growthMonthly: operationsMonthlyGrowth(db, users)
  };
}

function operationsMarket(db, today) {
  const listings = (Array.isArray(db.marketListings) ? db.marketListings : []).filter(item => String(item?.sellerPhoneRaw || "") !== REVIEW_ADMIN_PHONE);
  const todayMarket = db.appAnalytics?.days?.[today]?.market || {};
  const chatPairsByListing = new Map();
  const todayChats = new Set();
  (Array.isArray(db.messages) ? db.messages : []).forEach(message => {
    const listingId = message.marketListing?.id;
    if (!listingId || !message.fromPhone || !message.toPhone) return;
    if (String(message.fromPhone) === REVIEW_ADMIN_PHONE || String(message.toPhone) === REVIEW_ADMIN_PHONE) return;
    const pair = [message.fromPhone, message.toPhone].sort().join(":");
    if (!chatPairsByListing.has(listingId)) chatPairsByListing.set(listingId, new Set());
    chatPairsByListing.get(listingId).add(pair);
    if (analyticsRecordDateKey(message.createdAt) === today) todayChats.add(`${listingId}:${pair}`);
  });
  const listingRows = listings.map(item => {
    const view = marketListingView(db, item);
    const wantCount = marketWantCount(item, true);
    return { ...view, wantCount, chatCount: chatPairsByListing.get(item.id)?.size || 0 };
  });
  const activeListings = listingRows.filter(item => item.status === "active");
  const inactiveListings = listingRows.filter(item => item.status === "inactive");
  const soldListings = listingRows.filter(item => item.status === "sold");
  const lowInterestListings = activeListings.filter(item => {
    const createdAt = new Date(item.createdAt || 0).getTime();
    return Number.isFinite(createdAt) && Date.now() - createdAt >= 3 * 24 * 60 * 60 * 1000 && !item.impressionCount && !item.viewCount && !item.wantCount && !item.chatCount;
  }).slice(0, 30);
  return {
    activeCount: activeListings.length, soldCount: soldListings.length, inactiveCount: inactiveListings.length,
    today: { publishedCount: listings.filter(item => analyticsRecordDateKey(item.createdAt) === today).length,
      impressions: Math.max(0, Number(todayMarket.impressions) || 0), views: Math.max(0, Number(todayMarket.views) || 0),
      wants: Math.max(0, Number(todayMarket.wants) || 0), chats: todayChats.size },
    monthly: operationsMonthlyMarket(db, listings),
    totalImpressions: listingRows.reduce((total, item) => total + Number(item.impressionCount || 0), 0),
    totalViews: listingRows.reduce((total, item) => total + Number(item.viewCount || 0), 0),
    totalWants: listingRows.reduce((total, item) => total + Number(item.wantCount || 0), 0),
    totalChats: listingRows.reduce((total, item) => total + Number(item.chatCount || 0), 0),
    topListings: [...listingRows].sort((left, right) => (right.chatCount * 100 + right.wantCount * 10 + right.viewCount + right.impressionCount * 0.1) - (left.chatCount * 100 + left.wantCount * 10 + left.viewCount + left.impressionCount * 0.1)).slice(0, 20),
    lowInterestListings
  };
}

function operationsFeedback(db) {
  const feedbacks = (Array.isArray(db.feedbacks) ? db.feedbacks : [])
    .filter(item => String(item?.authorPhoneRaw || "") !== REVIEW_ADMIN_PHONE)
    .slice().sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
  const feedbackRows = feedbacks.slice(0, 100).map(item => ({
    id: item.id, type: item.type || "反馈", content: item.content || "", authorName: item.authorName || "壳友", createdAt: item.createdAt || "",
    status: ["pending", "processing", "resolved", "declined"].includes(item.adminStatus) ? item.adminStatus : "pending",
    reply: item.adminReply || "", processedAt: item.processedAt || ""
  }));
  return { pendingCount: feedbackRows.filter(item => item.status === "pending").length, items: feedbackRows };
}

function operationsSafety(db) {
  const reports = (Array.isArray(db.reports) ? db.reports : []).filter(item =>
    String(item?.reporterPhone || "") !== REVIEW_ADMIN_PHONE && String(item?.targetOwnerPhone || "") !== REVIEW_ADMIN_PHONE
  );
  return { pendingReportCount: reports.filter(item => item.status === "pending").length, totalReportCount: reports.length, auditLogs: [] };
}

function operationsHealth() {
  return { status: "healthy", uptimeSeconds: Math.round(process.uptime()), database: MYSQL_ENABLED ? "MySQL" : "本地文件", lastBackupDate: lastServerBackupDate || "未记录", memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024) };
}

const operationsSections = {
  analytics: operationsGrowth,
  market: (db, date) => ({ market: operationsMarket(db, date) }),
  feedback: db => ({ feedback: operationsFeedback(db) }),
  safety: db => ({ safety: operationsSafety(db) }),
  health: () => ({ health: operationsHealth() }),
  chats: db => ({ conversations: adminCommunityChatConversations(db) })
};

function operationsSummary(db, selectedDate, tab) {
  const date = operationsDateKey(selectedDate);
  if (tab) return { tab, date, ...operationsSections[tab](db, date) };
  return Object.assign({}, ...Object.values(operationsSections).map(section => section(db, date)));
}

async function handleAnalyticsVisit(req, res) {
  const body = await readJson(req);
  const visitorId = trimPublicText(body.visitorId, 160);
  const sessionId = trimPublicText(body.sessionId, 160);
  const event = ["start", "heartbeat", "end", "resume"].includes(body.event) ? body.event : "heartbeat";
  const currentModule = analyticsModule(body.module);
  if (!visitorId || !sessionId) return sendJson(res, 400, { ok: false, message: "访问标识无效" });
  const db = readDatabase();
  const day = analyticsDay(db);
  const sessionKey = hashValue(`session:${sessionId}`).slice(0, 48);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const existing = day.sessions[sessionKey];
  const account = authenticate(db, String(body.phone || "").trim(), String(body.token || ""));
  // The official administrator account is never part of growth analytics.
  // Remove any earlier session as soon as it is recognised, too.
  if (isAdminUser(account)) {
    if (existing) {
      delete day.sessions[sessionKey];
      writeDatabase(db);
    }
    return sendJson(res, 200, { ok: true, excluded: true });
  }
  if (!existing && event !== "start") return sendJson(res, 200, { ok: true });
  if (!existing) {
    day.sessions[sessionKey] = {
      visitorHash: hashValue(`visitor:${visitorId}`).slice(0, 48),
      accountHash: account ? hashValue(`account:${account.phone}`).slice(0, 48) : "",
      source: trimPublicText(body.source, 60) || "直接打开",
      activeModule: currentModule,
      moduleDwellMs: Object.fromEntries(ANALYTICS_MODULES.map(name => [name, 0])),
      dwellMs: 0,
      startedAt: now,
      lastSeenAt: now
    };
  } else {
    // A foreground resume deliberately does not add the time spent in the
    // background. For all other events, settle the preceding module first.
    if (event !== "resume") settleAnalyticsSession(existing, nowMs);
    existing.lastSeenAt = now;
    existing.activeModule = currentModule;
    if (account) existing.accountHash = hashValue(`account:${account.phone}`).slice(0, 48);
    if (event === "end") existing.endedAt = now;
    else delete existing.endedAt;
  }
  writeDatabase(db);
  return sendJson(res, 200, { ok: true });
}

async function handleAdminOperationsOverview(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "仅平台管理员可查看运营数据" });
  const tab = body.tab;
  if (tab !== undefined && (typeof tab !== "string" || !Object.hasOwn(operationsSections, tab))) {
    return sendJson(res, 400, { ok: false, message: "运营页签无效" });
  }
  recordAdminAudit(db, user, "查看运营中心", tab || "全量概览");
  const overview = operationsSummary(db, body.date, tab);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, ...overview });
}

async function handleAdminFeedbackAction(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "仅平台管理员可处理反馈" });
  const feedback = (Array.isArray(db.feedbacks) ? db.feedbacks : []).find(item => item.id === String(body.feedbackId || ""));
  if (!feedback) return sendJson(res, 404, { ok: false, message: "反馈不存在" });
  const status = ["pending", "processing", "resolved", "declined"].includes(body.status) ? body.status : "pending";
  const reply = trimPublicText(body.reply, 600);
  feedback.adminStatus = status;
  feedback.adminReply = reply;
  feedback.processedAt = new Date().toISOString();
  recordAdminAudit(db, user, "处理用户反馈", `${feedback.type || "反馈"}：${status}`);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, feedback: operationsFeedback(db) });
}

function communityFriends(db, viewer) {
  const links = Array.isArray(db.friendships) ? db.friendships : [];
  const messages = (Array.isArray(db.messages) ? db.messages : []).filter(message => communityMessageVisibleTo(message, viewer.phone));
  const contactPhones = new Set();
  links
    .filter(item => item.phones?.includes(viewer.phone))
    .forEach(item => item.phones.filter(phone => phone !== viewer.phone).forEach(phone => contactPhones.add(phone)));
  messages.forEach(message => {
    if (message.fromPhone === viewer.phone && message.toPhone) contactPhones.add(message.toPhone);
    if (message.toPhone === viewer.phone && message.fromPhone) contactPhones.add(message.fromPhone);
  });
  const pinned = new Set(Array.isArray(viewer.data?.pinnedConversationPhones) ? viewer.data.pinnedConversationPhones : []);
  const hidden = new Set([...(Array.isArray(viewer.data?.hiddenConversationPhones) ? viewer.data.hiddenConversationPhones : []), ...(Array.isArray(viewer.communityConversationHiddenPhones) ? viewer.communityConversationHiddenPhones : [])]);
  const blocked = blockedPhoneSet(viewer);
  return [...contactPhones]
    .filter(phone => !hidden.has(phone) && !blocked.has(phone))
    .map(phone => {
      const user = db.users?.[phone];
      const lastMessage = messages
        .filter(message => (message.fromPhone === phone && message.toPhone === viewer.phone) || (message.fromPhone === viewer.phone && message.toPhone === phone))
        .sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0))[0];
      return user ? {
        id: communityUserId(phone),
        name: user.accountName || maskPhone(phone),
        avatar: user.accountAvatar || "",
        isAdmin: isAdminUser(user),
        phone: maskPhone(phone),
        unreadCount: messages.filter(message => message.fromPhone === phone && message.toPhone === viewer.phone && !message.readAt).length,
        lastMessage: communityMessagePreview(lastMessage),
        lastMessageAt: lastMessage?.createdAt || "",
        createdAt: links.find(item => item.phones?.includes(viewer.phone) && item.phones?.includes(phone))?.createdAt || lastMessage?.createdAt || ""
        , pinned: pinned.has(phone)
      } : null;
    })
    .filter(Boolean)
    .sort((left, right) => Number(right.pinned) - Number(left.pinned) || new Date(right.lastMessageAt || right.createdAt || 0) - new Date(left.lastMessageAt || left.createdAt || 0));
}

function isFollowingCommunityUser(db, followerPhone, targetPhone) {
  return (Array.isArray(db.follows) ? db.follows : []).some(item => item.followerPhone === followerPhone && item.targetPhone === targetPhone);
}

function normalizedCommunityVisibility(value) {
  return ["public", "followers", "private"].includes(String(value || "")) ? String(value) : "public";
}

function canViewCommunityPost(db, post, viewer = null) {
  const visibility = normalizedCommunityVisibility(post?.visibility);
  if (visibility === "public") return true;
  if (!viewer?.phone) return false;
  if (post?.authorPhoneRaw === viewer.phone) return true;
  return visibility === "followers" && isFollowingCommunityUser(db, viewer.phone, post?.authorPhoneRaw);
}

function followedCommunityUsers(db, viewer) {
  const blocked = blockedPhoneSet(viewer);
  return (Array.isArray(db.follows) ? db.follows : [])
    .filter(item => item.followerPhone === viewer.phone && !blocked.has(item.targetPhone))
    .slice()
    .sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0))
    .map(item => {
      const user = db.users?.[item.targetPhone];
      if (!user) return null;
      return {
        id: communityUserId(item.targetPhone),
        name: user.accountName || maskPhone(item.targetPhone),
        avatar: user.accountAvatar || "",
        isAdmin: isAdminUser(user),
        postCount: (Array.isArray(db.communityPosts) ? db.communityPosts : []).filter(post => post.authorPhoneRaw === item.targetPhone).length,
        listingCount: (Array.isArray(db.marketListings) ? db.marketListings : []).filter(listing => listing.sellerPhoneRaw === item.targetPhone && listing.status !== "sold").length,
        followedAt: item.createdAt
      };
    })
    .filter(Boolean);
}

function isCommunityFriend(db, phoneA, phoneB) {
  const key = friendshipKey(phoneA, phoneB);
  return (Array.isArray(db.friendships) ? db.friendships : []).some(item => item.key === key);
}

function hasCommunityConversation(db, phoneA, phoneB) {
  return (Array.isArray(db.messages) ? db.messages : []).some(item =>
    (item.fromPhone === phoneA && item.toPhone === phoneB) ||
    (item.fromPhone === phoneB && item.toPhone === phoneA)
  );
}

function communityMediaItemsFromPost(item) {
  const rawMediaItems = Array.isArray(item?.mediaItems) && item.mediaItems.length
    ? item.mediaItems
    : (item?.mediaUrl ? [{
      url: item.mediaUrl,
      posterUrl: item.posterUrl || "",
      type: item.mediaType
    }] : []);
  const mediaItems = rawMediaItems
    .map(media => ({
      url: trimPublicText(media?.url, 800),
      posterUrl: trimPublicText(media?.posterUrl || media?.poster, 800),
      type: media?.type === "video" ? "video" : "image"
    }))
    .filter(media => media.url && media.type === "image");
  return mediaItems.slice(0, 9);
}

function communityDisplayName(db, authorPhone, fallback, viewer) {
  const account = db.users?.[authorPhone];
  const name = account?.accountName || fallback || "";
  // Only the authenticated server-side viewer grants access to a full number.
  // Custom nicknames remain nicknames for both administrators and other users.
  if (authorPhone && (!name || name === maskPhone(authorPhone) || name === authorPhone)) {
    return isAdminUser(viewer) ? authorPhone : maskPhone(authorPhone);
  }
  return name || "壳友";
}

function publicCommunityPosts(db, viewer = null) {
  const viewerPhone = viewer?.phone || "";
  const blocked = blockedPhoneSet(viewer);
  return (Array.isArray(db.communityPosts) ? db.communityPosts : [])
    .filter(item => !blocked.has(item.authorPhoneRaw))
    .filter(item => canViewCommunityPost(db, item, viewer))
    .slice()
    .sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) || new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .map(item => {
      const author = db.users?.[item.authorPhoneRaw];
      const likes = Array.isArray(item.likes) ? item.likes : [];
      const mediaItems = communityMediaItemsFromPost(item);
      const primaryMedia = mediaItems[0] || null;
      return {
        id: item.id,
        title: item.title || trimPublicText(item.question || item.content || "壳友交流帖", 80),
        circleId: ["general", "mud", "tortoise", "sideneck", "health", "habitat", "breeding", "identify"].includes(item.circleId) ? item.circleId : (item.topic === "identify" ? "identify" : item.topic === "question" ? "health" : "general"),
        isPinned: Boolean(item.isPinned),
        isFeatured: Boolean(item.isFeatured),
        content: item.content || "",
        topic: ["daily", "growth", "identify", "question"].includes(item.topic) ? item.topic : "daily",
        question: item.question || "",
        speciesCode: item.speciesCode || "",
        speciesName: item.speciesName || "",
        mediaUrl: primaryMedia?.url || "",
        posterUrl: primaryMedia?.posterUrl || "",
        mediaType: primaryMedia?.type || "",
        mediaItems,
        location: item.location || "",
        mentions: item.mentions || "",
        visibility: normalizedCommunityVisibility(item.visibility),
        authorId: communityUserId(item.authorPhoneRaw),
        authorName: communityDisplayName(db, item.authorPhoneRaw, item.authorName, viewer),
        authorAvatar: author?.accountAvatar || item.authorAvatar || "",
        authorIsAdmin: isAdminUser(author),
        createdAt: item.createdAt,
        likeCount: likes.length,
        liked: Boolean(viewerPhone && likes.includes(viewerPhone)),
        isOwn: Boolean(viewerPhone && item.authorPhoneRaw === viewerPhone),
        followed: Boolean(viewerPhone && item.authorPhoneRaw !== viewerPhone && isFollowingCommunityUser(db, viewerPhone, item.authorPhoneRaw)),
        isFriend: Boolean(viewerPhone && item.authorPhoneRaw !== viewerPhone && isCommunityFriend(db, viewerPhone, item.authorPhoneRaw)),
        comments: (Array.isArray(item.comments) ? item.comments : []).filter(comment => !blocked.has(comment.authorPhoneRaw)).map(comment => ({
          id: comment.id,
          content: comment.content || "",
          canDelete: Boolean(viewerPhone && comment.authorPhoneRaw === viewerPhone),
          authorId: communityUserId(comment.authorPhoneRaw),
          authorName: communityDisplayName(db, comment.authorPhoneRaw, comment.authorName, viewer),
          authorAvatar: db.users?.[comment.authorPhoneRaw]?.accountAvatar || comment.authorAvatar || "",
          authorIsAdmin: isAdminUser(db.users?.[comment.authorPhoneRaw]),
          replyToCommentId: comment.replyToCommentId || "",
          replyToName: comment.replyToCommentId
            ? communityDisplayName(db, (item.comments || []).find(target => target.id === comment.replyToCommentId)?.authorPhoneRaw, comment.replyToName, viewer)
            : comment.replyToName || "",
          likeCount: (Array.isArray(comment.likes) ? comment.likes : []).length,
          liked: Boolean(viewerPhone && (Array.isArray(comment.likes) ? comment.likes : []).includes(viewerPhone)),
          createdAt: comment.createdAt
        }))
      };
    });
}

function communityProfileStats(db, user) {
  if (!user?.phone) return { receivedLikes: 0, followerCount: 0 };
  const receivedLikes = (Array.isArray(db.communityPosts) ? db.communityPosts : [])
    .filter(post => post.authorPhoneRaw === user.phone)
    .reduce((total, post) => total + (Array.isArray(post.likes) ? post.likes.length : 0), 0);
  const followerCount = (Array.isArray(db.follows) ? db.follows : [])
    .filter(item => item.targetPhone === user.phone)
    .length;
  return { receivedLikes, followerCount };
}

async function handleCommunityList(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = optionalReviewUser(db, body);
  if (body.feedOnly === true) {
    // Feed entry needs only this page, not every post's full comment tree or
    // the viewer's complete conversation list. Full callers keep the legacy
    // response below, including friend/profile state used by other modules.
    const blocked = blockedPhoneSet(user);
    const chronological = (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
      || String(b.id || "").localeCompare(String(a.id || ""));
    const visible = (Array.isArray(db.communityPosts) ? db.communityPosts : [])
      .filter(item => !blocked.has(item.authorPhoneRaw) && canViewCommunityPost(db, item, user))
      .sort(body.sort === "latest" ? chronological : (a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned))
        || new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
    const limit = Math.min(20, Math.max(1, Math.floor(Number(body.limit) || 10)));
    const posts = publicCommunityPosts({ ...db, communityPosts: visible.slice(offset, offset + limit) }, user);
    if (body.sort === "latest") posts.sort(chronological);
    const targetId = String(body.postId || "");
    const targetRecord = targetId ? visible.find(post => String(post.id) === targetId) : null;
    const targetPost = targetRecord ? posts.find(post => String(post.id) === targetId)
      || publicCommunityPosts({ ...db, communityPosts: [targetRecord] }, user)[0] || null : null;
    if (body.mediaVariantsVersion === 1) posts.forEach(attachCommunityFeedThumbnails);
    const nextOffset = offset + posts.length;
    return sendJson(res, 200, {
      ok: true, posts, targetPost, hasMore: nextOffset < visible.length, nextOffset, total: visible.length,
      followedCircleIds: user && Array.isArray(user.communityCircleIds) ? user.communityCircleIds : [],
      isAdmin: isAdminUser(user)
    });
  }
  const allPosts = publicCommunityPosts(db, user);
  if (body.sort === "latest") {
    // Sort the full visible set before pagination; old pinned posts must not
    // displace newly published posts from the chronological first page.
    allPosts.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
      || String(b.id || "").localeCompare(String(a.id || "")));
  }
  const offset = Math.max(0, Math.floor(Number(body.offset || 0)));
  const limit = Math.min(20, Math.max(1, Math.floor(Number(body.limit || 10))));
  const posts = allPosts.slice(offset, offset + limit);
  const nextOffset = offset + posts.length;
  return sendJson(res, 200, {
    ok: true,
    posts,
    targetPost: body.postId ? allPosts.find(post => post.id === String(body.postId)) || null : null,
    hasMore: nextOffset < allPosts.length,
    nextOffset,
    total: allPosts.length,
    friends: user ? communityFriends(db, user) : [],
    conversationState: user ? communityConversationState(user) : undefined,
    profileStats: communityProfileStats(db, user),
    followedCircleIds: user && Array.isArray(user.communityCircleIds) ? user.communityCircleIds : [],
    isAdmin: isAdminUser(user)
  });
}

function attachCommunityFeedThumbnails(post) {
  // Originals stay available to the detail gallery. A cold cache queues work
  // in the existing 64-entry serial service and never delays the feed JSON.
  for (const media of (post.mediaItems || []).slice(0, 3)) {
    if (media.type !== "image" || !media.url) continue;
    const thumbnailUrl = mediaVariants.get(media.url)?.thumbnailUrl;
    if (thumbnailUrl) media.thumbnailUrl = thumbnailUrl;
    else void mediaVariants.ensure(media.url);
  }
  if (post.mediaItems?.[0]?.thumbnailUrl) post.thumbnailUrl = post.mediaItems[0].thumbnailUrl;
}

function communitySearchScore(post, query) {
  const needle = String(query || "").toLocaleLowerCase().replace(/\s+/g, "");
  if (!needle) return 0;
  const title = String(post.title || "").toLocaleLowerCase().replace(/\s+/g, "");
  const body = [post.content, post.question, post.speciesName, post.authorName].filter(Boolean).join(" ").toLocaleLowerCase().replace(/\s+/g, "");
  const haystack = `${title}|${body}`;
  if (title === needle) return 1000;
  if (title.startsWith(needle)) return 800 - Math.min(100, title.length - needle.length);
  if (title.includes(needle)) return 650 - title.indexOf(needle);
  if (body.includes(needle)) return 500 - Math.min(200, body.indexOf(needle));
  let position = -1;
  let spread = 0;
  for (const character of needle) {
    const next = haystack.indexOf(character, position + 1);
    if (next < 0) return 0;
    if (position >= 0) spread += next - position - 1;
    position = next;
  }
  return Math.max(1, 300 - spread);
}

async function handleCommunitySearch(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = optionalReviewUser(db, body);
  const query = trimPublicText(body.query, 60);
  if (!query) return sendJson(res, 200, { ok: true, posts: [] });
  const posts = publicCommunityPosts(db, user)
    .map(post => ({ post, score: communitySearchScore(post, query) }))
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score || new Date(right.post.createdAt || 0) - new Date(left.post.createdAt || 0))
    .slice(0, 5)
    .map(item => item.post);
  return sendJson(res, 200, { ok: true, posts });
}

async function handleCommunityCreate(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  // A slow upload can finish on the server after the client has lost its
  // response. Reusing the same submission id makes retries return the original
  // result instead of creating the same post more than once.
  const submissionId = trimPublicText(body.submissionId, 96);
  if (submissionId) {
    const existing = (Array.isArray(db.communityPosts) ? db.communityPosts : [])
      .find(item => item.authorPhoneRaw === user.phone && item.submissionId === submissionId);
    if (existing) {
      return sendJson(res, 200, {
        ok: true,
        duplicate: true,
        posts: publicCommunityPosts(db, user),
        friends: communityFriends(db, user)
      });
    }
  }
  const content = trimPublicText(body.content, 2000);
  const submittedTitle = trimPublicText(body.title, 31);
  const title = submittedTitle || trimPublicText(body.question || body.content || "壳友交流帖", 31);
  const circleId = ["general", "mud", "tortoise", "sideneck", "health", "habitat", "breeding", "identify"].includes(String(body.circleId || "")) ? String(body.circleId) : "general";
  const topic = ["daily", "growth", "identify", "question"].includes(String(body.topic || "")) ? String(body.topic) : "daily";
  const question = trimPublicText(body.question, 160);
  const speciesCode = trimPublicText(body.speciesCode, 20);
  const speciesName = trimPublicText(body.speciesName, 60);
  const rawMediaItems = Array.isArray(body.mediaItems)
    ? body.mediaItems
    : (body.mediaUrl ? [{ url: body.mediaUrl, posterUrl: body.posterUrl, type: body.mediaType }] : []);
  if (rawMediaItems.length > 9) return sendJson(res, 400, { ok: false, message: "图片最多可发布 9 张" });
  const mediaItems = rawMediaItems
    .map(media => ({
      url: validatedMediaUrl(media?.url),
      posterUrl: validatedMediaUrl(media?.posterUrl || media?.poster),
      type: media?.type === "video" ? "video" : "image"
    }))
    .filter(media => media.url);
  if (mediaItems.some(media => media.type === "video")) return sendJson(res, 400, { ok: false, message: "龟友圈只允许发布图片" });
  const primaryMedia = mediaItems[0] || null;
  const location = trimPublicText(body.location, 100);
  const mentions = trimPublicText(body.mentions, 200);
  const visibility = normalizedCommunityVisibility(body.visibility);
  if ([...submittedTitle].length < 5 || [...submittedTitle].length > 31) return sendJson(res, 400, { ok: false, message: "帖子标题需为 5–31 个字" });
  if (rejectObjectionableContent(res, title, content, question, location, mentions)) return;
  const post = {
    id: crypto.randomUUID(),
    submissionId,
    title,
    circleId,
    isPinned: false,
    isFeatured: false,
    content,
    topic,
    question,
    speciesCode,
    speciesName,
    mediaUrl: primaryMedia?.url || "",
    posterUrl: primaryMedia?.posterUrl || "",
    mediaType: primaryMedia?.type || "",
    mediaItems,
    location,
    mentions,
    visibility,
    authorPhoneRaw: user.phone,
    authorName: user.accountName || maskPhone(user.phone),
    authorAvatar: user.accountAvatar || "",
    likes: [],
    comments: [],
    createdAt: new Date().toISOString()
  };
  db.communityPosts = [post, ...(Array.isArray(db.communityPosts) ? db.communityPosts : [])];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, posts: publicCommunityPosts(db, user), friends: communityFriends(db, user) });
}

async function handleCommunityLike(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const post = (Array.isArray(db.communityPosts) ? db.communityPosts : []).find(item => item.id === String(body.postId || ""));
  if (!post) return sendJson(res, 404, { ok: false, message: "动态不存在" });
  if (!canViewCommunityPost(db, post, user)) return sendJson(res, 403, { ok: false, message: "你无权查看这篇帖子" });
  const likes = Array.isArray(post.likes) ? post.likes : [];
  const wasLiked = likes.includes(user.phone);
  post.likes = wasLiked ? likes.filter(phone => phone !== user.phone) : [...likes, user.phone];
  const notification = !wasLiked ? addCommunityNotification(db, {
    type: "like",
    recipientPhone: post.authorPhoneRaw,
    actorPhone: user.phone,
    postId: post.id,
    postTitle: post.title || "壳友交流帖",
    uniqueKey: `like:${post.id}:${user.phone}`
  }) : null;
  writeDatabase(db);
  if (notification) void notifyCommunityActivity(db, notification);
  return sendJson(res, 200, { ok: true, posts: publicCommunityPosts(db, user) });
}

async function handleCommunityComment(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const post = (Array.isArray(db.communityPosts) ? db.communityPosts : []).find(item => item.id === String(body.postId || ""));
  const content = trimPublicText(body.content, 500);
  const replyToCommentId = trimPublicText(body.replyToCommentId, 100);
  const replyTarget = replyToCommentId ? (Array.isArray(post?.comments) ? post.comments : []).find(item => item.id === replyToCommentId) : null;
  if (!post) return sendJson(res, 404, { ok: false, message: "动态不存在" });
  if (!canViewCommunityPost(db, post, user)) return sendJson(res, 403, { ok: false, message: "你无权查看这篇帖子" });
  if (!content) return sendJson(res, 400, { ok: false, message: "请输入评论" });
  if (rejectObjectionableContent(res, content)) return;
  const submissionId = trimPublicText(body.submissionId, 96);
  if (submissionId && (post.comments || []).some(item => item.authorPhoneRaw === user.phone && item.submissionId === submissionId)) {
    return sendJson(res, 200, { ok: true, duplicate: true, posts: publicCommunityPosts(db, user) });
  }
  const comment = {
    id: crypto.randomUUID(),
    submissionId,
    content,
    authorPhoneRaw: user.phone,
    authorName: user.accountName || maskPhone(user.phone),
    authorAvatar: user.accountAvatar || "",
    replyToCommentId: replyTarget?.id || "",
    replyToName: replyTarget ? (db.users?.[replyTarget.authorPhoneRaw]?.accountName || replyTarget.authorName || "壳友") : "",
    likes: [],
    createdAt: new Date().toISOString()
  };
  post.comments = [...(Array.isArray(post.comments) ? post.comments : []), comment];
  // Notify each participant once, including the author of the comment being answered.
  const recipients = new Set([post.authorPhoneRaw, replyTarget?.authorPhoneRaw].filter(Boolean));
  const notifications = [...recipients].map(recipientPhone => {
    const recipient = db.users?.[recipientPhone];
    if (!recipient || blockedPhoneSet(recipient).has(user.phone) || blockedPhoneSet(recipient).has(post.authorPhoneRaw) || !canViewCommunityPost(db, post, recipient)) return null;
    return addCommunityNotification(db, {
      type: "comment",
      recipientPhone,
      actorPhone: user.phone,
      postId: post.id,
      commentId: comment.id,
      replyToYou: recipientPhone === replyTarget?.authorPhoneRaw,
      postTitle: post.title || "壳友交流帖",
      preview: content,
      uniqueKey: `comment:${comment.id}`
    });
  }).filter(Boolean);
  writeDatabase(db);
  notifications.forEach(notification => { void notifyCommunityActivity(db, notification); });
  return sendJson(res, 200, { ok: true, posts: publicCommunityPosts(db, user) });
}

async function handleCommunityCommentDelete(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const post = (db.communityPosts || []).find(item => item.id === String(body.postId || ""));
  if (!post) return sendJson(res, 404, { ok: false, message: "帖子不存在" });
  const comment = (post.comments || []).find(item => item.id === String(body.commentId || ""));
  if (!comment) return sendJson(res, 404, { ok: false, message: "评论已删除或不存在" });
  if (comment.authorPhoneRaw !== user.phone) return sendJson(res, 403, { ok: false, message: "只能删除自己的评论或留言" });
  // Keep other people's replies, attaching them to the surviving parent when possible.
  const parent = (post.comments || []).find(item => item.id === comment.replyToCommentId && item.id !== comment.id);
  post.comments = post.comments.filter(item => item.id !== comment.id).map(item => item.replyToCommentId === comment.id
    ? { ...item, replyToCommentId: parent?.id || "", replyToName: parent?.authorName || "" }
    : item);
  db.communityNotifications = (db.communityNotifications || []).filter(item =>
    item.uniqueKey !== `comment:${comment.id}` && !String(item.uniqueKey || "").startsWith(`comment-like:${comment.id}:`));
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, posts: publicCommunityPosts(db, user) });
}

async function handleCommunityCommentLike(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const post = (Array.isArray(db.communityPosts) ? db.communityPosts : []).find(item => item.id === String(body.postId || ""));
  if (!post) return sendJson(res, 404, { ok: false, message: "帖子不存在" });
  if (!canViewCommunityPost(db, post, user)) return sendJson(res, 403, { ok: false, message: "你无权查看这篇帖子" });
  const comment = (Array.isArray(post.comments) ? post.comments : []).find(item => item.id === String(body.commentId || ""));
  if (!comment) return sendJson(res, 404, { ok: false, message: "评论不存在" });
  const likes = Array.isArray(comment.likes) ? comment.likes : [];
  const wasLiked = likes.includes(user.phone);
  comment.likes = wasLiked ? likes.filter(phone => phone !== user.phone) : [...likes, user.phone];
  const notification = !wasLiked ? addCommunityNotification(db, {
    type: "like",
    recipientPhone: comment.authorPhoneRaw,
    actorPhone: user.phone,
    postId: post.id,
    commentId: comment.id,
    postTitle: post.title || "壳友交流帖",
    preview: `赞了你的评论：${trimPublicText(comment.content || "", 80)}`,
    uniqueKey: `comment-like:${comment.id}:${user.phone}`
  }) : null;
  writeDatabase(db);
  if (notification) void notifyCommunityActivity(db, notification);
  return sendJson(res, 200, { ok: true, posts: publicCommunityPosts(db, user) });
}

async function handleCommunityCircleFollow(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const allowed = ["general", "mud", "tortoise", "sideneck", "health", "habitat", "breeding", "identify"];
  const circleId = String(body.circleId || "");
  if (!allowed.includes(circleId)) return sendJson(res, 400, { ok: false, message: "圈子不存在" });
  const followed = new Set(Array.isArray(user.communityCircleIds) ? user.communityCircleIds : []);
  if (followed.has(circleId)) followed.delete(circleId);
  else followed.add(circleId);
  user.communityCircleIds = [...followed];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, followedCircleIds: user.communityCircleIds });
}

async function handleDailyPushPreference(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (typeof body.enabled === "boolean") {
    user.communityDailyPushEnabled = body.enabled;
    await writeDatabase(db);
  }
  return sendJson(res, 200, { ok: true, enabled: user.communityDailyPushEnabled !== false });
}

async function handleWeatherReminder(req, res, action) {
  const body = await readJson(req);
  let db = readDatabase();
  let user = requireReviewUser(db, body, res);
  if (!user) return;
  const bucket = weatherRequestLimits.get(user.phone);
  const fresh = !bucket || Date.now() - bucket.start > 60000;
  const next = fresh ? { start: Date.now(), count: 1 } : { ...bucket, count: bucket.count + 1 };
  weatherRequestLimits.delete(user.phone); weatherRequestLimits.set(user.phone, next);
  while (weatherRequestLimits.size > 5000) weatherRequestLimits.delete(weatherRequestLimits.keys().next().value);
  if (next.count > 30) return sendJson(res, 429, { ok: false, message: '操作频繁，请稍后再试' });
  if (action === 'locations') {
    if (body.weatherConsent !== true) return sendJson(res, 400, { ok: false, message: '请先同意温度提醒的地点使用说明' });
    const locations = await weatherProvider.lookup(body.query);
    if (!authenticate(readDatabase(), body.phone, body.token)) return sendJson(res, 401, { ok: false, message: '请重新登录' });
    return sendJson(res, 200, { ok: true, locations });
  }
  if (action === 'save') {
    if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) return sendJson(res, 400, { ok: false, message: '提醒设置无效' });
    const beforeSettings = JSON.stringify(user.weatherReminder || null);
    const settings = normalizeWeatherSettings(body.settings);
    if (settings.enabled && !weatherProvider.configured()) return sendJson(res, 503, { ok: false, message: '天气服务尚未配置，暂不能开启提醒' });
    if (settings.enabled && body.weatherConsent !== true) return sendJson(res, 400, { ok: false, message: '请先同意温度提醒的地点使用说明' });
    let location = user.weatherReminder?.location || null;
    const selectedId = String(body.settings?.locationId || '');
    if (selectedId && selectedId !== location?.id) {
      if (!/^[a-z0-9-]{1,40}$/i.test(selectedId)) return sendJson(res, 400, { ok: false, message: '请重新选择养龟地点' });
      location = (await weatherProvider.lookup(selectedId)).find(item => item.id === selectedId);
    }
    if (settings.enabled && !location) return sendJson(res, 400, { ok: false, message: '请选择养龟地点' });
    db = readDatabase(); user = requireReviewUser(db, body, res);
    if (!user) return;
    if (JSON.stringify(user.weatherReminder || null) !== beforeSettings) return sendJson(res, 409, { ok: false, message: '提醒设置已在其他设备修改，请重新读取后再保存' });
    // The city is resolved by the provider, never copied from client labels.
    user.weatherReminder = { ...settings, location, updatedAt: new Date().toISOString() };
    if (settings.enabled) { user.weatherConsentAt = new Date().toISOString(); user.weatherConsentProvider = 'apple-weather'; }
    user.updatedAt = new Date().toISOString();
    await writeDatabase(db);
  }
  db = readDatabase(); user = requireReviewUser(db, body, res);
  if (!user) return;
  const result = publicWeather(user);
  return sendJson(res, 200, { ok: true, ...result, attribution: weatherProvider.attribution, providerConfigured: weatherProvider.configured(), pushConfigured: body.platform === "android" ? androidPush.configured() : apnsConfigured(), hasPushDevice: normalizedPushDevices(user.pushDevices).some(d => d.platform === (body.platform === "android" ? "android" : "ios")) });
}

async function handleCommunityAdminAction(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "仅管理员可执行此操作" });
  const post = (Array.isArray(db.communityPosts) ? db.communityPosts : []).find(item => item.id === String(body.postId || ""));
  if (!post) return sendJson(res, 404, { ok: false, message: "帖子不存在" });
  if (body.action === "pin") post.isPinned = !post.isPinned;
  else if (body.action === "feature") post.isFeatured = !post.isFeatured;
  else if (body.action === "dailyPushApprove") {
    if (body.confirmNoAdvertising !== true) return sendJson(res, 400, { ok: false, message: "请先检查所有图片和文字，确认不含广告或引流" });
    if (normalizedCommunityVisibility(post.visibility) !== "public") return sendJson(res, 400, { ok: false, message: "帖子非公开，不可推送" });
    if (Date.now() - Date.parse(post.createdAt) > 86400000) return sendJson(res, 400, { ok: false, message: "仅可推荐24小时内的新帖" });
    post.dailyPushReview = { hash: reviewHash(post), reviewedBy: user.phone, reviewedAt: new Date().toISOString() };
    recordAdminAudit(db, user, "确认新帖无广告，加入每日提醒候选", post.id);
  }
  else if (body.action === "dailyPushReject") {
    delete post.dailyPushReview;
    recordAdminAudit(db, user, "撤销每日新帖提醒资格", post.id);
  }
  else return sendJson(res, 400, { ok: false, message: "操作无效" });
  await writeDatabase(db);
  return sendJson(res, 200, { ok: true, posts: publicCommunityPosts(db, user) });
}

async function handleCommunityDelete(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const postId = String(body.postId || "");
  const post = (Array.isArray(db.communityPosts) ? db.communityPosts : []).find(item => item.id === postId);
  if (!post) return sendJson(res, 404, { ok: false, message: "动态不存在" });
  if (post.authorPhoneRaw !== user.phone && !isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "只能删除自己的动态" });
  if (post.authorPhoneRaw !== user.phone && isAdminUser(user)) recordAdminAudit(db, user, "删除用户作品", post.title || post.id);
  db.communityPosts = db.communityPosts.filter(item => item.id !== postId);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, posts: publicCommunityPosts(db, user) });
}

const CONTENT_REPORT_REASONS = {
  illegal_wildlife: "疑似违法野生动物或来源不明",
  fraud: "虚假信息、诈骗或误导交易",
  animal_welfare: "健康、运输或动物福利风险",
  infringement: "侵权或泄露个人信息",
  abuse: "辱骂、骚扰或不当内容",
  other: "其他问题"
};

function reportedContent(db, targetType, targetId) {
  const type = targetType === "market" ? "market" : "community";
  if (type === "market") {
    const item = (Array.isArray(db.marketListings) ? db.marketListings : []).find(listing => listing.id === targetId);
    return item ? {
      type,
      id: item.id,
      ownerPhone: item.sellerPhoneRaw,
      title: item.title || item.speciesName || "龟集市商品"
    } : null;
  }
  const item = (Array.isArray(db.communityPosts) ? db.communityPosts : []).find(post => post.id === targetId);
  return item ? {
    type,
    id: item.id,
    ownerPhone: item.authorPhoneRaw,
    title: trimPublicText(item.title || item.content || (item.mediaUrl ? "含图片或视频的龟友圈帖子" : "龟友圈帖子"), 120)
  } : null;
}

function publicContentReports(db) {
  return (Array.isArray(db.reports) ? db.reports : [])
    .slice()
    .sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0))
    .slice(0, 300)
    .map(report => {
      const target = reportedContent(db, report.targetType, report.targetId);
      const reporter = db.users?.[report.reporterPhone];
      return {
        id: report.id,
        targetType: report.targetType === "market" ? "market" : "community",
        targetId: report.targetId,
        targetTitle: report.targetTitle || target?.title || "内容已删除",
        targetExists: Boolean(target),
        reason: report.reason,
        reasonLabel: CONTENT_REPORT_REASONS[report.reason] || CONTENT_REPORT_REASONS.other,
        detail: report.detail || "",
        status: ["pending", "resolved", "removed"].includes(report.status) ? report.status : "pending",
        reporterName: reporter?.accountName || maskPhone(report.reporterPhone),
        createdAt: report.createdAt,
        processedAt: report.processedAt || ""
      };
    });
}

async function handleContentReportCreate(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const targetType = body.targetType === "market" ? "market" : "community";
  const targetId = trimPublicText(body.targetId, 100);
  const reason = trimPublicText(body.reason, 40);
  const detail = trimPublicText(body.detail, 500);
  if (!targetId || !CONTENT_REPORT_REASONS[reason]) return sendJson(res, 400, { ok: false, message: "请选择有效的举报原因" });
  const target = reportedContent(db, targetType, targetId);
  if (!target) return sendJson(res, 404, { ok: false, message: "举报内容不存在或已删除" });
  if (target.ownerPhone === user.phone) return sendJson(res, 400, { ok: false, message: "不能举报自己发布的内容" });
  db.reports = Array.isArray(db.reports) ? db.reports : [];
  const duplicate = db.reports.find(item => item.reporterPhone === user.phone && item.targetType === targetType && item.targetId === targetId && item.status === "pending");
  if (duplicate) return sendJson(res, 409, { ok: false, message: "该内容已提交举报，请等待审核" });
  db.reports.unshift({
    id: crypto.randomUUID(),
    targetType,
    targetId,
    targetTitle: target.title,
    targetOwnerPhone: target.ownerPhone,
    reporterPhone: user.phone,
    reason,
    detail,
    status: "pending",
    createdAt: new Date().toISOString(),
    processedAt: "",
    processedBy: ""
  });
  db.reports = db.reports.slice(0, 2000);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true });
}

function publicBlockedUsers(db, user) {
  const blacklisted = new Set(Array.isArray(user?.blacklistedPhones) ? user.blacklistedPhones : []);
  return [...new Set([...(Array.isArray(user?.blockedPhones) ? user.blockedPhones : []), ...blacklisted])].map(phone => {
    const account = db.users?.[phone];
    return account ? {
      id: communityUserId(phone),
      name: account.accountName || maskPhone(phone),
      avatar: account.accountAvatar || "",
      type: blacklisted.has(phone) ? "blacklist" : "screen"
    } : null;
  }).filter(Boolean);
}

async function handleUserBlock(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const targetType = body.targetType === "market" ? "market" : "community";
  const targetId = trimPublicText(body.targetId, 100);
  const content = targetId ? reportedContent(db, targetType, targetId) : null;
  const target = content ? db.users?.[content.ownerPhone] : communityUserById(db, body.userId);
  if (!target || target.phone === user.phone) return sendJson(res, 400, { ok: false, message: "无法屏蔽该用户" });

  const mode = body.mode === "blacklist" ? "blacklist" : "screen";
  if (mode === "blacklist") {
    user.blacklistedPhones = [...new Set([...(Array.isArray(user.blacklistedPhones) ? user.blacklistedPhones : []), target.phone])];
    user.blockedPhones = (Array.isArray(user.blockedPhones) ? user.blockedPhones : []).filter(phone => phone !== target.phone);
    db.messages = (Array.isArray(db.messages) ? db.messages : []).filter(item =>
      !((item.fromPhone === user.phone && item.toPhone === target.phone) || (item.fromPhone === target.phone && item.toPhone === user.phone))
    );
    db.friendships = (Array.isArray(db.friendships) ? db.friendships : []).filter(item => item.key !== friendshipKey(user.phone, target.phone));
    [user, target].forEach(account => {
      account.data = normalizeAccountData(account.data || {});
      const otherPhone = account.phone === user.phone ? target.phone : user.phone;
      account.data.pinnedConversationPhones = account.data.pinnedConversationPhones.filter(phone => phone !== otherPhone);
      account.data.hiddenConversationPhones = account.data.hiddenConversationPhones.filter(phone => phone !== otherPhone);
    });
  } else if (!(Array.isArray(user.blacklistedPhones) ? user.blacklistedPhones : []).includes(target.phone)) {
    user.blockedPhones = [...new Set([...(Array.isArray(user.blockedPhones) ? user.blockedPhones : []), target.phone])];
  }
  db.follows = (Array.isArray(db.follows) ? db.follows : []).filter(item =>
    !((item.followerPhone === user.phone && item.targetPhone === target.phone) || (item.followerPhone === target.phone && item.targetPhone === user.phone))
  );
  if (content) {
    db.reports = Array.isArray(db.reports) ? db.reports : [];
    const duplicate = db.reports.some(item => item.reporterPhone === user.phone && item.targetType === targetType && item.targetId === targetId && item.status === "pending");
    if (!duplicate) db.reports.unshift({
      id: crypto.randomUUID(), targetType, targetId, targetTitle: content.title,
      targetOwnerPhone: target.phone, reporterPhone: user.phone, reason: "abuse",
      detail: mode === "blacklist" ? "用户执行拉黑，相关聊天记录已自动删除" : "用户执行屏蔽时自动通知平台审核相关内容", status: "pending",
      createdAt: new Date().toISOString(), processedAt: "", processedBy: ""
    });
  } else {
    db.reports = Array.isArray(db.reports) ? db.reports : [];
    db.reports.unshift({
      id: crypto.randomUUID(), targetType: "community", targetId: `user:${communityUserId(target.phone)}`,
      targetTitle: `用户：${target.accountName || maskPhone(target.phone)}`, targetOwnerPhone: target.phone,
      reporterPhone: user.phone, reason: "abuse", detail: mode === "blacklist" ? "用户从聊天页执行拉黑，相关聊天记录已自动删除" : "用户从聊天页执行屏蔽，平台需核验双方近期聊天内容",
      status: "pending", createdAt: new Date().toISOString(), processedAt: "", processedBy: ""
    });
  }
  db.reports = db.reports.slice(0, 2000);
  writeDatabase(db);
  return sendJson(res, 200, {
    ok: true,
    blockedUsers: publicBlockedUsers(db, user),
    posts: publicCommunityPosts(db, user),
    listings: publicMarketListings(db, user),
    friends: communityFriends(db, user)
  });
}

async function handleBlockedUserList(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  return sendJson(res, 200, { ok: true, blockedUsers: publicBlockedUsers(db, user) });
}

async function handleUserUnblock(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const target = communityUserById(db, body.userId);
  user.blockedPhones = (Array.isArray(user.blockedPhones) ? user.blockedPhones : []).filter(phone => phone !== target?.phone);
  user.blacklistedPhones = (Array.isArray(user.blacklistedPhones) ? user.blacklistedPhones : []).filter(phone => phone !== target?.phone);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, blockedUsers: publicBlockedUsers(db, user) });
}

async function handleContentReportList(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "无权查看举报审核" });
  return sendJson(res, 200, { ok: true, reports: publicContentReports(db) });
}

async function handleContentReportAction(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "无权处理举报" });
  const report = (Array.isArray(db.reports) ? db.reports : []).find(item => item.id === String(body.reportId || ""));
  if (!report) return sendJson(res, 404, { ok: false, message: "举报记录不存在" });
  const action = body.action === "remove" ? "remove" : "resolve";
  if (action === "remove") {
    if (report.targetType === "market") {
      const listing = (Array.isArray(db.marketListings) ? db.marketListings : []).find(item => item.id === report.targetId);
      if (listing) {
        listing.status = "inactive";
        listing.offlineAt = new Date().toISOString();
        listing.offlineReason = "report";
      }
    } else {
      db.communityPosts = (Array.isArray(db.communityPosts) ? db.communityPosts : []).filter(item => item.id !== report.targetId);
    }
  }
  report.status = action === "remove" ? "removed" : "resolved";
  report.processedAt = new Date().toISOString();
  report.processedBy = user.phone;
  recordAdminAudit(db, user, action === "remove" ? "处置举报内容" : "处理举报", report.targetType || "内容");
  writeDatabase(db);
  return sendJson(res, 200, {
    ok: true,
    reports: publicContentReports(db),
    posts: publicCommunityPosts(db, user),
    listings: publicMarketListings(db, user)
  });
}

async function handleCommunityFollowToggle(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const target = communityUserById(db, body.userId);
  if (!target || target.phone === user.phone) return sendJson(res, 400, { ok: false, message: "无法关注该用户" });
  db.follows = Array.isArray(db.follows) ? db.follows : [];
  const followed = isFollowingCommunityUser(db, user.phone, target.phone);
  db.follows = followed
    ? db.follows.filter(item => !(item.followerPhone === user.phone && item.targetPhone === target.phone))
    : [...db.follows, { followerPhone: user.phone, targetPhone: target.phone, createdAt: new Date().toISOString() }];
  const notification = !followed ? addCommunityNotification(db, {
    type: "follow",
    recipientPhone: target.phone,
    actorPhone: user.phone,
    uniqueKey: `follow:${target.phone}:${user.phone}`
  }) : null;
  writeDatabase(db);
  if (notification) void notifyCommunityActivity(db, notification);
  return sendJson(res, 200, {
    ok: true,
    followed: !followed,
    posts: publicCommunityPosts(db, user),
    listings: publicMarketListings(db, user),
    following: followedCommunityUsers(db, user)
  });
}

async function handleCommunityFollowingList(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const following = followedCommunityUsers(db, user);
  const followedIds = new Set(following.map(item => item.id));
  return sendJson(res, 200, {
    ok: true,
    following,
    posts: publicCommunityPosts(db, user).filter(item => followedIds.has(item.authorId)),
    listings: publicMarketListings(db, user).filter(item => followedIds.has(item.sellerId))
  });
}

async function handleCommunityUserProfile(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const viewer = optionalReviewUser(db, body);
  const target = communityUserById(db, body.userId);
  if (!target) return sendJson(res, 404, { ok: false, message: "壳友不存在或已注销" });
  if (viewer && usersBlockEachOther(viewer, target)) return sendJson(res, 403, { ok: false, message: "该用户已被屏蔽" });
  const targetId = communityUserId(target.phone);
  const posts = publicCommunityPosts(db, viewer).filter(item => item.authorId === targetId);
  const listings = publicMarketListings(db, viewer).filter(item => item.sellerId === targetId && item.status === "active");
  return sendJson(res, 200, {
    ok: true,
    user: {
      id: targetId,
      name: target.accountName || maskPhone(target.phone),
      avatar: target.accountAvatar || "",
      isAdmin: isAdminUser(target),
      postCount: posts.length,
      listingCount: listings.length,
      followed: Boolean(viewer && viewer.phone !== target.phone && isFollowingCommunityUser(db, viewer.phone, target.phone)),
      isOwn: Boolean(viewer && viewer.phone === target.phone)
    },
    posts,
    listings
  });
}

async function handleCommunityChatList(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const target = communityUserById(db, body.userId);
  if (!target || target.phone === user.phone) return sendJson(res, 400, { ok: false, message: "无法与该用户聊天" });
  if (usersBlockEachOther(user, target)) return sendJson(res, 403, { ok: false, message: "屏蔽关系存在，无法继续聊天" });
  db.messages = Array.isArray(db.messages) ? db.messages : [];
  let readStateChanged = false;
  if (user.data?.hiddenConversationPhones?.includes(target.phone) && !user.communityConversationClearVersions?.[target.phone]) {
    clearCommunityConversationHistory(db, user, target.phone);
    readStateChanged = true;
  }
  const readAt = new Date().toISOString();
  db.messages.forEach(item => {
    if (item.fromPhone === target.phone && item.toPhone === user.phone && !item.readAt && communityMessageVisibleTo(item, user.phone)) {
      item.readAt = readAt;
      readStateChanged = true;
    }
  });
  if (readStateChanged) {
    await writeDatabase(db);
    // Reading a conversation may bring the total down to zero. Update every
    // registered device without showing another user-facing notification.
    void syncCommunityUnreadBadge(db, user);
  }
  const messages = communityConversationMessages(db, user.phone, target.phone);
  return sendJson(res, 200, {
    ok: true,
    friend: { id: communityUserId(target.phone), name: target.accountName || maskPhone(target.phone), avatar: target.accountAvatar || "", isAdmin: isAdminUser(target) },
    messages,
    conversationState: communityConversationState(user),
    marketListing: latestConversationMarketListing(messages)
  });
}

async function handleCommunityChatSend(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const target = communityUserById(db, body.userId);
  const content = trimPublicText(body.content, 1000);
  const mediaUrl = validatedMediaUrl(body.mediaUrl);
  const posterUrl = validatedMediaUrl(body.posterUrl);
  const mediaType = mediaUrl && body.mediaType === "video" ? "video" : "image";
  const marketListingId = trimPublicText(body.marketListingId, 100);
  if (!target || target.phone === user.phone) return sendJson(res, 400, { ok: false, message: "无法与该用户聊天" });
  if (usersBlockEachOther(user, target)) return sendJson(res, 403, { ok: false, message: "屏蔽关系存在，无法发送消息" });
  const marketListing = marketListingId ? marketChatListingSnapshot(db, marketListingId, target.phone) : null;
  if (marketListingId && !marketListing) return sendJson(res, 400, { ok: false, message: "商品信息无效" });
  if (!content && !mediaUrl && !marketListing) return sendJson(res, 400, { ok: false, message: "请输入消息" });
  if (rejectObjectionableContent(res, content)) return;
  const clientMessageId = String(body.clientMessageId || "").trim();
  if (clientMessageId && !/^[a-zA-Z0-9_-]{16,80}$/.test(clientMessageId)) return sendJson(res, 400, { ok: false, message: "消息标识无效" });
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([target.phone, content, mediaUrl, posterUrl, mediaType, marketListingId])).digest('hex');
  const receipts = user.communityChatSendReceipts || {};
  const receipt = clientMessageId && receipts[clientMessageId];
  if (receipt) {
    if (receipt.fingerprint !== fingerprint) return sendJson(res, 409, { ok: false, message: "消息内容已变化，请重新发送" });
    // Await storage even if another request has only just inserted the receipt.
    // A failed commit must never acknowledge a message that is not durable.
    await writeDatabase(db);
    const messages = communityConversationMessages(db, user.phone, target.phone);
    return sendJson(res, 200, { ok: true, deduplicated: true,
      friend: { id: communityUserId(target.phone), name: target.accountName || maskPhone(target.phone), avatar: target.accountAvatar || "", isAdmin: isAdminUser(target) },
      messages, conversationState: communityConversationState(user), marketListing: latestConversationMarketListing(messages) });
  }
  [user, target].forEach(account => {
    const otherPhone = account.phone === user.phone ? target.phone : user.phone;
    if (account.data?.hiddenConversationPhones?.includes(otherPhone) && !account.communityConversationClearVersions?.[otherPhone]) clearCommunityConversationHistory(db, account, otherPhone);
  });
  const message = {
    id: crypto.randomUUID(),
    fromPhone: user.phone,
    toPhone: target.phone,
    content,
    mediaUrl,
    posterUrl,
    mediaType,
    marketListing,
    readAt: "",
    createdAt: new Date().toISOString()
  };
  if (clientMessageId) {
    // Receipts contain no message text or media. Keep retry protection after
    // both participants delete a message, without recreating cleared history.
    user.communityChatSendReceipts = Object.fromEntries(Object.entries(receipts)
      .filter(([, item]) => Date.now() - Date.parse(item.at) < 7 * 86400000).slice(-499));
    user.communityChatSendReceipts[clientMessageId] = { fingerprint, at: message.createdAt };
  }
  const newMessages = [...(Array.isArray(db.messages) ? db.messages : []), message];
  if (isPriceNegotiationMessage(content) && !hasRecentPlatformTransactionWarning(db, user.phone, target.phone)) {
    newMessages.push({
      id: crypto.randomUUID(),
      fromPhone: user.phone,
      toPhone: target.phone,
      content: PLATFORM_TRANSACTION_WARNING,
      systemType: "platform_transaction_warning",
      readAt: "",
      createdAt: new Date().toISOString()
    });
  }
  // Retention must not silently delete unrelated conversations as the platform
  // grows. Explicit recall/account deletion remain the removal operations.
  db.messages = newMessages;
  // A new message restores a conversation explicitly deleted by either participant.
  [user, target].forEach(account => {
    account.data = normalizeAccountData(account.data);
    account.data.hiddenConversationPhones = account.data.hiddenConversationPhones.filter(phone => phone !== (account.phone === user.phone ? target.phone : user.phone));
    account.communityConversationHiddenPhones = (Array.isArray(account.communityConversationHiddenPhones) ? account.communityConversationHiddenPhones : []).filter(phone => phone !== (account.phone === user.phone ? target.phone : user.phone));
  });
  await writeDatabase(db);
  // Send asynchronously so a temporary APNs issue never delays the chat itself.
  void notifyCommunityMessage(db, message, user, target);
  const messages = communityConversationMessages(db, user.phone, target.phone);
  return sendJson(res, 200, {
    ok: true,
    friend: { id: communityUserId(target.phone), name: target.accountName || maskPhone(target.phone), avatar: target.accountAvatar || "", isAdmin: isAdminUser(target) },
    messages,
    conversationState: communityConversationState(user),
    marketListing: latestConversationMarketListing(messages)
  });
}

async function handleCommunityChatRecall(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const target = communityUserById(db, body.userId);
  const messageId = trimPublicText(body.messageId, 100);
  if (!target || target.phone === user.phone || !messageId) return sendJson(res, 400, { ok: false, message: "消息不存在" });
  db.messages = Array.isArray(db.messages) ? db.messages : [];
  const message = db.messages.find(item => item.id === messageId && item.fromPhone === user.phone && item.toPhone === target.phone);
  if (!message) return sendJson(res, 404, { ok: false, message: "只能撤回自己发送的文字消息" });
  if (message.recalledAt) return sendJson(res, 400, { ok: false, message: "这条消息已撤回" });
  if (message.mediaUrl || message.marketListing || message.systemType) return sendJson(res, 400, { ok: false, message: "仅支持撤回文字消息" });
  const sentAt = new Date(message.createdAt || 0).getTime();
  if (!Number.isFinite(sentAt) || Date.now() - sentAt > 2 * 60 * 1000) {
    return sendJson(res, 400, { ok: false, message: "消息发送超过 2 分钟，无法撤回" });
  }
  message.recalledAt = new Date().toISOString();
  writeDatabase(db);
  const messages = communityConversationMessages(db, user.phone, target.phone);
  return sendJson(res, 200, {
    ok: true,
    friend: { id: communityUserId(target.phone), name: target.accountName || maskPhone(target.phone), avatar: target.accountAvatar || "", isAdmin: isAdminUser(target) },
    messages,
    marketListing: latestConversationMarketListing(messages)
  });
}

async function handleCommunityConversationPin(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const target = communityUserById(db, body.userId);
  if (!target || target.phone === user.phone) return sendJson(res, 400, { ok: false, message: "会话不存在" });
  user.data = normalizeAccountData(user.data);
  const pins = new Set(user.data.pinnedConversationPhones);
  if (pins.has(target.phone)) pins.delete(target.phone); else pins.add(target.phone);
  user.data.pinnedConversationPhones = [...pins];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, friends: communityFriends(db, user) });
}

async function handleCommunityConversationDelete(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const target = communityUserById(db, body.userId);
  if (!target || target.phone === user.phone) return sendJson(res, 400, { ok: false, message: "会话不存在" });
  user.data = normalizeAccountData(user.data);
  user.data.hiddenConversationPhones = [...new Set([...user.data.hiddenConversationPhones, target.phone])];
  user.data.pinnedConversationPhones = user.data.pinnedConversationPhones.filter(phone => phone !== target.phone);
  clearCommunityConversationHistory(db, user, target.phone);
  await writeDatabase(db);
  void syncCommunityUnreadBadge(db, user);
  return sendJson(res, 200, { ok: true, friends: communityFriends(db, user), conversationState: communityConversationState(user),
    totalUnreadCount: communityTotalUnreadCount(db, user) });
}

async function handleCommunityUnread(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const readIds = new Set(Array.isArray(body.readNotificationIds) ? body.readNotificationIds.slice(0, 100).map(String) : []);
  if (body.markNotificationsRead || readIds.size) {
    const readAt = new Date().toISOString();
    let changed = false;
    (Array.isArray(db.communityNotifications) ? db.communityNotifications : []).forEach(item => {
      if (item.recipientPhone === user.phone && !item.readAt && (body.markNotificationsRead || readIds.has(String(item.id)))) {
        item.readAt = readAt;
        changed = true;
      }
    });
    if (changed) {
      writeDatabase(db);
      void syncCommunityUnreadBadge(db, user);
    }
  }
  const notificationUnreadCount = communityUnreadActivityCount(db, user);
  const chatUnreadCount = communityUnreadMessageCount(db, user);
  return sendJson(res, 200, {
    ok: true,
    // Keep unreadCount backward-compatible for existing chat clients.
    unreadCount: chatUnreadCount,
    totalUnreadCount: chatUnreadCount + notificationUnreadCount,
    chatUnreadCount,
    notificationUnreadCount,
    notifications: publicCommunityNotifications(db, user),
    notificationSummary: communityNotificationSummary(db, user),
    friends: communityFriends(db, user),
    conversationState: communityConversationState(user)
  });
}

const MARKET_REFRESH_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MARKET_CONFIRM_REMINDER_MS = 7 * 24 * 60 * 60 * 1000;
const MARKET_MANUAL_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

function marketAvailabilityMeta(item, now = Date.now()) {
  // Legacy listings keep their last refresh as the initial confirmation. Never revive inactive records.
  const confirmedAt = [item.confirmedAt, item.refreshedAt, item.createdAt]
    .map(value => Date.parse(value || "")).find(Number.isFinite);
  return {
    availabilityPolicy: "confirmation-30d-v1",
    confirmedAt: Number.isFinite(confirmedAt) ? new Date(confirmedAt).toISOString() : "",
    expiresAt: Number.isFinite(confirmedAt) ? new Date(confirmedAt + MARKET_REFRESH_WINDOW_MS).toISOString() : "",
    confirmationDueAt: Number.isFinite(confirmedAt) ? new Date(confirmedAt + MARKET_CONFIRM_REMINDER_MS).toISOString() : "",
    needsConfirmation: (item.status || "active") === "active" && (!Number.isFinite(confirmedAt) || now - confirmedAt >= MARKET_CONFIRM_REMINDER_MS)
  };
}

function marketWantCount(item, excludeAdmin = false) {
  const phones = Array.isArray(item.wantedPhones) ? item.wantedPhones : [];
  const realCount = excludeAdmin ? phones.filter(phone => String(phone) !== REVIEW_ADMIN_PHONE).length : phones.length;
  const adjustment = Number(item.manualMetricAdjustment?.wantDelta || 0);
  return Math.max(0, realCount + (Number.isSafeInteger(adjustment) ? adjustment : 0));
}

function marketListingView(db, item, viewer = null) {
  const viewerPhone = viewer?.phone || "";
  const isOwn = Boolean(viewerPhone && item.sellerPhoneRaw === viewerPhone);
  const seller = db.users?.[item.sellerPhoneRaw];
  return {
    id: item.id,
    turtleId: isOwn ? item.turtleId || "" : "",
    title: item.title || "",
    speciesCode: item.speciesCode || "",
    speciesName: item.speciesName || "",
    stage: item.stage || "hatchling",
    gender: item.gender || "未知",
    weight: item.weight || "",
    shellLength: item.shellLength || "",
    price: Number(item.price || 0),
    negotiable: Boolean(item.negotiable),
    city: item.city || "",
    delivery: item.delivery || "",
    description: item.description || "",
    impressionCount: Math.max(0, Number(item.impressionCount || 0)),
    viewCount: Math.max(0, Number(item.viewCount || 0)),
    wantCount: marketWantCount(item),
    photoUrl: item.photoUrl || "",
    mediaItems: (Array.isArray(item.mediaItems) ? item.mediaItems : []).slice(0, 9).map(media => ({
      url: media.url || "",
      posterUrl: media.posterUrl || media.poster || "",
      type: media.type === "video" ? "video" : "image"
    })),
    status: ["active", "inactive", "sold"].includes(item.status) ? item.status : "active",
    refreshedAt: item.refreshedAt || item.createdAt || "",
    ...marketAvailabilityMeta(item),
    offlineAt: item.offlineAt || "",
    offlineReason: item.offlineReason || "",
    sellerId: communityUserId(item.sellerPhoneRaw),
    sellerName: seller?.accountName || item.sellerName || "壳友卖家",
    sellerAvatar: seller?.accountAvatar || item.sellerAvatar || "",
    sellerIsAdmin: Boolean(viewer && isAdminUser(seller)),
    isOwn,
    sellerFollowed: Boolean(viewerPhone && item.sellerPhoneRaw !== viewerPhone && isFollowingCommunityUser(db, viewerPhone, item.sellerPhoneRaw)),
    isFriend: Boolean(viewerPhone && item.sellerPhoneRaw !== viewerPhone && isCommunityFriend(db, viewerPhone, item.sellerPhoneRaw)),
    createdAt: item.createdAt
  };
}

function autoOfflineStaleMarketListings(db, now = Date.now()) {
  let changed = false;
  (Array.isArray(db.marketListings) ? db.marketListings : []).forEach(listing => {
    if ((listing.status || "active") !== "active") return;
    const expiresAt = Date.parse(marketAvailabilityMeta(listing, now).expiresAt);
    if (!Number.isFinite(expiresAt) || now < expiresAt) return;
    listing.status = "inactive";
    listing.offlineReason = "stale";
    listing.offlineAt = new Date(now).toISOString();
    changed = true;
  });
  return changed;
}

function autoOfflineRestrictedMarketListings(db, now = Date.now()) {
  let changed = false;
  (Array.isArray(db.marketListings) ? db.marketListings : []).forEach(listing => {
    if ((listing.status || "active") !== "active") return;
    if (!isMarketProhibitedSpecies(listing.speciesCode, listing.speciesName)) return;
    listing.status = "inactive";
    listing.offlineReason = "restricted_species";
    listing.offlineAt = new Date(now).toISOString();
    changed = true;
  });
  return changed;
}

function publicMarketListings(db, viewer = null) {
  const blocked = blockedPhoneSet(viewer);
  return (Array.isArray(db.marketListings) ? db.marketListings : [])
    .filter(item => (item.status || "active") === "active" && !blocked.has(item.sellerPhoneRaw) &&
      !blockedPhoneSet(db.users?.[item.sellerPhoneRaw]).has(viewer?.phone))
    .slice()
    .sort((a, b) => new Date(b.refreshedAt || b.createdAt || 0) - new Date(a.refreshedAt || a.createdAt || 0))
    .map(item => marketListingView(db, item, viewer));
}

function ownMarketListings(db, user) {
  if (!user) return [];
  return (Array.isArray(db.marketListings) ? db.marketListings : [])
    .filter(item => item.sellerPhoneRaw === user.phone && item.status !== "sold")
    .slice()
    .sort((a, b) => new Date(b.refreshedAt || b.createdAt || 0) - new Date(a.refreshedAt || a.createdAt || 0))
    .map(item => marketListingView(db, item, user));
}

async function handleMarketVideoPoster(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!marketReadBudget.take("poster:" + user.phone, 20, 60000)) return rateLimited(res);
  const listing = publicMarketListings(db, user).find(item => item.id === String(body.listingId || ""));
  const media = listing?.mediaItems?.[0];
  if (!media || media.type !== "video") return sendJson(res, 404, { ok: false, message: "商品不存在或不可见" });
  const posterUrl = await generateVideoPoster(media.url);
  if (!posterUrl) return sendJson(res, 503, { ok: false, message: "视频封面暂时无法生成，请稍后重试" });
  // Re-read after decoding so concurrent edits/deletions are not overwritten.
  const latest = readDatabase();
  const current = latest.marketListings?.find(item => item.id === listing.id);
  if (!publicMarketListings(latest, user).some(item => item.id === listing.id) || current?.mediaItems?.[0]?.url !== media.url) {
    return sendJson(res, 409, { ok: false, message: "商品已更新，请刷新后重试" });
  }
  current.mediaItems[0].posterUrl = posterUrl;
  writeDatabase(latest);
  return sendJson(res, 200, { ok: true, posterUrl });
}

async function handleMarketSellerPhone(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "仅管理员可查看卖家手机号" });
  const listing = (db.marketListings || []).find(item => item.id === String(body.listingId || ""));
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在或已删除" });
  res.setHeader("Cache-Control", "no-store");
  return sendJson(res, 200, { ok: true, sellerPhone: String(listing.sellerPhoneRaw || "") });
}

async function handleMarketList(req, res) {
  const body = await readJson(req);
  if (!marketReadBudget.take("list:ip:" + requestAddress(req, TRUST_LOCAL_PROXY), 480, 60000)) return rateLimited(res);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  if (!marketReadBudget.take("list:account:" + user.phone, 60, 60000)) return rateLimited(res);
  if (body.all === true && !marketReadBudget.take("list:legacy:" + user.phone, 20, 60000)) return rateLimited(res);
  const requestedLimit = Number(body.limit);
  const pageLimit = Math.min(24, Math.max(1, Number.isFinite(requestedLimit) && requestedLimit ? Math.floor(requestedLimit) : 8));
  let accountData = null;
  let changed = autoOfflineStaleMarketListings(db);
  if (autoOfflineRestrictedMarketListings(db)) changed = true;
  let repairBackup = false;
  if (user) {
    user.data = normalizeAccountData(user.data || {});
    (Array.isArray(db.marketListings) ? db.marketListings : [])
      .filter(item => item.sellerPhoneRaw === user.phone && item.status === "sold")
      .forEach(listing => {
        const records = user.data.ledgerRecords || [];
        const linked = records.find(item => item.marketListingId === listing.id)
          || (listing.turtleId ? records.find(item => item.type === "sold" && item.turtleId === listing.turtleId) : null);
        if (linked) return;
        if (!repairBackup) {
          try { createAccountRecoverySnapshot(user, "before-market-ledger-repair"); }
          catch (error) {
            console.error("集市账本修复前备份失败：", error.name);
            return;
          }
          repairBackup = true;
        }
        syncMarketListingToLedger(user, listing, "sold");
        changed = true;
      });
    if (changed) {
      user.updatedAt = new Date().toISOString();
      writeDatabase(db);
      accountData = normalizeAccountData(user.data || {});
    }
  }
  if (changed && !user) writeDatabase(db);
  const keyword = marketInquiry.parse(body.keyword) || trimPublicText(body.keyword, 80).toLowerCase();
  const stage = ["hatchling", "juvenile", "adult"].includes(body.stage) ? body.stage : "all";
  const regionCities = [...new Set((Array.isArray(body.regionCities) ? body.regionCities : [])
    .map(city => trimPublicText(city, 24))
    .filter(Boolean))].slice(0, 60);
  const requestedSavedIds = [...new Set((Array.isArray(body.savedListingIds) ? body.savedListingIds : [])
    .map(id => trimPublicText(id, 100))
    .filter(Boolean))].slice(0, 500);
  const visibleListings = publicMarketListings(db, user);
  const allListings = visibleListings.filter(item => {
    if (marketInquiry.parse(keyword)) return marketInquiry.matches(item, keyword);
    if (stage !== "all" && item.stage !== stage) return false;
    if (regionCities.length && !regionCities.includes(String(item.city || "").trim())) return false;
    if (!keyword) return true;
    return `${item.title || ""} ${item.speciesName || ""} ${item.city || ""}`.toLowerCase().includes(keyword);
  });
  const requestedOffset = Number(body.offset);
  const offset = Number.isSafeInteger(requestedOffset) ? Math.max(0, requestedOffset) : 0;
  const ranked = body.rankingVersion === 1
    ? marketRankPage({ listings: visibleListings, body: { ...body, offset, limit: pageLimit }, owner: user.phone, account: user.data || {} })
    : null;
  const limit = body.all === true ? 200 : pageLimit;
  const listings = ranked ? ranked.listings : allListings.slice(offset, offset + limit);
  const savedIds = user ? new Set([
    ...(Array.isArray(user.data?.marketHistoryIds) ? user.data.marketHistoryIds : []),
    ...(Array.isArray(user.data?.marketFavoriteIds) ? user.data.marketFavoriteIds : [])
  ].map(String)) : new Set();
  const savedListings = requestedSavedIds.length && savedIds.size
    ? (Array.isArray(db.marketListings) ? db.marketListings : [])
      .filter(item => requestedSavedIds.includes(String(item.id || "")) && savedIds.has(String(item.id || "")))
      .map(item => marketListingView(db, item, user))
    : [];
  // The open detail is prioritised so older pages in a long feed also get derivatives.
  if (body.mediaVariantsVersion === 1) {
    const deliveryListings = [...listings, ...savedListings].sort((a,b) => Number(b.id === body.deliveryListingId) - Number(a.id === body.deliveryListingId));
    deliveryListings.forEach((listing,index) => attachMarketDeliveryMedia(listing, index < 40));
  }
  // Return the feed before a cold media decode or upload finishes. Modern
  // clients already queued these derivatives above; legacy clients request
  // only the thumbnail field. Both use the same bounded, deduplicated queue.
  if (body.thumbnails === true && body.mediaVariantsVersion !== 1) {
    listings.slice(0, 20).forEach(listing => {
      const media = listing.mediaItems?.[0];
      const source = media?.type === "video" ? media.posterUrl : media?.url || listing.photoUrl;
      if (!source || media?.thumbnailUrl) return;
      const thumbnailUrl = mediaVariants.get(source)?.thumbnailUrl;
      if (thumbnailUrl && media) media.thumbnailUrl = thumbnailUrl;
      else void mediaVariants.ensure(source);
    });
  }
  const nextOffset = offset + listings.length;
  return sendJson(res, 200, {
    ok: true,
    listings,
    savedListings,
    hasMore: nextOffset < allListings.length,
    nextOffset,
    total: allListings.length,
    ...(ranked || {}),
    myListings: ownMarketListings(db, user),
    accountData
  });
}

function attachMarketDeliveryMedia(listing, queue = true) {
  const mediaItems = listing.mediaItems?.length ? listing.mediaItems : (listing.photoUrl ? [{ url: listing.photoUrl, type: "image" }] : []);
  for (const media of mediaItems) {
    const variants = mediaVariants.get(media.url);
    if (variants) Object.assign(media, variants);
    else if (queue) void mediaVariants.ensure(media.url);
  }
  listing.mediaItems = mediaItems;
  return listing;
}

async function handleMarketPublicDetail(req, res) {
  const body = await readJson(req);
  if (!marketReadBudget.take("detail:ip:" + requestAddress(req, TRUST_LOCAL_PROXY), 240, 60000)) return rateLimited(res);
  const db = readDatabase();
  const viewer = optionalReviewUser(db, body);
  const listingId = trimPublicText(body.listingId, 100);
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : [])
    .find(item => item.id === listingId && (item.status || "active") === "active");
  if (!listing || Date.parse(marketAvailabilityMeta(listing).expiresAt) <= Date.now() ||
    isMarketProhibitedSpecies(listing.speciesCode, listing.speciesName)) {
    return sendJson(res, 404, { ok: false, message: "商品已下架或不存在" });
  }
  const seller = db.users?.[listing.sellerPhoneRaw] || null;
  if (viewer && seller && usersBlockEachOther(viewer, seller)) {
    return sendJson(res, 403, { ok: false, message: "该商品当前不可查看" });
  }
  const result = marketListingView(db, listing, viewer);
  if (body.mediaVariantsVersion === 1) attachMarketDeliveryMedia(result, Boolean(viewer));
  return sendJson(res, 200, { ok: true, listing: result });
}

async function handleMarketCreate(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  // The app sends one stable id for a publish attempt.  A slow connection can
  // lose the response after this handler has written the listing; returning
  // the original listing for a retry prevents duplicate products.
  const submissionId = trimPublicText(body.submissionId, 96);
  if (submissionId) {
    const existing = (Array.isArray(db.marketListings) ? db.marketListings : [])
      .find(item => item.sellerPhoneRaw === user.phone && item.submissionId === submissionId);
    if (existing) {
      return sendJson(res, 200, {
        ok: true,
        duplicate: true,
        listings: publicMarketListings(db, user),
        myListings: ownMarketListings(db, user)
      });
    }
  }
  const title = trimPublicText(body.title, 40);
  const species = resolveMarketSpecies(body.speciesCode, body.speciesName);
  if (!species) return sendJson(res, 400, { ok: false, message: "请从品种库中选择品种" });
  if (isMarketProhibitedSpecies(species.code, species.name)) return sendJson(res, 400, { ok: false, message: marketSpeciesRestrictionMessage() });
  const speciesName = species.name;
  const mediaItems = (Array.isArray(body.mediaItems) ? body.mediaItems : [])
    .slice(0, 9)
    .map(media => ({
      url: validatedMediaUrl(media?.url),
      posterUrl: validatedMediaUrl(media?.posterUrl || media?.poster),
      type: media?.type === "video" ? "video" : "image"
    }))
    .filter(media => media.url);
  const price = Number(body.price || 0);
  if (!title || !speciesName || !Number.isFinite(price) || price < 0) return sendJson(res, 400, { ok: false, message: "请填写正确的标题、品种和价格" });
  const location = verifiedMarketLocation(body, user);
  if (!location) return sendJson(res, 400, { ok: false, message: "龟集市必须获取当前位置城市。请在系统设置中允许位置访问后重新定位。" });
  if (rejectObjectionableContent(res, title, body.description, body.city, body.delivery)) return;
  const listing = {
    id: crypto.randomUUID(),
    submissionId,
    turtleId: trimPublicText(body.turtleId, 100),
    title,
    speciesCode: species.code,
    speciesName,
    stage: ["hatchling", "juvenile", "adult"].includes(body.stage) ? body.stage : "hatchling",
    gender: ["公", "母", "未知"].includes(body.gender) ? body.gender : "未知",
    weight: trimPublicText(body.weight, 20),
    shellLength: trimPublicText(body.shellLength, 20),
    price,
    negotiable: Boolean(body.negotiable),
    city: location.city,
    delivery: ["可快递", "仅自提", "可面交"].includes(body.delivery) ? body.delivery : "双方协商",
    description: trimPublicText(body.description, 600),
    photoUrl: mediaItems[0]?.url || validatedMediaUrl(body.photoUrl),
    mediaItems,
    impressionCount: 0,
    viewCount: 0,
    wantedPhones: [],
    status: "active",
    sellerPhoneRaw: user.phone,
    sellerName: user.accountName || maskPhone(user.phone),
    sellerAvatar: user.accountAvatar || "",
    createdAt: new Date().toISOString(),
    refreshedAt: new Date().toISOString(),
    confirmedAt: new Date().toISOString(),
    offlineAt: "",
    offlineReason: ""
  };
  listing.marketAlertPublishedAt = listing.createdAt;
  db.marketListings = [listing, ...(Array.isArray(db.marketListings) ? db.marketListings : [])];
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, listings: publicMarketListings(db, user), myListings: ownMarketListings(db, user) });
}

function marketRecordDate() {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(item => [item.type, item.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function marketLedgerPhoto(listing) {
  const mediaItems = Array.isArray(listing.mediaItems) ? listing.mediaItems : [];
  const image = mediaItems.find(item => item?.type !== "video" && item?.url)?.url;
  return image || (!mediaItems.length ? (listing.photoUrl || "") : "");
}

function marketLedgerSnapshot(listing, turtle = null) {
  if (turtle) return { ...turtle };
  return {
    id: listing.turtleId || "",
    code: listing.title || listing.speciesName || "龟集市商品",
    speciesCode: listing.speciesCode || "",
    speciesName: listing.speciesName || "未填写品种",
    gender: listing.gender || "未知",
    weight: listing.weight || "",
    carapaceLength: listing.shellLength || "",
    status: "已转让",
    health: "",
    source: "龟集市",
    price: Number(listing.price || 0),
    photo: marketLedgerPhoto(listing),
    createdAt: listing.createdAt || new Date().toISOString(),
    measureHistory: []
  };
}

function syncMarketListingToLedger(owner, listing, status) {
  owner.data = normalizeAccountData(owner.data || {});
  const records = Array.isArray(owner.data.ledgerRecords) ? owner.data.ledgerRecords : [];
  const turtles = Array.isArray(owner.data.turtles) ? owner.data.turtles : [];
  const soldPriceValue = Number(listing.soldPrice);
  const soldPrice = Number.isFinite(soldPriceValue) && soldPriceValue >= 0 ? soldPriceValue : Number(listing.price || 0);
  const saleMethod = MARKET_SALE_METHODS.includes(listing.saleMethod) ? listing.saleMethod : "未填写";
  const linkedTurtle = listing.turtleId ? turtles.find(item => item.id === listing.turtleId) : null;
  const linkedRecord = records.find(item => item.marketListingId === listing.id)
    || (listing.turtleId ? records.find(item => item.type === "sold" && item.turtleId === listing.turtleId) : null);

  if (status === "sold") {
    let record = linkedRecord;
    if (!record) {
      const snapshot = marketLedgerSnapshot(listing, linkedTurtle);
      record = {
        id: listing.ledgerRecordId || crypto.randomUUID(),
        type: "sold",
        turtleId: listing.turtleId || "",
        title: linkedTurtle
          ? `${linkedTurtle.code || "未命名"} · ${linkedTurtle.speciesName || "未填写品种"}`
          : (listing.title || listing.speciesName || "龟集市商品"),
        amount: soldPrice,
        recordDate: marketRecordDate(),
        weight: listing.weight || linkedTurtle?.weight || "",
        carapaceLength: listing.shellLength || linkedTurtle?.carapaceLength || "",
        carapaceWidth: linkedTurtle?.carapaceWidth || "",
        shellHeight: linkedTurtle?.shellHeight || "",
        plastronLength: linkedTurtle?.plastronLength || "",
        note: `成交方式：${saleMethod === "壳友手账成交" ? "龟友手账成交" : saleMethod}；由龟集市标记已售自动生成`,
        saleMethod,
        photo: marketLedgerPhoto(listing) || linkedTurtle?.photo || "",
        turtleSnapshot: snapshot,
        marketListingId: listing.id,
        autoMarketRecord: true,
        createdAt: new Date().toISOString()
      };
      owner.data.ledgerRecords = [record, ...records];
    } else {
      if (!record.marketListingId) record.marketListingId = listing.id;
      if (record.autoMarketRecord) {
        record.amount = soldPrice;
        record.saleMethod = saleMethod;
        record.note = `成交方式：${saleMethod === "壳友手账成交" ? "龟友手账成交" : saleMethod}；由龟集市标记已售自动生成`;
      }
    }
    listing.ledgerRecordId = record.id;
    if (listing.turtleId && linkedTurtle) {
      owner.data.turtles = turtles.filter(item => item.id !== listing.turtleId);
    }
    owner.data.activityLogs = [{
      id: crypto.randomUUID(),
      text: `龟集市已售自动记账：${record.title}，${saleMethod === "壳友手账成交" ? "龟友手账成交" : saleMethod}，成交价 ${Number(record.amount || 0).toFixed(2)} 元`,
      type: "账本",
      createdAt: new Date().toISOString()
    }, ...(owner.data.activityLogs || [])];
    return record;
  }

  const autoRecord = records.find(item => item.marketListingId === listing.id && item.autoMarketRecord);
  if (autoRecord) {
    owner.data.ledgerRecords = records.filter(item => item.id !== autoRecord.id);
    const snapshot = autoRecord.turtleSnapshot;
    if (listing.turtleId && snapshot && !turtles.some(item => item.id === listing.turtleId)) {
      owner.data.turtles = [{ ...snapshot }, ...turtles];
    }
  }
  owner.data.activityLogs = [{
    id: crypto.randomUUID(),
    text: `龟集市恢复在售：${listing.title || listing.speciesName || "商品"}`,
    type: "账本",
    createdAt: new Date().toISOString()
  }, ...(owner.data.activityLogs || [])];
  return null;
}

async function handleMarketConfirm(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : []).find(item => item.id === String(body.listingId || ""));
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在" });
  if (listing.sellerPhoneRaw !== user.phone && !isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "只能确认自己的商品" });
  if (listing.status === "sold") return sendJson(res, 400, { ok: false, message: "已售商品不能确认在售" });
  if (listing.status === "inactive" && !["stale", "manual"].includes(listing.offlineReason)) {
    return sendJson(res, 400, { ok: false, message: "该商品暂不能重新上架，请联系管理员处理" });
  }
  if (isMarketProhibitedSpecies(listing.speciesCode, listing.speciesName)) return sendJson(res, 400, { ok: false, message: marketSpeciesRestrictionMessage() });
  listing.status = "active";
  listing.confirmedAt = new Date().toISOString();
  listing.offlineAt = "";
  listing.offlineReason = "";
  // Confirmation changes availability only; ranking and the 24-hour refresh quota stay untouched.
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, listings: publicMarketListings(db, user), myListings: ownMarketListings(db, user) });
}

async function handleMarketRefresh(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : []).find(item => item.id === String(body.listingId || ""));
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在" });
  if (listing.sellerPhoneRaw !== user.phone && !isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "只能刷新自己的商品" });
  if (listing.status === "sold") return sendJson(res, 400, { ok: false, message: "已售商品不能刷新" });
  const lastRefresh = Date.parse(listing.manualRefreshedAt || "");
  const remaining = MARKET_MANUAL_REFRESH_INTERVAL_MS - (Date.now() - lastRefresh);
  if (Number.isFinite(lastRefresh) && remaining > 0) return sendJson(res, 429, { ok: false, message: `每个商品每天仅可刷新一次，请 ${Math.ceil(remaining / 3600000)} 小时后再试` });
  if (isMarketProhibitedSpecies(listing.speciesCode, listing.speciesName)) return sendJson(res, 400, { ok: false, message: marketSpeciesRestrictionMessage() });
  listing.status = "active";
  listing.refreshedAt = new Date().toISOString();
  listing.manualRefreshedAt = listing.refreshedAt;
  listing.confirmedAt = listing.refreshedAt;
  listing.offlineAt = "";
  listing.offlineReason = "";
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, listings: publicMarketListings(db, user), myListings: ownMarketListings(db, user), refreshedAt: listing.refreshedAt });
}

async function handleMarketOffline(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : []).find(item => item.id === String(body.listingId || ""));
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在" });
  if (listing.sellerPhoneRaw !== user.phone && !isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "只能下架自己的商品" });
  if (listing.status === "sold") return sendJson(res, 400, { ok: false, message: "已售商品不能下架" });
  listing.status = "inactive";
  listing.offlineReason = "manual";
  listing.offlineAt = new Date().toISOString();
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, listings: publicMarketListings(db, user), myListings: ownMarketListings(db, user) });
}

async function handleMarketUpdate(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : []).find(item => item.id === String(body.listingId || ""));
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在" });
  if (listing.sellerPhoneRaw !== user.phone && !isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "只能编辑自己的商品" });
  if (listing.status === "sold") return sendJson(res, 400, { ok: false, message: "已售商品不能编辑" });
  const title = trimPublicText(body.title, 40);
  const species = resolveMarketSpecies(body.speciesCode, body.speciesName);
  if (!species) return sendJson(res, 400, { ok: false, message: "请从品种库中选择品种" });
  if (isMarketProhibitedSpecies(species.code, species.name)) return sendJson(res, 400, { ok: false, message: marketSpeciesRestrictionMessage() });
  const speciesName = species.name;
  const price = Number(body.price || 0);
  const mediaItems = (Array.isArray(body.mediaItems) ? body.mediaItems : [])
    .slice(0, 9)
    .map(media => ({
      url: validatedMediaUrl(media?.url),
      posterUrl: validatedMediaUrl(media?.posterUrl || media?.poster),
      type: media?.type === "video" ? "video" : "image"
    }))
    .filter(media => media.url);
  if (!title || !speciesName || !Number.isFinite(price) || price < 0 || !mediaItems.length) {
    return sendJson(res, 400, { ok: false, message: "请填写正确的商品信息并保留至少一项实拍媒体" });
  }
  const location = verifiedMarketLocation(body, user);
  if (!location) return sendJson(res, 400, { ok: false, message: "龟集市必须获取当前位置城市。请在系统设置中允许位置访问后重新定位。" });
  if (rejectObjectionableContent(res, title, body.description, body.city, body.delivery)) return;
  Object.assign(listing, {
    turtleId: trimPublicText(body.turtleId, 100),
    title,
    speciesCode: species.code,
    speciesName,
    stage: ["hatchling", "juvenile", "adult"].includes(body.stage) ? body.stage : "hatchling",
    gender: ["公", "母", "未知"].includes(body.gender) ? body.gender : "未知",
    weight: trimPublicText(body.weight, 20),
    shellLength: trimPublicText(body.shellLength, 20),
    price,
    negotiable: Boolean(body.negotiable),
    city: location.city,
    delivery: ["可快递", "仅自提", "可面交"].includes(body.delivery) ? body.delivery : "双方协商",
    description: trimPublicText(body.description, 600),
    photoUrl: mediaItems[0].url,
    mediaItems,
    status: "active",
    refreshedAt: new Date().toISOString(),
    confirmedAt: new Date().toISOString(),
    offlineAt: "",
    offlineReason: ""
  });
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, listings: publicMarketListings(db, user), myListings: ownMarketListings(db, user) });
}

async function handleMarketStatus(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : []).find(item => item.id === String(body.listingId || ""));
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在" });
  if (listing.sellerPhoneRaw !== user.phone && !isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "只能修改自己的商品" });
  const status = body.status === "sold" ? "sold" : "active";
  const saleMethod = trimPublicText(body.saleMethod, 20);
  const salePrice = Number(body.salePrice);
  if (status === "sold" && !MARKET_SALE_METHODS.includes(saleMethod)) {
    return sendJson(res, 400, { ok: false, message: "请选择成交方式" });
  }
  if (status === "sold" && (!Number.isFinite(salePrice) || salePrice < 0)) {
    return sendJson(res, 400, { ok: false, message: "请填写正确的成交价格" });
  }
  if (status === "active" && isMarketProhibitedSpecies(listing.speciesCode, listing.speciesName)) {
    return sendJson(res, 400, { ok: false, message: marketSpeciesRestrictionMessage() });
  }
  const previousStatus = listing.status === "sold" ? "sold" : "active";
  const owner = db.users?.[listing.sellerPhoneRaw] || (listing.sellerPhoneRaw === user.phone ? user : null);
  if (owner && previousStatus !== status && listing.turtleId) {
    try { createAccountRecoverySnapshot(owner, "before-market-status-change"); }
    catch (error) {
      console.error("集市档案变更前备份失败：", error.name);
      return sendJson(res, 503, { ok: false, message: "恢复备份暂不可用，商品和档案状态已保留，请稍后重试" });
    }
  }
  listing.status = status;
  if (status === "sold") {
    listing.saleMethod = saleMethod;
    listing.soldPrice = salePrice;
    listing.soldAt = new Date().toISOString();
  } else {
    listing.saleMethod = "";
    listing.soldPrice = "";
    listing.soldAt = "";
    listing.refreshedAt = new Date().toISOString();
    listing.confirmedAt = listing.refreshedAt;
    listing.offlineAt = "";
    listing.offlineReason = "";
  }
  let ledgerRecord = null;
  if (owner && previousStatus !== status) {
    ledgerRecord = syncMarketListingToLedger(owner, listing, status);
    owner.updatedAt = new Date().toISOString();
  }
  writeDatabase(db);
  return sendJson(res, 200, {
    ok: true,
    listings: publicMarketListings(db, user),
    myListings: ownMarketListings(db, user),
    ledgerRecord,
    accountData: owner?.phone === user.phone ? normalizeAccountData(owner.data || {}) : null
  });
}

async function handleMarketMetric(req, res, kind) {
  const body = await readJson(req);
  const db = readDatabase();
  const viewer = requireReviewUser(db, body, res);
  if (!viewer) return;
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : [])
    .find(item => item.id === String(body.listingId || ""));
  if (!listing || (listing.status || "active") !== "active" || Date.parse(marketAvailabilityMeta(listing).expiresAt) <= Date.now() ||
      isMarketProhibitedSpecies(listing.speciesCode, listing.speciesName) ||
      (db.users?.[listing.sellerPhoneRaw] && usersBlockEachOther(viewer, db.users[listing.sellerPhoneRaw]))) {
    return sendJson(res, 404, { ok: false, message: "商品不存在或不可见" });
  }
  if (!isAdminUser(viewer) && listing.sellerPhoneRaw !== viewer.phone) {
    if (!marketReadBudget.take("metrics:" + viewer.phone, 180, 60000)) return rateLimited(res);
    if (marketMetricBudget.take(JSON.stringify([kind, viewer.phone, listing.id]), 1, 30 * 60000)) {
      const field = kind === "views" ? "viewCount" : "impressionCount";
      listing[field] = Math.max(0, Number(listing[field] || 0)) + 1;
      incrementAnalyticsMarketMetric(db, kind);
      writeDatabase(db);
    }
  }
  return sendJson(res, 200, {
    ok: true,
    listingId: listing.id,
    impressionCount: Math.max(0, Number(listing.impressionCount || 0)),
    viewCount: Math.max(0, Number(listing.viewCount || 0)),
    wantCount: marketWantCount(listing)
  });
}

async function handleMarketWant(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : [])
    .find(item => item.id === String(body.listingId || ""));
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在" });
  listing.wantedPhones = Array.isArray(listing.wantedPhones) ? listing.wantedPhones : [];
  if (!isAdminUser(user) && listing.sellerPhoneRaw !== user.phone && !listing.wantedPhones.includes(user.phone)) {
    listing.wantedPhones.push(user.phone);
    incrementAnalyticsMarketMetric(db, "wants");
    writeDatabase(db);
  }
  return sendJson(res, 200, {
    ok: true,
    listingId: listing.id,
    impressionCount: Math.max(0, Number(listing.impressionCount || 0)),
    viewCount: Math.max(0, Number(listing.viewCount || 0)),
    wantCount: marketWantCount(listing)
  });
}

async function handleMarketDelete(req, res) {
  const body = await readJson(req);
  const db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  const listingId = String(body.listingId || "");
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : []).find(item => item.id === listingId);
  if (!listing) return sendJson(res, 404, { ok: false, message: "商品不存在" });
  if (listing.sellerPhoneRaw !== user.phone && !isAdminUser(user)) return sendJson(res, 403, { ok: false, message: "只能删除自己的商品" });
  db.marketListings = db.marketListings.filter(item => item.id !== listingId);
  writeDatabase(db);
  return sendJson(res, 200, { ok: true, listings: publicMarketListings(db, user) });
}

function escapeShareMeta(value) {
  return String(value || "").replace(/[&<>'"]/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;"
  })[char]);
}

function requestPublicOrigin(req) {
  const forwardedProtocol = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const protocol = forwardedProtocol || "https";
  const host = String(req.headers.host || "api.turtleworld.cn").trim();
  return `${protocol}://${host}`;
}

function absoluteShareMediaUrl(source, origin) {
  const value = String(source || "").trim();
  if (!value || value.startsWith("data:")) return "";
  try {
    return new URL(value, origin).toString();
  } catch {
    return "";
  }
}

function decodeTurtleSharePreview(value) {
  const encoded = String(value || "");
  if (!encoded || encoded.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const snapshot = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!snapshot || Array.isArray(snapshot) || typeof snapshot !== "object"
      || typeof snapshot.id !== "string" || !snapshot.id.trim()
      || typeof snapshot.code !== "string" || !snapshot.code.trim()) return null;
    return snapshot;
  } catch { return null; }
}

function turtleSharePageHtml(req, url, content) {
  const encoded = url.searchParams.get("turtle");
  const snapshot = decodeTurtleSharePreview(encoded);
  // No account/database lookup is needed: these links already carry a public
  // snapshot. Unknown fields (including purchase price and owner details) are
  // never promoted into the title, description, or thumbnail.
  if (!snapshot) return null;
  const publicText = (value, maxLength) => typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLength) : "";
  const missing = value => !value || /^(?:-|未知|未填写|品种未填写|未命名龟龟|未关联)$/.test(value);
  const measurement = value => {
    if ((typeof value !== "number" && typeof value !== "string") || !String(value).trim()) return "";
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? String(number) : "";
  };
  const code = publicText(snapshot.code, 40);
  const species = publicText(snapshot.speciesName, 50);
  const gender = ["公", "母"].includes(snapshot.gender) ? snapshot.gender : "";
  const weight = measurement(snapshot.weight);
  const length = measurement(snapshot.carapaceLength);
  const info = [missing(code) ? "" : code, missing(species) || species === code ? "" : species,
    gender, weight ? `${weight}g` : "", length ? `背甲 ${length}cm` : ""].filter(Boolean);
  const title = "龟友手账";
  const description = info.join(" · ") || "查看乌龟的成长档案";
  let origin;
  try {
    const candidate = new URL(requestPublicOrigin(req));
    origin = ["https:", "http:"].includes(candidate.protocol) && !candidate.username && !candidate.password
      ? candidate.origin : "https://api.turtleworld.cn";
  } catch { origin = "https://api.turtleworld.cn"; }
  let imageUrl = "";
  if (typeof snapshot.photo === "string" && snapshot.photo.trim() && snapshot.photo.length <= 4096) {
    try {
      const photo = new URL(snapshot.photo, origin);
      if (["https:", "http:"].includes(photo.protocol) && !photo.username && !photo.password) imageUrl = photo.toString();
    } catch {}
  }
  const canonicalUrl = new URL(url.pathname || "/", origin);
  canonicalUrl.searchParams.set("turtle", encoded);
  const metadata = [
    `<meta name="description" content="${escapeShareMeta(description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="龟友手账">`,
    `<meta property="og:title" content="龟友手账">`,
    `<meta property="og:description" content="${escapeShareMeta(description)}">`,
    `<meta property="og:url" content="${escapeShareMeta(canonicalUrl.toString())}">`,
    imageUrl ? `<meta property="og:image" content="${escapeShareMeta(imageUrl)}">` : "",
    imageUrl.startsWith("https:") ? `<meta property="og:image:secure_url" content="${escapeShareMeta(imageUrl)}">` : "",
    imageUrl ? `<meta property="og:image:alt" content="${escapeShareMeta(description)}">` : "",
    imageUrl ? `<link rel="image_src" href="${escapeShareMeta(imageUrl)}">` : "",
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="龟友手账">`,
    `<meta name="twitter:description" content="${escapeShareMeta(description)}">`,
    imageUrl ? `<meta name="twitter:image" content="${escapeShareMeta(imageUrl)}">` : ""
  ].filter(Boolean).join("\n    ");
  return Buffer.from(String(content)
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`)
    .replace(/<\/head>/i, `    ${metadata}\n  </head>`), "utf8");
}

function marketSharePageHtml(req, url, content) {
  const listingId = trimPublicText(url.searchParams.get("market"), 100);
  if (!listingId) return content;
  const db = readDatabase();
  const listing = (Array.isArray(db.marketListings) ? db.marketListings : [])
    .find(item => item.id === listingId && (item.status || "active") === "active");
  if (!listing) return content;
  const publicListing = marketListingView(db, listing, null);
  const origin = requestPublicOrigin(req);
  const firstImage = publicListing.mediaItems.find(item => item.type !== "video" && item.url)?.url
    || publicListing.photoUrl
    || publicListing.mediaItems[0]?.posterUrl
    || publicListing.mediaItems[0]?.url
    || "";
  const imageUrl = absoluteShareMediaUrl(firstImage, origin);
  const productTitle = String(publicListing.title || `${publicListing.speciesName || "乌龟"}诚意出售`).trim();
  const title = `龟友手账｜${productTitle}`;
  const description = `${publicListing.speciesName || "龟集市商品"}${publicListing.price ? ` · ¥${Number(publicListing.price).toFixed(2)}` : ""}${publicListing.city ? ` · ${publicListing.city}` : ""}`;
  const canonicalUrl = new URL(url.pathname || "/", origin);
  canonicalUrl.searchParams.set("market", listingId);
  const metadata = [
    `<meta name="description" content="${escapeShareMeta(description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="龟友手账">`,
    `<meta property="og:title" content="${escapeShareMeta(title)}">`,
    `<meta property="og:description" content="${escapeShareMeta(description)}">`,
    `<meta property="og:url" content="${escapeShareMeta(canonicalUrl.toString())}">`,
    imageUrl ? `<meta property="og:image" content="${escapeShareMeta(imageUrl)}">` : "",
    imageUrl ? `<meta property="og:image:secure_url" content="${escapeShareMeta(imageUrl)}">` : "",
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeShareMeta(title)}">`,
    `<meta name="twitter:description" content="${escapeShareMeta(description)}">`,
    imageUrl ? `<meta name="twitter:image" content="${escapeShareMeta(imageUrl)}">` : ""
  ].filter(Boolean).join("\n    ");
  return Buffer.from(String(content)
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeShareMeta(title)}</title>`)
    .replace(/<\/head>/i, `    ${metadata}\n  </head>`), "utf8");
}

const PUBLIC_WEB_FILES = new Set([
  '/index.html', '/official.html', '/privacy.html', '/terms.html', '/support.html',
  '/app.js', '/config.js', '/species-data.js', '/styles.css', '/chat-tools.css', '/dark-surface-audit.css',
  '/apple-app-site-association', '/.well-known/apple-app-site-association', '/favicon.ico', '/robots.txt'
]);

function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname); }
  catch { res.writeHead(400); res.end('Bad request'); return; }
  const publicAsset = pathname.startsWith('/assets/')
    && !pathname.includes('\\') && !pathname.includes('\0')
    && pathname.split('/').slice(2).every(part => part && !part.startsWith('.'));
  // The project also contains credentials, backups and Git metadata. A path
  // being inside STATIC_ROOT is not permission to publish it. Existing iOS
  // clients only need these web files, bundled assets and /uploads (handled
  // separately above); no account or storage format changes are involved.
  if (!PUBLIC_WEB_FILES.has(pathname) && !publicAsset) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  const target = path.resolve(STATIC_ROOT, `.${pathname}`);
  fs.realpath(target, (resolveError, resolvedTarget) => {
    if (resolveError) { res.writeHead(404); res.end('Not found'); return; }
    const allowedRoot = publicAsset ? path.join(STATIC_ROOT, 'assets') : STATIC_ROOT;
    const relative = path.relative(allowedRoot, resolvedTarget);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)
      || (!publicAsset && resolvedTarget !== target)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    fs.readFile(resolvedTarget, (error, content) => {
      if (error) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(target).toLowerCase();
      const isAppleAppSiteAssociation = pathname === "/apple-app-site-association"
        || pathname === "/.well-known/apple-app-site-association";
      const contentType = isAppleAppSiteAssociation
        ? "application/json"
        : (mimeTypes[ext] || "application/octet-stream");
      const pageContent = pathname === "/index.html"
        ? turtleSharePageHtml(req, url, content) || marketSharePageHtml(req, url, content) : content;
      // Shared product links are usually opened in the WeChat in-app browser.
      // It can retain app.js/styles.css for a long time, even after a listing
      // link points at a freshly deployed server.  The page shell and its
      // executable assets must therefore revalidate on every visit; otherwise
      // users keep an older gallery implementation and later listing photos
      // appear blank until they open a preview.
      const shouldRevalidate = pathname === "/index.html"
        || /\.(?:js|css)$/i.test(pathname);
      res.writeHead(200, {
        "Content-Type": contentType,
        ...((isAppleAppSiteAssociation || shouldRevalidate) ? {
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache",
          "Expires": "0"
        } : {})
      });
      res.end(pageContent);
    });
  });
}

function handleAppVersion(req, res) {
  res.setHeader("Cache-Control", "no-store");
  return sendJson(res, 200, appUpdatePolicy(req));
}

function serveUpload(req, res, url) {
  const pathname = decodeURIComponent(url.pathname).replace(/^\/uploads\/?/, "");
  const target = path.resolve(UPLOAD_DIR, pathname);
  const relative = path.relative(UPLOAD_DIR, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.stat(target, (error, stats) => {
    if (error || !stats.isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const contentType = mimeTypes[ext] || "application/octet-stream";
    const cacheControl = [".html", ".js", ".css", ".json"].includes(ext)
      ? "no-cache"
      : "public, max-age=31536000, immutable";
    const headers = {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Range",
      "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range",
      "Accept-Ranges": "bytes"
    };
    const fileSize = stats.size;
    const range = String(req.headers.range || "").match(/^bytes=(\d*)-(\d*)$/i);
    if (range && fileSize > 0) {
      const suffix = !range[1];
      const suffixLength = Number(range[2]);
      let start = suffix ? Math.max(0, fileSize - suffixLength) : Number(range[1]);
      let end = suffix || !range[2] ? fileSize - 1 : Number(range[2]);
      if (suffix && (!Number.isSafeInteger(suffixLength) || suffixLength <= 0)) start = fileSize;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= fileSize || end < start) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${fileSize}` });
        res.end();
        return;
      }
      end = Math.min(end, fileSize - 1);
      const length = end - start + 1;
      res.writeHead(206, {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Content-Length": length
      });
      if (req.method === "HEAD") return res.end();
      const stream = fs.createReadStream(target, { start, end });
      stream.on("error", () => res.destroy());
      stream.pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, "Content-Length": fileSize });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(target);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  });
}

const teamService = createTeamService({ read: readDatabase, write: writeDatabase, authenticate, normalize: normalizeAccountData });
const applePurchases = createApplePurchases({ read: readDatabase, write: writeDatabase, authenticate });
const alipayPurchases = createAlipayPurchases({ read: readDatabase, write: writeDatabase, authenticate });
async function handleAlipayNotification(req, res) {
  try {
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/x-www-form-urlencoded')) throw Error('Invalid content type');
    const chunks = []; let bytes = 0;
    for await (const chunk of req) { bytes += chunk.length; if (bytes > 65536) throw Error('Notification too large'); chunks.push(chunk); }
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8')), data = Object.create(null);
    for (const [key, value] of form) { if (Object.hasOwn(data, key)) throw Error('Duplicate notification field'); data[key] = value; }
    await alipayPurchases.notification(data);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('success');
  } catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('failure'); }
}
const teamRequestTimes = new Map();
async function handleTeamRequest(req, res, pathname) {
  const body = await readJson(req);
  const actor = pathname === '/api/apple/notifications' ? null : authenticate(readDatabase(), String(body.phone || '').trim(), body.token);
  if (pathname !== '/api/apple/notifications' && !actor) return sendJson(res, 401, { ok: false, message: '登录已过期，请重新登录' });
  const bucket = `${actor?.phone || req.socket.remoteAddress}:${pathname}`;
  const now = Date.now(), recent = (teamRequestTimes.get(bucket) || []).filter(t => now - t < 60000);
  if (recent.length >= (/apple|alipay/.test(pathname) ? 40 : 180)) return sendJson(res, 429, { ok: false, message: '操作较频繁，请稍后重试' });
  recent.push(now); teamRequestTimes.set(bucket, recent);
  try {
    if (pathname === '/api/apple/notifications') { await applePurchases.notification(body); return sendJson(res, 200, { ok: true }); }
    const billing = pathname === '/api/apple/purchases' || pathname === '/api/alipay/team/purchases';
    if (billing && body.action === 'prepare') return sendJson(res, 200, { ok: true, configured: false, products: [],
      ...(pathname === '/api/apple/purchases' && actor.appleAppAccountToken ? { appAccountToken: actor.appleAppAccountToken } : {}) });
    if (billing && body.action === 'create') return sendJson(res, 410, { ok: false, message: '团队空间已免费开放，会员购买已停止' });
    const result = pathname === '/api/alipay/team/purchases' ? await alipayPurchases.action(body) : pathname === '/api/apple/purchases' ? await applePurchases.action(body) : await teamService.action(body);
    return sendJson(res, 200, { ok: true, ...result });
  } catch (error) { return sendJson(res, error.status || 500, { ok: false, message: error.status ? error.message : '服务暂时不可用，请重试' }); }
}
setInterval(() => { if (!shuttingDown) applePurchases.refresh().catch(error => console.error('Apple refresh:', error.message)); }, 60000).unref();
setInterval(() => { if (!shuttingDown) alipayPurchases.refresh().catch(() => console.error('Alipay team reconciliation failed')); }, 60000).unref();
setInterval(() => teamRequestTimes.clear(), 60000).unref();
const marketAlertsService = createMarketAlerts({ read: readDatabase, write: writeDatabase, catalog: MARKET_SPECIES_CATALOG,
  allowed: item => !isMarketProhibitedSpecies(item.code, item.name), configured: pushConfigured,
  devices: user => availablePushDevices(user).filter(device => device.marketAlerts === true && (!device.sessionHash || (user.tokens || []).some(token => token.hash === device.sessionHash))),
  canView: (db, item, user) => {
    const seller = db.users[item.sellerPhoneRaw];
    const expires = typeof marketAvailabilityMeta === 'function' ? Date.parse(marketAvailabilityMeta(item).expiresAt) : Date.parse(item.confirmedAt || item.createdAt) + 30 * 86400000;
    return Boolean(seller && !usersBlockEachOther(user, seller) && (!Number.isFinite(expires) || expires > Date.now()));
  }, publicListing: marketListingView, send: sendDeviceNotification, invalidDevice: removeInvalidPushDevice });
async function handleMarketAlertRequest(req, res, action) {
  const body = await readJson(req), db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  try {
    const { changed, ...result } = action === 'preference' ? marketAlertsService.preference(user, body) : marketAlertsService.open(db, user, body);
    if (changed) await writeDatabase(db);
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, { ok: true, ...result });
  } catch (error) {
    if (!error.status) throw error;
    return sendJson(res, error.status, { ok: false, message: error.message });
  }
}
const mediationService = createMediationService({ isAdmin: isAdminUser, audit: recordAdminAudit,
  listingAllowed: item => !isMarketProhibitedSpecies(item.speciesCode, item.speciesName) });
async function handleMediationRequest(req, res, action) {
  const body = await readJson(req), db = readDatabase();
  const user = requireReviewUser(db, body, res);
  if (!user) return;
  try {
    const result = mediationService.run(db, user, action, body);
    const { changed, ...response } = result;
    if (changed) await writeDatabase(db);
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, { ok: true, ...response });
  } catch (error) {
    if (!error.status) throw error;
    return sendJson(res, error.status, { ok: false, message: error.message });
  }
}
const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
  let url;
  try { url = new URL(req.url, `http://${req.headers.host}`); }
  catch { res.writeHead(400); res.end('Bad request'); return; }
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });
  try {
    if (req.method === 'POST' && /^\/api\/mediation\/(create|list|detail|withdraw|update)$/.test(url.pathname)) return await handleMediationRequest(req, res, url.pathname.split('/').at(-1));
    if (req.method === 'POST' && /^\/api\/market\/alerts\/(preference|open)$/.test(url.pathname)) return await handleMarketAlertRequest(req, res, url.pathname.split('/').at(-1));
    if (req.method === 'POST' && url.pathname === '/api/alipay/team/notify') return await handleAlipayNotification(req, res);
    if (req.method === 'POST' && ['/api/team', '/api/apple/purchases', '/api/apple/notifications', '/api/alipay/team/purchases'].includes(url.pathname)) return await handleTeamRequest(req, res, url.pathname);
    if (req.method === "GET" && url.pathname === "/api/app/version") return handleAppVersion(req, res);
    if (req.method === "POST" && url.pathname === "/api/sms/send") return await handleSendSms(req, res);
    if (req.method === "POST" && url.pathname === "/api/sms/verify") return await handleVerifySms(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/register") return await handleRegister(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/login") return await handleLogin(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/password/reset") return await passwordRecovery.reset(req, res, await readJson(req));
    if (req.method === "POST" && url.pathname === "/api/account/logout") return await handleLogout(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/session") return await handleAccountSession(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/load") return await handleLoadAccount(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/species/create") return await handleCreateCustomSpecies(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/save") return await handleSaveAccount(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/growth-record/delete") return await handleDeleteGrowthRecord(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/terms/accept") return await handleAcceptTerms(req, res);
    if (req.method === "POST" && url.pathname === "/api/account/delete") return await handleDeleteAccount(req, res);
    if (req.method === "POST" && url.pathname === "/api/notifications/device/register") return await handlePushDeviceRegister(req, res);
    if (req.method === "POST" && url.pathname === "/api/notifications/device/unregister") return await handlePushDeviceUnregister(req, res);
    if (req.method === "POST" && url.pathname === "/api/notifications/android/device/register") return await handlePushDeviceRegister(req, res);
    if (req.method === "POST" && url.pathname === "/api/notifications/android/device/unregister") return await handlePushDeviceUnregister(req, res);
    if (req.method === "POST" && url.pathname === "/api/notifications/test") return await handlePushNotificationTest(req, res);
    if (req.method === "POST" && url.pathname === "/api/weather/settings") return await handleWeatherReminder(req, res, 'settings');
    if (req.method === "POST" && url.pathname === "/api/weather/locations") return await handleWeatherReminder(req, res, 'locations');
    if (req.method === "POST" && url.pathname === "/api/weather/save") return await handleWeatherReminder(req, res, 'save');
    if (req.method === "POST" && url.pathname === "/api/announcements/list") return await handleSystemAnnouncementList(req, res);
    if (req.method === "POST" && url.pathname === "/api/announcements/create") return await handleSystemAnnouncementCreate(req, res);
    if (req.method === "POST" && url.pathname === "/api/announcements/action") return await handleSystemAnnouncementAction(req, res);
    if (req.method === "POST" && url.pathname === "/api/analytics/visit") return await handleAnalyticsVisit(req, res);
    if (req.method === "POST" && url.pathname === "/api/admin/operations/overview") return await handleAdminOperationsOverview(req, res);
    if (req.method === "POST" && url.pathname === "/api/admin/feedback/action") return await handleAdminFeedbackAction(req, res);
    if (req.method === "POST" && url.pathname === "/api/upload/image") return await handleUploadImage(req, res);
    if (req.method === "POST" && url.pathname === "/api/upload/media") return await handleUploadMedia(req, res);
    if (req.method === "POST" && url.pathname === "/api/reviews/list") return await handleListReviews(req, res);
    if (req.method === "POST" && url.pathname === "/api/reviews/create") return await handleCreateReview(req, res);
    if (req.method === "POST" && url.pathname === "/api/reviews/comment") return await handleCreateReviewComment(req, res);
    if (req.method === "POST" && url.pathname === "/api/reviews/delete") return await handleDeleteReview(req, res);
    if (req.method === "POST" && url.pathname === "/api/reviews/comment/delete") return await handleDeleteReviewComment(req, res);
    if (req.method === "POST" && url.pathname === "/api/feedback/list") return await handleListFeedback(req, res);
    if (req.method === "POST" && url.pathname === "/api/feedback/create") return await handleCreateFeedback(req, res);
    if (req.method === "POST" && url.pathname === "/api/feedback/like") return await handleToggleFeedbackLike(req, res);
    if (req.method === "POST" && url.pathname === "/api/feedback/comment") return await handleCreateFeedbackComment(req, res);
    if (req.method === "POST" && url.pathname === "/api/feedback/delete") return await handleDeleteFeedback(req, res);
    if (req.method === "POST" && url.pathname === "/api/feedback/comment/delete") return await handleDeleteFeedbackComment(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/list") return await handleCommunityList(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/search") return await handleCommunitySearch(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/create") return await handleCommunityCreate(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/like") return await handleCommunityLike(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/comment") return await handleCommunityComment(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/comment/like") return await handleCommunityCommentLike(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/comment/delete") return await handleCommunityCommentDelete(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/circle/follow") return await handleCommunityCircleFollow(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/admin/action") return await handleCommunityAdminAction(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/daily-push/preference") return await handleDailyPushPreference(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/delete") return await handleCommunityDelete(req, res);
    if (req.method === "POST" && url.pathname === "/api/content-reports/create") return await handleContentReportCreate(req, res);
    if (req.method === "POST" && url.pathname === "/api/content-reports/list") return await handleContentReportList(req, res);
    if (req.method === "POST" && url.pathname === "/api/content-reports/action") return await handleContentReportAction(req, res);
    if (req.method === "POST" && url.pathname === "/api/users/block") return await handleUserBlock(req, res);
    if (req.method === "POST" && url.pathname === "/api/users/blocked") return await handleBlockedUserList(req, res);
    if (req.method === "POST" && url.pathname === "/api/users/unblock") return await handleUserUnblock(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/follow/toggle") return await handleCommunityFollowToggle(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/following/list") return await handleCommunityFollowingList(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/user/profile") return await handleCommunityUserProfile(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/unread") return await handleCommunityUnread(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/notifications") return await handleCommunityNotifications(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/chat/list") return await handleCommunityChatList(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/chat/send") return await handleCommunityChatSend(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/chat/recall") return await handleCommunityChatRecall(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/chat/pin") return await handleCommunityConversationPin(req, res);
    if (req.method === "POST" && url.pathname === "/api/community/chat/delete") return await handleCommunityConversationDelete(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/video-poster") return await handleMarketVideoPoster(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/list") return await handleMarketList(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/seller-phone") return await handleMarketSellerPhone(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/detail") return await handleMarketPublicDetail(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/impression") return await handleMarketMetric(req, res, "impressions");
    if (req.method === "POST" && url.pathname === "/api/market/view") return await handleMarketMetric(req, res, "views");
    if (req.method === "POST" && url.pathname === "/api/market/want") return await handleMarketWant(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/create") return await handleMarketCreate(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/refresh") return await handleMarketRefresh(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/confirm") return await handleMarketConfirm(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/offline") return await handleMarketOffline(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/update") return await handleMarketUpdate(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/status") return await handleMarketStatus(req, res);
    if (req.method === "POST" && url.pathname === "/api/market/delete") return await handleMarketDelete(req, res);
    if (["GET", "HEAD"].includes(req.method) && url.pathname.startsWith("/uploads/")) return serveUpload(req, res, url);
    if (req.method === "GET") return serveStatic(req, res, url);
    return sendJson(res, 405, { ok: false, message: "方法不支持" });
  } catch (error) {
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
    if (status >= 500) console.error("API 请求处理失败：", req.method, url.pathname, error.name);
    return sendJson(res, status, {
      ok: false,
      code: status >= 500 ? "SERVICE_ERROR" : status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_REQUEST",
      message: status >= 500 ? "服务暂时不可用，请稍后重试" : error.message || "请求格式不正确"
    });
  }
});

setInterval(() => {
  if (shuttingDown) return;
  try {
    const db = readDatabase();
    let changed = autoOfflineStaleMarketListings(db);
    if (autoOfflineRestrictedMarketListings(db)) changed = true;
    if (changed) writeDatabase(db);
  } catch (error) { console.error("商城定时维护已暂停：", error.message); }
}, 60 * 60 * 1000).unref();

// Remote care reminders are checked twice a minute, allowing a short recovery
// window if the timer runs close to the minute boundary.
setInterval(() => { if (!shuttingDown) void dispatchDueCareReminders(); }, 30 * 1000).unref();
const dispatchWeatherReminders = createWeatherDispatcher({
  read: readDatabase, write: writeDatabase, provider: weatherProvider,
  configured: pushConfigured, devices: availablePushDevices,
  send: (token, payload, device) => sendDeviceNotification(device, payload), invalidDevice: removeInvalidPushDevice
});
setInterval(() => { if (!shuttingDown) dispatchWeatherReminders().catch(() => console.warn('温度提醒本轮检查失败')); }, 30 * 1000).unref();
const dispatchDailyCommunityPush = createDailyCommunityDispatcher({
  read: readDatabase, write: writeDatabase,
  configured: pushConfigured,
  devices: availablePushDevices,
  canRecommend: (db, user, day, campaign) => recommendationQuotaAvailable(db, user, day, campaign, availablePushDevices(user)),
  reserveRecommendation: reserveRecommendationQuota,
  canReceive: (db, post, user) => canViewCommunityPost(db, post, user) && !blockedPhoneSet(user).has(post.authorPhoneRaw),
  send: async (token, payload, device) => {
    const result = await sendDeviceNotification(device, payload);
    if (!result.ok && !result.skipped) console.warn("Daily community push failed:", result.reason || result.status || "unknown");
  }
});
async function dispatchRecommendations() {
  try { await marketAlertsService.dispatch(); } catch (error) { console.error('Market alerts stopped:', error.message); }
  try { await dispatchDailyCommunityPush(); } catch (error) { console.error('Daily community push stopped:', error.message); }
}
setInterval(() => { if (!shuttingDown) void dispatchRecommendations(); }, 60 * 1000).unref();
setInterval(() => { if (!shuttingDown) runScheduledBackup(); }, 60 * 60 * 1000).unref();

// Videos are streamed directly from iOS. Keep the origin request alive long
// enough for a slow but healthy Wi-Fi upload instead of letting Node cut it off.
server.requestTimeout = 15 * 60 * 1000;
server.headersTimeout = 75 * 1000;
server.keepAliveTimeout = 70 * 1000;

async function shutdownDatabaseServer() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close(async () => {
    try {
      if (mysqlRecordStore) await mysqlRecordStore.close();
      else await mysqlWriteQueue;
    } catch (error) { console.error("停止前数据库保存失败：", error.message); process.exitCode = 1; }
    finally { mysqlWriterConnection?.release(); if (mysqlPool) await mysqlPool.end(); }
  });
  server.closeIdleConnections();
}
process.on("SIGTERM", shutdownDatabaseServer);
process.on("SIGINT", shutdownDatabaseServer);

void initializeMysqlDatabase().then(() => {
  void dispatchDueCareReminders();
  void dispatchWeatherReminders().catch(() => console.warn('温度提醒启动检查失败'));
  try {
    backupStorage.maintain();
    if (!hasBackupForDate()) createServerBackup("startup");
    lastServerBackupDate = backupDateKey();
  } catch (error) {
    console.error("启动备份失败：", error.message);
  }
  server.listen(PORT, HOST, () => {
    console.log(`龟管家服务已启动：http://${HOST}:${PORT}`);
    const mode = { "aliyun-pnvs": "阿里云号码认证", aliyun: "阿里云短信服务", mock: "隔离测试模拟" }[smsDeliveryMode()] || "未配置，短信发送已关闭";
    console.log(`短信模式：${mode}`);
  });
}).catch(error => {
  console.error("服务启动失败：", error.message);
  mysqlWriterConnection?.release();
  if (mysqlPool) void mysqlPool.end();
  process.exitCode = 1;
});

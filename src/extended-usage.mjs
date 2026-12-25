/**
 * codex-usage-header 的扩展用量协调器：
 * 1. 通过本地 CLIProxyAPI 获取并缓存 Gemini AI Pro 多账号配额。
 * 2. 通过本地 Codex 会话 rollout 日志增量汇总 Token 用量。
 * 凭证或 Token 不会传递给渲染器，也不会写入日志。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  chmodSync,
  statSync,
  readdirSync,
  openSync,
  readSync,
  closeSync,
  promises as fsPromises,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';

export const crossBasename = (p) => win32.basename(String(p || ''));
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import * as zlib from 'node:zlib';
import { exportQuotaSnapshot, readPoolStatus } from './dynamic-priority-adapter.mjs';
import { getAccountHealth } from './account-health.mjs';
import {
  getDataDir,
  getRollupStoragePath,
  getSessionsDir,
  getClaudeProjectsDir,
  getAntigravityConversationsDir,
} from './platform-paths.mjs';

export const SCHEMA_VERSION = 1;
export const SOURCES_VERSION = 2;
export const TIMEZONE = 'Asia/Shanghai';
export const MAX_DAYS_RETENTION = 32;
export const ROLLING_SAVE_INTERVAL_MS = 60000;
const TOKEN_FAMILY_ORDER = ['GPT', 'Gemini', 'GLM', 'DeepSeek', 'Claude', 'MiniMax', 'Other'];
const dateKeyFormatters = new Map();
export const DEFAULT_CLI_PROXY_URL = 'http://127.0.0.1:8317';
export const GOOGLE_QUOTA_ENDPOINT = 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const DEFAULT_ANTIGRAVITY_VERSION = '2.43.1';
const ANTIGRAVITY_INFO_PLIST_PATH = '/Applications/Antigravity.app/Contents/Info.plist';

let cachedAntigravityVersion = null;
export function getAntigravityAppVersion(plistPath = ANTIGRAVITY_INFO_PLIST_PATH) {
  if (plistPath === ANTIGRAVITY_INFO_PLIST_PATH && cachedAntigravityVersion) {
    return cachedAntigravityVersion;
  }
  let version = DEFAULT_ANTIGRAVITY_VERSION;
  try {
    if (existsSync(plistPath)) {
      const content = readFileSync(plistPath, 'utf8');
      const match = content.match(/<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/);
      if (match && match[1]) version = match[1].trim();
    }
  } catch { /* fallback to default version */ }
  if (plistPath === ANTIGRAVITY_INFO_PLIST_PATH) cachedAntigravityVersion = version;
  return version;
}

export function getAntigravityUserAgent(plistPath = ANTIGRAVITY_INFO_PLIST_PATH) {
  const version = getAntigravityAppVersion(plistPath);
  const platform = process.platform === 'darwin' ? 'darwin' : process.platform;
  const arch = process.arch || 'arm64';
  return `antigravity/hub/${version} ${platform}/${arch}`;
}

export function isZstdSupported() {
  return typeof zlib.zstdDecompressSync === 'function';
}

export function statSqliteWithWal(dbPath) {
  const dbStat = statSync(dbPath);
  let walSize = 0;
  let walMtime = 0;
  try {
    const walStat = statSync(`${dbPath}-wal`);
    walSize = walStat.size || 0;
    walMtime = walStat.mtimeMs || 0;
  } catch { /* no active WAL file */ }
  return {
    inode: dbStat.ino || `${dbStat.birthtimeMs || dbStat.ctimeMs || 0}`,
    size: dbStat.size || 0,
    mtimeMs: dbStat.mtimeMs || 0,
    walSize,
    walMtime,
    effectiveMtime: Math.max(dbStat.mtimeMs || 0, walMtime),
  };
}

export function getAntigravityCredentials() {
  if (process.env.ANTIGRAVITY_CLIENT_ID && process.env.ANTIGRAVITY_CLIENT_SECRET) {
    return {
      clientId: process.env.ANTIGRAVITY_CLIENT_ID,
      clientSecret: process.env.ANTIGRAVITY_CLIENT_SECRET,
    };
  }
  const routerPath = join(homedir(), '.config/codex-cli-model-bridge/codex-model-router.mjs');
  if (existsSync(routerPath)) {
    try {
      const text = readFileSync(routerPath, 'utf8');
      const idMatch = text.match(/ANTIGRAVITY_CLIENT_ID\s*=\s*["']([^"']+)["']/);
      const secretMatch = text.match(/ANTIGRAVITY_CLIENT_SECRET\s*=\s*["']([^"']+)["']/);
      if (idMatch && secretMatch) {
        return { clientId: idMatch[1], clientSecret: secretMatch[1] };
      }
    } catch { /* 忽略异常 */ }
  }
  return { clientId: '', clientSecret: '' };
}

export function toShanghaiDate(timestamp) {
  return toDateKey(timestamp, TIMEZONE);
}

export function toDateKey(timestamp, timezone = TIMEZONE) {
  const d = new Date(timestamp);
  let formatter = dateKeyFormatters.get(timezone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    } catch {
      timezone = TIMEZONE;
      formatter = dateKeyFormatters.get(timezone) || new Intl.DateTimeFormat('en-CA', {
        timeZone: TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    }
    dateKeyFormatters.set(timezone, formatter);
  }
  return formatter.format(d);
}

export function shiftDateKey(dateKey, dayOffset) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + dayOffset));
  return shifted.toISOString().slice(0, 10);
}

export function formatTokenCount(tokens, locale = 'en-US') {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  const isZh = locale === 'zh-CN' || locale === 'zh';

  if (isZh) {
    if (tokens >= 1e8) {
      const val = (tokens / 1e8).toFixed(2).replace(/\.?0+$/, '');
      return `${val}亿`;
    }
    if (tokens >= 1e4) {
      const val = (tokens / 1e4).toFixed(1).replace(/\.?0+$/, '');
      return `${val}万`;
    }
    return String(tokens);
  }

  if (tokens >= 1e9) {
    const val = (tokens / 1e9).toFixed(2).replace(/\.?0+$/, '');
    return `${val}B`;
  }
  if (tokens >= 1e6) {
    const val = (tokens / 1e6).toFixed(2).replace(/\.?0+$/, '');
    return `${val}M`;
  }
  if (tokens >= 1e3) {
    const val = (tokens / 1e3).toFixed(1).replace(/\.?0+$/, '');
    return `${val}K`;
  }
  return String(tokens);
}

export function classifyModel(model) {
  const m = String(model || '').toLowerCase();
  if (/^(?:gpt-|codex-|o[134](?:-|$))/i.test(m)) return 'GPT';
  if (/^(?:gemini-|orchestrator(?:\b|[-_]))/i.test(m)) return 'Gemini';
  if (/^glm[-_]/i.test(m)) return 'GLM';
  if (/^deepseek[-_]/i.test(m)) return 'DeepSeek';
  if (/^claude[-_]/i.test(m)) return 'Claude';
  if (/^(?:minimax|abab)[-_]/i.test(m)) return 'MiniMax';
  return 'Other';
}

function readProtoVarint(buf, pos, end) {
  let val = 0;
  let shift = 0;
  while (pos < end) {
    const b = buf[pos++];
    val += (b & 0x7f) * (2 ** shift);
    if (!(b & 0x80)) return { val, pos };
    shift += 7;
    if (shift > 53) return null;
  }
  return null;
}

function parseAntigravityGenEntry(buf, start, end) {
  let pos = start;
  let tokens = 0;
  let botId = '';
  let model = '';
  let displayModel = '';
  while (pos < end) {
    const tagRes = readProtoVarint(buf, pos, end);
    if (!tagRes) break;
    pos = tagRes.pos;
    const fieldNo = Math.floor(tagRes.val / 8);
    const wire = tagRes.val & 7;
    if (wire === 0) {
      const v = readProtoVarint(buf, pos, end);
      if (!v) break;
      pos = v.pos;
    } else if (wire === 2) {
      const lenRes = readProtoVarint(buf, pos, end);
      if (!lenRes || lenRes.val < 0 || lenRes.pos + lenRes.val > end) break;
      pos = lenRes.pos;
      const subEnd = pos + lenRes.val;
      if (fieldNo === 4 && tokens === 0) {
        let sp = pos;
        let inTok = 0;
        let outTok = 0;
        let cacheTok = 0;
        let bId = '';
        while (sp < subEnd) {
          const st = readProtoVarint(buf, sp, subEnd);
          if (!st) break;
          sp = st.pos;
          const sf = Math.floor(st.val / 8);
          const sw = st.val & 7;
          if (sw === 0) {
            const sv = readProtoVarint(buf, sp, subEnd);
            if (!sv) break;
            sp = sv.pos;
            if (sf === 2) inTok = sv.val;
            else if (sf === 3) outTok = sv.val;
            else if (sf === 5) cacheTok = sv.val;
          } else if (sw === 2) {
            const sl = readProtoVarint(buf, sp, subEnd);
            if (!sl || sl.pos + sl.val > subEnd) break;
            if (sf === 7) bId = buf.subarray(sl.pos, sl.pos + sl.val).toString('utf8');
            sp = sl.pos + sl.val;
          } else if (sw === 5) sp += 4;
          else if (sw === 1) sp += 8;
          else break;
        }
        const total = inTok + outTok + cacheTok;
        if (total > 0) {
          botId = bId;
          tokens = total;
        }
      } else if (fieldNo === 19) {
        model = buf.subarray(pos, subEnd).toString('utf8');
      } else if (fieldNo === 21) {
        displayModel = buf.subarray(pos, subEnd).toString('utf8');
      }
      pos = subEnd;
    } else if (wire === 5) pos += 4;
    else if (wire === 1) pos += 8;
    else break;
  }
  const resolvedModel = model || displayModel || 'gemini';
  return tokens > 0 ? { botId, model: resolvedModel, tokens } : null;
}

export function parseAntigravityGenMetadataBlob(data) {
  if (!data) return [];
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const entries = [];
  let pos = 0;
  while (pos < buf.length) {
    const t = readProtoVarint(buf, pos, buf.length);
    if (!t) break;
    pos = t.pos;
    const fn = Math.floor(t.val / 8);
    const w = t.val & 7;
    if (w === 2) {
      const l = readProtoVarint(buf, pos, buf.length);
      if (!l || l.pos + l.val > buf.length) break;
      if (fn === 1) {
        const parsed = parseAntigravityGenEntry(buf, l.pos, l.pos + l.val);
        if (parsed) entries.push(parsed);
      }
      pos = l.pos + l.val;
    } else if (w === 0) {
      const v = readProtoVarint(buf, pos, buf.length);
      if (!v) break;
      pos = v.pos;
    } else if (w === 5) pos += 4;
    else if (w === 1) pos += 8;
    else break;
  }
  return entries;
}

export function parseAntigravityStepTimestamp(metadata) {
  if (!metadata) return null;
  const buf = Buffer.isBuffer(metadata) ? metadata : Buffer.from(metadata);
  let pos = 0;
  while (pos < buf.length) {
    const t = readProtoVarint(buf, pos, buf.length);
    if (!t) break;
    pos = t.pos;
    const fn = Math.floor(t.val / 8);
    const w = t.val & 7;
    if (w === 2) {
      const l = readProtoVarint(buf, pos, buf.length);
      if (!l || l.pos + l.val > buf.length) break;
      if (fn === 1 && l.val > 0 && buf[l.pos] === 0x08) {
        const sec = readProtoVarint(buf, l.pos + 1, l.pos + l.val);
        if (sec && sec.val > 1e9 && sec.val < 1e11) return sec.val * 1000;
      }
      pos = l.pos + l.val;
    } else if (w === 0) {
      const v = readProtoVarint(buf, pos, buf.length);
      if (!v) break;
      pos = v.pos;
    } else break;
  }
  return null;
}

let cachedSqliteModule;
async function getSqliteDatabaseSync() {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule;
  try {
    const mod = await import('node:sqlite');
    cachedSqliteModule = mod?.DatabaseSync || null;
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}

export function formatGeminiCountdown(secondsRemaining) {
  if (!Number.isFinite(secondsRemaining) || secondsRemaining <= 0) {
    return { zh: '即将重置', en: 'resets soon' };
  }
  if (secondsRemaining < 60) {
    return { zh: '即将重置', en: 'resets soon' };
  }
  if (secondsRemaining < 86400) {
    const hours = Math.floor(secondsRemaining / 3600);
    const mins = Math.floor((secondsRemaining % 3600) / 60);
    if (hours === 0) {
      return { zh: `${mins}min后重置`, en: `resets in ${mins}m` };
    }
    return { zh: `${hours}h${mins}min后重置`, en: `resets in ${hours}h ${mins}m` };
  }
  const days = Math.floor(secondsRemaining / 86400);
  return { zh: `${days}天后重置`, en: `resets in ${days}d` };
}

function normalizeMatchText(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseRecoveryTime(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value > 1e12 ? value : value * 1000;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function normalizeQuotaWindow(bucketWindow, bucketId = '', displayName = '') {
  const raw = `${bucketWindow || ''} ${bucketId || ''} ${displayName || ''}`;
  const w = normalizeMatchText(bucketWindow || bucketId || displayName);
  if (w === '5h' || w.includes('fivehour') || w.includes('5hour') || /5\s*小时/.test(raw)) return '5h';
  if (w === '7d' || w.includes('weekly') || w.includes('week') || w.includes('7day') || /周限额|每周|7\s*天/.test(raw)) return '7d';
  return String(bucketWindow || '').trim();
}

export function matchGeminiStandardRow(groupName, bucketWindow) {
  const g = normalizeMatchText(groupName);
  const strippedGemini = String(groupName || '')
    .replace(/(?:^|[\s_-])models?(?:$|[\s_-])|模型/gi, '')
    .replace(/[^a-z0-9一-龥]/gi, '')
    .toLowerCase();

  const isBaseGeminiGroup = strippedGemini === 'gemini';
  const isClaudeGptGroup = g.includes('claude') || g.includes('gpt') || g.includes('3p') || g.includes('shared');

  const win = normalizeQuotaWindow(bucketWindow);
  const is5h = win === '5h';
  const isWeekly = win === '7d';

  if (isBaseGeminiGroup && is5h) return 'Gemini 5h';
  if (isBaseGeminiGroup && isWeekly) return 'Gemini 7d';
  if (isClaudeGptGroup && isWeekly) return 'Claude & GPT 7d';
  if (isClaudeGptGroup && is5h) return 'Claude & GPT 5h';
  return null;
}

export function isAccountAvailable(acc) {
  if (!acc || acc.disabled || acc.health?.state === 'unavailable' || acc.status === 'error' || acc.status === 'disabled') return false;
  const rows = acc.rows || [];
  if (!rows.length) return false;
  const gemini5h = rows.find(r => r.label === 'Gemini 5h');
  if (gemini5h && gemini5h.remainingPercent === 0) return false;
  const gemini7d = rows.find(r => r.label === 'Gemini 7d');
  if (gemini7d && gemini7d.remainingPercent === 0) return false;
  const valid = rows.filter(r => !r.unavailable && Number.isFinite(r.remainingPercent));
  return valid.length > 0 && valid.some(r => r.remainingPercent > 0);
}

export class GeminiQuotaManager {
  constructor(options = {}) {
    this.cliProxyUrl = options.cliProxyUrl || DEFAULT_CLI_PROXY_URL;
    this.authDir = options.authDir || join(homedir(), '.cli-proxy-api');
    this.configPath = options.configPath || join(this.authDir, 'config.yaml');
    this.quotaEndpoint = options.quotaEndpoint || GOOGLE_QUOTA_ENDPOINT;
    this.tokenEndpoint = options.tokenEndpoint || GOOGLE_TOKEN_ENDPOINT;
    const creds = getAntigravityCredentials();
    this.clientId = options.clientId || creds.clientId;
    this.clientSecret = options.clientSecret || creds.clientSecret;
    this.accountCaches = new Map();
    this.selectedAccount = null;
    this.routingHealthReadAt = null;
    this.routingHealthByAccount = new Map();
    this.enableDynamicPriority = Boolean(options.enableDynamicPriority);
    this.cache = {
      status: 'idle',
      plan: 'Gemini AI Pro',
      selectedAccount: null,
      accounts: [],
      rows: [
        { label: 'Gemini 5h', remainingPercent: null, countdown: null, unavailable: true },
        { label: 'Gemini 7d', remainingPercent: null, countdown: null, unavailable: true },
        { label: 'Claude & GPT 5h', remainingPercent: null, countdown: null, unavailable: true },
        { label: 'Claude & GPT 7d', remainingPercent: null, countdown: null, unavailable: true },
      ],
      fetchedAt: null,
      stale: false,
      error: null,
    };
    this.inFlight = null;
    this.cdsFingerprintCache = new Map();
  }

  readManagementKey() {
    if (process.env.MANAGEMENT_PASSWORD) return process.env.MANAGEMENT_PASSWORD.trim();
    if (!existsSync(this.configPath)) return null;
    try {
      const text = readFileSync(this.configPath, "utf8");
      const secretMatch = text.match(/secret-key:\s*["']?([^"'\r\n]+)["']?/);
      if (secretMatch && secretMatch[1] && !secretMatch[1].startsWith("$2")) return secretMatch[1].trim();
    } catch { /* 忽略异常 */ }
    return null;
  }

  findAllAntigravityAuthFiles() {
    if (!existsSync(this.authDir)) return [];
    try {
      const files = readdirSync(this.authDir);
      return files
        .filter(f => f.startsWith('antigravity-') && f.endsWith('.json') && !f.includes('.bak'))
        .map(f => join(this.authDir, f));
    } catch {
      return [];
    }
  }

  /** 只读本地调用冷却记录；带指纹缓存与 O(1) 账号索引，最多每五秒扫描一次。 */
  readRoutingHealth(accounts, now = Date.now()) {
    if (this.routingHealthReadAt !== null && now - this.routingHealthReadAt < 5000) return this.routingHealthByAccount;
    this.routingHealthReadAt = now;
    const healthByAccount = new Map();

    const accountMapById = new Map();
    const accountMapByEmail = new Map();
    for (const acc of accounts) {
      if (acc.id) accountMapById.set(acc.id, acc);
      if (acc.email) accountMapByEmail.set(String(acc.email).toLowerCase(), acc);
    }

    try {
      const cdsNames = readdirSync(this.authDir).filter(name => name.endsWith('.cds'));
      const activePaths = new Set(cdsNames.map(name => join(this.authDir, name)));

      for (const cachedPath of this.cdsFingerprintCache.keys()) {
        if (!activePaths.has(cachedPath)) this.cdsFingerprintCache.delete(cachedPath);
      }

      for (const name of cdsNames) {
        const path = join(this.authDir, name);
        let stat;
        try { stat = statSync(path); } catch { continue; }
        if (stat.size > 2 * 1024 * 1024) continue;

        let data;
        const cached = this.cdsFingerprintCache.get(path);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          data = cached.data;
        } else {
          try {
            data = JSON.parse(readFileSync(path, 'utf8'));
            this.cdsFingerprintCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, data });
          } catch { continue; }
        }

        if (String(data.provider || '').toLowerCase() !== 'antigravity') continue;
        const records = Array.isArray(data.records) ? data.records : [];
        const nonGeminiCoolingEpochs = new Set();
        for (const r of records) {
          if (!r || typeof r !== 'object') continue;
          const rm = String(r.model || '').toLowerCase();
          if (rm && !rm.includes('gemini') && String(r.status || '').toLowerCase() === 'cooling') {
            const rt = parseRecoveryTime(r.next_retry_after || r.quota?.next_recover_at);
            if (rt) nonGeminiCoolingEpochs.add(Math.floor(rt / 1000));
          }
        }

        for (const record of records) {
          if (!record || typeof record !== 'object') continue;
          const authId = String(record.auth_id || data.auth_id || name.replace(/\.cds$/, '.json')).trim();
          const filename = crossBasename(authId);
          const account = accountMapById.get(filename) || accountMapByEmail.get(authId.toLowerCase());
          if (!account) continue;
          const recordModel = String(record.model || '').toLowerCase();
          const hasGeminiRemaining = (account.rows || []).some(r => (r.label?.includes('5h') || r.window === '5h') && r.remainingPercent > 0);
          if (hasGeminiRemaining) {
            if (recordModel && !recordModel.includes('gemini')) continue;
            if (!recordModel) {
              const recTime = parseRecoveryTime(record.next_retry_after || record.quota?.next_recover_at);
              if (recTime && nonGeminiCoolingEpochs.has(Math.floor(recTime / 1000))) continue;
            }
          }
          const status = String(record.status || '').toUpperCase();
          const health = ['ACTIVE', 'READY', 'OK'].includes(status)
            ? getAccountHealth()
            : getAccountHealth({}, record);
          const retryAt = parseRecoveryTime(record.next_retry_after || record.quota?.next_recover_at);
          if (health.code === 'cooling' && retryAt && retryAt <= now) continue;
          const healthWithRecovery = health.state === 'cooling' && retryAt
            ? { ...health, recoveryAt: retryAt }
            : health;
          const previous = healthByAccount.get(account.email);
          const severity = { healthy: 0, unknown: 1, cooling: 2, unavailable: 3 };
          if (!previous || severity[health.state] >= severity[previous.state]) healthByAccount.set(account.email, healthWithRecovery);
        }
      }
    } catch { /* 状态文件可能在扫描过程中被 bridge 原子替换；下一轮再读 */ }
    this.routingHealthByAccount = healthByAccount;
    return healthByAccount;
  }

  async refreshAccessToken(authData, authFilePath) {
    if (!authData?.refresh_token || !this.clientId || !this.clientSecret) return authData?.access_token || null;
    return new Promise((resolve) => {
      const postData = new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: authData.refresh_token,
      }).toString();

      const req = httpsRequest(this.tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData),
        },
        timeout: 10000,
      }, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          try {
            if (res.statusCode === 200) {
              const parsed = JSON.parse(body);
              if (parsed.access_token) {
                authData.access_token = parsed.access_token;
                authData.expires_in = parsed.expires_in || 3599;
                authData.expired = new Date(Date.now() + (authData.expires_in * 1000)).toISOString();
                try {
                  const tmpPath = `${authFilePath}.tmp.${process.pid}`;
                  writeFileSync(tmpPath, JSON.stringify(authData, null, 2), { mode: 0o600 });
                  renameSync(tmpPath, authFilePath);
                  if (process.platform !== 'win32') {
                    try { chmodSync(authFilePath, 0o600); } catch { /* ignore */ }
                  }
                } catch { /* 忽略写回异常 */ }
                return resolve(parsed.access_token);
              }
            }
          } catch { /* 忽略刷新异常 */ }
          resolve(authData.access_token || null);
        });
      });
      req.on('error', () => resolve(authData.access_token || null));
      req.on('timeout', () => { req.destroy(); resolve(authData.access_token || null); });
      req.write(postData);
      req.end();
    });
  }

  async getAccessTokenForFile(authFilePath) {
    if (!authFilePath || !existsSync(authFilePath)) return null;
    try {
      const authData = JSON.parse(readFileSync(authFilePath, 'utf8'));
      const expiry = authData.expired ? new Date(authData.expired).getTime() : 0;
      if (expiry && expiry <= Date.now() + 180000) {
        return await this.refreshAccessToken(authData, authFilePath);
      }
      return authData.access_token || null;
    } catch {
      return null;
    }
  }

  async fetchQuotaFromGoogle(accessToken) {
    return new Promise((resolve, reject) => {
      const req = httpsRequest(this.quotaEndpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'User-Agent': getAntigravityUserAgent(),
        },
        timeout: 15000,
      }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode === 200) {
            try {
              resolve(JSON.parse(data));
            } catch (err) {
              reject(err);
            }
          } else {
            const health = getAccountHealth({ error: data, httpStatus: res.statusCode });
            reject(Object.assign(new Error(health.code), { code: health.code, httpStatus: res.statusCode }));
          }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Google API request timeout')); });
      req.write('{}');
      req.end();
    });
  }

  async fetchQuotaViaApiCall(accessToken) {
    const secretKey = this.readManagementKey();
    const requestPath = (path) => new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        url: this.quotaEndpoint,
        method: 'POST',
        data: '{}',
        header: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'User-Agent': getAntigravityUserAgent(),
        },
      });

      const req = httpRequest(`${this.cliProxyUrl}${path}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${secretKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: 15000,
      }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode === 200) {
            try {
              const parsed = JSON.parse(data);
              if (parsed.status_code === 200) {
                resolve(typeof parsed.body === 'string' ? JSON.parse(parsed.body) : parsed.body);
              } else {
                const health = getAccountHealth({ error: parsed.body, httpStatus: parsed.status_code });
                reject(Object.assign(new Error(health.code), { code: health.code, httpStatus: parsed.status_code }));
              }
            } catch (err) {
              reject(err);
            }
          } else {
            reject(Object.assign(new Error(`api-call HTTP status ${res.statusCode}`), { endpointStatus: res.statusCode }));
          }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('api-call timeout')); });
      req.write(payload);
      req.end();
    });
    try {
      return await requestPath('/v8/management/requests/api-call');
    } catch (err) {
      // Only an absent endpoint indicates an older server. Never retry an
      // authentication, upstream quota, or transport failure via another API.
      if (err.endpointStatus !== 404 && err.endpointStatus !== 405) throw err;
      return requestPath('/v0/management/api-call');
    }
  }

  parseRawQuotaPayload(data) {
    const standard = {
      'Gemini 5h': null,
      'Gemini 7d': null,
      'Claude & GPT 7d': null,
      'Claude & GPT 5h': null,
    };
    const extra = [];
    const groups = Array.isArray(data?.groups) ? data.groups : [];

    for (const group of groups) {
      const groupName = group.displayName || group.display_name || '';
      const cleanGroupName = String(groupName)
        .replace(/\s+\bmodels?\b$/i, '')
        .replace(/\s*模型$/, '')
        .trim();
      const buckets = Array.isArray(group.buckets) ? group.buckets : [];
      const groupExtras = [];

      for (const bucket of buckets) {
        const windowName = bucket.window || '';
        const normWin = normalizeQuotaWindow(
          windowName,
          bucket.bucketId || bucket.bucket_id,
          bucket.displayName || bucket.display_name,
        );
        const matchKey = matchGeminiStandardRow(groupName, normWin || windowName);

        const remainingRaw = bucket.remainingFraction ?? bucket.remaining_fraction;
        const percent = (remainingRaw !== null && remainingRaw !== undefined && Number.isFinite(Number(remainingRaw)))
          ? Math.max(0, Math.min(100, Math.round(Number(remainingRaw) * 100)))
          : null;

        const resetTimeRaw = bucket.resetTime || bucket.reset_time;
        const resetTimestamp = resetTimeRaw ? new Date(resetTimeRaw).getTime() : 0;
        let resetSeconds = resetTimestamp ? Math.max(0, Math.floor((resetTimestamp - Date.now()) / 1000)) : null;
        if (normWin === '5h' && Number.isFinite(resetSeconds)) {
          resetSeconds = Math.min(18000, resetSeconds);
        }
        if (resetSeconds === null && percent !== null) {
          if (normWin === '5h') resetSeconds = 18000;
          else if (normWin === '7d') resetSeconds = 7 * 86400;
        }

        const entry = {
          remainingPercent: percent,
          resetTime: resetTimestamp ? Math.floor(resetTimestamp / 1000) : null,
          secondsRemaining: resetSeconds,
          countdown: formatGeminiCountdown(resetSeconds),
          unavailable: percent === null,
        };

        if (matchKey && standard[matchKey] === null) {
          standard[matchKey] = { label: matchKey, ...entry };
        } else if (!matchKey) {
          let extraLabel = `${cleanGroupName} ${normWin || windowName}`.trim();
          if (extraLabel === 'Claude and GPT models 5h') extraLabel = 'Claude & GPT 5h';
          if (extraLabel === 'Claude and GPT models weekly') extraLabel = 'Claude & GPT 7d';
          if (!extra.some(e => e.label === extraLabel) && !groupExtras.some(e => e.label === extraLabel)) {
            groupExtras.push({ label: extraLabel, _win: normWin || windowName, ...entry });
          }
        }
      }

      groupExtras.sort((a, b) => (a._win === '5h' ? -1 : b._win === '5h' ? 1 : 0));
      for (const item of groupExtras) {
        const { _win, ...rest } = item;
        extra.push(rest);
      }
    }

    const rows = [...extra];
    if (standard['Gemini 5h']) rows.push(standard['Gemini 5h']);
    if (standard['Gemini 7d']) rows.push(standard['Gemini 7d']);
    if (standard['Claude & GPT 5h']) rows.push(standard['Claude & GPT 5h']);
    if (standard['Claude & GPT 7d']) rows.push(standard['Claude & GPT 7d']);
    return rows;
  }

  async fetchQuotaForFile(authFilePath) {
    const filename = crossBasename(authFilePath);
    let email = filename.replace(/^antigravity-/, '').replace(/\.json$/, '');
    let label = email.split('@')[0] || email;
    let priority = 0;
    let disabled = false;

    try {
      const authData = JSON.parse(readFileSync(authFilePath, 'utf8'));
      if (authData.email) email = authData.email;
      if (authData.priority !== undefined) priority = Number(authData.priority) || 0;
      if (authData.disabled !== undefined) disabled = Boolean(authData.disabled);
      label = email.split('@')[0] || email;
    } catch { /* 忽略解析异常 */ }

    if (disabled) {
      return {
        id: filename,
        email,
        label,
        priority,
        disabled: true,
        status: 'disabled',
        rows: [
          { label: 'Gemini 5h', remainingPercent: null, countdown: null, unavailable: true },
          { label: 'Gemini 7d', remainingPercent: null, countdown: null, unavailable: true },
          { label: 'Claude & GPT 5h', remainingPercent: null, countdown: null, unavailable: true },
          { label: 'Claude & GPT 7d', remainingPercent: null, countdown: null, unavailable: true },
        ],
        fetchedAt: null,
        stale: false,
        error: null,
      };
    }

    try {
      const token = await this.getAccessTokenForFile(authFilePath);
      if (!token) throw new Error('Token unavailable');

      let data;
      const secretKey = this.readManagementKey();
      if (secretKey) {
        try {
          data = await this.fetchQuotaViaApiCall(token);
        } catch {
          data = await this.fetchQuotaFromGoogle(token);
        }
      } else {
        data = await this.fetchQuotaFromGoogle(token);
      }

      const rows = this.parseRawQuotaPayload(data);
      const res = {
        id: filename,
        email,
        label,
        priority,
        disabled,
        status: disabled ? 'disabled' : 'ready',
        rows,
        fetchedAt: Date.now(),
        stale: false,
        error: null,
      };
      this.accountCaches.set(email, res);
      return res;
    } catch (err) {
      const health = getAccountHealth({ error: err.message || String(err), httpStatus: err.httpStatus });
      const prev = this.accountCaches.get(email);
      if (prev && prev.rows && prev.rows.some(r => !r.unavailable)) {
        return {
          ...prev,
          priority,
          disabled,
          status: disabled ? 'disabled' : health.state === 'unavailable' ? 'error' : prev.status,
          stale: true,
          error: health.code,
          errorCode: health.code,
          httpStatus: err.httpStatus || null,
        };
      }
      return {
        id: filename,
        email,
        label,
        priority,
        disabled,
        status: disabled ? 'disabled' : 'error',
        rows: [
          { label: 'Gemini 5h', remainingPercent: null, countdown: null, unavailable: true },
          { label: 'Gemini 7d', remainingPercent: null, countdown: null, unavailable: true },
          { label: 'Claude & GPT 5h', remainingPercent: null, countdown: null, unavailable: true },
          { label: 'Claude & GPT 7d', remainingPercent: null, countdown: null, unavailable: true },
        ],
        fetchedAt: null,
        stale: false,
        error: health.code,
        errorCode: health.code,
        httpStatus: err.httpStatus || null,
      };
    }
  }

  async fetchQuota(options = {}) {
    if (this.inFlight) return this.inFlight;
    const targetAccount = typeof options === 'string' ? options : options?.targetAccount;

    this.inFlight = (async () => {
      try {
        const authFiles = this.findAllAntigravityAuthFiles();
        if (authFiles.length === 0) throw new Error('Antigravity auth files not found');

        if (targetAccount) {
          const safeTarget = String(targetAccount).replace(/[^a-z0-9]/gi, '_');
          const targetFile = authFiles.find(f => {
            const base = crossBasename(f);
            return base === targetAccount || base.includes(targetAccount) || base.includes(safeTarget);
          });
          if (targetFile) {
            const singleRes = await this.fetchQuotaForFile(targetFile);
            this.accountCaches.set(singleRes.email, singleRes);
          }
        } else {
          const accountResults = await mapWithConcurrency(authFiles, 2, f => this.fetchQuotaForFile(f));
          for (const acc of accountResults) {
            this.accountCaches.set(acc.email, acc);
          }
        }

        const accounts = [...this.accountCaches.values()];
        accounts.sort((a, b) => (b.priority || 0) - (a.priority || 0));

        if (this.enableDynamicPriority) {
          try {
            exportQuotaSnapshot(accounts, { authDir: this.authDir });
          } catch { /* 忽略导出快照异常 */ }
        }

        const manualAccount = this.selectedAccount ? accounts.find(a => a.email === this.selectedAccount) : null;
        const isManualValid = manualAccount && isAccountAvailable(manualAccount);
        const active = (isManualValid ? manualAccount : accounts.find(isAccountAvailable)) || accounts[0];

        this.cache = {
          status: accounts.some(a => a.status === 'ready') ? 'ready' : 'error',
          plan: 'Gemini AI Pro',
          selectedAccount: active?.email || null,
          accounts,
          rows: active?.rows || [],
          fetchedAt: Date.now(),
          stale: active?.stale || false,
          error: active?.error || null,
        };
        return this.cache;
      } catch (err) {
        if (this.cache.rows && this.cache.rows.some(r => !r.unavailable)) {
          this.cache = {
            ...this.cache,
            stale: true,
            error: String(err.message || err),
          };
          return this.cache;
        }
        this.cache = {
          status: 'error',
          plan: 'Gemini AI Pro',
          selectedAccount: null,
          accounts: [],
          rows: [
            { label: 'Gemini 5h', remainingPercent: null, countdown: null, unavailable: true },
            { label: 'Gemini 7d', remainingPercent: null, countdown: null, unavailable: true },
            { label: 'Claude & GPT 5h', remainingPercent: null, countdown: null, unavailable: true },
            { label: 'Claude & GPT 7d', remainingPercent: null, countdown: null, unavailable: true },
          ],
          fetchedAt: null,
          stale: false,
          error: String(err.message || err),
        };
        return this.cache;
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  getSnapshot() {
    const updateRows = (rows) => rows.map(row => {
      if (!row.resetTime) return row;
      let secondsRemaining = Math.max(0, row.resetTime - Math.floor(Date.now() / 1000));
      if (row.label && row.label.includes('5h')) {
        secondsRemaining = Math.min(18000, secondsRemaining);
      }
      return {
        ...row,
        secondsRemaining,
        countdown: formatGeminiCountdown(secondsRemaining),
      };
    });

    const poolStatus = this.enableDynamicPriority ? readPoolStatus({ authDir: this.authDir }) : null;
    const routingHealth = this.readRoutingHealth(this.cache.accounts || []);
    const accounts = (this.cache.accounts || []).map(acc => {
      const account = { ...acc, health: undefined, routingHealth: routingHealth.get(acc.email), rows: updateRows(acc.rows || []) };
      const rank = poolStatus?.accountMap?.[String(acc.email || '').toLowerCase()];
      const health = getAccountHealth(account, rank);
      const recoveryAt = account.routingHealth?.recoveryAt || rank?.recoveryAt || null;
      return { ...account, health: recoveryAt ? { ...health, recoveryAt } : health, error: acc.error ? health.code : null };
    });

    accounts.sort((a, b) => (b.priority || 0) - (a.priority || 0));

    const manualAccount = this.selectedAccount ? accounts.find(a => a.email === this.selectedAccount) : null;
    const isManualValid = manualAccount && isAccountAvailable(manualAccount);
    const active = (isManualValid ? manualAccount : accounts.find(isAccountAvailable)) || accounts[0];

    return {
      status: this.cache.status,
      plan: this.cache.plan,
      selectedAccount: active?.email || null,
      accounts,
      rows: updateRows(active?.rows || this.cache.rows || []),
      fetchedAt: this.cache.fetchedAt,
      stale: active?.stale || this.cache.stale,
      error: active?.error || (this.cache.error ? getAccountHealth({ error: this.cache.error, status: 'error' }).code : null),
      enableDynamicPriority: this.enableDynamicPriority,
      poolStatus,
    };
  }
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export class TokenRollupEngine {
  constructor(options = {}) {
    const hasCustomDirs = Boolean(options.baseDir || options.sessionsDir || options.storagePath);
    this.baseDir = options.baseDir || getDataDir();
    this.storagePath = options.storagePath || getRollupStoragePath();
    this.sessionsDir = options.sessionsDir || getSessionsDir();
    this.claudeProjectsDir = options.claudeProjectsDir !== undefined
      ? options.claudeProjectsDir
      : (hasCustomDirs ? null : getClaudeProjectsDir());
    this.antigravityDir = options.antigravityDir !== undefined
      ? options.antigravityDir
      : (hasCustomDirs ? null : getAntigravityConversationsDir());
    this.data = {
      schemaVersion: SCHEMA_VERSION,
      sourcesVersion: SOURCES_VERSION,
      timezone: options.timezone || TIMEZONE,
      files: {},
      days: {},
      coverageStartedAt: null,
      earliestRecordedDate: null,
      zstTrackingStartedAt: null,
      historicalTotals: {},
      backfillComplete: false,
    };
    this.status = 'idle';
    this.dirty = false;
    this.lastSavedAt = 0;
    this.backfillInProgress = false;
    this.initialized = false;
    this.scanPromise = null;
    this.readChunkBytes = Math.max(4096, Number(options.readChunkBytes) || 256 * 1024);
    this.timezone = options.timezone || TIMEZONE;
    this.snapshotCache = null;
    this.snapshotRevision = 0;
    this.enabled = false;
    this.dirScanCache = new Map();
    this.incrementalSweepCounter = 0;
    this.lastPruneAt = 0;
    this.lastPruneDate = '';
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;
    this.enabled = true;
    this.load();
    if (!this.data.backfillComplete || Object.keys(this.data.days).length === 0) {
      this.status = 'building';
      this.runBackfillWorker().catch(() => {});
    } else {
      this.status = 'ready';
      this.scanIncremental();
    }
  }

  load() {
    if (!existsSync(this.storagePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.storagePath, 'utf8'));
      if (raw.schemaVersion === SCHEMA_VERSION && raw.days && typeof raw.days === 'object') {
        if (raw.timezone && raw.timezone !== this.timezone) {
          this.data.timezone = this.timezone;
          this.status = 'building';
          return;
        }
        const needsMultiSourceBackfill = Boolean(this.claudeProjectsDir || this.antigravityDir)
          && raw.sourcesVersion !== SOURCES_VERSION;
        const hasExistingTotals = Object.keys(raw.days || {}).length > 0
          || Object.keys(raw.historicalTotals || {}).length > 0;
        let zstTrackingStartedAt = typeof raw.zstTrackingStartedAt === 'string' && raw.zstTrackingStartedAt
          ? raw.zstTrackingStartedAt
          : null;
        if (!zstTrackingStartedAt && hasExistingTotals) {
          // Safe migration: prevent re-summing historical .jsonl.zst archives whose
          // original .jsonl totals were already folded into days/historicalTotals.
          zstTrackingStartedAt = new Date().toISOString();
          this.dirty = true;
        }
        this.data = {
          schemaVersion: SCHEMA_VERSION,
          sourcesVersion: SOURCES_VERSION,
          timezone: this.timezone,
          files: raw.files || {},
          days: raw.days || {},
          coverageStartedAt: raw.coverageStartedAt || null,
          earliestRecordedDate: raw.earliestRecordedDate || null,
          zstTrackingStartedAt,
          historicalTotals: raw.historicalTotals || {},
          backfillComplete: needsMultiSourceBackfill
            ? false
            : (typeof raw.backfillComplete === 'boolean'
              ? raw.backfillComplete
              : Object.keys(raw.days).length > 0),
        };
      }
    } catch {
      // 状态文件损坏时重新建立。
    }
  }

  save(force = false) {
    if (!this.dirty && !force) return;
    const now = Date.now();
    if (!force && now - this.lastSavedAt < ROLLING_SAVE_INTERVAL_MS) return;

    try {
      mkdirSync(this.baseDir, { recursive: true });
      const tmpPath = `${this.storagePath}.tmp.${process.pid}`;
      const json = JSON.stringify(this.data);
      writeFileSync(tmpPath, json, { mode: 0o600 });
      renameSync(tmpPath, this.storagePath);
      if (process.platform !== 'win32') {
        try { chmodSync(this.storagePath, 0o600); } catch { /* ignore */ }
      }
      this.dirty = false;
      this.lastSavedAt = now;
    } catch { /* 忽略磁盘写入错误 */ }
  }

  async saveAsync(force = false) {
    if (!this.dirty && !force) return;
    const now = Date.now();
    if (!force && now - this.lastSavedAt < ROLLING_SAVE_INTERVAL_MS) return;

    try {
      await fsPromises.mkdir(this.baseDir, { recursive: true });
      const tmpPath = `${this.storagePath}.tmp.${process.pid}`;
      const json = JSON.stringify(this.data);
      await fsPromises.writeFile(tmpPath, json, { mode: 0o600 });
      await fsPromises.rename(tmpPath, this.storagePath);
      if (process.platform !== 'win32') {
        try { await fsPromises.chmod(this.storagePath, 0o600); } catch { /* ignore */ }
      }
      this.dirty = false;
      this.lastSavedAt = now;
    } catch { /* 忽略异步磁盘写入错误 */ }
  }

  getEarliestDate() {
    if (this.data.earliestRecordedDate) return this.data.earliestRecordedDate;
    const sortedDays = Object.keys(this.data.days || {}).sort();
    if (sortedDays.length > 0) {
      this.data.earliestRecordedDate = sortedDays[0];
      this.dirty = true;
      return sortedDays[0];
    }
    return null;
  }

  pruneOldDays() {
    let changed = false;
    this.getEarliestDate();
    if (!this.data.historicalTotals) {
      this.data.historicalTotals = {};
    }

    const minTimestamp = Date.now() - (MAX_DAYS_RETENTION * 86400000);
    const minDate = toDateKey(minTimestamp, this.timezone);

    for (const date of Object.keys(this.data.days)) {
      if (date < minDate) {
        for (const [model, tokens] of Object.entries(this.data.days[date] || {})) {
          this.data.historicalTotals[model] = (this.data.historicalTotals[model] || 0) + (Number(tokens) || 0);
        }
        delete this.data.days[date];
        this.dirty = true;
        changed = true;
      }
    }

    if (this.data.files && typeof this.data.files === 'object') {
      for (const filePath of Object.keys(this.data.files)) {
        const stillExists = existsSync(filePath)
          || (filePath.endsWith('.jsonl') && existsSync(`${filePath}.zst`))
          || (filePath.endsWith('.jsonl.zst') && existsSync(filePath.slice(0, -4)));
        if (!stillExists) {
          delete this.data.files[filePath];
          this.dirty = true;
          changed = true;
        }
      }
    }
    if (changed) {
      this.snapshotRevision += 1;
      this.snapshotCache = null;
    }
  }

  rollbackTurApplied(fileRecord) {
    const applied = fileRecord?.turApplied;
    if (!applied || typeof applied !== 'object') return;
    let reverted = false;
    for (const [date, models] of Object.entries(applied)) {
      if (!this.data.days[date] || !models || typeof models !== 'object') continue;
      for (const [model, tokens] of Object.entries(models)) {
        const amt = Number(tokens) || 0;
        if (amt <= 0) continue;
        const next = (this.data.days[date][model] || 0) - amt;
        if (next <= 0) delete this.data.days[date][model];
        else this.data.days[date][model] = next;
        reverted = true;
      }
      if (Object.keys(this.data.days[date]).length === 0) delete this.data.days[date];
    }
    delete fileRecord.turApplied;
    if (reverted) {
      this.dirty = true;
      this.snapshotRevision += 1;
      this.snapshotCache = null;
    }
  }

  commitTurFallback(fileRecord, turEntries) {
    if (!turEntries || turEntries.length === 0 || fileRecord.hasTokenCount) return;
    if (!fileRecord.turSeenIds || typeof fileRecord.turSeenIds !== 'object') {
      fileRecord.turSeenIds = {};
    }
    if (!fileRecord.turApplied || typeof fileRecord.turApplied !== 'object') {
      fileRecord.turApplied = {};
    }
    let changed = false;
    for (const entry of turEntries) {
      if (entry.responseId && fileRecord.turSeenIds[entry.responseId]) continue;
      if (entry.responseId) {
        fileRecord.turSeenIds[entry.responseId] = 1;
        const keys = Object.keys(fileRecord.turSeenIds);
        if (keys.length > 256) delete fileRecord.turSeenIds[keys[0]];
      }
      if (!this.data.days[entry.date]) this.data.days[entry.date] = {};
      this.data.days[entry.date][entry.model] = (this.data.days[entry.date][entry.model] || 0) + entry.tokens;
      if (!fileRecord.turApplied[entry.date]) fileRecord.turApplied[entry.date] = {};
      fileRecord.turApplied[entry.date][entry.model] = (fileRecord.turApplied[entry.date][entry.model] || 0) + entry.tokens;
      changed = true;
    }
    if (changed) {
      this.dirty = true;
      this.snapshotRevision += 1;
      this.snapshotCache = null;
    }
  }

  processLine(line, fileRecord, dateFallback, turCollector = null) {
    if (!line || !line.trim()) return;
    try {
      const event = JSON.parse(line);
      if (event.type === 'session_meta') {
        const model = event.payload?.model || event.payload?.base_instructions?.provenance?.model;
        if (model && typeof model === 'string') fileRecord.currentModel = model;
      } else if (event.type === 'turn_context') {
        const model = event.payload?.model;
        if (model && typeof model === 'string') fileRecord.currentModel = model;
      } else if (event.type === 'event_msg' && event.payload?.type === 'token_count') {
        const total = Number(event.payload?.info?.total_token_usage?.total_tokens ?? event.payload?.total_token_usage?.total_tokens);
        if (Number.isFinite(total)) {
          if (!fileRecord.hasTokenCount) {
            this.rollbackTurApplied(fileRecord);
            fileRecord.hasTokenCount = true;
          }
          if (fileRecord.lastTotal === undefined || fileRecord.lastTotal === null) {
            fileRecord.lastTotal = total;
          } else {
            const delta = total - fileRecord.lastTotal;
            if (delta > 0) {
              const date = event.timestamp ? toDateKey(event.timestamp, this.timezone) : dateFallback;
              const model = fileRecord.currentModel || 'unknown';
              if (!this.data.days[date]) this.data.days[date] = {};
              this.data.days[date][model] = (this.data.days[date][model] || 0) + delta;
              fileRecord.lastTotal = total;
              this.dirty = true;
              this.snapshotRevision += 1;
              this.snapshotCache = null;
            } else if (delta < 0) {
              fileRecord.lastTotal = total;
            }
          }
        }
      } else if (event.type === 'token_usage_record' && turCollector && !fileRecord.hasTokenCount) {
        const usage = event.payload?.usage;
        if (usage && typeof usage === 'object') {
          const totalRaw = Number(usage.total_tokens);
          const computed = (Number(usage.input_tokens) || 0)
            + (Number(usage.cached_input_tokens) || 0)
            + (Number(usage.cache_write_input_tokens) || 0)
            + (Number(usage.output_tokens) || 0);
          const tokens = Number.isFinite(totalRaw) && totalRaw > 0 ? totalRaw : computed;
          if (Number.isFinite(tokens) && tokens > 0) {
            const model = (typeof event.payload?.model === 'string' && event.payload.model.trim())
              ? event.payload.model.trim()
              : (fileRecord.currentModel || 'unknown');
            const date = event.timestamp ? toDateKey(event.timestamp, this.timezone) : dateFallback;
            const responseId = typeof event.payload?.response_id === 'string' ? event.payload.response_id : '';
            turCollector.push({ date, model, tokens, responseId });
          }
        }
      } else if (event.message?.usage && typeof event.message.usage === 'object') {
        const u = event.message.usage;
        const model = String(event.message.model || fileRecord.currentModel || 'claude').trim();
        if (!model || model.startsWith('<')) return;
        const msgTokens = (Number(u.input_tokens) || 0)
          + (Number(u.cache_creation_input_tokens) || 0)
          + (Number(u.cache_read_input_tokens) || 0)
          + (Number(u.output_tokens) || 0);
        if (!Number.isFinite(msgTokens) || msgTokens <= 0) return;
        const msgId = String(event.message.id || event.requestId || event.uuid || '');
        if (!fileRecord.recentMsgs || typeof fileRecord.recentMsgs !== 'object') {
          fileRecord.recentMsgs = {};
        }
        const prevTokens = msgId ? (Number(fileRecord.recentMsgs[msgId]) || 0) : 0;
        if (msgTokens > prevTokens) {
          const delta = msgTokens - prevTokens;
          if (msgId) {
            fileRecord.recentMsgs[msgId] = msgTokens;
            const keys = Object.keys(fileRecord.recentMsgs);
            if (keys.length > 24) {
              delete fileRecord.recentMsgs[keys[0]];
            }
          }
          const date = event.timestamp ? toDateKey(event.timestamp, this.timezone) : dateFallback;
          if (!this.data.days[date]) this.data.days[date] = {};
          this.data.days[date][model] = (this.data.days[date][model] || 0) + delta;
          this.dirty = true;
          this.snapshotRevision += 1;
          this.snapshotCache = null;
        }
      }
    } catch { /* 忽略损坏的日志行 */ }
  }

  async scanAntigravityDbIncremental(filePath) {
    if (!this.enabled) return;
    let stat;
    try {
      stat = statSqliteWithWal(filePath);
    } catch (err) {
      if (err?.code === 'ENOENT' || !existsSync(filePath)) {
        if (this.data.files[filePath]) {
          delete this.data.files[filePath];
          this.dirty = true;
        }
      }
      return;
    }

    const fileId = stat.inode;
    let record = this.data.files[filePath];
    if (!record || record.inode !== fileId || typeof record.lastIdx !== 'number') {
      record = {
        inode: fileId,
        lastIdx: -1,
        mtime: 0,
        size: 0,
        walSize: 0,
        walMtime: 0,
      };
      this.data.files[filePath] = record;
      this.dirty = true;
    }

    if (record.mtime === stat.effectiveMtime
      && record.size === stat.size
      && (record.walSize || 0) === stat.walSize
      && (record.walMtime || 0) === stat.walMtime
      && record.lastIdx >= 0) {
      return;
    }

    const DatabaseSync = await getSqliteDatabaseSync();
    if (!DatabaseSync) return;

    const dateFallback = toDateKey(stat.effectiveMtime || Date.now(), this.timezone);
    let db;
    try {
      db = new DatabaseSync(filePath, { open: true, readOnly: true });
      const stmt = db.prepare(
        'SELECT g.idx AS idx, g.data AS data, s.metadata AS metadata FROM gen_metadata g LEFT JOIN steps s ON s.idx = g.idx WHERE g.idx > ? AND length(g.data) > 20 ORDER BY g.idx ASC'
      );
      const rows = typeof stmt.iterate === 'function' ? stmt.iterate(record.lastIdx) : stmt.all(record.lastIdx);
      let rowCounter = 0;
      for (const row of rows) {
        if (!this.enabled) break;
        const entries = parseAntigravityGenMetadataBlob(row.data);
        if (entries.length > 0) {
          const tsMs = parseAntigravityStepTimestamp(row.metadata);
          const date = tsMs ? toDateKey(tsMs, this.timezone) : dateFallback;
          if (!this.data.days[date]) this.data.days[date] = {};
          for (const entry of entries) {
            this.data.days[date][entry.model] = (this.data.days[date][entry.model] || 0) + entry.tokens;
          }
          this.dirty = true;
          this.snapshotRevision += 1;
          this.snapshotCache = null;
        }
        if (typeof row.idx === 'number' && row.idx > record.lastIdx) {
          record.lastIdx = row.idx;
        }
        if (++rowCounter % 200 === 0) {
          await new Promise(resolve => setImmediate(resolve));
        }
      }
      record.mtime = stat.effectiveMtime;
      record.size = stat.size;
      record.walSize = stat.walSize;
      record.walMtime = stat.walMtime;
      this.dirty = true;
    } catch {
      // 数据库正被写入或表结构为空时静默跳过，下轮继续。
    } finally {
      if (db) {
        try { db.close(); } catch { /* 忽略关闭异常 */ }
      }
    }
  }

  async scanZstdRolloutFile(filePath) {
    if (!this.enabled || !isZstdSupported()) return;
    let stat;
    try {
      stat = statSync(filePath);
    } catch (err) {
      if (err?.code === 'ENOENT' || !existsSync(filePath)) {
        if (this.data.files[filePath]) {
          delete this.data.files[filePath];
          this.dirty = true;
        }
      }
      return;
    }

    const fileId = stat.ino || `${stat.birthtimeMs || stat.ctimeMs || 0}`;
    const uncompressedPath = filePath.slice(0, -4);
    let record = this.data.files[filePath];
    if (!record && this.data.files[uncompressedPath]) {
      // Session was already tracked as .jsonl before Codex compressed it to .jsonl.zst.
      record = { ...this.data.files[uncompressedPath], inode: fileId, mtime: stat.mtimeMs, size: stat.size, zstDone: true };
      this.data.files[filePath] = record;
      delete this.data.files[uncompressedPath];
      this.dirty = true;
      return;
    }

    if (record && (record.zstDone || record.seededFromLegacyRollup)
      && record.size === stat.size && record.mtime === stat.mtimeMs) {
      return;
    }

    if (!record && this.data.zstTrackingStartedAt) {
      const cutoffMs = Date.parse(this.data.zstTrackingStartedAt);
      if (Number.isFinite(cutoffMs) && stat.mtimeMs <= cutoffMs) {
        // Legacy compressed archive already folded into historicalTotals/days prior to .zst support.
        this.data.files[filePath] = {
          inode: fileId,
          size: stat.size,
          mtime: stat.mtimeMs,
          seededFromLegacyRollup: true,
          zstDone: true,
        };
        this.dirty = true;
        return;
      }
    }

    if (record && record.seededFromLegacyRollup) {
      return;
    }

    const nextRecord = {
      inode: fileId,
      offset: 0,
      lastTotal: undefined,
      currentModel: 'unknown',
      hasTokenCount: false,
      mtime: stat.mtimeMs,
      size: stat.size,
      zstDone: false,
    };
    this.data.files[filePath] = nextRecord;
    this.dirty = true;

    const dateFallback = toDateKey(stat.mtimeMs || Date.now(), this.timezone);
    const turCollector = [];
    try {
      const compressed = readFileSync(filePath);
      const decompressed = zlib.zstdDecompressSync(compressed);
      let lineStart = 0;
      let lineCount = 0;
      for (let i = 0; i < decompressed.length; i++) {
        if (decompressed[i] !== 0x0a) continue;
        this.processLine(decompressed.toString('utf8', lineStart, i), nextRecord, dateFallback, turCollector);
        lineStart = i + 1;
        if (++lineCount % 500 === 0) {
          await new Promise(resolve => setImmediate(resolve));
        }
      }
      if (lineStart < decompressed.length) {
        this.processLine(decompressed.toString('utf8', lineStart), nextRecord, dateFallback, turCollector);
      }
      if (!nextRecord.hasTokenCount && turCollector.length > 0) {
        this.commitTurFallback(nextRecord, turCollector);
      }
      nextRecord.zstDone = true;
      nextRecord.offset = decompressed.length;
      nextRecord.size = stat.size;
      nextRecord.mtime = stat.mtimeMs;
      this.dirty = true;
    } catch {
      // Corrupted or unsupported zstd frame; skip safely without failing the engine.
    }
  }

  async scanFileIncremental(filePath) {
    if (!this.enabled) return;
    if (filePath.endsWith('.db')) {
      return this.scanAntigravityDbIncremental(filePath);
    }
    if (filePath.endsWith('.jsonl.zst')) {
      return this.scanZstdRolloutFile(filePath);
    }
    let stat;
    try {
      stat = statSync(filePath);
    } catch (err) {
      if (err?.code === 'ENOENT' || !existsSync(filePath)) {
        if (this.data.files[filePath]) {
          delete this.data.files[filePath];
          this.dirty = true;
        }
      }
      return;
    }

    let record = this.data.files[filePath];
    const fileId = stat.ino || `${stat.birthtimeMs || stat.ctimeMs || 0}`;
    if (!record || record.inode !== fileId || stat.size < (record.offset || 0)) {
      record = {
        inode: fileId,
        offset: 0,
        lastTotal: undefined,
        currentModel: 'unknown',
        hasTokenCount: false,
        mtime: stat.mtimeMs,
      };
      this.data.files[filePath] = record;
      this.dirty = true;
    } else {
      record.mtime = stat.mtimeMs;
      if (record.hasTokenCount === undefined && record.lastTotal !== undefined && record.lastTotal !== null) {
        record.hasTokenCount = true;
      }
    }

    if (stat.size <= record.offset) return;

    const initialOffset = record.offset;
    const dateFallback = toDateKey(stat.mtimeMs || Date.now(), this.timezone);
    const turCollector = [];
    let fd;
    try {
      fd = openSync(filePath, 'r');
      const buffer = Buffer.allocUnsafe(this.readChunkBytes);
      const fileEnd = stat.size;
      let pending = Buffer.alloc(0);
      let readPosition = record.offset;
      while (readPosition < fileEnd) {
        if (!this.enabled) break;
        const bytesToRead = Math.min(this.readChunkBytes, fileEnd - readPosition);
        const bytesRead = readSync(fd, buffer, 0, bytesToRead, readPosition);
        if (bytesRead <= 0) break;
        readPosition += bytesRead;
        const chunk = pending.length
          ? Buffer.concat([pending, buffer.subarray(0, bytesRead)])
          : buffer.subarray(0, bytesRead);
        let lineStart = 0;
        for (let i = 0; i < chunk.length; i++) {
          if (chunk[i] !== 0x0a) continue;
          this.processLine(chunk.toString('utf8', lineStart, i), record, dateFallback, turCollector);
          lineStart = i + 1;
        }
        pending = Buffer.from(chunk.subarray(lineStart));
        record.offset += lineStart;
        if (pending.length > 4 * 1024 * 1024) {
          // Avoid unbounded growth on malformed/non-JSONL input; skip to the next chunk boundary.
          record.offset += pending.length;
          pending = Buffer.alloc(0);
        }
        await new Promise(resolve => setImmediate(resolve));
      }
      if (!record.hasTokenCount && turCollector.length > 0) {
        this.commitTurFallback(record, turCollector);
      }
    } catch {
      // 保留已提交到完整换行处的偏移，下轮重读未完成尾行。
    } finally {
      if (record.offset !== initialOffset) {
        this.dirty = true;
      }
      if (fd !== undefined) try { closeSync(fd); } catch { /* 忽略关闭异常 */ }
    }
  }

  collectRecentFilesInDir(dirPath, suffix, recentCutoffMs, nowMs) {
    let dirStat;
    try {
      dirStat = statSync(dirPath);
    } catch {
      this.dirScanCache.delete(dirPath);
      return { subdirs: [], files: [] };
    }
    const maxCacheAgeMs = suffix === '.db' ? 30000 : 300000;
    const cached = this.dirScanCache.get(dirPath);
    if (cached && cached.mtimeMs === dirStat.mtimeMs && (nowMs - cached.scannedAt) < maxCacheAgeMs) {
      return cached;
    }
    const subdirs = [];
    const files = [];
    try {
      const entries = readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const full = join(dirPath, entry.name);
        if (entry.isDirectory()) {
          subdirs.push(full);
        } else if (entry.isFile() && entry.name.endsWith(suffix)) {
          try {
            const effectiveMtime = suffix === '.db'
              ? statSqliteWithWal(full).effectiveMtime
              : statSync(full).mtimeMs;
            if (effectiveMtime >= recentCutoffMs) files.push(full);
          } catch {}
        }
      }
    } catch { /* 忽略权限错误 */ }
    const nextCache = { mtimeMs: dirStat.mtimeMs, scannedAt: nowMs, subdirs, files };
    if (this.dirScanCache.size > 512) this.dirScanCache.clear();
    this.dirScanCache.set(dirPath, nextCache);
    return nextCache;
  }

  collectSessionFiles(recentOnly = false) {
    const results = new Set();
    const nowMs = Date.now();
    const recentCutoffMs = nowMs - 7 * 86400000;
    const hotTrackedCutoffMs = nowMs - 48 * 3600000;
    if (recentOnly) this.incrementalSweepCounter += 1;
    const includeColdTracked = !recentOnly || (this.incrementalSweepCounter % 10 === 0);
    const zstdOk = isZstdSupported();

    const addRolloutFile = (fullPath) => {
      if (fullPath.endsWith('.jsonl.zst')) {
        if (!zstdOk) return;
        const jsonlSibling = fullPath.slice(0, -4);
        if (results.has(jsonlSibling) || existsSync(jsonlSibling)) return;
        results.add(fullPath);
        return;
      }
      results.add(fullPath);
    };

    // 1. 已追踪活跃会话文件优先纳入检查（长会话跨天不断流）；
    // recentOnly 模式下仅每轮检查近 48h 活跃过或尚未记录 mtime 的热文件，每 10 轮做一次全量兜底巡检，
    // 消除数百个历史冷文件每 30 秒重复 statSync/existsSync 的系统调用风暴。
    if (this.data.files) {
      for (const [filePath, rec] of Object.entries(this.data.files)) {
        if (filePath.endsWith('.jsonl.zst') && !zstdOk) continue;
        let isHot = !rec || typeof rec.mtime !== 'number' || rec.mtime >= hotTrackedCutoffMs;
        if (!isHot && filePath.endsWith('.db') && !includeColdTracked) {
          try {
            const walStat = statSync(`${filePath}-wal`);
            if (walStat.mtimeMs >= hotTrackedCutoffMs || walStat.size !== (rec.walSize || 0)) {
              isHot = true;
            }
          } catch { /* no active wal */ }
        }
        if (!isHot && !includeColdTracked) continue;
        if (existsSync(filePath)) {
          results.add(filePath);
        }
      }
    }

    // 2. Codex 会话文件 (~/.codex/sessions)
    if (this.sessionsDir && existsSync(this.sessionsDir)) {
      const isRolloutName = (name) => name.startsWith('rollout-')
        && (name.endsWith('.jsonl') || (zstdOk && name.endsWith('.jsonl.zst')));
      if (recentOnly) {
        const targetDays = new Set();
        for (let i = 0; i < 7; i++) {
          const dateStr = shiftDateKey(toDateKey(nowMs, this.timezone), -i);
          targetDays.add(dateStr.replace(/-/g, '/'));
        }

        for (const dateRel of targetDays) {
          const dir = join(this.sessionsDir, dateRel);
          if (!existsSync(dir)) continue;
          try {
            const entries = readdirSync(dir, { withFileTypes: true });
            for (const entry of entries) {
              if (entry.isFile() && isRolloutName(entry.name)) {
                addRolloutFile(join(dir, entry.name));
              }
            }
          } catch {}
        }

        try {
          const rootEntries = readdirSync(this.sessionsDir, { withFileTypes: true });
          for (const entry of rootEntries) {
            if (entry.isFile() && isRolloutName(entry.name)) {
              addRolloutFile(join(this.sessionsDir, entry.name));
            }
          }
        } catch {}
      } else {
        const queue = [this.sessionsDir];
        while (queue.length > 0) {
          const current = queue.shift();
          try {
            const entries = readdirSync(current, { withFileTypes: true });
            for (const entry of entries) {
              const full = join(current, entry.name);
              if (entry.isDirectory()) {
                queue.push(full);
              } else if (entry.isFile() && isRolloutName(entry.name)) {
                addRolloutFile(full);
              }
            }
          } catch { /* 忽略权限错误 */ }
        }
      }
    }

    // 3. Claude 会话文件 (~/.claude/projects/**/*.jsonl)
    if (this.claudeProjectsDir && existsSync(this.claudeProjectsDir)) {
      const queue = [this.claudeProjectsDir];
      while (queue.length > 0) {
        const current = queue.shift();
        if (recentOnly) {
          const scanned = this.collectRecentFilesInDir(current, '.jsonl', recentCutoffMs, nowMs);
          for (const sub of scanned.subdirs) queue.push(sub);
          for (const f of scanned.files) results.add(f);
        } else {
          try {
            const entries = readdirSync(current, { withFileTypes: true });
            for (const entry of entries) {
              const full = join(current, entry.name);
              if (entry.isDirectory()) {
                queue.push(full);
              } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
                results.add(full);
              }
            }
          } catch { /* 忽略权限错误 */ }
        }
      }
    }

    // 4. Antigravity / Antigravity IDE 会话数据库 (~/.gemini/antigravity/conversations/*.db)
    if (this.antigravityDir && existsSync(this.antigravityDir)) {
      if (recentOnly) {
        const scanned = this.collectRecentFilesInDir(this.antigravityDir, '.db', recentCutoffMs, nowMs);
        for (const f of scanned.files) results.add(f);
      } else {
        try {
          const entries = readdirSync(this.antigravityDir, { withFileTypes: true });
          for (const entry of entries) {
            if (entry.isFile() && entry.name.endsWith('.db')) {
              results.add(join(this.antigravityDir, entry.name));
            }
          }
        } catch { /* 忽略权限错误 */ }
      }
    }

    return [...results];
  }

  async runBackfillWorker() {
    if (this.backfillInProgress) return;
    this.backfillInProgress = true;
    this.status = 'building';

    try {
      const files = this.collectSessionFiles(false);
      if (!this.data.coverageStartedAt) {
        this.data.coverageStartedAt = new Date().toISOString();
      }

      const chunkSize = 5;
      for (let i = 0; i < files.length; i += chunkSize) {
        const batch = files.slice(i, i + chunkSize);
        for (const file of batch) {
          if (!this.enabled) break;
          await this.scanFileIncremental(file);
        }
        if (!this.enabled) break;
        await new Promise(r => setImmediate(r));
      }

      this.pruneOldDays();
      this.data.backfillComplete = this.enabled;
      this.dirty = true;
      this.snapshotRevision += 1;
      this.snapshotCache = null;
      this.save(true);
      this.status = this.enabled ? 'ready' : 'disabled';
    } catch {
      this.status = this.enabled ? 'error' : 'disabled';
    } finally {
      this.backfillInProgress = false;
    }
  }

  scanIncremental() {
    if (!this.enabled) return Promise.resolve(false);
    if (this.backfillInProgress) return Promise.resolve(false);
    if (this.scanPromise) return this.scanPromise;
    this.scanPromise = (async () => {
      const startRevision = this.snapshotRevision;
      try {
        const files = this.collectSessionFiles(true);
        for (const file of files) {
          await this.scanFileIncremental(file);
        }
        const now = Date.now();
        const todayKey = toDateKey(now, this.timezone);
        if (this.lastPruneDate !== todayKey || (now - this.lastPruneAt) >= 1800000) {
          this.pruneOldDays();
          this.lastPruneDate = todayKey;
          this.lastPruneAt = now;
        }
        await this.saveAsync(false);
        this.status = 'ready';
      } catch {
        this.status = 'ready';
      }
      return this.snapshotRevision !== startRevision;
    })().finally(() => { this.scanPromise = null; });
    return this.scanPromise;
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    const wasEnabled = this.enabled;
    this.enabled = next;
    if (!next) {
      this.status = 'disabled';
      return;
    }
    if (!this.initialized) this.init();
    else if (!wasEnabled) {
      this.status = Object.keys(this.data.days).length ? 'ready' : 'building';
      if (!this.data.backfillComplete) this.runBackfillWorker().catch(() => {});
      else this.scanIncremental();
    }
  }

  calculateRollup() {
    const todayDate = toDateKey(Date.now(), this.timezone);
    const getDates = (count) => {
      const dates = [];
      const today = toDateKey(Date.now(), this.timezone);
      for (let i = 0; i < count; i++) dates.push(shiftDateKey(today, -i));
      return new Set(dates);
    };

    const dates7 = getDates(7);
    const dates30 = getDates(30);

    this.getEarliestDate();
    const aggregates = {
      today: {},
      days7: {},
      days30: {},
      allTime: { ...(this.data.historicalTotals || {}) },
    };

    for (const [date, models] of Object.entries(this.data.days)) {
      const inToday = date === todayDate;
      const in7 = dates7.has(date);
      const in30 = dates30.has(date);

      for (const [model, tokens] of Object.entries(models)) {
        const count = Number(tokens) || 0;
        if (count <= 0) continue;
        if (inToday) aggregates.today[model] = (aggregates.today[model] || 0) + count;
        if (in7) aggregates.days7[model] = (aggregates.days7[model] || 0) + count;
        if (in30) aggregates.days30[model] = (aggregates.days30[model] || 0) + count;
        aggregates.allTime[model] = (aggregates.allTime[model] || 0) + count;
      }
    }

    const formatRange = (agg) => {
      const familyTotals = new Map();
      for (const [model, tokens] of Object.entries(agg)) {
        const family = classifyModel(model);
        const familyEntry = familyTotals.get(family) || { tokens: 0, models: [] };
        familyEntry.tokens += tokens;
        familyEntry.models.push({ id: model, tokens, formatted: formatTokenCount(tokens) });
        familyTotals.set(family, familyEntry);
      }

      const total = [...familyTotals.values()].reduce((sum, family) => sum + family.tokens, 0);
      const totalFormatted = formatTokenCount(total);
      const calcPct = (value, denominator) => denominator > 0 ? ((value / denominator) * 100).toFixed(1) + '%' : '—';
      const primaryFamilies = ['GPT', 'Gemini'];
      const additionalFamilies = TOKEN_FAMILY_ORDER
        .filter(family => !primaryFamilies.includes(family) && (familyTotals.get(family)?.tokens || 0) > 0)
        .sort((a, b) => familyTotals.get(b).tokens - familyTotals.get(a).tokens
          || TOKEN_FAMILY_ORDER.indexOf(a) - TOKEN_FAMILY_ORDER.indexOf(b));
      const orderedFamilies = [...primaryFamilies, ...additionalFamilies];
      const items = orderedFamilies.map(family => {
        const familyEntry = familyTotals.get(family) || { tokens: 0, models: [] };
        const key = family === 'Other' ? 'other' : family.toLowerCase();
        const models = familyEntry.models.sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id));
        return {
          key,
          label: family,
          tokens: familyEntry.tokens,
          formatted: formatTokenCount(familyEntry.tokens),
          percent: calcPct(familyEntry.tokens, total),
          models: models.map(model => ({ ...model, percent: calcPct(model.tokens, familyEntry.tokens) })),
        };
      });
      const summaryItems = items.length > 3
        ? [
          ...items.slice(0, 3),
          (() => {
            const overflowItems = items.slice(3);
            const tokens = overflowItems.reduce((sum, item) => sum + item.tokens, 0);
            return {
              key: 'overflow',
              label: 'Other models',
              modelCount: overflowItems.length,
              tokens,
              formatted: formatTokenCount(tokens),
              percent: calcPct(tokens, total),
            };
          })(),
        ]
        : items;

      return {
        total,
        totalFormatted,
        items,
        summaryItems,
      };
    };

    return {
      today: formatRange(aggregates.today),
      days7: formatRange(aggregates.days7),
      days30: formatRange(aggregates.days30),
      allTime: formatRange(aggregates.allTime),
    };
  }

  getSnapshot() {
    const today = toDateKey(Date.now(), this.timezone);
    const cacheKey = `${this.snapshotRevision}:${today}:${this.status}`;
    if (this.snapshotCache?.key === cacheKey) return this.snapshotCache.value;
    const ranges = this.calculateRollup();
    const value = {
      status: this.status,
      selectedRange: 'today',
      ranges,
      coverageStartedAt: this.data.coverageStartedAt,
      earliestRecordedDate: this.getEarliestDate(),
      backfillComplete: Boolean(this.data.backfillComplete),
      fileCount: Object.keys(this.data.files || {}).length,
      error: null,
      timezone: this.timezone,
    };
    this.snapshotCache = { key: cacheKey, value };
    return value;
  }
}

export class ExtendedUsageCoordinator {
  constructor(options = {}) {
    this.settings = options.settings || {};
    this.geminiManager = new GeminiQuotaManager({
      ...(options.gemini || {}),
      enableDynamicPriority: Boolean(this.settings.enableDynamicPriority),
    });
    this.tokenEngine = new TokenRollupEngine({ timezone: this.settings.timezone || TIMEZONE, ...(options.tokens || {}) });
    this.initialized = { tokens: false, gemini: false };
  }

  updateSettings(settings = {}) {
    this.settings = settings;
    if (settings.timezone && settings.timezone !== this.tokenEngine.timezone) {
      this.tokenEngine.timezone = settings.timezone;
      this.tokenEngine.data = {
        schemaVersion: SCHEMA_VERSION,
        sourcesVersion: SOURCES_VERSION,
        timezone: settings.timezone,
        files: {}, days: {}, coverageStartedAt: null,
        earliestRecordedDate: null, zstTrackingStartedAt: null,
        historicalTotals: {}, backfillComplete: false,
      };
      this.tokenEngine.snapshotRevision += 1;
      this.tokenEngine.snapshotCache = null;
      this.tokenEngine.dirty = true;
      this.tokenEngine.save(true);
      this.tokenEngine.initialized = false;
      this.initialized.tokens = false;
    }
    if (this.geminiManager) {
      this.geminiManager.enableDynamicPriority = Boolean(settings.enableDynamicPriority);
    }
    const shouldRunGemini = Boolean(settings.enableGoogleAiPro || settings.enableDynamicPriority);
    this.tokenEngine.setEnabled(Boolean(settings.enableTokenUsage));
    if (settings.enableTokenUsage) this.initialized.tokens = true;
    if (shouldRunGemini) this.initGemini();
  }

  init() {
    if (this.settings.enableTokenUsage) this.initTokens();
    if (this.settings.enableGoogleAiPro || this.settings.enableDynamicPriority) this.initGemini();
  }

  initTokens() {
    if (this.initialized.tokens) return;
    this.initialized.tokens = true;
    this.tokenEngine.setEnabled(true);
  }

  initGemini() {
    if (this.initialized.gemini) return;
    this.initialized.gemini = true;
    this.geminiManager.fetchQuota().catch(() => {});
  }

  async refreshGemini(targetAccount = null) {
    if (!(this.settings.enableGoogleAiPro || this.settings.enableDynamicPriority)) return null;
    this.initGemini();
    return this.geminiManager.fetchQuota({ targetAccount });
  }

  scanTokensIncremental() {
    if (!this.settings.enableTokenUsage) return Promise.resolve(false);
    this.initTokens();
    return this.tokenEngine.scanIncremental();
  }

  getSnapshot() {
    const geminiEnabled = Boolean(this.settings.enableGoogleAiPro || this.settings.enableDynamicPriority);
    const tokensEnabled = Boolean(this.settings.enableTokenUsage);
    return {
      antigravity: geminiEnabled ? this.geminiManager.getSnapshot() : disabledGeminiSnapshot(),
      tokens: tokensEnabled ? this.tokenEngine.getSnapshot() : disabledTokenSnapshot(),
      timezone: this.tokenEngine.timezone,
    };
  }
}

function disabledGeminiSnapshot() {
  return { status: 'disabled', plan: 'Gemini AI Pro', selectedAccount: null, accounts: [], rows: [], fetchedAt: null, stale: false, error: null, enableDynamicPriority: false, poolStatus: null };
}

function disabledTokenSnapshot() {
  return { status: 'disabled', selectedRange: 'today', ranges: null, coverageStartedAt: null, earliestRecordedDate: null, error: null };
}

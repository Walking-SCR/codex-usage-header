/**
 * Codex Quota Header 渲染器。
 * 组件通过本机 CDP 挂载，但不会打开本地 HTTP 桥接。
 * 账号读取和调度由后台监控器负责。
 */
(() => {
  'use strict';

  const RUNTIME_VERSION = '3.14.0';
  // 内容标识：launcher 在注入前把本占位符替换为注入脚本的 sha256。
  // 任何代码改动都会改变哈希，从而触发 teardown + 重装，无需手动升版本。
  const CONTENT_HASH = '__INJECTED_CONTENT_HASH__';
  const HOST_TAG = 'codex-usage-header-host';
  const POPOVER_CLASS = 'codex-usage-popover-v24';
  const POPOVER_ID = 'codex-usage-details-v24';
  const SETTINGS_KEY = 'codexQuotaHeader.settings.v1';
  const COMMAND_BINDING_NAME = 'codexUsageHeaderCommandV1';
  const LEGACY_COMPONENTS = [
    'codex-usage-header', 'codex-usage-header-v2', 'codex-usage-header-v3',
    'codex-usage-header-v4', 'codex-usage-header-v5', 'codex-usage-header-v6',
    'codex-usage-header-v7', 'codex-usage-header-v8', 'codex-usage-header-v9',
    'codex-usage-header-v10', 'codex-usage-header-v11', 'codex-usage-header-v12',
    'codex-usage-header-v13', 'codex-usage-header-v14', 'codex-usage-header-v15',
    'codex-usage-header-v16', 'codex-usage-header-v17', 'codex-usage-header-v18',
    'codex-usage-header-v19', 'codex-usage-header-v20', 'codex-usage-header-v21',
    'codex-usage-header-v22', 'codex-usage-header-v23',
  ];
  const CONFIG = {
    debounceMs: 5000,
    refreshTimeoutMs: 25000,
    minimumSpinMs: 650,
    popoverGap: 8,
    viewportInset: 12,
    colors: {
      green: '#34C759',
      yellow: '#FF9500',
      red: '#FF3B30',
      track: 'rgba(120,120,128,.16)',
      muted: '#8E8E93',
    },
  };
  const INSTANCE_ID = "inst_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  if (window.__codexUsageHeaderInstalled__ === RUNTIME_VERSION
      && window.__codexUsageHeaderContentHash__ === CONTENT_HASH) {
    window.__codexUsageHeaderRemount?.();
    const existingEl = typeof document !== 'undefined' ? document.querySelector(HOST_TAG) : null;
    return {
      installed: true,
      version: RUNTIME_VERSION,
      contentHash: CONTENT_HASH,
      mounted: Boolean(existingEl && existingEl.isConnected),
      placement: existingEl?.dataset?.placement || null,
      mountable: window.__codexUsageHeaderDebug__?.getMountPoint?.()?.placement || null,
      url: typeof location !== 'undefined' ? location.href : '',
      title: typeof document !== 'undefined' ? document.title : '',
    };
  }
  try { window.__codexUsageHeaderTeardown__?.(); } catch { /* ignore */ }
  // 在初始化前彻底拔除当前 DOM 中所有的历史残留宿主和悬浮框节点
  if (typeof document !== "undefined") {
    document.querySelectorAll(HOST_TAG).forEach(el => { try { el.remove(); } catch {} });
    document.querySelectorAll("." + POPOVER_CLASS).forEach(el => { try { el.remove(); } catch {} });
    document.querySelectorAll("[data-quota-capsule]").forEach(el => { try { el.remove(); } catch {} });
  }
  window.__codexUsageHeaderActiveInstanceId__ = INSTANCE_ID;
  const DESIGN_ICONS = window.__codexUsageHeaderDesignIcons__ || {};
  const getAccountHealth = window.__codexUsageHeaderAccountHealth__ || (account => account.health || { state: 'healthy', code: 'ok', zh: '', en: '' });
  const designIcon = (name, className = '') => DESIGN_ICONS[name]
    ? '<img class="' + className + '" src="' + DESIGN_ICONS[name] + '" alt="" aria-hidden="true">'
    : '';
  const docLang = (typeof document !== "undefined" ? document.documentElement?.lang : "") || "";
  const navLang = (typeof navigator !== "undefined" && navigator?.language) || "";
  const defaultSettings = {
    locale: /^zh/i.test(docLang || navLang) ? "zh-CN" : "en-US",
    refreshIntervalSeconds: 30,
    enableGoogleAiPro: false,
    enableTokenUsage: false,
    enableResetCredits: false,
    maskAccountNames: false,
    headerPlatforms: 'both',
    headerAgAccount: 'auto',
    headerAgGroup: 'gemini',
  };

  function readLocalSetting(key, fallback = null) {
    try {
      return window.localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function safeSettings() {
    try {
      const saved = JSON.parse(readLocalSetting(SETTINGS_KEY, '{}') || '{}');
      return {
        locale: saved.locale === 'zh-CN' || saved.locale === 'en-US' ? saved.locale : defaultSettings.locale,
        refreshIntervalSeconds: Number(saved.refreshIntervalSeconds) === 60 ? 60 : 30,
        enableGoogleAiPro: Boolean(saved.enableGoogleAiPro ?? defaultSettings.enableGoogleAiPro),
        enableTokenUsage: Boolean(saved.enableTokenUsage ?? defaultSettings.enableTokenUsage),
        enableResetCredits: Boolean(saved.enableResetCredits ?? defaultSettings.enableResetCredits),
        maskAccountNames: Boolean(saved.maskAccountNames ?? defaultSettings.maskAccountNames),
        headerPlatforms: ['both', 'codex', 'antigravity'].includes(saved.headerPlatforms)
          ? saved.headerPlatforms
          : defaultSettings.headerPlatforms,
        headerAgAccount: typeof saved.headerAgAccount === 'string' && saved.headerAgAccount.trim()
          ? saved.headerAgAccount.trim()
          : defaultSettings.headerAgAccount,
        headerAgGroup: saved.headerAgGroup === 'claude' ? 'claude' : defaultSettings.headerAgGroup,
      };
    } catch {
      return { ...defaultSettings };
    }
  }

  let settings = safeSettings();
  let settingsDrawerOpen = false;
  let voucherExpanded = true;
  let claudeGptCollapsed = readLocalSetting(
    'codexQuotaHeader.claudeGptCollapsed',
    readLocalSetting('codexQuotaHeader.googleCollapsed', 'false'),
  ) === 'true';
  let usageState = {
    status: 'loading',
    primary: null,
    secondary: null,
    planType: null,
    showFiveHours: true,
    creditBalance: { value: null, displayValue: '—', unlimited: false },
    resetCredits: null,
    resetCreditDetails: [],
    resetCreditDetailsLoaded: false,
    resetCreditDetailsState: settings.enableResetCredits ? 'loading' : 'idle',
    lastUpdated: null,
    error: null,
  };
  let vouchersLoading = Boolean(settings.enableResetCredits);
  let extendedUsageState = {
    rebalanceState: 'idle',
    antigravity: {
      status: 'idle',
      plan: null,
      rows: [],
      fetchedAt: null,
      stale: false,
      error: null,
    },
    tokens: {
      status: 'idle',
      selectedRange: readLocalSetting('codexQuotaHeader.selectedTokenRange') || 'today',
      selectedModel: readLocalSetting('codexQuotaHeader.selectedTokenModel') || 'all',
      ranges: {
        today: null,
        days7: null,
        days30: null,
      },
      coverageStartedAt: null,
        earliestRecordedDate: null,
      error: null,
    },
    failover: {
      available: false,
      mode: 'openai',
      lifecycle_state: 'OPENAI_ACTIVE',
      external_model: null,
      resets_at: null,
      resets_at_iso: null,
    },
  };
  let failoverSwitching = false;
  let failoverRequestId = null;
  let failoverSwitchFrom = null;
  let failoverError = false;
  let failoverErrorTimer = null;
  let failoverTimeoutTimer = null;
  let rebalanceRequestId = null;
  let rebalanceFeedbackTimer = null;
  let lastManualRefresh = 0;
  let tokenModelMenuOpen = false;
  let currentMode = 'full';
  let host = null;
  let popover = null;
  let popoverState = 'closed';
  let popoverOpenedAt = 0;
  let lastOverlayOpenSyncAt = 0;
  let suppressHoverUntilLeave = false;
  let popoverShowTimer = null;
  let popoverHideTimer = null;
  let refreshState = 'idle';
  let refreshRequestId = null;
  let refreshSources = { primary: 'idle', google: 'idle', tokens: 'idle' };
  let refreshStartedAt = 0;
  let refreshStartedWallClockMs = 0;
  let refreshTimeoutTimer = null;
  let refreshSettleTimer = null;
  let resizeObserver = null;
  let mountObserver = null;
  let rootThemeObserver = null;
  let mountTimer = null;
  let healthTimer = null;
  let layoutFrame = null;
  let countdownTimer = null;
  // document/window 级监听器注册表：teardown 时统一移除，防止重复注入叠加。
  const trackedListeners = [];
  function on(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    trackedListeners.push([target, type, listener, options]);
  }
  function offAllTrackedListeners() {
    for (const [target, type, listener, options] of trackedListeners.splice(0)) {
      try { target.removeEventListener(type, listener, options); } catch { /* ignore */ }
    }
  }
  let commandCounter = 0;
  let hitAreaParent = null;
  let hitAreaParentStyle = null;
  let lastPointerX = null;
  let lastPointerY = null;
  let lastRenderedDark = null;
  const TIER_LADDER = [
    { mode: 'full', tightNano: false },
    { mode: 'compact', tightNano: false },
    { mode: 'minimal', tightNano: false },
    { mode: 'nano', tightNano: false },
    { mode: 'nano', tightNano: true },
  ];
  const tierMinWidthCache = new Map();
  const tierKey = (t, showGpt, showAg) => `${t.mode}:${t.tightNano ? 1 : 0}:${showGpt ? 1 : 0}:${showAg ? 1 : 0}`;
  const intlFormatterCache = new Map();

  function getCachedDateTimeFormat(locale, cacheKey, options) {
    const fullKey = locale + '|' + cacheKey;
    let fmt = intlFormatterCache.get(fullKey);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat(locale, options);
      if (intlFormatterCache.size > 64) intlFormatterCache.clear();
      intlFormatterCache.set(fullKey, fmt);
    }
    return fmt;
  }

  const I18N = {
    'zh-CN': {
      title: '用量额度',
      subtitle: '合理AI协作，人负责思考，AI负责执行',
      usageTitle: '使用额度',
      details: 'Codex 用量额度详情',
      toggleDetails: '展开或收起用量详情',
      fiveHours: '5小时',
      sevenDays: '7天',
      remaining: '剩余',
      resetAt: '重置',
      untilReset: '剩余',
      imminent: '即将重置',
      minutes: '分钟',
      hours: '小时',
      days: '天',
      resetCredits: '额度重置券',
      available: '次可用',
      balance: '额度余额',
      unlimited: '无限额度',
      waiting: '等待首次更新',
      syncing: '正在同步额度…',
      unavailable: '暂时无法读取额度，请确认 Codex 已登录',
      usageErrorTimeout: 'Codex 额度读取超时，稍后将自动重试',
      usageErrorAuth: '无法读取 Codex 额度，请确认账号已登录',
      usageErrorProtocol: 'Codex 额度接口版本不兼容，兼容模式仍读取失败',
      usageErrorServer: 'Codex App Server 暂时不可用，正在自动重连',
      usageErrorUnknown: 'Codex 额度读取失败，稍后将自动重试',
      cachedStatus: '缓存数据',
      serviceIssue: '服务暂不可用',
      reorder: '重排',
      reordering: '正在重排…',
      reordered: '已重排',
      reorderFailed: '重排失败',
      coolingUntil: '冷却至',
      quotaExhaustedFive: '5小时额度已用尽',
      quotaExhaustedWeekly: '7天额度已用尽',
      refresh: '刷新额度',
      refreshing: '正在刷新额度',
      refreshFailed: '更新失败，当前显示上次数据',
      refreshTimeout: '刷新超时，请重试',
      autoRefresh: '自动刷新',
      seconds: '秒',
      minute: '分钟',
      close: '关闭',
      usage: '使用量',
      resetDetails: '可用重置额度',
      noResetDetails: '暂无可用重置额度明细',
      expires: '到期',
      fullReset: '完全重置（每周 + 5 小时）',
      expiresOn: '将于',
      timezone: 'GMT+8',
      expiresSuffix: '到期',
      locale: '切换语言',
      settingsSaved: '刷新频率已保存',
      geminiTitle: 'Google AI Pro', // Gemini AI Pro compatibility
      tokenUsage: 'Token使用量', // Token处理量
      model: '模型',
      allModels: '汇总',
      familySubtotal: '小计',
      shareOfTotal: '占总计',
      shareOfFamily: '占分类',
      otherModelsTotal: '其他模型合计',
      modelFamilies: '类',
      noModelUsage: '当前周期暂无型号用量',
      unknownModel: '未知型号',
      toggleGoogle: 'Google AI Pro (开启/关闭)',
      toggleStats: 'Token使用量 (开启/关闭)',
      toggleVouchers: '额度重置券 (开启/关闭)',
      toggleAccountMask: '显示/隐藏账号名称',
      toggleClaudeRows: '显示/隐藏 Claude 用量行',
      loadingVouchers: '正在加载重置券…',
      noGoogleAccounts: '未检测到本地 Google AI Pro 账号配置',
      noResetCoupons: '暂无可用重置券',
      resetDetailsUnavailable: '已读取可用次数，但当前接口未返回重置券明细',
      today: '今天',
      days7: '近7日',
      days30: '近30日',
      allTime: '累计',
      singleModelDedicated: '独占承载',
      familyUsage: '用量',
      total: '总计',
      other: '其他',
      noData: '暂无数据',
      staleData: '数据可能已过期',
      buildingHistory: '正在整理历史用量',
      partiallyRefreshed: '部分数据已更新',
      gptSectionTitle: 'GPT 剩余额度',
      statusOk: '健康',
      statusWarn: '偏低',
      statusCrit: '告急',
      weeklyOnly: '仅周额度',
      lowAlert: '存在低额度窗口',
      configTitle: '顶栏显示配置',
      configToggle: '配置顶栏显示与账号',
      configClose: '收起配置',
      configPlatforms: '顶栏显示平台',
      platBoth: '双端 (GPT + AG)',
      platGpt: '仅 GPT',
      platAg: '仅 Antigravity',
      configAgAccount: 'Antigravity 顶栏账号',
      accAuto: '跟随当前',
      resetAuto: '恢复跟随当前',
      configAgGroup: 'Antigravity 顶栏模型组',
      groupGemini: 'Gemini (5h / 7d)',
      groupClaude: 'Claude & GPT (5h / 7d)',
      agAutoHintPrefix: '当前顶栏跟随卡片所选账号：',
      agPinnedHintPrefix: '顶栏已固定账号：',
      voucherToggleLabel: '展开或收起额度重置券明细',
    },
    'en-US': {
      title: 'Usage quota',
      subtitle: 'People think, AI executes—collaborate wisely',
      usageTitle: 'Usage quota',
      details: 'Codex usage quota details',
      toggleDetails: 'Toggle usage details',
      fiveHours: '5 hours',
      sevenDays: '7 days',
      remaining: 'Remaining',
      resetAt: 'Resets',
      untilReset: 'remaining',
      imminent: 'Resetting soon',
      minutes: 'min',
      hours: 'hr',
      days: 'days',
      resetCredits: 'Reset credits',
      available: 'available',
      balance: 'Credit balance',
      unlimited: 'Unlimited',
      waiting: 'Waiting for first update',
      syncing: 'Syncing quota…',
      unavailable: 'Quota unavailable. Confirm Codex is signed in.',
      usageErrorTimeout: 'Codex quota request timed out. It will retry automatically.',
      usageErrorAuth: 'Codex quota unavailable. Confirm the account is signed in.',
      usageErrorProtocol: 'Codex quota protocol mismatch. Compatibility fallback also failed.',
      usageErrorServer: 'Codex App Server is temporarily unavailable. Reconnecting automatically.',
      usageErrorUnknown: 'Codex quota request failed. It will retry automatically.',
      cachedStatus: 'Cached data',
      serviceIssue: 'Service unavailable',
      reorder: 'Reorder',
      reordering: 'Reordering…',
      reordered: 'Reordered',
      reorderFailed: 'Reorder failed',
      coolingUntil: 'Cooling until',
      quotaExhaustedFive: '5-hour quota exhausted',
      quotaExhaustedWeekly: '7-day quota exhausted',
      refresh: 'Refresh quota',
      refreshing: 'Refreshing quota',
      refreshFailed: 'Refresh failed, showing previous data',
      refreshTimeout: 'Refresh timed out. Try again',
      autoRefresh: 'Auto refresh',
      seconds: 'sec',
      minute: 'min',
      close: 'Close',
      usage: 'Usage',
      resetDetails: 'Available reset credits',
      noResetDetails: 'No reset credit details available',
      expires: 'Expires',
      fullReset: 'Full reset (Weekly + 5 hr)',
      expiresOn: 'Expires',
      timezone: 'GMT+8',
      expiresSuffix: '',
      locale: 'Switch language',
      settingsSaved: 'Refresh interval saved',
      geminiTitle: 'Google AI Pro', // Gemini AI Pro compatibility
      tokenUsage: 'Token usage',
      model: 'Model',
      allModels: 'Summary',
      familySubtotal: 'Subtotal',
      shareOfTotal: 'of total',
      shareOfFamily: 'of family',
      otherModelsTotal: 'Other models',
      modelFamilies: 'families',
      noModelUsage: 'No model usage in this period',
      unknownModel: 'Unknown model',
      toggleGoogle: 'Google AI Pro (Toggle on/off)',
      toggleStats: 'Token usage (Toggle on/off)',
      toggleVouchers: 'Reset credits (Toggle on/off)',
      toggleAccountMask: 'Toggle account name mask',
      toggleClaudeRows: 'Show/hide Claude usage rows',
      loadingVouchers: 'Loading reset credits…',
      noGoogleAccounts: 'No local Google AI Pro accounts found',
      noResetCoupons: 'No available reset coupons',
      resetDetailsUnavailable: 'Available count loaded; reset-credit details were not returned',
      today: 'Today',
      days7: 'Last 7 days',
      days30: 'Last 30 days',
      allTime: 'All time',
      singleModelDedicated: 'Dedicated',
      familyUsage: 'Usage',
      total: 'Total',
      other: 'Other',
      noData: 'No data',
      staleData: 'Data may be stale',
      buildingHistory: 'Building usage history',
      partiallyRefreshed: 'Partially refreshed',
      gptSectionTitle: 'GPT Remaining',
      statusOk: 'Healthy',
      statusWarn: 'Low',
      statusCrit: 'Critical',
      weeklyOnly: 'Weekly only',
      lowAlert: 'Low quota alert',
      configTitle: 'Header Display Settings',
      configToggle: 'Configure header display & account',
      configClose: 'Close settings',
      configPlatforms: 'Header Platforms',
      platBoth: 'Both (GPT + AG)',
      platGpt: 'GPT only',
      platAg: 'Antigravity only',
      configAgAccount: 'Antigravity Header Account',
      accAuto: 'Auto',
      resetAuto: 'Follow current',
      configAgGroup: 'Antigravity Header Group',
      groupGemini: 'Gemini (5h / 7d)',
      groupClaude: 'Claude & GPT (5h / 7d)',
      agAutoHintPrefix: 'Header mirrors selected account: ',
      agPinnedHintPrefix: 'Header pinned to: ',
      voucherToggleLabel: 'Toggle reset voucher details',
    },
  };

  const t = key => I18N[settings.locale][key] || key;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));

  function staleIndicatorText() {
    const anti = extendedUsageState.antigravity || {};
    const tokens = extendedUsageState.tokens || {};
    const issue = usageState.status === 'error' || Boolean(usageState.error)
      || anti.status === 'error' || Boolean(anti.stale) || tokens.status === 'error';
    if (!issue) return '';
    const cached = usageState.status === 'ready' || Boolean(anti.fetchedAt)
      || Boolean(tokens.ranges?.today || tokens.ranges?.days7 || tokens.ranges?.days30);
    return t(cached ? 'cachedStatus' : 'serviceIssue');
  }

  function parseRgbLuminance(bg) {
    if (!bg || typeof bg !== 'string') return null;
    const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const alpha = m[4] !== undefined ? Number(m[4]) : 1;
    if (!Number.isFinite(alpha) || alpha <= 0.05) return null;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function isDarkAppearance() {
    const root = document.documentElement;
    const body = document.body;
    const checkEl = el => {
      if (!el) return '';
      const ds = el.dataset || {};
      const attr = ds.theme || ds.colorScheme || ds.mode || ds.agyTheme || ds.newuxTheme
        || el.getAttribute?.('data-theme') || el.getAttribute?.('data-mode')
        || el.getAttribute?.('data-agy-theme') || el.getAttribute?.('data-newux-theme') || '';
      if (/dark/i.test(attr)) return 'dark';
      if (/light/i.test(attr)) return 'light';
      const cls = el.classList;
      if (cls) {
        if (cls.contains('dark') || cls.contains('dark-theme') || cls.contains('theme-dark') || cls.contains('vs-dark')) return 'dark';
        if (cls.contains('light') || cls.contains('light-theme') || cls.contains('theme-light') || cls.contains('vs')) return 'light';
      }
      return '';
    };
    const declared = checkEl(root) || checkEl(body);
    if (declared) return declared === 'dark';

    try {
      const rootStyle = root ? getComputedStyle(root) : null;
      const bodyStyle = body ? getComputedStyle(body) : null;
      const cs = String(bodyStyle?.colorScheme || rootStyle?.colorScheme || '').toLowerCase();
      if (cs === 'dark' || cs === 'only dark') return true;
      if (cs === 'light' || cs === 'only light') return false;
      const lum = parseRgbLuminance(bodyStyle?.backgroundColor) ?? parseRgbLuminance(rootStyle?.backgroundColor);
      if (lum !== null) return lum < 128;
      // Antigravity CDP fallback: root/body may be transparent while inner hub surface carries #070708 etc.
      const surface = document.querySelector?.('[class*="agy-layout-vars"], [class*="@container/titlebar"], #root, #app, main');
      if (surface) {
        const surfaceLum = parseRgbLuminance(getComputedStyle(surface)?.backgroundColor);
        if (surfaceLum !== null) return surfaceLum < 128;
      }
    } catch { /* ignore style access errors */ }

    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function displayTimeZone() {
    if (extendedUsageState.timezone) return extendedUsageState.timezone;
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'; }
    catch { return 'Asia/Shanghai'; }
  }

  function formatRecoveryTime(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    return formatDate(Math.floor(timestamp / 1000), true);
  }

  function classifyDiagnosticsError(error) {
    if (!error) return 'NONE';
    const str = String(error?.message || error?.kind || error || '').toLowerCase();
    if (str.includes('timeout')) return 'TIMEOUT';
    if (str.includes('auth') || str.includes('401') || str.includes('403')) return 'AUTH_ERROR';
    if (str.includes('429') || str.includes('rate')) return 'RATE_LIMITED';
    if (str.includes('500') || str.includes('502') || str.includes('503') || str.includes('server')) return 'SERVER_ERROR';
    if (str.includes('protocol') || str.includes('mismatch')) return 'PROTOCOL_ERROR';
    if (str.includes('network') || str.includes('econnrefused')) return 'NETWORK_ERROR';
    return 'UNKNOWN_ERROR';
  }

  function buildSanitizedDiagnostics() {
    const mountCount = typeof document !== 'undefined' ? document.querySelectorAll('codex-usage-header-host').length : 1;
    const appServerDiag = window.__codexUsageHeaderAppServerDiagnostics__ || {};

    const codexStatus = usageState.status || 'unknown';
    const codexLastUpdated = usageState.lastUpdated ? new Date(usageState.lastUpdated).toISOString() : 'none';
    const codexErrorClass = classifyDiagnosticsError(usageState.error);

    const anti = extendedUsageState.antigravity || {};
    const googleEnabled = Boolean(settings.enableGoogleAiPro);
    const googleAccountsCount = (anti.accounts || []).length;
    const googleLastUpdated = anti.fetchedAt ? new Date(anti.fetchedAt).toISOString() : 'none';
    const googleErrorClass = classifyDiagnosticsError(anti.error);

    const tokens = extendedUsageState.tokens || {};
    const tokensEnabled = Boolean(settings.enableTokenUsage);
    const tokensStatus = tokens.status || 'unknown';
    const tokensBackfilled = tokens.backfillComplete !== false;
    const tokensFileCount = tokens.fileCount ?? (tokens.data?.files ? Object.keys(tokens.data.files).length : 'none');

    const failoverMode = extendedUsageState.failover?.mode || 'openai';
    const failoverState = extendedUsageState.failover?.lifecycle_state || 'ACTIVE';

    const lines = [
      '=== Codex Quota Header Diagnostics ===',
      `Version: ${RUNTIME_VERSION}`,
      `Mount Instances: ${mountCount}`,
      `Platform: ${typeof navigator !== 'undefined' ? navigator.platform : 'unknown'}`,
      `Failover Mode: ${failoverMode} (${failoverState})`,
      '',
      '[Data Source: Codex Primary]',
      `  Status: ${codexStatus}`,
      `  Last Success: ${codexLastUpdated}`,
      `  Error Category: ${codexErrorClass}`,
      `  App Server Connected: ${appServerDiag.connected ?? appServerDiag.initialized ?? 'unknown'}`,
      '',
      '[Data Source: Google AI Pro]',
      `  Enabled: ${googleEnabled}`,
      `  Accounts Detected: ${googleAccountsCount}`,
      `  Last Success: ${googleLastUpdated}`,
      `  Error Category: ${googleErrorClass}`,
      '',
      '[Data Source: Token Engine]',
      `  Enabled: ${tokensEnabled}`,
      `  Status: ${tokensStatus}`,
      `  Backfill Complete: ${tokensBackfilled}`,
      `  Tracked Files: ${tokensFileCount}`,
      `  Coverage Start: ${tokens.earliestRecordedDate || 'none'}`,
    ];
    return lines.join('\n');
  }

  function finishFailoverFeedback(state, commandId = null) {
    if (commandId && commandId !== failoverRequestId) return false;
    if (failoverTimeoutTimer) clearTimeout(failoverTimeoutTimer);
    failoverTimeoutTimer = null;
    failoverSwitching = false;
    failoverRequestId = null;
    failoverSwitchFrom = null;
    if (state === 'error') {
      failoverError = true;
      if (failoverErrorTimer) clearTimeout(failoverErrorTimer);
      failoverErrorTimer = setTimeout(() => {
        failoverError = false;
        failoverErrorTimer = null;
        if (popover?.classList.contains('is-visible')) renderPopover();
      }, 2500);
    }
    if (popover?.classList.contains('is-visible')) {
      renderPopover();
      positionPopover();
    }
    return true;
  }

  function finishRebalanceFeedback(state, commandId = null) {
    if (commandId && commandId !== rebalanceRequestId) return false;
    if (rebalanceFeedbackTimer) clearTimeout(rebalanceFeedbackTimer);
    rebalanceFeedbackTimer = null;
    extendedUsageState.rebalanceState = state;
    if (popover?.classList.contains('is-visible')) {
      renderPopover();
      positionPopover();
    }
    if (state === 'success' || state === 'error') {
      rebalanceFeedbackTimer = setTimeout(() => {
        extendedUsageState.rebalanceState = 'idle';
        rebalanceRequestId = null;
        rebalanceFeedbackTimer = null;
        if (popover?.classList.contains('is-visible')) renderPopover();
      }, 2200);
    }
    return true;
  }

  function applyCommandAck(ack = {}) {
    if (ack.kind === 'rebalance' && ack.id === rebalanceRequestId) {
      finishRebalanceFeedback(ack.success ? 'success' : 'error', ack.id);
      return true;
    }
    if (ack.kind === 'toggleFailoverMode' && ack.id === failoverRequestId) {
      finishFailoverFeedback(ack.success ? 'success' : 'error', ack.id);
      return true;
    }
    return false;
  }

  function persistSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* 尽力保存，失败时忽略 */ }
  }

  function persistTokenModel(model) {
    extendedUsageState.tokens.selectedModel = model;
    try { localStorage.setItem('codexQuotaHeader.selectedTokenModel', model); } catch { /* 忽略保存异常 */ }
  }

  function hasTokenModelUsage(rangeData, model) {
    return Boolean(rangeData?.items?.some(item => item.key === model && item.tokens > 0));
  }

  function emitNativeMessage(message) {
    const binding = window[COMMAND_BINDING_NAME];
    if (typeof binding !== 'function') return false;
    try {
      binding(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  function emitCommand(kind, payload = {}, manual = false) {
    const id = 'cmd-' + Date.now() + '-' + (++commandCounter);
    const cmd = { id, kind, payload, manual, createdAt: Date.now() };
    if (!Array.isArray(window.__codexUsageHeaderCommands__)) {
      window.__codexUsageHeaderCommands__ = [];
    }
    window.__codexUsageHeaderCommands__.push(cmd);
    if (window.__codexUsageHeaderCommands__.length > 128) window.__codexUsageHeaderCommands__.shift();
    window.__codexUsageHeaderCommand__ = cmd;
    emitNativeMessage({ type: 'command', command: cmd });
    return id;
  }

  function emitLifecycle(resync = false) {
    const message = { type: 'lifecycle', visible: !document.hidden, resync: Boolean(resync) };
    if (emitNativeMessage(message)) return true;
    if (resync && !window.__codexUsageHeaderCommand__) requestUsage();
    return false;
  }

  function getQuotaColor(remaining) {
    if (!Number.isFinite(remaining)) return CONFIG.colors.muted;
    if (remaining <= 10) return CONFIG.colors.red;
    if (remaining <= 40) return CONFIG.colors.yellow;
    return CONFIG.colors.green;
  }

  // Variant A Google AI Era "Energy" helpers (hue-shifting rings, spark, dual-platform GPT+AG, weekly-only fallback)
  const ENERGY_GRADIENT_DEFS = '<svg width="0" height="0" aria-hidden="true" data-energy-defs="" style="position:absolute;pointer-events:none;overflow:hidden"><defs>'
    + '<linearGradient id="g-ring-ok" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#188038"/><stop offset="55%" stop-color="#34a853"/><stop offset="100%" stop-color="#4ee0a0"/></linearGradient>'
    + '<linearGradient id="g-ring-warn" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#e37400"/><stop offset="58%" stop-color="#fbbc04"/><stop offset="100%" stop-color="#ffe066"/></linearGradient>'
    + '<linearGradient id="g-ring-crit" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#d93025"/><stop offset="56%" stop-color="#ea4335"/><stop offset="100%" stop-color="#ff6b8b"/></linearGradient>'
    + '<linearGradient id="g-spark-4" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#4285f4"/><stop offset="38%" stop-color="#38b6ff"/><stop offset="72%" stop-color="#9b72cb"/><stop offset="100%" stop-color="#ff6b8b"/></linearGradient>'
    + '</defs></svg>';

  function energyToneFor(pct) {
    if (!Number.isFinite(pct)) return { key: 'muted', ring: 'rgba(142,149,158,0.5)', bar: 'rgba(142,149,158,0.4)', dot: '#9aa0a6', label: '—' };
    if (pct <= 10) return { key: 'crit', ring: 'url(#g-ring-crit)', bar: 'var(--g-crit)', dot: 'var(--g-dot-crit)', label: t('statusCrit') };
    if (pct <= 40) return { key: 'warn', ring: 'url(#g-ring-warn)', bar: 'var(--g-warn)', dot: 'var(--g-dot-warn)', label: t('statusWarn') };
    return { key: 'ok', ring: 'url(#g-ring-ok)', bar: 'var(--g-ok)', dot: 'var(--g-dot-ok)', label: t('statusOk') };
  }

  function energyRingSvg(pct, size = 14, sw = 2.2) {
    const tn = energyToneFor(pct);
    const val = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
    const r = (size - sw) / 2;
    const c = 2 * Math.PI * r;
    const dash = (val / 100) * c;
    return '<svg class="e-ring" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" aria-hidden="true" style="flex:none;transform:rotate(-90deg)">'
      + '<circle cx="' + (size / 2) + '" cy="' + (size / 2) + '" r="' + r.toFixed(2) + '" fill="none" stroke="var(--e-track)" stroke-width="' + sw + '"/>'
      + (Number.isFinite(pct) ? '<circle cx="' + (size / 2) + '" cy="' + (size / 2) + '" r="' + r.toFixed(2) + '" fill="none" stroke="' + tn.ring + '" stroke-width="' + sw + '" stroke-linecap="round" stroke-dasharray="' + dash.toFixed(2) + ' ' + c.toFixed(2) + '"/>' : '')
      + '</svg>';
  }

  function energySparkSvg(size = 11) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="url(#g-spark-4)" aria-hidden="true" style="flex:none"><path d="M12 2 14.9 9.1 22 12l-7.1 2.9L12 22l-2.9-7.1L2 12l7.1-2.9L12 2z"/></svg>';
  }

  function energyAlertBadge(tone, title) {
    if (!tone || (tone.key !== 'warn' && tone.key !== 'crit')) return '';
    return '<span class="energy-alert is-' + tone.key + '" title="' + esc(title || '') + '" aria-label="' + esc(title || '') + '">'
      + '<svg width="8.5" height="8.5" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 ' + (tone.key === 'crit' ? '2.2V6.6' : '2.6v3.8') + 'M6 9.1h.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>';
  }

  function resolveEnergyStatusChip(vals) {
    const valid = vals.filter(v => Number.isFinite(v));
    if (!valid.length) return '';
    const tn = energyToneFor(Math.min(...valid));
    const icon = tn.key === 'ok'
      ? '<svg width="10.5" height="10.5" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 6.2 5 8.7 9.5 3.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : '<svg width="10.5" height="10.5" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 2.4v4M6 9h.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    return '<span class="quota-status-chip is-' + tn.key + '">' + icon + esc(tn.label) + '</span>';
  }

  function resolveActiveCardAgAccount() {
    const anti = extendedUsageState.antigravity || {};
    const accounts = anti.accounts || [];
    const manual = anti.userSelectedAccount ? accounts.find(a => a.email === anti.userSelectedAccount) : null;
    if (manual) return manual;
    return accounts.find(a => a.email === anti.selectedAccount)
      || accounts.find(isAccountAvailable)
      || accounts[0]
      || null;
  }

  function resolveHeaderAgAccount() {
    const anti = extendedUsageState.antigravity || {};
    const accounts = anti.accounts || [];
    if (settings.headerAgAccount && settings.headerAgAccount !== 'auto') {
      const pinned = accounts.find(a => a.email === settings.headerAgAccount);
      if (pinned) return { account: pinned, pinned: true };
    }
    return { account: resolveActiveCardAgAccount(), pinned: false };
  }

  function resolveHeaderAgPair() {
    const { account } = resolveHeaderAgAccount();
    const rows = account?.rows || extendedUsageState.antigravity?.rows || [];
    const isClaude = settings.headerAgGroup === 'claude';
    const matchFamily = label => isClaude ? /^claude/i.test(label || '') : /^gemini\b(?!.*argon)/i.test(label || '');
    let h5 = null;
    let d7 = null;
    for (const r of rows) {
      if (!r || r.unavailable || !Number.isFinite(r.remainingPercent)) continue;
      const lbl = String(r.label || '');
      if (!matchFamily(lbl)) continue;
      if (/5h/i.test(lbl) && h5 === null) h5 = r.remainingPercent;
      else if (/7d/i.test(lbl) && d7 === null) d7 = r.remainingPercent;
    }
    return { h5, d7, hasData: h5 !== null || d7 !== null };
  }

  function resolveHeaderGptPair() {
    const h5 = (usageState.showFiveHours !== false && usageState.primary && Number.isFinite(usageState.primary.remainingPercent))
      ? usageState.primary.remainingPercent
      : null;
    const d7 = (usageState.secondary && Number.isFinite(usageState.secondary.remainingPercent))
      ? usageState.secondary.remainingPercent
      : null;
    return { h5, d7, hasData: h5 !== null || d7 !== null };
  }

  function resolvePrimarySlot(pair) {
    if (pair && Number.isFinite(pair.h5)) {
      return { win: '5h', pct: pair.h5, weeklyOnly: false, h5: pair.h5, d7: Number.isFinite(pair.d7) ? pair.d7 : null };
    }
    return {
      win: '7d',
      pct: pair && Number.isFinite(pair.d7) ? pair.d7 : null,
      weeklyOnly: Boolean(pair && Number.isFinite(pair.d7)),
      h5: null,
      d7: pair && Number.isFinite(pair.d7) ? pair.d7 : null,
    };
  }

  function resolveHeaderPlatforms() {
    const agPair = resolveHeaderAgPair();
    const gptPair = resolveHeaderGptPair();
    const agAvailable = Boolean(settings.enableGoogleAiPro && agPair.hasData);
    const showGpt = settings.headerPlatforms !== 'antigravity' || !agAvailable;
    const showAg = settings.headerPlatforms !== 'codex' && agAvailable;
    return { showGpt, showAg, gptPair, agPair, agAvailable };
  }

  function formatCreditBalance(value) {
    if (value === null || value === undefined || value === '') return '—';
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric.toFixed(2) : String(value);
  }

  function formatDuration(seconds, maxSeconds = null) {
    if (!Number.isFinite(seconds) || seconds <= 0) return t('imminent');
    let sec = Math.max(0, seconds);
    if (Number.isFinite(maxSeconds) && maxSeconds > 0) sec = Math.min(maxSeconds, sec);
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) {
      if (settings.locale === 'zh-CN') {
        return h > 0 ? d + t('days') + ' ' + h + '小时' : d + t('days');
      }
      return h > 0 ? d + 'd ' + h + 'h' : d + 'd';
    }
    if (h > 0) {
      return m > 0 ? (h + 'h' + m + 'min') : (h + 'h');
    }
    const displayMinutes = Math.max(1, m);
    return displayMinutes + 'min';
  }

  function formatDate(timestamp, includeDate = false) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '--:--';
    const date = new Date(timestamp * 1000);
    const timeZone = displayTimeZone();
    const dayFmt = getCachedDateTimeFormat('en-CA', timeZone + ':day', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const todayKey = dayFmt.format(new Date());
    const dateKey = dayFmt.format(date);
    const localeKey = settings.locale === 'zh-CN' ? 'zh-CN' : 'en-US';
    if (!includeDate && dateKey === todayKey) {
      return getCachedDateTimeFormat(localeKey, timeZone + ':time', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
    }
    return getCachedDateTimeFormat(localeKey, timeZone + ':date', { timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  }

  function formatTimeZoneName(timestamp) {
    try {
      const timeZone = displayTimeZone();
      const localeKey = settings.locale === 'zh-CN' ? 'zh-CN' : 'en-US';
      const parts = getCachedDateTimeFormat(localeKey, timeZone + ':tzname', {
        timeZone, timeZoneName: 'short', hour: '2-digit',
      }).formatToParts(new Date(timestamp * 1000));
      return parts.find(part => part.type === 'timeZoneName')?.value || '';
    } catch { return ''; }
  }

  function isWeeklyExhausted(window) {
    return window?.remainingPercent === 0;
  }

  function parseWindow(value, maxSeconds = null) {
    if (!value || typeof value !== 'object') return null;
    const usedRaw = Number(value.usedPercent ?? value.used_percent);
    const used = Number.isFinite(usedRaw) ? Math.max(0, Math.min(100, Math.round(usedRaw))) : 0;
    const resetsAt = Number(value.resetsAt ?? value.reset_at ?? 0);
    const resetAfter = Number(value.resetAfterSeconds ?? value.reset_after_seconds ?? 0);
    const now = Math.floor(Date.now() / 1000);
    let secondsRemaining = Math.max(0, resetsAt > 0 ? resetsAt - now : resetAfter);
    if (Number.isFinite(maxSeconds) && maxSeconds > 0) {
      secondsRemaining = Math.min(maxSeconds, secondsRemaining);
    }
    return {
      usedPercent: used,
      remainingPercent: 100 - used,
      resetsAt,
      secondsRemaining,
    };
  }

  function normalizeResetCreditDetails(raw, previous = {}) {
    const resetCredits = raw?.rateLimitResetCredits;
    const countSource = resetCredits && typeof resetCredits === 'object'
      ? (resetCredits.availableCount ?? resetCredits.available_count ?? raw.rate_limit_reset_credits)
      : (resetCredits ?? raw?.rate_limit_reset_credits);
    const count = Number(countSource);
    const availableCount = Number.isFinite(count) ? count : null;
    const hasDetailsArray = Boolean(resetCredits && typeof resetCredits === 'object'
      && Array.isArray(resetCredits.credits));

    if (hasDetailsArray) {
      const details = resetCredits.credits.map(item => ({
        id: item.id || null,
        status: item.status || null,
        title: item.title || null,
        description: item.description || null,
        expiresAt: Number(item.expiresAt || 0),
      }));
      const state = details.length > 0 ? 'loaded'
        : availableCount > 0 ? 'unavailable' : 'empty';
      return { availableCount, details, loaded: true, state };
    }

    const previousDetails = Array.isArray(previous.resetCreditDetails) ? previous.resetCreditDetails : [];
    if (previous.resetCreditDetailsLoaded && previousDetails.length > 0) {
      return { availableCount, details: previousDetails, loaded: true, state: 'stale' };
    }
    return {
      availableCount,
      details: [],
      loaded: false,
      state: availableCount === 0 ? 'empty' : 'unavailable',
    };
  }

  function normalizePayload(raw, metadata = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const legacy = raw.rateLimits || raw.rate_limit || raw;
    const buckets = raw.rateLimitsByLimitId || {};
    const root = buckets.codex || legacy;
    const secondarySource = root.secondary || root.secondary_window || root.secondaryWindow
      || buckets.codex_other?.primary || legacy.secondary;
    const planType = String(root.planType ?? legacy.planType ?? raw.planType ?? '').toLowerCase();
    const showFiveHours = !planType || planType === 'plus';
    const primary = parseWindow(root.primary || root.primary_window || root.primaryWindow, 5 * 3600);
    const secondary = parseWindow(secondarySource, 7 * 86400);
    if (!secondary || (showFiveHours && !primary)) return null;
    // 周窗口是账号级别的总上限。一旦周窗口耗尽，
    // 即使短窗口的原始数值仍然较高，也不能继续使用。
    const effectivePrimary = primary && secondary.remainingPercent === 0
      ? { ...primary, usedPercent: 100, remainingPercent: 0 }
      : primary;
    const credits = root.credits || raw.credits || {};
    const balance = credits.balance ?? credits.balanceText ?? raw.balance ?? null;
    const resetDetailPayload = normalizeResetCreditDetails(raw, usageState);
    // 本次额度请求已完成。若上游只返回可用次数而未给出明细，
    // 应显示“明细不可用”，而不是让加载动画一直转。
    vouchersLoading = false;
    const unlimited = credits.unlimited === true || credits.unlimited === 'true';
    const ordinaryUsageAllowedRaw = root.ordinaryUsageAllowed ?? root.ordinary_usage_allowed
      ?? legacy.ordinaryUsageAllowed ?? legacy.ordinary_usage_allowed
      ?? raw.ordinaryUsageAllowed ?? raw.ordinary_usage_allowed;
    const spendControlReachedRaw = root.spendControlReached ?? root.spend_control_reached
      ?? legacy.spendControlReached ?? legacy.spend_control_reached
      ?? raw.spendControlReached ?? raw.spend_control_reached;
    const rateLimitReachedTypeRaw = root.rateLimitReachedType ?? root.rate_limit_reached_type
      ?? legacy.rateLimitReachedType ?? legacy.rate_limit_reached_type
      ?? raw.rateLimitReachedType ?? raw.rate_limit_reached_type;
    return {
      status: 'ready',
      primary: effectivePrimary,
      secondary,
      planType: planType || null,
      showFiveHours,
      ordinaryUsageAllowed: typeof ordinaryUsageAllowedRaw === 'boolean' ? ordinaryUsageAllowedRaw : null,
      spendControlReached: typeof spendControlReachedRaw === 'boolean' ? spendControlReachedRaw : null,
      rateLimitReachedType: typeof rateLimitReachedTypeRaw === 'string' && rateLimitReachedTypeRaw.trim()
        ? rateLimitReachedTypeRaw.trim()
        : null,
      creditBalance: {
        value: balance,
        displayValue: unlimited ? t('unlimited') : formatCreditBalance(balance),
        unlimited,
      },
      resetCredits: resetDetailPayload.availableCount,
      resetCreditDetails: resetDetailPayload.details,
      resetCreditDetailsLoaded: resetDetailPayload.loaded,
      resetCreditDetailsState: resetDetailPayload.state,
      lastUpdated: Number(metadata.fetchedAt) || Date.now(),
      error: null,
    };
  }

  function clearRefreshTimers() {
    if (refreshTimeoutTimer) clearTimeout(refreshTimeoutTimer);
    if (refreshSettleTimer) clearTimeout(refreshSettleTimer);
    refreshTimeoutTimer = null;
    refreshSettleTimer = null;
  }

  function settleRefresh(nextState, message = null) {
    const requestAtSettle = refreshRequestId;
    const complete = () => {
      if (requestAtSettle !== refreshRequestId) return;
      clearRefreshTimers();
      refreshState = nextState;
      refreshSources = { primary: 'idle', google: 'idle', tokens: 'idle' };
      usageState.error = nextState === 'error' ? (message || t('refreshFailed')) : null;
      renderAll();
      refreshSettleTimer = setTimeout(() => {
        if (requestAtSettle !== refreshRequestId) return;
        refreshState = 'idle';
        refreshRequestId = null;
        renderAll();
      }, nextState === 'success' ? 900 : 2600);
    };
    const elapsed = performance.now() - refreshStartedAt;
    const delay = nextState === 'success' ? Math.max(0, CONFIG.minimumSpinMs - elapsed) : 0;
    if (delay > 0) refreshSettleTimer = setTimeout(complete, delay);
    else complete();
  }

  function checkRefreshSettlement() {
    if (refreshState !== 'loading') return;
    const needed = [];
    needed.push(refreshSources.primary);
    if (settings.enableGoogleAiPro) needed.push(refreshSources.google);
    if (settings.enableTokenUsage) needed.push(refreshSources.tokens);
    if (needed.some(s => s === 'loading')) return;
    const allSuccess = needed.every(s => s === 'success');
    const allFailed = needed.every(s => s === 'error');
    if (allSuccess) {
      settleRefresh('success');
    } else if (allFailed) {
      settleRefresh('error', t('refreshFailed'));
    } else {
      settleRefresh('success', t('partiallyRefreshed'));
    }
  }

  function requestUsage({ manual = false } = {}) {
    const now = Date.now();
    if (manual) {
      if (refreshState === 'loading' || now - lastManualRefresh < CONFIG.debounceMs) return false;
      clearRefreshTimers();
      lastManualRefresh = now;
      refreshStartedAt = performance.now();
      refreshStartedWallClockMs = now;
      refreshRequestId = emitCommand('refresh', {}, true);
      refreshState = 'loading';
      refreshSources = {
        primary: 'loading',
        google: settings.enableGoogleAiPro ? 'loading' : 'idle',
        tokens: settings.enableTokenUsage ? 'loading' : 'idle',
      };
      usageState.error = null;
      renderAll();
      refreshTimeoutTimer = setTimeout(() => settleRefresh('error', t('refreshTimeout')), CONFIG.refreshTimeoutMs);
      return true;
    }
    emitCommand('refresh', {}, false);
    return true;
  }

  function applyUsagePayload(raw, metadata = {}) {
    const normalized = normalizePayload(raw, metadata);
    if (!normalized) return false;
    tierMinWidthCache.clear();
    usageState = normalized;
    renderAll();
    if (host) updateMode();
    const isOverlayFresh = host?.dataset?.placement === 'overlay'
      && (Number(metadata.fetchedAt) || 0) >= refreshStartedWallClockMs;
    if (refreshState === 'loading' && (metadata.requestId === refreshRequestId || isOverlayFresh)) {
      refreshSources.primary = 'success';
      checkRefreshSettlement();
    }
    return true;
  }

  function applyRefreshError(requestId, message) {
    if (refreshState !== 'loading' || requestId !== refreshRequestId) return false;
    settleRefresh('error', message || t('refreshFailed'));
    return true;
  }

  function applyUsageError(errorInfo = {}, metadata = {}) {
    const kind = typeof errorInfo === 'string' ? errorInfo : errorInfo?.kind;
    const errorKey = ({
      timeout: 'usageErrorTimeout',
      auth: 'usageErrorAuth',
      protocol: 'usageErrorProtocol',
      server: 'usageErrorServer',
      unknown: 'usageErrorUnknown',
    })[kind] || 'usageErrorUnknown';
    const message = t(errorKey);

    if (usageState.status === 'ready') {
      // 已有有效快照：保留旧数值，只提示当前刷新失败，避免闪空。
      usageState = { ...usageState, error: message };
    } else {
      // 首次加载失败：必须结束 loading，不能永久显示“正在同步”。
      usageState = {
        ...usageState,
        status: 'error',
        error: message,
        lastUpdated: Number(metadata.fetchedAt) || Date.now(),
      };
      vouchersLoading = false;
    }

    renderAll();

    if (refreshState === 'loading' && metadata.requestId === refreshRequestId) {
      settleRefresh('error', message);
    }
    return true;
  }

  function toggleUsageModule(module) {
    const config = {
      reset: { key: 'enableResetCredits', command: 'enableResetCredits' },
      google: { key: 'enableGoogleAiPro', command: 'enableGoogleAiPro' },
      tokens: { key: 'enableTokenUsage', command: 'enableTokenUsage' },
    }[module];
    if (!config) return;
    settings[config.key] = !settings[config.key];
    if (module === 'reset') {
      vouchersLoading = settings[config.key] && !usageState.resetCreditDetailsLoaded;
      if (vouchersLoading) usageState.resetCreditDetailsState = 'loading';
    }
    persistSettings();
    emitCommand('settings', { [config.command]: settings[config.key] });
    if (settings[config.key]) emitCommand('refresh', {}, false);
    renderAll();
    positionPopover();
  }

  function switchLocale() {
    settings.locale = settings.locale === 'zh-CN' ? 'en-US' : 'zh-CN';
    persistSettings();
    renderAll();
  }

  function renderAll() {
    renderHost();
    if (popover?.classList.contains('is-visible')) {
      renderPopover();
      requestAnimationFrame(positionPopover);
    }
  }

  let lastExpiredRefresh = 0;
  function updateCountdowns() {
    if (!host || !usageState.secondary) return;
    const now = Math.floor(Date.now() / 1000);
    if (usageState.primary && usageState.primary.resetsAt > 0) {
      usageState.primary.secondsRemaining = Math.min(5 * 3600, Math.max(0, usageState.primary.resetsAt - now));
      if (usageState.primary.resetsAt <= now && now - usageState.primary.resetsAt >= 5 && Date.now() - lastExpiredRefresh > 30000) {
        lastExpiredRefresh = Date.now();
        requestUsage({ manual: false });
      }
    }
    if (usageState.secondary && usageState.secondary.resetsAt > 0) {
      usageState.secondary.secondsRemaining = Math.min(7 * 86400, Math.max(0, usageState.secondary.resetsAt - now));
    }
    const anti = extendedUsageState.antigravity;
    if (anti && anti.accounts && anti.accounts.length) {
      const allRows = anti.accounts.flatMap(a => a.rows || []);
      const expiredRow = allRows.find(r => !r.unavailable && r.resetTime && r.resetTime <= now && (now - r.resetTime >= 2));
      if (expiredRow && Date.now() - lastExpiredRefresh > 12000) {
        lastExpiredRefresh = Date.now();
        requestUsage({ manual: false });
      }
    }
    // P2：每秒只更新倒计时文本节点，避免全量重写胶囊 DOM。
    const countdownEl = host.shadowRoot?.querySelector('.primary-countdown');
    if (countdownEl && usageState.primary) {
      // 与 renderHost() 的 full 模式文案逐字一致，避免跳变
      const p = usageState.primary;
      countdownEl.textContent = p.remainingPercent + '%'
        + (isWeeklyExhausted(usageState.secondary) ? '' : ' · ' + formatDuration(p.secondsRemaining, 5 * 3600));
    }
    if (popover?.classList.contains('is-visible')) updatePopoverCountdowns();
  }

  function updatePopoverCountdowns() {
    if (!popover || !popover.classList.contains('is-visible')) return;
    const isZh = settings.locale === 'zh-CN';
    const p = usageState.primary;
    const s = usageState.secondary;
    const weeklyExhausted = isWeeklyExhausted(s);

    const pRemainEl = popover.querySelector('.popover-primary-value .info-remain');
    if (pRemainEl && p) {
      pRemainEl.textContent = weeklyExhausted ? '' : (t('untilReset') + ' ' + formatDuration(p.secondsRemaining, 5 * 3600));
    }
    const sRemainEl = popover.querySelector('.popover-secondary-value .info-remain');
    if (sRemainEl && s) {
      sRemainEl.textContent = t('untilReset') + ' ' + formatDuration(s.secondsRemaining, 7 * 86400);
    }

    const anti = extendedUsageState.antigravity;
    if (settings.enableGoogleAiPro && anti?.accounts?.length) {
      const accounts = anti.accounts;
      const manualAccount = anti.userSelectedAccount ? accounts.find(a => a.email === anti.userSelectedAccount) : null;
      const isManualValid = Boolean(manualAccount);
      const activeAccount = (isManualValid ? manualAccount : (accounts.find(a => a.email === anti.selectedAccount) || accounts.find(isAccountAvailable))) || accounts[0] || anti;
      const rawRows = activeAccount.rows || [];
      const availableRows = rawRows.some(r => !r.unavailable) ? rawRows.filter(r => !r.unavailable) : rawRows;
      const rows = claudeGptCollapsed
        ? availableRows.filter(row => !/claude\s*&\s*gpt/i.test(row.label || ''))
        : availableRows;

      const rowEls = popover.querySelectorAll('.quota-extension-row');
      rowEls.forEach((rowEl, idx) => {
        const rowData = rows[idx];
        if (!rowData) return;
        const valEl = rowEl.querySelector('.quota-extension-value');
        if (valEl) {
          valEl.textContent = rowData.unavailable ? t('noData') : formatDynamicCountdown(rowData, isZh);
        }
      });
    }
  }

  function buildPopoverBaseCss(dark) {
    return [
      '.' + POPOVER_CLASS + '{position:fixed;z-index:2147483646;box-sizing:border-box;-webkit-app-region:no-drag;opacity:0;visibility:hidden;pointer-events:none;transform:translateY(-4px) scale(.99);transform-origin:top right;transition:opacity 140ms ease,transform 140ms cubic-bezier(.2,.8,.2,1),visibility 0s linear 140ms}',
      '.' + POPOVER_CLASS + '.is-visible{opacity:1;visibility:visible;pointer-events:auto;transform:translateY(0) scale(1);transition-delay:0s}',
      '.' + POPOVER_CLASS + '[data-side="top"]{transform-origin:bottom right}',
      '@media(prefers-reduced-motion:reduce){.' + POPOVER_CLASS + ',.' + POPOVER_CLASS + '.is-visible{transition:none;transform:none}}',
      '.' + POPOVER_CLASS + ' *{box-sizing:border-box}',
      '.popover-shell{display:block;width:590px;max-width:calc(100vw - 24px);max-height:calc(100vh - 40px);overflow-y:auto;scrollbar-width:thin;scrollbar-color:' + (dark ? 'rgba(255,255,255,.2) transparent' : 'rgba(0,0,0,.18) transparent') + ';font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI Variable Text","Segoe UI",sans-serif;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';background:' + (dark ? 'rgba(32,32,35,.98)' : 'rgba(255,255,255,.98)') + ';border:1px solid ' + (dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.07)') + ';box-shadow:0 18px 48px rgba(0,0,0,.12),0 4px 12px rgba(0,0,0,.04);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border-radius:18px;padding:18px 20px}',
      '.popover-shell::-webkit-scrollbar{width:6px}',
      '.popover-shell::-webkit-scrollbar-track{background:transparent}',
      '.popover-shell::-webkit-scrollbar-thumb{background:' + (dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.18)') + ';border-radius:999px}',
      '.popover-header{position:-webkit-sticky;position:sticky;top:0;z-index:50;display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:12px}',
      '.popover-title-group{display:flex;flex-direction:column;gap:3px}',
      '.popover-title{font-size:18px;font-weight:750;letter-spacing:-.3px;line-height:1.2}',
      '.popover-subtitle{font-size:11.5px;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';line-height:1.3;white-space:nowrap}',
      '.connection-status{display:inline-flex;align-items:center;gap:5px;margin-top:3px;font-size:10.5px;color:' + (dark ? '#FFB340' : '#A85D00') + '}.connection-status::before{content:"";width:6px;height:6px;border-radius:50%;background:#FF9500}',
      '.popover-actions{display:flex;align-items:center;gap:8px}',
      '.language-toggle,.card-refresh{height:28px;border-radius:8px;border:1px solid ' + (dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.08)') + ';background:' + (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.03)') + ';color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';cursor:pointer;font:600 11.5px -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;transition:all .15s ease}',
      '.language-toggle{padding:0 8px;display:inline-flex;align-items:center;justify-content:center;gap:2px;user-select:none}',
      '.lang-opt{color:' + (dark ? '#8E8E93' : '#8E8E93') + ';font-weight:500;padding:1px 3px;border-radius:4px;transition:all .15s ease}',
      '.lang-opt.is-active{color:#007AFF;font-weight:700}',
      '.lang-sep{color:' + (dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.15)') + ';font-size:10.5px}',
      '.card-refresh,.header-module-toggle{width:28px;height:28px;padding:0;border-radius:8px;border:1px solid ' + (dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.08)') + ';background:' + (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.03)') + ';color:' + (dark ? '#8E8E93' : '#8E8E93') + ';cursor:pointer;display:grid;place-items:center;transition:all .15s ease}',
      '.header-module-toggle:hover{background:' + (dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.07)') + ';color:' + (dark ? '#FFFFFF' : '#1D1D1F') + '}',
      '.header-module-toggle.is-active{background:' + (dark ? 'rgba(10,132,255,.20)' : 'rgba(0,122,255,.10)') + ';border-color:' + (dark ? 'rgba(10,132,255,.45)' : 'rgba(0,122,255,.30)') + ';color:#007AFF}',
      '.failover-toggle-wrap{position:relative;display:inline-flex;align-items:center}',
      '.failover-toggle-btn{width:28px;height:28px;padding:0;border-radius:8px;border:1px solid ' + (dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.08)') + ';background:' + (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.03)') + ';cursor:pointer;display:grid;place-items:center;transition:all .15s ease}',
      '.failover-toggle-btn.is-external{background:' + (dark ? 'rgba(122,90,248,.20)' : 'rgba(122,90,248,.10)') + ';border-color:' + (dark ? 'rgba(122,90,248,.50)' : 'rgba(122,90,248,.35)') + ';color:#7A5AF8}',
      '.failover-toggle-btn.is-openai{background:' + (dark ? 'rgba(50,199,106,.18)' : 'rgba(50,199,106,.10)') + ';border-color:' + (dark ? 'rgba(50,199,106,.45)' : 'rgba(50,199,106,.30)') + ';color:#32C76A}',
      '.failover-toggle-btn.is-loading .failover-swap-icon{animation:quota-refresh-spin .8s linear infinite}',
      '.failover-tooltip{position:absolute;top:calc(100% + 8px);right:0;width:250px;padding:10px 12px;border-radius:10px;background:' + (dark ? '#242428' : '#FFFFFF') + ';color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';border:1px solid ' + (dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)') + ';box-shadow:0 6px 20px rgba(0,0,0,.15);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);font-size:11.5px;line-height:1.45;pointer-events:none;opacity:0;visibility:hidden;transform:translateY(-4px);transition:all .15s cubic-bezier(0.16,1,0.3,1);z-index:1000;white-space:normal}',
      '.failover-toggle-wrap:hover .failover-tooltip{opacity:1;visibility:visible;transform:translateY(0)}',
      '.failover-tooltip-header{font-weight:700;font-size:12px;margin-bottom:4px;color:#007AFF}',
      '.failover-tooltip-desc{color:' + (dark ? '#A1A1A6' : '#6B7280') + ';margin-bottom:6px}',
      '.failover-tooltip-action{font-weight:600;color:' + (dark ? '#30D158' : '#34C759') + ';border-top:1px solid ' + (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)') + ';padding-top:6px}',
      '.account-mask-toggle-btn{width:20px;height:20px;padding:0;border:0;background:transparent;color:' + (dark ? '#8E8E93' : '#9CA3AF') + ';border-radius:5px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:all .15s ease;margin-left:4px}',
      '.account-mask-toggle-btn:hover{background:' + (dark ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.06)') + ';color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.account-mask-toggle-btn.is-active{color:#007AFF}',
      '.voucher-loading-spinner{width:18px;height:18px;border:2px solid ' + (dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.10)') + ';border-top-color:#007AFF;border-radius:50%;animation:quota-refresh-spin .72s linear infinite}',
      '.card-refresh .icon,.card-refresh svg{width:15px;height:15px;display:block}',
      '.card-refresh.state-loading{color:#007AFF;border-color:' + (dark ? 'rgba(10,132,255,.45)' : 'rgba(0,122,255,.30)') + ';background:' + (dark ? 'rgba(10,132,255,.15)' : 'rgba(0,122,255,.08)') + '}',
      '.card-refresh.state-loading .icon,.card-refresh.state-loading svg{animation:quota-refresh-spin .72s linear infinite}',
      '.language-toggle:hover,.card-refresh:hover{background:' + (dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.07)') + '}',
      '@keyframes quota-refresh-spin{to{transform:rotate(360deg)}}',
      '@keyframes quota-number-shimmer{0%{opacity:.35}50%{opacity:.85}100%{opacity:.35}}',
      '.popover-shell.is-refreshing .percent,.popover-shell.is-refreshing .row .value,.popover-shell.is-refreshing .quota-extension-percent,.popover-shell.is-refreshing .quota-extension-value,.popover-shell.is-refreshing .token-summary-number,.popover-shell.is-refreshing .token-model-amount,.popover-shell.is-refreshing .token-model-pct,.popover-shell.is-refreshing .credits-text,.popover-shell.is-refreshing .balance{animation:quota-number-shimmer .75s ease-in-out infinite;transition:opacity .2s ease}',
      '.popover-shell.is-refreshing .fill,.popover-shell.is-refreshing .quota-extension-fill{opacity:.45;transition:opacity .2s ease}',
      '.refresh-error-note{font-size:11.5px;color:#FF3B30;margin-top:4px}',
      '.card-section{background:' + (dark ? 'rgba(255,255,255,.04)' : '#F9FAFB') + ';border:1px solid ' + (dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.04)') + ';border-radius:12px;padding:14px 16px;margin-top:10px}',
      '.card-section-header{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}',
      '.card-section-title{font-size:13.5px;font-weight:700;letter-spacing:-.1px;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.usage-section .rows{display:flex;flex-direction:column;gap:12px}',
      '.row{display:grid;grid-template-columns:52px minmax(140px,1fr) 46px minmax(110px,auto);align-items:center;gap:10px;min-height:28px}',
      '@media(max-width:520px){.row{grid-template-columns:52px 122px minmax(150px,1fr);gap:10px}}',
      '.row .label{font-size:13px;font-weight:600;text-align:left;white-space:nowrap;width:52px;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.row .track{height:10px;border-radius:999px;overflow:hidden;background:' + (dark ? 'rgba(120,120,128,.24)' : '#E5E7EB') + '}',
      '.row .fill{display:block;height:100%;border-radius:999px;transition:width .2s ease,background .2s ease}',
      '.row .percent{font-size:13px;font-weight:650;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.row .value{display:flex;flex-direction:column;align-items:flex-end;justify-content:center;text-align:right;line-height:1.35;white-space:nowrap;min-width:110px}',
      '.row .value .info-time{font-size:11.5px;font-weight:500;color:' + (dark ? '#E5E5EA' : '#1D1D1F') + '}',
      '.row .value .info-remain{font-size:11px;color:' + (dark ? '#A1A1A6' : '#6B7280') + '}',
      '.reset-voucher-section{margin-top:10px}',
      '.meta-row{display:flex;align-items:center;width:100%;background:transparent;border:0;border-radius:0;padding:0;margin-bottom:12px}',
      '.meta-actions{display:flex;align-items:center;justify-content:space-between;gap:18px;width:100%;white-space:nowrap;flex-wrap:nowrap}',
      '.credits-copy{display:inline-flex;align-items:center;gap:7px;white-space:nowrap;font-weight:600;font-size:12.5px;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.credits-copy .credit-icon{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}',
      '.balance{color:' + (dark ? '#A1A1A6' : '#6B7280') + ';font-size:12px;font-weight:550;white-space:nowrap}',
      '.credit-details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin-top:0;padding-top:0;border-top-width:0px}',
      '.credit-detail{display:flex;flex-direction:column;justify-content:center;align-items:flex-start;padding:12px 16px;font-size:12px;border:1px solid ' + (dark ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.06)') + ';border-radius:10px;background:' + (dark ? 'rgba(255,255,255,.04)' : '#FFFFFF') + ';transition:all .15s ease}',
      '.credit-detail:hover{border-color:' + (dark ? 'rgba(10,132,255,.4)' : 'rgba(0,122,255,.28)') + ';background:' + (dark ? 'rgba(10,132,255,.08)' : 'rgba(0,122,255,.02)') + '}',
      '.credit-detail strong{font-size:12.5px;font-weight:650;white-space:nowrap;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.credit-detail span{font-size:11px;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';white-space:nowrap;margin-top:4px}',
      '.empty-state-box{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:22px 16px;border:1px solid ' + (dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.05)') + ';border-radius:10px;background:' + (dark ? 'rgba(255,255,255,.02)' : '#FFFFFF') + ';gap:7px}',
      '.credit-details .empty-state-box{grid-column:1 / -1;margin-top:0}',
      '.empty-state-icon{display:flex;align-items:center;justify-content:center;color:' + (dark ? '#636366' : '#9CA3AF') + '}',
      '.empty-state-text{font-size:12px;font-weight:500;color:' + (dark ? '#8E8E93' : '#6B7280') + ';white-space:nowrap}',
      '.quota-extension{}',
      '.quota-extension-section{background:' + (dark ? 'rgba(255,255,255,.04)' : '#F9FAFB') + ';border:1px solid ' + (dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.04)') + ';border-radius:12px;padding:14px 16px;margin-top:10px}',
      '.quota-extension-header{display:flex;align-items:center;justify-content:space-between}',
      '.quota-extension-header.has-rows{margin-bottom:10px}',
      '.quota-extension-title-wrap{display:flex;align-items:center;gap:8px}',
      '.quota-extension-title{font-size:13.5px;font-weight:700;letter-spacing:-.1px;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '@media(prefers-reduced-motion:reduce){.quota-rebalance-pill-btn{transition:none}}',
      '.quota-extension-header-actions{display:flex;align-items:center;gap:6px}',
      '.quota-extension-account-tabs{display:inline-flex;align-items:center;gap:2px;background:' + (dark ? 'rgba(255,255,255,.08)' : '#F1F3F5') + ';padding:2px;border-radius:999px}',
      '.quota-extension-account-tab{border:0;background:transparent;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';border-radius:999px;padding:3px 12px;font-size:11.5px;font-weight:500;cursor:pointer;transition:all .15s ease;white-space:nowrap}',
      '.quota-extension-account-tab:hover{color:' + (dark ? '#FFFFFF' : '#1D1D1F') + '}',
      '.quota-extension-account-tab.is-active{background:#007AFF;color:#FFFFFF;box-shadow:0 1px 2px rgba(0,122,255,.25)}',
      '.quota-tab-dot{width:5px;height:5px;background-color:#34C759;border-radius:50%;display:inline-block;margin-right:5px;vertical-align:middle}',
      '.quota-tab-dot.is-error{background-color:#FF3B30;box-shadow:0 0 0 1px rgba(255,255,255,.8)}',
      '.quota-account-health-notes{margin-top:7px;padding-top:7px;border-top:1px solid rgba(128,128,128,.2)}.quota-account-health-note{margin-top:4px;line-height:1.5}.quota-account-health-note.is-error b{color:#FF3B30}.quota-account-health-code{font-size:10px;opacity:.7;white-space:nowrap}',
      '.quota-rebalance-wrap{position:relative;display:inline-flex;align-items:center;margin-left:6px}',
      '.quota-rebalance-pill-btn{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:12px;border:1px solid ' + (dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.1)') + ';background:' + (dark ? 'rgba(255,255,255,.08)' : '#FFFFFF') + ';color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';font-size:11px;font-weight:500;cursor:pointer;transition:all .15s ease;box-shadow:0 1px 2px rgba(0,0,0,.04)}',
      '.quota-rebalance-pill-btn:hover{background:' + (dark ? 'rgba(255,255,255,.14)' : '#F5F5F7') + ';border-color:' + (dark ? 'rgba(255,255,255,.25)' : 'rgba(0,0,0,.18)') + '}',
      '.quota-rebalance-pill-btn:active{transform:scale(0.96)}',
      '.quota-rebalance-pill-btn .rebalance-feedback-icon{display:inline-flex;align-items:center;justify-content:center;width:12px;height:12px;font-weight:700}',
      '.quota-rebalance-pill-btn.is-loading .rebalance-feedback-icon svg{animation:quota-spin .8s linear infinite}',
      '.quota-extension-header:hover + .quota-rebalance-tooltip,.quota-extension-header:focus-within + .quota-rebalance-tooltip,.quota-rebalance-tooltip:hover{display:block}',
      '.quota-rebalance-tooltip{display:none;position:static;width:100%;max-width:100%;margin:0 0 7px;transform:none;opacity:1;visibility:visible;transition:none;background:' + (dark ? 'rgba(30,30,30,.96)' : 'rgba(255,255,255,.96)') + ';backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border:1px solid ' + (dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)') + ';border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.15);padding:8px 12px;font-size:11px;line-height:1.5;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';white-space:normal;overflow-wrap:anywhere;pointer-events:auto;z-index:auto}',
      '@keyframes quota-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}',
      '.quota-extension-toggle{border:0;background:transparent;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';padding:4px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:all .15s ease}',
      '.quota-extension-toggle:hover{color:' + (dark ? '#FFFFFF' : '#1D1D1F') + ';background:' + (dark ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.05)') + '}',
      '.quota-extension-rows{display:flex;flex-direction:column;max-height:124px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}',
      '.quota-extension-row{display:grid;grid-template-columns:minmax(112px,max-content) minmax(100px,1fr) 38px 96px;align-items:center;gap:10px;min-height:30px;border-bottom:1px solid ' + (dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)') + ';padding:5px 0}',
      '.quota-extension-row.is-last{border-bottom:0;padding-bottom:0}',
      '.quota-extension-label{font-size:12.5px;font-weight:500;text-align:left;white-space:nowrap;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.quota-extension-track{height:10px;min-width:100px;border-radius:999px;overflow:hidden;background:' + (dark ? 'rgba(120,120,128,.24)' : '#E5E7EB') + '}',
      '.quota-extension-fill{display:block;height:100%;border-radius:999px;transition:width .2s ease,background .2s ease}',
      '.quota-extension-percent{font-size:12px;font-weight:500;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + '}',
      '.quota-extension-value{font-size:11.5px;color:' + (dark ? '#A1A1A6' : '#4B5563') + ';white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right}',
      '.quota-extension-range-tabs{display:inline-flex;align-items:center;gap:2px;background:' + (dark ? 'rgba(255,255,255,.08)' : '#F1F3F5') + ';padding:2px;border-radius:999px}',
      '.quota-extension-range-tab{border:0;background:transparent;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';border-radius:999px;padding:3px 12px;font-size:11.5px;font-weight:500;cursor:pointer;transition:all .15s ease}',
      '.quota-extension-range-tab:hover{color:' + (dark ? '#FFFFFF' : '#1D1D1F') + '}',
      '.quota-extension-range-tab.is-active{background:#007AFF;color:#FFFFFF;box-shadow:0 1px 2px rgba(0,122,255,.25)}',
      '.quota-extension-token-table{display:grid;grid-template-columns:minmax(175px,auto) 1fr;align-items:center;gap:0;margin-top:12px}',
      '.token-summary-col{display:flex;flex-direction:column;justify-content:center;padding-right:16px;min-width:170px}',
      '.token-summary-label{font-size:12px;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';font-weight:500;margin-bottom:2px;white-space:nowrap}',
      '.token-summary-val{display:flex;align-items:baseline;gap:3px;white-space:nowrap}',
      '.token-summary-number{font-size:24px;font-weight:750;letter-spacing:-.4px;font-variant-numeric:tabular-nums;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';white-space:nowrap;word-break:keep-all}',
      '.token-summary-unit{font-size:12.5px;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';font-weight:450;white-space:nowrap;flex-shrink:0}',
      '.token-models-col{display:flex;flex-direction:column;gap:7px;border-left:1px solid ' + (dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)') + ';padding-left:18px}',
      '.token-model-row{display:grid;grid-template-columns:minmax(112px,1.3fr) minmax(70px,1fr) 48px;align-items:center;gap:10px;font-size:12.5px}',
      '.token-model-label{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:500;color:' + (dark ? '#E5E5EA' : '#374151') + ';white-space:nowrap}',
      '.token-model-dot{width:7.5px;height:7.5px;border-radius:50%;flex-shrink:0}',
      '.token-model-amount{text-align:right;font-weight:650;font-variant-numeric:tabular-nums;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';white-space:nowrap}',
      '.token-model-pct{text-align:right;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';font-size:11.5px;font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.token-model-selector-row{position:relative;display:flex;flex-direction:column;align-items:flex-end;gap:5px;margin:0 0 5px}',
      '.quota-extension-model-button{display:inline-flex;align-items:center;gap:8px;min-height:28px;padding:3px 10px;border:1px solid ' + (dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)') + ';border-radius:8px;background:' + (dark ? 'rgba(255,255,255,.06)' : '#FFFFFF') + ';color:' + (dark ? '#E5E5EA' : '#374151') + ';font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}',
      '.quota-extension-model-button:hover,.quota-extension-model-button[aria-expanded="true"]{border-color:rgba(0,122,255,.35);background:' + (dark ? 'rgba(10,132,255,.12)' : 'rgba(0,122,255,.05)') + '}',
      '.quota-extension-model-chevron{font-size:13px;color:' + (dark ? '#A1A1A6' : '#6B7280') + '}',
      '.quota-extension-model-menu{position:absolute;top:calc(100% + 6px);right:0;display:flex;flex-direction:column;gap:2px;width:min(100%,220px);max-height:180px;overflow-y:auto;padding:4px;border:1px solid ' + (dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)') + ';border-radius:10px;background:' + (dark ? '#2A2A2D' : '#FFFFFF') + ';box-shadow:0 8px 24px rgba(0,0,0,.12);z-index:30}',
      '.quota-extension-model-option{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:27px;padding:4px 8px;border:0;border-radius:6px;background:transparent;color:' + (dark ? '#E5E5EA' : '#374151') + ';font:inherit;font-size:11.5px;text-align:left;cursor:pointer}',
      '.quota-extension-model-option:hover{background:' + (dark ? 'rgba(255,255,255,.08)' : '#F3F4F6') + '}',
      '.quota-extension-model-option.is-active{background:' + (dark ? 'rgba(10,132,255,.18)' : 'rgba(0,122,255,.10)') + ';color:#007AFF;font-weight:650}',
      '.quota-extension-model-option-amount{color:' + (dark ? '#A1A1A6' : '#6B7280') + ';font-variant-numeric:tabular-nums}',
      '.token-family-summary{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;margin-top:8px;padding:6px 10px;background:' + (dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.03)') + ';border:1px solid ' + (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.05)') + ';border-radius:8px;width:min(100%,140px);box-sizing:border-box;gap:2px}',
      '.token-family-summary strong{font-size:11.5px;color:' + (dark ? '#F5F5F7' : '#1D1D1F') + ';font-weight:650}',
      '.token-family-summary-line1{font-size:11.5px;color:' + (dark ? '#E5E5EA' : '#1D1D1F') + ';white-space:nowrap}',
      '.token-family-summary-line2{font-size:11px;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';white-space:nowrap}',
      '.token-model-columns{display:grid;grid-template-columns:minmax(112px,1.3fr) minmax(70px,1fr) 48px;align-items:center;gap:10px;padding:0 0 3px;color:' + (dark ? '#8E8E93' : '#8A8A8E') + ';font-size:10.5px;text-align:right}',
      '.token-model-columns span:first-child{text-align:left}',
      '.token-model-row.is-model-detail .token-model-label{font-variant-numeric:tabular-nums}',
      '.quota-extension-note{font-size:12px;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';padding:6px 0}',
      '.unavailable{font-size:12.5px;color:' + (dark ? '#A1A1A6' : '#6B7280') + ';padding:8px 0}',
    ].join('') + (window.__codexUsageHeaderDesignCSS__ || '');
  }

  function ensurePopoverStyles(dark = isDarkAppearance()) {
    const themeKey = dark ? 'dark' : 'light';
    let style = document.getElementById('codex-usage-popover-style-v24');
    if (style && style.dataset.theme === themeKey) return;
    if (!style) {
      style = document.createElement('style');
      style.id = 'codex-usage-popover-style-v24';
      (document.head || document.documentElement).appendChild(style);
    }
    style.dataset.theme = themeKey;
    style.textContent = buildPopoverBaseCss(dark);
  }

  function updateExpanded(expanded) {
    host?.shadowRoot?.querySelector('.capsule')?.classList.toggle('is-expanded-shell', Boolean(expanded));
    host?.shadowRoot?.querySelector('.details-trigger')?.setAttribute('aria-expanded', String(expanded));
    host?.shadowRoot?.querySelector('.capsule-toggle')?.setAttribute('aria-expanded', String(expanded));
    host?.shadowRoot?.querySelector('.capsule-arrow')?.classList.toggle('is-expanded', expanded);
  }

  function ensurePopover() {
    if (popover?.isConnected) return popover;
    ensurePopoverStyles();
    popover = document.createElement('div');
    popover.id = POPOVER_ID;
    popover.className = POPOVER_CLASS;
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-modal', 'false');
    popover.setAttribute('aria-hidden', 'true');
    popover.setAttribute('aria-label', t('details'));
    popover.tabIndex = -1;
    popover.addEventListener('pointerenter', () => {
      if (popoverHideTimer) clearTimeout(popoverHideTimer);
    });
    popover.addEventListener('pointerleave', scheduleHidePopover);
    popover.addEventListener('pointerover', event => {
      const btn = event.target.closest('.quota-rebalance-pill-btn');
      const tooltip = popover.querySelector('.quota-rebalance-tooltip');
      if (btn && tooltip) {
        tooltip.classList.add('is-active');
      }
    });
    popover.addEventListener('pointerout', event => {
      const btn = event.target.closest('.quota-rebalance-pill-btn');
      const tooltip = popover.querySelector('.quota-rebalance-tooltip');
      if (btn && tooltip && !btn.contains(event.relatedTarget)) {
        tooltip.classList.remove('is-active');
      }
    });
    popover.addEventListener('click', event => {
      const path = event.composedPath();
      const refresh = path.find(node => node?.classList?.contains('card-refresh'));
      const language = path.find(node => node?.classList?.contains('language-toggle'));
      const rangeTab = path.find(node => node?.classList?.contains('quota-extension-range-tab'));
      const modelButton = path.find(node => node?.classList?.contains('quota-extension-model-button'));
      const modelOption = path.find(node => node?.classList?.contains('quota-extension-model-option'));
      const accountTab = path.find(node => node?.classList?.contains('quota-extension-account-tab'));
      const rebalanceBtn = path.find(node => node?.classList?.contains('quota-rebalance-pill-btn') || node?.closest?.('.quota-rebalance-pill-btn'));
      const googleToggle = path.find(node => node?.classList?.contains('quota-extension-toggle'));
      const foldToggle = path.find(node => node?.classList?.contains('token-folded-toggle'));
      if (foldToggle) {
        extendedUsageState.tokens.otherModelsExpanded = !extendedUsageState.tokens.otherModelsExpanded;
        renderPopover();
        positionPopover();
        return;
      }
      const failoverBtn = path.find(node => node?.classList?.contains('failover-toggle-btn') || node?.closest?.('.failover-toggle-btn'));
      if (failoverBtn) {
        if (failoverSwitching) return;
        failoverSwitching = true;
        failoverError = false;
        failoverSwitchFrom = extendedUsageState.failover?.mode || 'openai';
        if (failoverTimeoutTimer) clearTimeout(failoverTimeoutTimer);
        failoverTimeoutTimer = setTimeout(() => {
          failoverTimeoutTimer = null;
          finishFailoverFeedback('error');
        }, 15000);
        failoverRequestId = emitCommand('toggleFailoverMode', {}, true);
        renderPopover();
        positionPopover();
        return;
      }
      const moduleToggle = path.find(node => node?.classList?.contains('header-module-toggle'));
      const configToggle = path.find(node => node?.classList?.contains('quota-config-toggle') || node?.closest?.('.quota-config-toggle'));
      const configClose = path.find(node => node?.classList?.contains('quota-settings-close') || node?.closest?.('.quota-settings-close'));
      const hdrPlatBtn = path.find(node => node?.dataset?.hdrPlat);
      const hdrAccBtn = path.find(node => node?.dataset?.hdrAcc);
      const hdrGroupBtn = path.find(node => node?.dataset?.hdrGroup);
      const voucherToggle = path.find(node => node?.dataset?.voucherToggle || node?.closest?.('[data-voucher-toggle]'));
      if (tokenModelMenuOpen && !modelButton && !modelOption) {
        tokenModelMenuOpen = false;
        renderPopover();
        positionPopover();
      }
      if (configToggle) {
        settingsDrawerOpen = !settingsDrawerOpen;
        renderPopover();
        positionPopover();
        return;
      }
      if (configClose) {
        settingsDrawerOpen = false;
        renderPopover();
        positionPopover();
        return;
      }
      if (hdrPlatBtn) {
        const nextPlat = hdrPlatBtn.dataset.hdrPlat;
        if (['both', 'codex', 'antigravity'].includes(nextPlat)) {
          settings.headerPlatforms = nextPlat;
          if (nextPlat === 'antigravity' && !settings.enableGoogleAiPro) {
            settings.enableGoogleAiPro = true;
            emitCommand('settings', { enableGoogleAiPro: true });
            emitCommand('refresh', {}, false);
          }
          persistSettings();
          tierMinWidthCache.clear();
          updateMode();
          renderAll();
          positionPopover();
        }
        return;
      }
      if (hdrAccBtn) {
        settings.headerAgAccount = hdrAccBtn.dataset.hdrAcc || 'auto';
        persistSettings();
        tierMinWidthCache.clear();
        updateMode();
        renderAll();
        positionPopover();
        return;
      }
      if (hdrGroupBtn) {
        settings.headerAgGroup = hdrGroupBtn.dataset.hdrGroup === 'claude' ? 'claude' : 'gemini';
        persistSettings();
        tierMinWidthCache.clear();
        updateMode();
        renderAll();
        positionPopover();
        return;
      }
      if (voucherToggle) {
        voucherExpanded = !voucherExpanded;
        renderPopover();
        positionPopover();
        return;
      }
      if (moduleToggle) toggleUsageModule(moduleToggle.dataset.module);
      else if (rebalanceBtn) {
        if (extendedUsageState.rebalanceState === 'loading') return;
        extendedUsageState.rebalanceState = 'loading';
        rebalanceRequestId = emitCommand('rebalance', {}, true);
        if (rebalanceFeedbackTimer) clearTimeout(rebalanceFeedbackTimer);
        rebalanceFeedbackTimer = setTimeout(() => finishRebalanceFeedback('error'), 15000);
        renderPopover();
        positionPopover();
      }
      else if (refresh && refreshState !== 'loading') requestUsage({ manual: true });
      else if (language) {
        const opt = path.find(node => node?.classList?.contains('lang-opt'));
        const targetLang = opt?.dataset?.lang;
        if (targetLang && targetLang !== settings.locale) {
          settings.locale = targetLang;
          persistSettings();
          renderAll();
        } else if (!opt) {
          switchLocale();
        }
      }
      else if (path.find(node => node?.classList?.contains('account-mask-toggle-btn'))) {
        settings.maskAccountNames = !settings.maskAccountNames;
        persistSettings();
        renderPopover();
        positionPopover();
      }
      else if (googleToggle) {
        claudeGptCollapsed = !claudeGptCollapsed;
        try { localStorage.setItem('codexQuotaHeader.claudeGptCollapsed', String(claudeGptCollapsed)); } catch { /* 忽略保存异常 */ }
        renderPopover();
        positionPopover();
      } else if (rangeTab) {
        const range = rangeTab.dataset.range;
        if (range && ['today', 'days7', 'days30', 'allTime'].includes(range)) {
          extendedUsageState.tokens.selectedRange = range;
          extendedUsageState.tokens.otherModelsExpanded = false;
          try { localStorage.setItem('codexQuotaHeader.selectedTokenRange', range); } catch { /* 忽略保存异常 */ }
          const selectedModel = extendedUsageState.tokens.selectedModel || 'all';
          if (selectedModel !== 'all'
            && !hasTokenModelUsage(extendedUsageState.tokens.ranges?.[range], selectedModel)) {
            persistTokenModel('all');
          }
          renderPopover();
          positionPopover();
        }
      } else if (modelButton) {
        tokenModelMenuOpen = !tokenModelMenuOpen;
        renderPopover();
        positionPopover();
        if (tokenModelMenuOpen) popover?.querySelector('.quota-extension-model-option[aria-selected="true"]')?.focus();
        else popover?.querySelector('.quota-extension-model-button')?.focus();
      } else if (modelOption) {
        const model = modelOption.dataset.model;
        if (model) {
          persistTokenModel(model);
        extendedUsageState.tokens.otherModelsExpanded = false;
          tokenModelMenuOpen = false;
          renderPopover();
          positionPopover();
          popover?.querySelector('.quota-extension-model-button')?.focus();
        }
      } else if (accountTab) {
        const account = accountTab.dataset.account;
        if (account) {
          extendedUsageState.antigravity.userSelectedAccount = account;
          extendedUsageState.antigravity.selectedAccount = account;
          if (settings.headerAgAccount === 'auto') {
            updateMode();
            renderHost();
          }
          renderPopover();
          positionPopover();
        }
      }
    });
    (document.body || document.documentElement).appendChild(popover);
    return popover;
  }

  function positionPopover() {
    if (!host || !popover) return;
    const trigger = host.shadowRoot?.querySelector('.capsule');
    const rect = trigger?.getBoundingClientRect();
    const shell = popover.querySelector('.popover-shell');
    if (!rect || !shell) return;
    // 先完成全部几何读取，再集中写入样式，避免读写交错触发强制同步回流。
    const winW = window.innerWidth;
    const winH = window.innerHeight;
    const inset = CONFIG.viewportInset;
    const width = Math.min(590, Math.max(280, window.innerWidth - CONFIG.viewportInset * 2));
    const left = Math.max(inset, Math.min(winW - width - inset, rect.right - width));
    const below = rect.bottom + CONFIG.popoverGap;
    const maxHeight = Math.max(140, winH - 40);
    const naturalHeight = shell.scrollHeight;
    const belowSpace = Math.max(0, winH - below - inset);
    const aboveSpace = Math.max(0, rect.top - CONFIG.popoverGap - inset);
    const side = belowSpace >= Math.min(naturalHeight, 200) || belowSpace >= aboveSpace ? 'bottom' : 'top';
    const availableSpace = side === 'bottom' ? belowSpace : aboveSpace;
    const boundedHeight = Math.max(120, Math.min(maxHeight, availableSpace));
    const height = Math.min(naturalHeight, boundedHeight);
    const top = side === 'bottom'
      ? Math.max(inset, Math.min(below, winH - height - inset))
      : Math.max(inset, rect.top - CONFIG.popoverGap - height);
    popover.style.width = width + 'px';
    popover.style.maxWidth = 'calc(100vw - ' + (inset * 2) + 'px)';
    shell.style.maxHeight = boundedHeight + 'px';
    popover.dataset.side = side;
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
  }

  function showPopover({ immediate = false, pinned = false } = {}) {
    if (popoverShowTimer) clearTimeout(popoverShowTimer);
    if (popoverHideTimer) clearTimeout(popoverHideTimer);
    // 已点击固定展开时，后续悬停不能把它降级为移出即关闭的状态。
    if (!pinned && popoverState === 'pinned') return;
    const open = () => {
      const target = ensurePopover();
      popoverState = pinned ? 'pinned' : 'hover';
      popoverOpenedAt = performance.now();
      renderPopover();
      positionPopover();
      target.classList.add('is-visible');
      target.setAttribute('aria-hidden', 'false');
      updateExpanded(true);
      if (host?.dataset?.placement === 'overlay' && (Date.now() - lastOverlayOpenSyncAt) > 8000) {
        lastOverlayOpenSyncAt = Date.now();
        emitCommand('refresh', {}, false);
      }
    };
    if (immediate) open();
    else popoverShowTimer = setTimeout(open, 100);
  }

  function hidePopover(force = false, restoreFocus = false) {
    if (!force && popoverState === 'pinned') return;
    if (!force) {
      const popRect = popover?.getBoundingClientRect();
      const pointerInPopover = popRect && lastPointerX !== null
        && lastPointerX >= popRect.left && lastPointerX <= popRect.right
        && lastPointerY >= popRect.top && lastPointerY <= popRect.bottom;
      if (pointerInPopover || popover?.matches(':hover') || host?.matches(':hover')) return;
    }
    if (popoverShowTimer) clearTimeout(popoverShowTimer);
    if (popoverHideTimer) clearTimeout(popoverHideTimer);
    popoverShowTimer = null;
    popoverHideTimer = null;
    popoverState = 'closed';
    tokenModelMenuOpen = false;
    popover?.classList.remove('is-visible');
    popover?.setAttribute('aria-hidden', 'true');
    updateExpanded(false);
    if (restoreFocus) requestAnimationFrame(() => host?.shadowRoot?.querySelector('.details-trigger')?.focus({ preventScroll: true }));
  }

  function togglePopoverFromCapsule({ keyboard = false } = {}) {
    if (!keyboard && popoverState === 'hover' && (performance.now() - popoverOpenedAt) < 400) {
      popoverState = 'pinned';
      suppressHoverUntilLeave = false;
      return;
    }
    if (popoverState !== 'closed') {
      suppressHoverUntilLeave = true;
      hidePopover(true, true);
    } else {
      suppressHoverUntilLeave = false;
      showPopover({ immediate: true, pinned: true });
      if (keyboard) requestAnimationFrame(() => popover?.querySelector('.language-toggle')?.focus({ preventScroll: true }));
    }
  }

  function scheduleHidePopover() {
    if (popoverState === 'pinned' && !isExternalHostSurface()) return;
    if (popoverShowTimer) clearTimeout(popoverShowTimer);
    if (popoverHideTimer) clearTimeout(popoverHideTimer);
    popoverHideTimer = setTimeout(() => {
      const popRect = popover?.getBoundingClientRect();
      const pointerInPopover = popRect && lastPointerX !== null
        && lastPointerX >= popRect.left && lastPointerX <= popRect.right
        && lastPointerY >= popRect.top && lastPointerY <= popRect.bottom;
      if (pointerInPopover || popover?.matches(':hover') || host?.matches(':hover')) {
        popoverHideTimer = null;
        return;
      }
      hidePopover(true);
    }, 200);
  }

  function isAccountAvailable(acc) {
    if (!acc || acc.disabled || acc.status === 'error' || acc.status === 'disabled') return false;
    const rows = acc.rows || [];
    if (!rows.length) return false;
    const gemini5h = rows.find(r => r.label === 'Gemini 5h');
    if (gemini5h && gemini5h.remainingPercent === 0) return false;
    const gemini7d = rows.find(r => r.label === 'Gemini 7d');
    if (gemini7d && gemini7d.remainingPercent === 0) return false;
    const valid = rows.filter(r => !r.unavailable && Number.isFinite(r.remainingPercent));
    return valid.length > 0 && valid.some(r => r.remainingPercent > 0);
  }

  function formatDynamicCountdown(row, isZh) {
    if (row.unavailable) return t('noData');
    if (!Number.isFinite(row.resetTime) || row.resetTime <= 0) {
      return isZh ? (row.countdown?.zh || t('imminent')) : (row.countdown?.en || t('imminent'));
    }
    const now = Math.floor(Date.now() / 1000);
    if (row.resetTime <= now) {
      const pastSeconds = now - row.resetTime;
      if (pastSeconds <= 15) {
        return t('syncing');
      }
      return isZh ? (row.countdown?.zh || t('imminent')) : (row.countdown?.en || t('imminent'));
    }
    let secondsRemaining = Math.max(0, row.resetTime - now);
    if (row.label && row.label.includes('5h')) {
      secondsRemaining = Math.min(18000, secondsRemaining);
    }
    if (secondsRemaining < 60) {
      return t('imminent');
    }
    if (secondsRemaining < 86400) {
      const hours = Math.floor(secondsRemaining / 3600);
      const mins = Math.floor((secondsRemaining % 3600) / 60);
      if (hours === 0) {
        return isZh ? (mins + 'min后重置') : ('resets in ' + mins + 'm');
      }
      return isZh ? (hours + 'h' + mins + 'min后重置') : ('resets in ' + hours + 'h ' + mins + 'm');
    }
    const days = Math.floor(secondsRemaining / 86400);
    return isZh ? (days + '天后重置') : ('resets in ' + days + 'd');
  }

  function formatExtendedTokenCount(tokens, isZh) {
    if (!Number.isFinite(tokens) || tokens <= 0) return '0';
    if (isZh) {
      if (tokens >= 1e8) return (tokens / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
      if (tokens >= 1e4) return (tokens / 1e4).toFixed(1).replace(/\.?0+$/, '') + '万';
      return String(tokens);
    }
    if (tokens >= 1e9) return (tokens / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
    if (tokens >= 1e6) return (tokens / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
    if (tokens >= 1e3) return (tokens / 1e3).toFixed(1).replace(/\.?0+$/, '') + 'K';
    return String(tokens);
  }

  function renderEmptyState(iconSvg, text) {
    return '<div class="empty-state-box">'
      + '<div class="empty-state-icon">' + iconSvg + '</div>'
      + '<div class="empty-state-text">' + esc(text) + '</div>'
      + '</div>';
  }

  function maskAccountName(name) {
    if (!name || typeof name !== 'string') return '';
    const len = name.length;
    if (len <= 5) return '*****';
    const maskLen = 5;
    const start = Math.floor((len - maskLen) / 2);
    const end = start + maskLen;
    return name.slice(0, start) + '*****' + name.slice(end);
  }

  function tokenFamilyLabel(item, isZh) {
    if (!item) return t('allModels');
    if (item.key === 'overflow') {
      return isZh
        ? t('otherModelsTotal') + '（' + item.modelCount + t('modelFamilies') + '）'
        : t('otherModelsTotal') + ' (' + item.modelCount + ' ' + t('modelFamilies') + ')';
    }
    if (item.key === 'other') return t('other');
    return item.label || item.key;
  }

  function tokenFamilyColor(key) {
    return ({
      gpt: '#4285F4', gemini: '#8B7BFF', claude: '#34A853', glm: '#38B6FF',
      deepseek: '#FF6B8B', minimax: '#FBBC04', other: '#8E959E', overflow: '#8E959E',
    })[key] || '#8E959E';
  }

  function percentWidth(value) {
    const number = Number.parseFloat(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : 0;
  }

  function getModelProfile(modelId, isZh) {
    const id = String(modelId || '').toLowerCase();
    if (id.includes('claude')) return isZh ? '长上下文深度推理' : 'Deep Reasoning';
    if (id.includes('orchestrator')) return isZh ? '多智能体编排调度' : 'Agent Orchestrator';
    if (id.includes('neon')) return isZh ? '旗舰多模态推理' : 'Flagship Multimodal';
    if (id.includes('carbon')) return isZh ? '深度推理主力' : 'Deep Reasoning Core';
    if (id.includes('helium')) return isZh ? '轻量高速响应' : 'Lightweight Fast';
    if (id.includes('hydrogen')) return isZh ? '高吞吐极速模型' : 'High-Throughput Fast';
    if (id.includes('luna')) return isZh ? '极速经济型推理' : 'Fast & Affordable';
    if (id.includes('astra') || id.includes('ultra') || id.includes('o1') || id.includes('o3')) return isZh ? '复杂高智力任务' : 'Complex Reasoning';
    if (id.includes('sol')) return isZh ? '主力编码推理' : 'Primary Coding';
    if (id.includes('flash') || id.includes('gemini')) return isZh ? '多模态闪电响应' : 'Flash Multimodal';
    if (id.includes('deepseek')) return isZh ? '代码与逻辑专长' : 'Code Specialist';
    return isZh ? '通用算力模型' : 'General Model';
  }

  function tokenDonutStops(rangeData) {
    const selectedModel = extendedUsageState.tokens?.selectedModel || "all";
    const active = (rangeData?.items || []).filter(item => Number(item.tokens) > 0)
      .sort((a, b) => b.tokens - a.tokens);
    const top = active.slice(0, 5);
    const other = active.slice(5).reduce((sum, item) => sum + Number(item.tokens), 0);
    if (other > 0) top.push({ key: 'overflow', tokens: other });
    const total = Math.max(Number(rangeData?.total) || 0, active.reduce((sum, item) => sum + Number(item.tokens), 0));
    if (!total) return '#E5E9F0';
    let from = 0;
    const stops = top.map(item => {
      const to = Math.min(100, from + Number(item.tokens) / total * 100);
      let color = tokenFamilyColor(item.key);
      if (selectedModel && selectedModel !== 'all') {
        color = item.key === selectedModel ? tokenFamilyColor(item.key) : '#E5E9F0';
      }
      const segment = color + ' ' + from.toFixed(2) + '% ' + to.toFixed(2) + '%';
      from = to;
      return segment;
    });
    if (from < 100) stops.push('#E5E9F0 ' + from.toFixed(2) + '% 100%');
    return 'conic-gradient(' + stops.join(',') + ')';
  }

  function renderTokenFamilyRow(item, isZh, expandable = false) {
    const label = tokenFamilyLabel(item, isZh) + (expandable ? ' ▾' : '');
    return '<div class="token-model-row' + (expandable ? ' is-folded-other token-folded-toggle' : '') + '"'
      + (expandable ? ' role="button" tabindex="0" title="' + esc(isZh ? '点击展开其余分类' : 'Click to expand the remaining families') + '"' : '')
      + '>'
      + '<span class="token-model-label" title="' + esc(label) + '"><span class="token-model-dot" style="background:' + tokenFamilyColor(item.key) + '"></span>' + esc(label) + '</span>'
      + '<span class="token-model-bar"><span class="token-model-bar-fill" style="width:' + percentWidth(item.percent) + '%;background:' + tokenFamilyColor(item.key) + '"></span></span>'
      + '<span class="token-model-pct">' + esc(item.percent || '—') + '</span>'
      + '<span class="token-model-amount">' + esc(formatExtendedTokenCount(item.tokens, isZh)) + '</span>'
      + '</div>';
  }

  function renderTokenModelRow(model, familyKey, isZh) {
    const modelName = model.id === 'unknown' ? t('unknownModel') : model.id;
    return '<div class="token-model-row is-model-detail">'
      + '<span class="token-model-label" title="' + esc(modelName) + '"><span class="token-model-dot" style="background:' + tokenFamilyColor(familyKey) + '"></span>' + esc(modelName) + '</span>'
      + '<span class="token-model-bar"><span class="token-model-bar-fill" style="width:' + percentWidth(model.percent) + '%;background:' + tokenFamilyColor(familyKey) + '"></span></span>'
      + '<span class="token-model-pct">' + esc(model.percent || '—') + '</span>'
      + '<span class="token-model-amount">' + esc(formatExtendedTokenCount(model.tokens, isZh)) + '</span>'
      + '</div>';
  }

  function renderFailoverToggleButton(dark, isZh) {
    if (isExternalHostSurface()) return '';
    const failover = extendedUsageState.failover || {};
    const mode = failover.mode || 'openai';
    const isExternal = mode === 'external';
    const p = usageState.primary;
    const pRemain = p?.remainingPercent;
    const pUsed = p?.usedPercent;
    const pExhausted = (pRemain === 0 || pUsed >= 100);
    const pCountdown = formatDuration(p?.secondsRemaining, 5 * 3600);

    let modeLabel = isZh ? '当前模式：官方原生' : 'Current: Native OpenAI';
    let desc = '';
    let action = '';

    if (failoverSwitching) {
      modeLabel = isZh ? '正在切换模式' : 'Switching Mode';
      desc = isZh ? '正在切换模型路由并平滑重启服务，请稍候…' : 'Switching model routing & reloading service…';
      action = isZh ? '命令执行中…' : 'Executing command…';
    } else if (failoverError) {
      modeLabel = isZh ? '切换失败' : 'Switch Failed';
      desc = isZh ? '桥接脚本执行出错，模式未改变' : 'Bridge script failed; mode unchanged';
      action = isZh ? '请重试或查看诊断信息' : 'Retry or check diagnostics';
    } else if (isExternal) {
      modeLabel = isZh ? '当前模式：自定义模型' : 'Current: External Model';
      if (!pExhausted && pRemain > 0) {
        desc = isZh ? '官方额度已重置满格！' : 'OpenAI quota has fully reset!';
        action = isZh ? '👉 点击切回「官方原生模式」，用回官方 GPT' : '👉 Click to switch back to Native OpenAI mode';
      } else {
        desc = isZh
          ? ('当前免鉴权使用第三方模型。官方额度还需 ' + pCountdown + ' 重置')
          : ('Using third-party models. OpenAI quota resets in ' + pCountdown);
        action = isZh ? '点击可强制切回官方原生模式' : 'Click to force switch back to Native OpenAI mode';
      }
    } else {
      modeLabel = isZh ? '当前模式：官方原生' : 'Current: Native OpenAI';
      if (pExhausted) {
        desc = isZh
          ? ('官方用量已耗尽（将在 ' + pCountdown + ' 后重置）')
          : ('5-hour quota exhausted (resets in ' + pCountdown + ')');
        action = isZh
          ? '👉 点击切换至「自定义模型模式」，继续可用 Gemini / Claude'
          : '👉 Click to switch to External Model mode to continue';
      } else {
        desc = isZh
          ? ('官方 GPT 链路运行正常（剩余 ' + (pRemain ?? '—') + '%）')
          : ('OpenAI pipeline running smoothly (' + (pRemain ?? '—') + '% remaining)');
        action = isZh ? '点击可随时切换至自定义接入模型' : 'Click to switch to External Model mode';
      }
    }

    const swapSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="failover-swap-icon"><path d="M4 8h12l-4-4m4 4l-4 4"></path><path d="M20 16H8l4-4m-4 4l4 4"></path></svg>';

    return '<div class="failover-toggle-wrap">'
      + '<button type="button" class="quota-icon-btn failover-toggle-btn ' + (isExternal ? 'is-external' : 'is-openai') + (failoverSwitching ? ' is-loading' : '') + '" aria-label="' + esc(modeLabel) + '" title="' + esc(modeLabel) + '">'
      + swapSvg
      + '</button>'
      + '<div class="failover-tooltip">'
      + '<div class="failover-tooltip-header">' + esc(modeLabel) + '</div>'
      + '<div class="failover-tooltip-desc">' + esc(desc) + '</div>'
      + '<div class="failover-tooltip-action">' + esc(action) + '</div>'
      + '</div>'
      + '</div>';
  }

  function renderExtendedUsage(dark) {
    const isZh = settings.locale === 'zh-CN';
    const anti = extendedUsageState.antigravity || {};
    const tok = extendedUsageState.tokens || {};

    let tokenSection = '';
    let modelSelectorMarkup = '';
    if (settings.enableTokenUsage) {
      const selectedRange = tok.selectedRange || 'today';
      const rangeTabs = '<div class="quota-extension-range-tabs">'
        + '<button type="button" class="quota-extension-range-tab ' + (selectedRange === 'today' ? 'is-active' : '') + '" data-range="today">' + esc(t('today')) + '</button>'
        + '<button type="button" class="quota-extension-range-tab ' + (selectedRange === 'days7' ? 'is-active' : '') + '" data-range="days7">' + esc(t('days7')) + '</button>'
        + '<button type="button" class="quota-extension-range-tab ' + (selectedRange === 'days30' ? 'is-active' : '') + '" data-range="days30">' + esc(t('days30')) + '</button>'
        + '<button type="button" class="quota-extension-range-tab ' + (selectedRange === 'allTime' ? 'is-active' : '') + '" data-range="allTime">' + esc(t('allTime')) + '</button>'
        + '</div>';

      const barChartEmptySvg = designIcon('tokenChart', 'section-icon');

      let tokenContent = '';
      if (tok.status === 'building') {
        tokenContent = renderEmptyState(barChartEmptySvg, t('buildingHistory') + '...');
      } else {
        const rangeData = tok.ranges?.[selectedRange];
        if (!rangeData) {
          tokenContent = renderEmptyState(barChartEmptySvg, t('noData'));
        } else {
          const totalFormatted = formatExtendedTokenCount(rangeData.total, isZh);
          const rawItems = rangeData.items || [];
          const selectedModel = tok.selectedModel || 'all';
          const selectedFamily = rawItems.find(item => item.key === selectedModel);
          const selectedLabel = selectedModel === 'all' ? t('allModels') : tokenFamilyLabel(selectedFamily, isZh);
          const modelOptions = rawItems.filter(item => item.key === 'gpt' || item.key === 'gemini' || item.tokens > 0);
          const optionItems = [{ key: 'all', label: t('allModels'), tokens: rangeData.total }, ...modelOptions];
          const modelMenu = tokenModelMenuOpen
            ? '<div class="quota-extension-model-menu" role="listbox" aria-label="' + esc(t('model')) + '">'
              + optionItems.map(item => {
                const label = item.key === 'all' ? t('allModels') : tokenFamilyLabel(item, isZh);
                const amount = item.key === 'all' ? '' : formatExtendedTokenCount(item.tokens, isZh);
                const active = item.key === selectedModel;
                return '<button type="button" role="option" aria-selected="' + active + '" class="quota-extension-model-option' + (active ? ' is-active' : '') + '" data-model="' + esc(item.key) + '">'
                  + '<span>' + esc(label) + '</span>'
                  + (amount ? '<span class="quota-extension-model-option-amount">' + esc(amount) + '</span>' : '')
                  + '</button>';
              }).join('')
              + '</div>'
            : '';
          modelSelectorMarkup = '<div class="token-model-selector-row">'
            + '<button type="button" class="quota-extension-model-button" aria-haspopup="listbox" aria-expanded="' + tokenModelMenuOpen + '">'
            + esc(selectedLabel)
            + designIcon('chevronDown', 'quota-extension-model-chevron-icon')
            + '</button>' + modelMenu + '</div>';

          let itemRows = '';
          if (selectedModel === 'all') {
            const summaryItems = rangeData.summaryItems || rawItems;
            const hasOverflow = summaryItems.some(item => item.key === 'overflow');
            if (hasOverflow && extendedUsageState.tokens.otherModelsExpanded) {
              const collapseLabel = isZh ? '收起其余分类 ▴' : 'Collapse ▴';
              const collapseRow = '<div class="token-collapse-wrap">'
                + '<div class="token-collapse-btn token-folded-toggle" role="button" tabindex="0" title="' + esc(isZh ? '点击收起' : 'Click to collapse') + '">'
                + '<span>' + esc(collapseLabel) + '</span>'
                + '</div></div>';
              itemRows = rawItems.map(item => renderTokenFamilyRow(item, isZh)).join('') + collapseRow;
            } else {
              itemRows = summaryItems.map(item => renderTokenFamilyRow(item, isZh, item.key === 'overflow')).join('');
            }
          } else if (selectedFamily?.models?.length) {
            const models = selectedFamily.models;
            const familyColor = tokenFamilyColor(selectedFamily.key);
            if (models.length === 1) {
              const m = models[0];
              const profile = getModelProfile(m.id, isZh);
              itemRows = '<div class="single-model-hero-card is-model-detail">'
                + '<div class="hero-top-row">'
                + '<div class="hero-name"><span class="hero-dot" style="background:' + familyColor + '"></span>' + esc(m.id) + '</div>'
                + '<div class="hero-badge" style="background:' + familyColor + '18;color:' + familyColor + '">✦ ' + esc(t('singleModelDedicated')) + ' · 100%</div>'
                + '</div>'
                + '<div class="hero-progress-bar"><div class="hero-progress-fill" style="background:' + familyColor + '"></div></div>'
                + '<div class="hero-stats-deck">'
                + '<div class="hero-stat-box"><span class="hero-stat-label">' + esc(isZh ? '分类消耗' : 'Family Usage') + '</span><span class="hero-stat-val" style="color:' + familyColor + '">' + esc(formatExtendedTokenCount(m.tokens, isZh)) + ' Token</span></div>'
                + '<div class="hero-stat-box"><span class="hero-stat-label">' + esc(t('shareOfTotal')) + '</span><span class="hero-stat-val">' + esc(selectedFamily.percent || '100%') + '</span></div>'
                + '<div class="hero-stat-box"><span class="hero-stat-label">' + esc(isZh ? '承载属性' : 'Profile') + '</span><span class="hero-stat-val hero-stat-desc">' + esc(profile) + '</span></div>'
                + '</div>'
                + '</div>';
            } else if (models.length === 2) {
              itemRows = '<div class="dual-cards-stack is-model-detail">'
                + models.map(m => {
                  return '<div class="dual-subcard">'
                    + '<div class="dual-subcard-header">'
                    + '<div class="dual-subcard-title"><span class="hero-dot" style="background:' + familyColor + '"></span>' + esc(m.id) + '</div>'
                    + '<div class="dual-subcard-num">' + esc(formatExtendedTokenCount(m.tokens, isZh)) + '</div>'
                    + '</div>'
                    + '<div class="dual-subcard-body">'
                    + '<div class="dual-subcard-bar"><div style="height:100%;width:' + percentWidth(m.percent) + '%;background:' + familyColor + ';border-radius:3.5px;"></div></div>'
                    + '<div class="dual-subcard-pct">' + esc(m.percent || '—') + '</div>'
                    + '</div>'
                    + '</div>';
                }).join('')
                + '</div>';
            } else if (models.length > 4) {
              const topModels = models.slice(0, 3);
              const restModels = models.slice(3);
              const restTokens = restModels.reduce((sum, item) => sum + (Number(item.tokens) || 0), 0);
              const restPctVal = selectedFamily.tokens > 0 ? (restTokens / selectedFamily.tokens * 100).toFixed(1) : '0.0';
              const restPercent = restPctVal + '%';
              const isExpanded = Boolean(extendedUsageState.tokens.otherModelsExpanded);

              if (!isExpanded) {
                const otherLabel = isZh ? ('其他 (' + restModels.length + '个模型) ▾') : ('Other (' + restModels.length + ' models) ▾');
                const otherRow = '<div class="token-model-row is-model-detail is-folded-other token-folded-toggle" role="button" tabindex="0" title="' + esc(isZh ? '点击展开长尾模型明细' : 'Click to expand detail') + '">'
                  + '<span class="token-model-label" title="' + esc(otherLabel) + '"><span class="token-model-dot" style="background:#94a3b8"></span>' + esc(otherLabel) + '</span>'
                  + '<span class="token-model-bar"><span class="token-model-bar-fill" style="width:' + percentWidth(restPercent) + '%;background:#94a3b8"></span></span>'
                  + '<span class="token-model-pct">' + esc(restPercent) + '</span>'
                  + '<span class="token-model-amount">' + esc(formatExtendedTokenCount(restTokens, isZh)) + '</span>'
                  + '</div>';
                itemRows = topModels.map(model => renderTokenModelRow(model, selectedFamily.key, isZh)).join('') + otherRow;
              } else {
                const topRows = topModels.map(model => renderTokenModelRow(model, selectedFamily.key, isZh)).join('');
                const restRows = restModels.map(model => renderTokenModelRow(model, selectedFamily.key, isZh)).join('');
                const collapseLabel = isZh ? ('收起长尾模型 (' + restModels.length + '个) ▴') : ('Collapse (' + restModels.length + ' models) ▴');
                const collapseRow = '<div class="token-collapse-wrap">'
                  + '<div class="token-collapse-btn token-folded-toggle" role="button" tabindex="0" title="' + esc(isZh ? '点击收起' : 'Click to collapse') + '">'
                  + '<span class="token-model-dot" style="background:var(--quota-blue)"></span>'
                  + '<span>' + esc(collapseLabel) + '</span>'
                  + '</div>'
                  + '</div>';
                itemRows = topRows + restRows + collapseRow;
              }
            } else {
              itemRows = selectedFamily.models.map(model => renderTokenModelRow(model, selectedFamily.key, isZh)).join('');
            }
          } else {
            itemRows = renderEmptyState(barChartEmptySvg, t('noModelUsage'));
          }

          let donutCenterHtml = '';
          if (selectedModel === 'all') {
            donutCenterHtml = '<span class="token-summary-number">' + esc(totalFormatted) + '</span><span class="token-summary-unit">Token</span>';
          } else if (selectedFamily) {
            donutCenterHtml = '<span class="token-summary-number">' + esc(formatExtendedTokenCount(selectedFamily.tokens, isZh)) + '</span>'
              + '<span class="token-summary-unit">' + esc(tokenFamilyLabel(selectedFamily, isZh)) + ' ' + esc(t('familyUsage')) + '</span>'
              + '<span class="token-donut-badge">' + esc(t('shareOfTotal')) + ' ' + esc(selectedFamily.percent) + '</span>';
          } else {
            donutCenterHtml = '<span class="token-summary-number">' + esc(totalFormatted) + '</span><span class="token-summary-unit">Token</span>';
          }

          const globalLabel = selectedRange === 'allTime'
            ? (isZh ? '累计总计' : 'All-time')
            : (isZh ? '全局总计' : 'Total');

          const globalStatTopHtml = selectedModel !== 'all'
            ? '<div class="token-global-stat">'
              + '<span class="token-global-stat-label">' + esc(globalLabel) + '</span>'
              + '<span class="token-global-stat-value">' + esc(totalFormatted) + '</span>'
              + '</div>'
            : '';

          tokenContent = '<div class="quota-extension-token-table">'
            + '<div class="token-summary-col">'
            + globalStatTopHtml
            + '<div class="token-donut" style="--donut-stops:' + tokenDonutStops(rangeData) + '">'
            + '<div class="token-donut-center">' + donutCenterHtml + '</div>'
            + '</div>'
            + '</div>'
            + '<div class="token-models-col">' + itemRows + '</div>'
            + '</div>';
        }
      }

      const chartSvg = designIcon('tokenChart', 'section-icon');
      tokenSection = '<div class="card-section quota-extension-section" data-section="tokens">'
        + '<div class="quota-extension-header has-rows">'
        + '<div class="quota-extension-title-wrap">'
        + chartSvg
        + '<span class="quota-extension-title">' + esc(t('tokenUsage')) + '</span>'
        + '</div>'
        + '<div class="quota-token-controls">' + rangeTabs + modelSelectorMarkup + '</div>'
        + '</div>'
        + tokenContent
        + '</div>';
    }

    let geminiSection = '';
    if (!settings.enableGoogleAiPro) {
      if (!tokenSection) return '';
      return '<div class="quota-extension">' + tokenSection + '</div>';
    }

    const accounts = anti.accounts || [];
    const manualAccount = anti.userSelectedAccount ? accounts.find(a => a.email === anti.userSelectedAccount) : null;
    const isManualValid = Boolean(manualAccount);
    const activeAccount = (isManualValid ? manualAccount : (accounts.find(a => a.email === anti.selectedAccount) || accounts.find(isAccountAvailable))) || accounts[0] || anti;
    const rawActiveRows = activeAccount.rows || anti.rows || [];
    const activeRows = rawActiveRows.some(r => !r.unavailable)
      ? rawActiveRows.filter(r => !r.unavailable)
      : rawActiveRows;
    const enableDynamic = Boolean(anti.enableDynamicPriority && anti.poolStatus?.available);
    const poolStatus = anti.poolStatus || {};
    const accountHealth = acc => {
      const health = getAccountHealth(acc, poolStatus.accountMap?.[String(acc.email || '').toLowerCase()]);
      const recoveryAt = acc?.health?.recoveryAt || acc?.routingHealth?.recoveryAt
        || poolStatus.accountMap?.[String(acc?.email || '').toLowerCase()]?.recoveryAt;
      return recoveryAt ? { ...health, recoveryAt } : health;
    };

    let accountTabsHtml = '';
    if (accounts.length > 0) {
      let fallbackIndex = 1;
      const isFewAccounts = accounts.length < 3;
      accountTabsHtml = '<div class="quota-extension-account-tabs' + (isFewAccounts ? ' is-adaptive-few' : '') + '" data-account-count="' + accounts.length + '">'
        + accounts.map((acc, idx) => {
          const isSelected = (acc.email === activeAccount.email);
          const rawLabel = acc.label || (acc.email ? acc.email.split('@')[0] : '') || (isZh ? ('账号' + (idx + 1)) : ('Account ' + (idx + 1)));
          const displayName = settings.maskAccountNames ? maskAccountName(rawLabel) : rawLabel;
          let tabLabel = esc(displayName);
          let statusForAccess = '';
          const health = accountHealth(acc);
          if (enableDynamic) {
            const norm = (acc.email || '').toLowerCase();
            const info = poolStatus.accountMap?.[norm];
            const primaryEmail = String(poolStatus.primaryAccount || '').toLowerCase();
            const notRoutable = ['COOLING', 'FIVE_HOUR_EXHAUSTED', 'WEEKLY_EXHAUSTED', 'BLOCKED'].includes(info?.status);
            const isInUse = notRoutable
              ? false
              : primaryEmail
                ? norm === primaryEmail
                : Boolean(info?.isPrimary || info?.rankLabel === '使用中');
            if (isInUse) {
              statusForAccess = isZh ? '使用中' : 'In Use';
              if (health.state !== 'unavailable') tabLabel = '<span class="quota-tab-dot" aria-hidden="true"></span>' + tabLabel;
            } else if (info?.status === 'FIVE_HOUR_EXHAUSTED') {
              statusForAccess = t('quotaExhaustedFive');
              const recoveryAt = acc.health?.recoveryAt || info.recoveryAt;
              if (recoveryAt) statusForAccess += ' · ' + t('coolingUntil') + ' ' + formatRecoveryTime(recoveryAt);
              tabLabel += ' · ' + (isZh ? '5h用尽' : '5h exhausted');
            } else if (info?.status === 'WEEKLY_EXHAUSTED') {
              statusForAccess = t('quotaExhaustedWeekly');
              const recoveryAt = acc.health?.recoveryAt || info.recoveryAt;
              if (recoveryAt) statusForAccess += ' · ' + t('coolingUntil') + ' ' + formatRecoveryTime(recoveryAt);
              tabLabel += ' · ' + (isZh ? '7d用尽' : '7d exhausted');
            } else if (info?.status === 'COOLING') {
              statusForAccess = isZh ? '冷却中' : 'Cooling';
              const recoveryAt = acc.health?.recoveryAt || info.recoveryAt;
              statusForAccess += recoveryAt ? ' · ' + t('coolingUntil') + ' ' + formatRecoveryTime(recoveryAt) : '';
              tabLabel += ' · ❄ ' + (isZh ? '冷却' : 'Cooling');
            } else {
              statusForAccess = isZh ? ('备选' + fallbackIndex) : ('Backup ' + fallbackIndex);
              tabLabel += ' · ' + (isZh ? ('备' + fallbackIndex) : statusForAccess);
              fallbackIndex++;
            }
          }
          if (health.state === 'unavailable') tabLabel = '<span class="quota-tab-dot is-error" aria-hidden="true"></span>' + tabLabel;
          if (health.state !== 'healthy') {
            statusForAccess = (health.state === 'unavailable' ? (isZh ? '暂不可用' : 'Unavailable') : statusForAccess) + ' · ' + (isZh ? health.zh : health.en);
            if (health.state === 'cooling' && health.recoveryAt) {
              statusForAccess += ' · ' + t('coolingUntil') + ' ' + formatRecoveryTime(health.recoveryAt);
            }
          }
          const accountDescription = displayName + (statusForAccess ? ' · ' + statusForAccess : '');
          const rawTitle = (settings.maskAccountNames ? maskAccountName(acc.email) : acc.email) || displayName;
          const tabTitle = rawTitle + (statusForAccess ? ' · ' + statusForAccess : '');
          return '<button type="button" class="quota-extension-account-tab ' + (isSelected ? 'is-active' : '') + '" aria-pressed="' + isSelected + '" data-account="' + esc(acc.email) + '" aria-label="' + esc(accountDescription) + '" title="' + esc(tabTitle) + '">'
            + tabLabel
            + '</button>';
        }).join('')
        + '</div>';
    }

    let queueBackupIndex = 1;
    const primaryEmail = String(poolStatus.primaryAccount || '').toLowerCase();
    const queueLabels = (Array.isArray(poolStatus.rankings) ? poolStatus.rankings : []).map((rank, index) => {
      const email = String(rank.email || '').trim().toLowerCase();
      const account = accounts.find(item => String(item.email || '').trim().toLowerCase() === email);
      const rawName = account?.label || (rank.email ? String(rank.email).split('@')[0] : '');
      const name = settings.maskAccountNames ? maskAccountName(rawName) : rawName;
      const health = accountHealth(account || { email: rank.email });
      let state;
      if (health.state === 'unavailable') state = isZh ? '暂不可用' : 'Unavailable';
      else if (rank.status === 'FIVE_HOUR_EXHAUSTED') {
        const recoveryAt = account?.health?.recoveryAt || rank.recoveryAt;
        state = t('quotaExhaustedFive') + (recoveryAt ? ' · ' + t('coolingUntil') + ' ' + formatRecoveryTime(recoveryAt) : '');
      } else if (rank.status === 'WEEKLY_EXHAUSTED') {
        const recoveryAt = account?.health?.recoveryAt || rank.recoveryAt;
        state = t('quotaExhaustedWeekly') + (recoveryAt ? ' · ' + t('coolingUntil') + ' ' + formatRecoveryTime(recoveryAt) : '');
      } else if (rank.status === 'COOLING') {
        const recoveryAt = account?.health?.recoveryAt || rank.recoveryAt;
        state = (isZh ? '冷却中' : 'Cooling') + (recoveryAt ? ' · ' + t('coolingUntil') + ' ' + formatRecoveryTime(recoveryAt) : '');
      }
      else if (primaryEmail && email === primaryEmail) state = isZh ? '使用中' : 'In Use';
      else {
        state = isZh ? ('备选' + queueBackupIndex) : ('Backup ' + queueBackupIndex);
        queueBackupIndex++;
      }
      return name + ' (' + state + ')';
    });
    const queueText = queueLabels.join(' → ') || (isZh ? '暂无账号排序信息' : 'No account order available');
    const healthNotes = accounts.map(acc => {
      const health = accountHealth(acc);
      if (health.state === 'healthy' || health.state === 'cooling') return null;
      const rawName = acc.label || String(acc.email || '').split('@')[0];
      const name = settings.maskAccountNames ? maskAccountName(rawName) : rawName;
      return { name, health, technicalCode: (health.httpStatus ? health.httpStatus + ' ' : '') + health.code };
    }).filter(Boolean);
    const healthDescription = healthNotes.map(({ name, health, technicalCode }) => name + '：' + (isZh ? health.zh : health.en) + ' [' + technicalCode + ']').join(' ');
    const healthNotesHtml = healthNotes.length
      ? '<div class="quota-account-health-notes"><strong>' + (isZh ? '账号状态' : 'Account status') + '</strong>'
        + healthNotes.map(({ name, health, technicalCode }) => '<div class="quota-account-health-note' + (health.state === 'unavailable' ? ' is-error' : '') + '"><b>' + esc(name) + '</b>：' + esc(isZh ? health.zh : health.en) + ' <span class="quota-account-health-code">' + esc(technicalCode) + '</span></div>').join('') + '</div>'
      : '';
    const unassignedAuthError = anti.error && getAccountHealth({ error: anti.error }).code === 'auth_unavailable'
      && !healthNotes.some(({ health }) => health.state === 'unavailable');
    const poolWarning = unassignedAuthError
      ? (isZh ? '代理当前没有可调用的登录凭证，但错误未指明具体账号；请检查登录授权状态。' : 'The proxy has no usable login credentials, but the error does not identify an account. Check login authorization.')
      : '';
    const priorityRules = isZh
      ? '排序规则：7天重置剩余时间优先；周窗口相同时优先即将重置的5小时额度；5小时耗尽的账号跳过。'
      : 'Priority: earliest weekly reset first; when weekly windows tie, prefer an imminent 5-hour reset; skip accounts with exhausted 5-hour quota.';
    const rebalanceDescription = isZh
      ? '重排。队列顺序：' + queueText + '。' + priorityRules + healthDescription + poolWarning
      : 'Reorder. Queue: ' + queueText + '. ' + priorityRules + ' ' + healthDescription + poolWarning;
    const currentRebalanceState = extendedUsageState.rebalanceState || 'idle';
    const rebalanceLabel = t(currentRebalanceState === 'loading' ? 'reordering' : currentRebalanceState === 'success' ? 'reordered' : currentRebalanceState === 'error' ? 'reorderFailed' : 'reorder');
    const rebalanceIcon = currentRebalanceState === 'loading'
      ? designIcon('refresh', 'rebalance-feedback-icon')
      : '<span class="rebalance-feedback-icon" aria-hidden="true">' + (currentRebalanceState === 'success' ? '✓' : currentRebalanceState === 'error' ? '!' : '↻') + '</span>';
    const rebalanceButtonHtml = accounts.length > 1 && enableDynamic
      ? '<div class="quota-rebalance-wrap">'
        + '<button type="button" class="quota-rebalance-pill-btn' + (currentRebalanceState === 'loading' ? ' is-loading' : '') + '" aria-label="' + esc(rebalanceLabel + '。' + rebalanceDescription) + '" aria-describedby="quota-rebalance-tooltip" aria-live="polite">'
        + rebalanceIcon
        + '<span>' + esc(rebalanceLabel) + '</span>'
        + '</button>'
        + '</div>'
      : '';
    const rebalanceTooltipHtml = accounts.length > 1 && enableDynamic
      ? '<div id="quota-rebalance-tooltip" class="quota-rebalance-tooltip" role="tooltip">'
        + (isZh ? '排队顺序：' + esc(queueText) + '<br/>' + esc(priorityRules) : 'Queue: ' + esc(queueText) + '<br/>' + esc(priorityRules))
        + healthNotesHtml
        + (poolWarning ? '<div class="quota-account-health-notes">' + esc(poolWarning) + '</div>' : '')
        + '</div>'
      : '';

    const chevronSvg = designIcon('chevronDown', 'chevron-icon' + (claudeGptCollapsed ? '' : ' is-expanded'));
    const visibleProviderRows = claudeGptCollapsed
      ? activeRows.filter(row => !/claude\s*&\s*gpt/i.test(row.label || ''))
      : activeRows;

    const docEmptySvg = '<svg width="22" height="24" viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M5 3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H5zm3 5a1 1 0 0 1 1-1h6a1 1 0 1 1 0 2H9a1 1 0 0 1-1-1zm0 4a1 1 0 0 1 1-1h6a1 1 0 1 1 0 2H9a1 1 0 0 1-1-1zm0 4a1 1 0 0 1 1-1h4a1 1 0 1 1 0 2H9a1 1 0 0 1-1-1z"/></svg>';

    let geminiContent = '';
    if (!accounts.length) {
      geminiContent = renderEmptyState(docEmptySvg, t('noGoogleAccounts'));
    } else if (!activeRows || activeRows.length === 0) {
      geminiContent = renderEmptyState(docEmptySvg, t('noData'));
    } else if (visibleProviderRows.length) {
        geminiContent = '<div class="quota-extension-rows' + (visibleProviderRows.length > 4 ? ' is-scrollable' : '') + '" data-row-count="' + visibleProviderRows.length + '">'
          + visibleProviderRows.map((row, idx) => {
            const color = getQuotaColor(row.remainingPercent);
            const percentText = (row.remainingPercent !== null && row.remainingPercent !== undefined && !row.unavailable)
              ? row.remainingPercent + '%'
              : '—';
            const countdownStr = formatDynamicCountdown(row, isZh);
            const resetInfo = row.unavailable ? esc(t('noData')) : esc(countdownStr);

            const providerLabel = /^Claude\s*&\s*GPT\b/i.test(row.label || '')
              ? String(row.label).replace(/^Claude\s*&\s*GPT/i, 'Claude')
              : row.label;
            return '<div class="quota-extension-row' + (idx === visibleProviderRows.length - 1 ? ' is-last' : '') + '">'
              + '<span class="quota-extension-label">' + esc(providerLabel) + '</span>'
              + '<span class="quota-extension-track"><span class="quota-extension-fill" style="width:' + (row.unavailable ? 0 : (row.remainingPercent || 0)) + '%;background:' + color + '"></span></span>'
              + '<span class="quota-extension-percent">' + esc(percentText) + '</span>'
              + '<span class="quota-extension-value">' + esc(resetInfo) + '</span>'
              + '</div>';
          }).join('')
          + '</div>';
    }

    const sparkleSvg = designIcon('sparkle', 'section-icon');

    const maskButton = accounts.length ? ('<button type="button" class="account-mask-toggle-btn' + (settings.maskAccountNames ? ' is-active' : '') + '" aria-label="' + esc(t('toggleAccountMask')) + '" title="' + esc(t('toggleAccountMask')) + '">'
      + designIcon('eye')
      + '</button>') : '';
    const claudeToggle = visibleProviderRows.length ? ('<button type="button" class="quota-extension-toggle" aria-label="' + esc(t('toggleClaudeRows')) + '" title="' + esc(t('toggleClaudeRows')) + '" aria-expanded="' + !claudeGptCollapsed + '">' + chevronSvg + '</button>') : '';
    geminiSection = '<div class="card-section quota-extension-section">'
      + '<div class="quota-extension-header' + (visibleProviderRows.length ? ' has-rows' : '') + '">'
      + '<div class="quota-extension-title-wrap">'
      + sparkleSvg
      + '<span class="quota-extension-title">' + esc(t('geminiTitle')) + '</span>'
      + maskButton
      + rebalanceButtonHtml
      + '</div>'
      + '<div class="quota-extension-header-actions">'
      + accountTabsHtml
      + claudeToggle
      + '</div>'
      + '</div>'
      + rebalanceTooltipHtml
      + geminiContent
      + '</div>';

    if (!geminiSection && !tokenSection) return '';
    return '<div class="quota-extension">'
      + geminiSection
      + tokenSection
      + '</div>';
  }

  function popoverMarkup(dark) {
    const isZh = settings.locale === 'zh-CN';
    const staleText = staleIndicatorText();
    const p = usageState.primary;
    const s = usageState.secondary;
    const showFiveHours = usageState.showFiveHours !== false;
    const weeklyExhausted = isWeeklyExhausted(s);
    const ready = Boolean(s && (!showFiveHours || p));
    const pColor = getQuotaColor(p?.remainingPercent);
    const sColor = getQuotaColor(s?.remainingPercent);
    const message = usageState.status === 'error' ? t('unavailable') : t('syncing');

    const ticketEmptySvg = '<svg width="24" height="20" viewBox="0 0 24 20" fill="currentColor"><path d="M22 6C20.9 6 20 5.1 20 4V3C20 1.9 19.1 1 18 1H6C4.9 1 4 1.9 4 3V4C4 5.1 3.1 6 2 6C0.9 6 0 6.9 0 8V12C0 13.1 0.9 14 2 14C3.1 14 4 14.9 4 16V17C4 18.1 4.9 19 6 19H18C19.1 19 20 18.1 20 17V16C20 14.9 20.9 14 22 14C23.1 14 24 13.1 24 12V8C24 6.9 23.1 6 22 6ZM12 4.5a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1ZM12 11.5a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1Z"/></svg>';

    const voucherUnavailable = Boolean(usageState.error) && !usageState.resetCreditDetailsLoaded;
    const isVoucherLoading = !voucherUnavailable
      && settings.enableResetCredits && vouchersLoading && !usageState.resetCreditDetailsLoaded;
    const resetDetailsEmpty = usageState.resetCreditDetailsState === 'empty' || usageState.resetCredits === 0;
    const details = voucherUnavailable
      ? renderEmptyState(ticketEmptySvg, usageState.error || t('unavailable'))
      : isVoucherLoading
      ? ('<div class="empty-state-box is-loading">'
          + '<div class="voucher-loading-spinner"></div>'
          + '<div class="empty-state-text">' + esc(t('loadingVouchers')) + '</div>'
          + '</div>')
      : (usageState.resetCreditDetails.length
          ? usageState.resetCreditDetails.map(item => {
            const expiry = item.expiresAt
              ? settings.locale === 'zh-CN'
                ? t('expiresOn') + ' ' + formatDate(item.expiresAt, true) + ' ' + formatTimeZoneName(item.expiresAt) + ' ' + t('expiresSuffix')
                : t('expiresOn') + ' ' + formatDate(item.expiresAt, true) + ' ' + formatTimeZoneName(item.expiresAt)
              : t('noResetDetails');
            return '<div class="credit-detail">'
              + designIcon('lightning', 'coupon-lightning')
              + '<div class="coupon-copy"><strong>' + esc(t('fullReset')) + '</strong><span>' + esc(expiry) + '</span></div>'
              + designIcon('couponWave', 'coupon-wave') + '</div>';
          }).join('')
          : renderEmptyState(ticketEmptySvg, resetDetailsEmpty
            ? t('noResetCoupons')
            : t('resetDetailsUnavailable')));

    const pPercent = (p?.remainingPercent ?? '—') + '%';
    const sPercent = (s?.remainingPercent ?? '—') + '%';
    const pInfoTime = p ? formatDate(p.resetsAt) + ' ' + t('resetAt') : '--:--';
    const pInfoRemain = weeklyExhausted ? '' : (t('untilReset') + ' ' + formatDuration(p?.secondsRemaining, 5 * 3600));
    const sInfoTime = s ? formatDate(s.resetsAt, true) + ' ' + t('resetAt') : '--:--';
    const sInfoRemain = s ? t('untilReset') + ' ' + formatDuration(s?.secondsRemaining, 7 * 86400) : '';

    const primaryRow = showFiveHours
      ? '<div class="row">'
        + '<span class="usage-icon">' + designIcon('clock') + '</span>'
        + '<span class="usage-label"><span class="label">' + esc(t('fiveHours')) + '</span></span>'
        + '<span class="track"><span class="fill" style="width:' + (p?.remainingPercent || 0) + '%;background:' + pColor + '"></span></span>'
        + '<span class="percent">' + esc(pPercent) + '</span>'
        + '<span class="value popover-primary-value"><span class="info-time">' + esc(pInfoTime) + '</span><span class="info-remain">' + esc(pInfoRemain) + '</span></span>'
        + '</div>'
      : '';
    const secondaryRow = '<div class="row">'
      + '<span class="usage-icon">' + designIcon('calendar') + '</span>'
      + '<span class="usage-label"><span class="label">' + esc(t('sevenDays')) + '</span></span>'
      + '<span class="track"><span class="fill" style="width:' + (s?.remainingPercent || 0) + '%;background:' + sColor + '"></span></span>'
      + '<span class="percent">' + esc(sPercent) + '</span>'
      + '<span class="value popover-secondary-value"><span class="info-time">' + esc(sInfoTime) + '</span><span class="info-remain">' + esc(sInfoRemain) + '</span></span>'
      + '</div>';

    const gptStatusVals = [
      showFiveHours && Number.isFinite(p?.remainingPercent) ? p.remainingPercent : null,
      Number.isFinite(s?.remainingPercent) ? s.remainingPercent : null,
    ];
    const gptStatusChips = '<div class="quota-status-chips">'
      + (!showFiveHours ? '<span class="quota-status-chip is-info">' + esc(t('weeklyOnly')) + '</span>' : '')
      + resolveEnergyStatusChip(gptStatusVals)
      + '</div>';
    const usageContent = ready
      ? '<div class="card-section usage-section">'
        + '<div class="card-section-header"><span class="card-section-heading">' + designIcon('clock', 'section-icon') + '<span class="card-section-title">' + esc(t('usageTitle')) + '</span></span>' + gptStatusChips + '</div>'
        + '<div class="rows">' + primaryRow + secondaryRow + '</div>'
        + '</div>'
      : '<div class="card-section usage-section"><div class="unavailable">' + esc(message) + '</div></div>';

    const ticketSvg = designIcon('coupon', 'credit-icon');

    const resetCountText = voucherUnavailable
      ? '<strong class="credits-count">—</strong> ' + esc(t('available'))
      : isVoucherLoading && usageState.resetCredits === null
      ? esc(t('syncing')) : '<strong class="credits-count">' + esc(usageState.resetCredits ?? '—') + '</strong> ' + esc(t('available'));
    const voucherChevron = designIcon('chevronDown', 'voucher-chevron-icon' + (voucherExpanded ? ' is-expanded' : ''));
    const voucherBanner = '<button type="button" class="meta-row voucher-header-btn" data-voucher-toggle="1" aria-expanded="' + voucherExpanded + '" aria-label="' + esc(t('voucherToggleLabel')) + '">'
      + '<span class="meta-actions">'
      + '<span class="credits-copy">'
      + ticketSvg
      + '<span class="credits-text">' + esc(t('resetCredits')) + ' ' + resetCountText + '</span>'
      + '</span>'
      + '<span class="voucher-right-meta">'
      + '<span class="balance">' + esc(t('balance') + '：' + usageState.creditBalance.displayValue) + '</span>'
      + voucherChevron
      + '</span>'
      + '</span>'
      + '</button>';

    const voucherSection = '<div class="card-section reset-voucher-section' + (voucherExpanded ? '' : ' is-collapsed') + '">'
      + voucherBanner
      + '<div class="credit-details">' + details + '</div>'
      + '</div>';

    const extensionMarkup = renderExtendedUsage(dark);
    const errorNote = usageState.error ? '<div class="refresh-error-note">' + esc(usageState.error) + '</div>' : '';
    void errorNote;

    const moduleButton = (module, icon, label, active) => {
      if (isExternalHostSurface() && module === 'reset') return '';
      return '<button type="button" class="quota-icon-btn header-module-toggle' + (active ? ' is-active' : '') + '" data-module="' + module + '" aria-label="' + esc(label) + '" title="' + esc(label) + '" aria-pressed="' + active + '">'
        + designIcon(icon) + '</button>';
    };

    const configGearSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    const configButton = '<button type="button" class="quota-icon-btn quota-config-toggle' + (settingsDrawerOpen ? ' is-active' : '') + '" data-action="toggle-config" aria-label="' + esc(t('configToggle')) + '" title="' + esc(t('configToggle')) + '" aria-expanded="' + settingsDrawerOpen + '">' + configGearSvg + '</button>';

    let settingsDrawerHtml = '';
    if (settingsDrawerOpen) {
      const antiAccounts = extendedUsageState.antigravity?.accounts || [];
      const { account: hdrAgAcc, pinned: hdrAgPinned } = resolveHeaderAgAccount();
      const formatAccLabel = (acc, idx) => {
        const raw = acc?.label || (acc?.email ? acc.email.split('@')[0] : '') || ((isZh ? '账号' : 'Account ') + (idx + 1));
        return settings.maskAccountNames ? maskAccountName(raw) : raw;
      };
      const hdrAccName = hdrAgAcc ? formatAccLabel(hdrAgAcc, Math.max(0, antiAccounts.indexOf(hdrAgAcc))) : '—';
      const accButtonsHtml = '<button type="button" class="quota-seg-btn' + (settings.headerAgAccount === 'auto' ? ' is-active' : '') + '" data-hdr-acc="auto">' + esc(t('accAuto')) + '</button>'
        + antiAccounts.map((acc, idx) => {
          const email = String(acc.email || '');
          const isAct = settings.headerAgAccount === email;
          const h = getAccountHealth(acc, extendedUsageState.antigravity?.poolStatus?.accountMap?.[email.toLowerCase()]);
          const dot = h.state === 'unavailable' ? '<span class="quota-tab-dot is-error" aria-hidden="true"></span>' : '';
          return '<button type="button" class="quota-seg-btn' + (isAct ? ' is-active' : '') + '" data-hdr-acc="' + esc(email) + '">' + dot + esc(formatAccLabel(acc, idx)) + '</button>';
        }).join('');
      const hintLine = hdrAgPinned
        ? ('<span>' + esc(t('agPinnedHintPrefix') + hdrAccName) + '</span><button type="button" class="quota-drawer-reset" data-hdr-acc="auto">' + esc(t('resetAuto')) + '</button>')
        : ('<span>' + esc(t('agAutoHintPrefix') + hdrAccName) + '</span>');
      settingsDrawerHtml = '<div class="quota-settings-drawer" role="region" aria-label="' + esc(t('configTitle')) + '">'
        + '<div class="quota-drawer-title-row"><span>' + esc(t('configTitle')) + '</span>'
        + '<button type="button" class="quota-settings-close" aria-label="' + esc(t('configClose')) + '">×</button></div>'
        + '<div class="quota-drawer-row"><span class="quota-drawer-label">' + esc(t('configPlatforms')) + '</span>'
        + '<div class="quota-seg" role="group" aria-label="' + esc(t('configPlatforms')) + '">'
        + '<button type="button" class="quota-seg-btn' + (settings.headerPlatforms === 'both' ? ' is-active' : '') + '" data-hdr-plat="both">' + esc(t('platBoth')) + '</button>'
        + '<button type="button" class="quota-seg-btn' + (settings.headerPlatforms === 'codex' ? ' is-active' : '') + '" data-hdr-plat="codex">' + esc(t('platGpt')) + '</button>'
        + '<button type="button" class="quota-seg-btn' + (settings.headerPlatforms === 'antigravity' ? ' is-active' : '') + '" data-hdr-plat="antigravity">' + esc(t('platAg')) + '</button>'
        + '</div></div>'
        + (antiAccounts.length ? ('<div class="quota-drawer-row"><span class="quota-drawer-label">' + esc(t('configAgAccount')) + '</span>'
          + '<div class="quota-seg quota-seg-scroll" role="group" aria-label="' + esc(t('configAgAccount')) + '">' + accButtonsHtml + '</div></div>') : '')
        + '<div class="quota-drawer-row"><span class="quota-drawer-label">' + esc(t('configAgGroup')) + '</span>'
        + '<div class="quota-seg" role="group" aria-label="' + esc(t('configAgGroup')) + '">'
        + '<button type="button" class="quota-seg-btn' + (settings.headerAgGroup === 'gemini' ? ' is-active' : '') + '" data-hdr-group="gemini">' + esc(t('groupGemini')) + '</button>'
        + '<button type="button" class="quota-seg-btn' + (settings.headerAgGroup === 'claude' ? ' is-active' : '') + '" data-hdr-group="claude">' + esc(t('groupClaude')) + '</button>'
        + '</div></div>'
        + (antiAccounts.length ? '<div class="quota-drawer-hint">' + hintLine + '</div>' : '')
        + '</div>';
    }
      let combinedStatusText = '';
      if (staleText && usageState.error) {
        combinedStatusText = staleText + ' · ' + usageState.error;
      } else if (staleText) {
        combinedStatusText = staleText;
      } else if (usageState.error) {
        combinedStatusText = usageState.error;
      }

      const statusBannerHtml = combinedStatusText
        ? '<div class="popover-status-row connection-status" role="status">'
          + '<span class="status-dot"></span>'
          + '<span class="status-text">' + esc(combinedStatusText) + '</span>'
          + '</div>'
        : '';

      return '<div class="popover-shell quota-dashboard' + (dark ? ' is-dark' : '') + (refreshState === 'loading' ? ' is-refreshing' : '') + '">'
        + '<div class="popover-header">'
        + '<div class="popover-brand">' + designIcon('logo', 'brand-logo')
        + '<div class="popover-title-group">'
        + '<div class="popover-title">' + esc(t('title')) + '</div>'
        + '<div class="popover-subtitle">' + esc(t('subtitle')) + '</div>'
        + statusBannerHtml
        + '</div>'
        + '</div>'
      + '<div class="popover-actions">'
      + '<button class="language-toggle" aria-label="' + esc(t('locale')) + '">'
      + '<span class="lang-opt' + (isZh ? ' is-active' : '') + '" data-lang="zh-CN">中</span>'
      + '<span class="lang-sep">/</span>'
      + '<span class="lang-opt' + (!isZh ? ' is-active' : '') + '" data-lang="en-US">EN</span>'
      + '</button> <!-- 中 / EN -->'
      + moduleButton('reset', 'coupon', t('toggleVouchers'), settings.enableResetCredits)
      + moduleButton('google', 'sparkle', t('toggleGoogle'), settings.enableGoogleAiPro)
      + moduleButton('tokens', 'tokenChart', t('toggleStats'), settings.enableTokenUsage)
      + configButton
      + renderFailoverToggleButton(dark, isZh)
      + '<button type="button" class="quota-icon-btn card-refresh state-' + refreshState + '" aria-label="' + esc(refreshState === 'loading' ? t('refreshing') : refreshState === 'error' ? t('refreshFailed') : t('refresh')) + '">' + designIcon('refresh') + '</button>'
      + '</div>'
      + '</div>'
      + settingsDrawerHtml
      + usageContent
      + (settings.enableResetCredits && !isExternalHostSurface() ? voucherSection : '')
      + extensionMarkup
      + '</div>';
  }

  const safeEscapeSelector = val => (typeof CSS !== 'undefined' && CSS?.escape) ? CSS.escape(String(val)) : String(val).replace(/["\\]/g, '\\$&');

  function getSemanticFocusKey(target) {
    if (!target || typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!active || !target.contains(active)) return null;

    if (active.dataset?.account) return { type: 'selector', value: 'button[data-account="' + safeEscapeSelector(active.dataset.account) + '"]' };
    if (active.dataset?.range) return { type: 'selector', value: 'button[data-range="' + safeEscapeSelector(active.dataset.range) + '"]' };
    if (active.dataset?.model) return { type: 'selector', value: 'button[data-model="' + safeEscapeSelector(active.dataset.model) + '"]' };
    if (active.dataset?.module) return { type: 'selector', value: 'button[data-module="' + safeEscapeSelector(active.dataset.module) + '"]' };
    if (active.dataset?.lang) return { type: 'selector', value: 'button[data-lang="' + safeEscapeSelector(active.dataset.lang) + '"]' };
    if (active.dataset?.hdrPlat) return { type: 'selector', value: 'button[data-hdr-plat="' + safeEscapeSelector(active.dataset.hdrPlat) + '"]' };
    if (active.dataset?.hdrAcc) return { type: 'selector', value: 'button[data-hdr-acc="' + safeEscapeSelector(active.dataset.hdrAcc) + '"]' };
    if (active.dataset?.hdrGroup) return { type: 'selector', value: 'button[data-hdr-group="' + safeEscapeSelector(active.dataset.hdrGroup) + '"]' };
    if (active.classList.contains('quota-config-toggle')) return { type: 'selector', value: '.quota-config-toggle' };
    if (active.classList.contains('card-refresh')) return { type: 'selector', value: '.card-refresh' };
    if (active.classList.contains('failover-toggle-btn')) return { type: 'selector', value: '.failover-toggle-btn' };
    if (active.classList.contains('quota-rebalance-pill-btn')) return { type: 'selector', value: '.quota-rebalance-pill-btn' };
    if (active.classList.contains('quota-extension-model-button')) return { type: 'selector', value: '.quota-extension-model-button' };
    if (active.classList.contains('account-mask-toggle-btn')) return { type: 'selector', value: '.account-mask-toggle-btn' };
    if (active.classList.contains('quota-extension-toggle')) return { type: 'selector', value: '.quota-extension-toggle' };
    if (active.classList.contains('token-folded-toggle')) return { type: 'selector', value: '.token-folded-toggle' };

    const index = [...target.querySelectorAll('button,[tabindex]')].indexOf(active);
    return index >= 0 ? { type: 'index', value: index } : null;
  }

  function restoreSemanticFocus(target, focusKey) {
    if (!target || !focusKey) return false;
    try {
      if (focusKey.type === 'selector') {
        const el = target.querySelector(focusKey.value);
        if (el) {
          el.focus({ preventScroll: true });
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  const SCROLL_CONTAINERS = [
    '.popover-shell',
    '.quota-extension-model-menu',
    '.voucher-scroll-track',
    '.quota-extension-account-tabs',
    '.quota-extension-rows',
  ];

  function getScrollOffsets(target) {
    if (!target) return [];
    const offsets = [];
    for (const sel of SCROLL_CONTAINERS) {
      const el = target.querySelector(sel);
      if (el && (el.scrollTop > 0 || el.scrollLeft > 0)) {
        offsets.push({ sel, top: el.scrollTop, left: el.scrollLeft });
      }
    }
    return offsets;
  }

  function restoreScrollOffsets(target, offsets) {
    if (!target || !offsets?.length) return;
    for (const { sel, top, left } of offsets) {
      const el = target.querySelector(sel);
      if (el) {
        el.scrollTop = top;
        el.scrollLeft = left;
      }
    }
  }

  function renderPopover() {
    const dark = isDarkAppearance();
    const target = ensurePopover();
    ensurePopoverStyles(dark);
    target.classList.toggle('is-dark-theme', dark);
    target.classList.toggle('is-refreshing', refreshState === 'loading');
    const nextMarkup = popoverMarkup(dark);

    // 数据不变不重绘
    if (target.__lastMarkup === nextMarkup) {
      return;
    }

    const previousScrollOffsets = getScrollOffsets(target);
    const previousFocusKey = getSemanticFocusKey(target);
    const previousFocusIndex = [...target.querySelectorAll('button,[tabindex]')].indexOf(document.activeElement);

    target.innerHTML = nextMarkup;
    target.__lastMarkup = nextMarkup;

    restoreScrollOffsets(target, previousScrollOffsets);
    if (!restoreSemanticFocus(target, previousFocusKey) && previousFocusIndex >= 0) {
      target.querySelectorAll('button,[tabindex]')[previousFocusIndex]?.focus({ preventScroll: true });
    }
  }

  function measureTitleNeed(titleRegion) {
    const rect = visibleRect(titleRegion);
    if (!rect) return 160;
    const candidates = [...titleRegion.querySelectorAll('button,a,[role="button"]')].map(visibleRect).filter(Boolean);
    const right = candidates.length ? Math.max(...candidates.map(item => item.right)) : rect.left + 160;
    return Math.max(128, Math.min(320, right - rect.left + 12));
  }

  function firstVisibleLayoutRect(element) {
    const rect = visibleRect(element);
    if (rect) return rect;
    let first = null;
    for (const child of element?.children || []) {
      const childRect = firstVisibleLayoutRect(child);
      if (childRect && (!first || childRect.left < first.left)) first = childRect;
    }
    return first;
  }

  function firstVisibleLayoutElement(element) {
    if (!element) return null;
    if (visibleRect(element)) return element;
    let best = null;
    let bestLeft = Infinity;
    for (const child of element.children || []) {
      const found = firstVisibleLayoutElement(child);
      const rect = found ? visibleRect(found) : null;
      if (rect && rect.left < bestLeft) {
        bestLeft = rect.left;
        best = found;
      }
    }
    return best;
  }

  function sumVisibleSubtreeWidth(node) {
    if (!node) return 0;
    const rect = visibleRect(node);
    if (rect) return rect.width;
    let minLeft = Infinity;
    let maxRight = -Infinity;
    const walk = el => {
      for (const child of el?.children || []) {
        const cr = visibleRect(child);
        if (cr) {
          if (cr.left < minLeft) minLeft = cr.left;
          if (cr.right > maxRight) maxRight = cr.right;
        } else {
          walk(child);
        }
      }
    };
    walk(node);
    return maxRight > minLeft ? (maxRight - minLeft) : 0;
  }

  function measureFollowingSiblingsSpan(element, stopRoot) {
    let totalWidth = 0;
    let count = 0;
    let cur = element;
    while (cur && cur !== stopRoot) {
      let sib = cur.nextElementSibling;
      while (sib) {
        const w = sumVisibleSubtreeWidth(sib);
        if (w > 0 && w < 360) {
          totalWidth += w;
          count += 1;
        }
        sib = sib.nextElementSibling;
      }
      cur = cur.parentElement;
    }
    return count > 0 ? totalWidth + Math.max(0, count - 1) * 6 : 0;
  }

  function measureAvailableWidth(element) {
    if (!element) return 520;
    const winW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 0;
    if (element.dataset?.placement === 'antigravity') {
      const titlebar = element.closest?.('[class*="@container/titlebar"]') || element.parentElement?.parentElement;
      const tbRect = visibleRect(titlebar);
      if (tbRect && tbRect.width >= 200) {
        const effectiveRight = winW > 0 ? Math.min(tbRect.right, winW) : tbRect.right;
        const rightSpan = measureFollowingSiblingsSpan(element, titlebar);
        let rightBound = effectiveRight - (rightSpan > 0 ? rightSpan + 10 : 12);
        if (element.nextElementSibling) {
          const nextRect = firstVisibleLayoutRect(element.nextElementSibling);
          if (nextRect && nextRect.left > 0) rightBound = Math.min(rightBound, nextRect.left);
        }
        let leftBound = tbRect.left + 200;
        let cur = element;
        while (cur && cur !== titlebar) {
          let sib = cur.previousElementSibling;
          while (sib) {
            const sr = firstVisibleLayoutRect(sib);
            if (sr && sr.width > 0 && sr.width < tbRect.width * 0.85) {
              const cs = getComputedStyle(sib);
              const isFlex = Number(cs.flexGrow) > 0 || sib.classList?.contains('flex-1') || sib.classList?.contains('min-w-0');
              const edge = isFlex ? Math.min(sr.right, sr.left + 180) : sr.right;
              if (edge > leftBound && edge < rightBound - 30) leftBound = edge;
            }
            sib = sib.previousElementSibling;
          }
          cur = cur.parentElement;
        }
        return Math.max(60, Math.min(520, rightBound - leftBound - 12));
      }
      const fallbackWinW = winW || 1200;
      return Math.max(100, Math.min(520, fallbackWinW - 257 - 180 - 180));
    }
    if (element.dataset?.placement === 'overlay') {
      if (typeof window !== 'undefined' && Number.isFinite(window.__claudeAvailableWidth)) {
        return Math.max(40, Math.min(520, window.__claudeAvailableWidth));
      }
      const claudeW = typeof window !== 'undefined' && Number.isFinite(window.__claudeWindowWidth)
        ? window.__claudeWindowWidth
        : (winW || 1200);
      return Math.max(100, Math.min(520, claudeW - 196 - 450));
    }
    if (element.dataset?.placement === 'floating-top-right') {
      const rightPx = parseFloat(element.style?.right || '16') || 16;
      return Math.max(80, Math.min(520, (winW || 800) - rightPx - 200));
    }
    const header = element.closest('header') || element.closest('[data-app-shell-header-toolbar="true"]') || element.closest('[role="toolbar"]') || document.querySelector('header');
    const headerRect = visibleRect(header);
    const chat = element.dataset?.placement === 'chat';

    // 保留老版 app-shell chat placement 契约，并兼容 display:contents 包装层与视口右缘约束
    if (chat) {
      const referenceRect = firstVisibleLayoutRect(element.nextElementSibling);
      const toolbar = (header?.getAttribute?.('data-app-shell-header-toolbar') === 'true' ? header : header?.querySelector('[data-app-shell-header-toolbar="true"]'))
        || document.querySelector('[data-app-shell-header-toolbar="true"]');
      const toolbarRect = visibleRect(toolbar);
      const titleRegion = toolbar?.firstElementChild;
      const titleNeed = measureTitleNeed(titleRegion);
      if (!referenceRect || !toolbarRect) return 520;
      const rawChatSpace = referenceRect.left - toolbarRect.left - titleNeed - 12;
      if (winW > 0) {
        const rightSpan = measureFollowingSiblingsSpan(element, toolbar || header);
        const cappedRight = Math.min(toolbarRect.right, winW) - (rightSpan > 0 ? rightSpan + 8 : 12);
        return Math.max(0, Math.min(rawChatSpace, cappedRight - toolbarRect.left - titleNeed - 12));
      }
      return Math.max(0, rawChatSpace);
    }

    if (!headerRect || headerRect.width < 100) return 520;

    // 1. 查找右侧物理障碍边界 (Right Bound)
    // 先将顶栏右缘与可视视口宽度求交集，并通过右侧原生按钮宽度之和反推右界上限，
    // 防止缩窗瞬间宿主 flex:0 0 auto 反向把 nextElementSibling 往视口外推导致右界虚高。
    const effectiveHeaderRight = winW > 0 ? Math.min(headerRect.right, winW) : headerRect.right;
    let rightBound = effectiveHeaderRight - 12;
    const rightSpan = measureFollowingSiblingsSpan(element, header);
    if (rightSpan > 0) {
      rightBound = Math.min(rightBound, effectiveHeaderRight - rightSpan - 10);
    }
    if (element.nextElementSibling) {
      // App Shell 用 display:contents 包装原生按钮，包装层自身没有矩形；
      // 必须取其首个可见后代作为固定右边界，不能退化到包含宿主的 ms-auto 行。
      const nextRect = firstVisibleLayoutRect(element.nextElementSibling);
      if (nextRect && nextRect.left > 0) {
        rightBound = Math.min(rightBound, nextRect.left);
      }
    }
    const rightControls = header.querySelectorAll('div[class*="justify-self-end"], div[class*="ms-auto"], .titlebar-right');
    for (const rightControl of rightControls) {
      // 不把承载注入组件的弹性行本身当作边界；其 left 会随组件宽度移动。
      if (rightControl === element || rightControl.contains(element)) continue;
      const rcRect = firstVisibleLayoutRect(rightControl);
      if (rcRect && rcRect.left > 0 && rcRect.left < rightBound && rcRect.left > headerRect.left + headerRect.width * 0.4) {
        rightBound = rcRect.left;
      }
    }

    // 2. 查找左侧物理占用边界 (Left Bound)
    // 排除全宽绝对定位层（如 position: absolute; inset: 0 等背景覆盖层）与无害占位容器，避免左边界被误设为窗口最右端
    const isOverlayOrBackground = el => {
      if (!el) return true;
      const cs = getComputedStyle(el);
      const r = visibleRect(el);
      if (!r) return true;
      if (cs.position === 'absolute' && r.width >= headerRect.width * 0.6) return true;
      if (r.width >= headerRect.width * 0.85) return true;
      if (cs.pointerEvents === 'none' && el.children.length === 0) return true;
      return false;
    };

    let leftBound = headerRect.left + 16;
    // 沿祖先链逐层向上扫描至 header，完整覆盖 new-chat-right 等深层槽位前的导航区与 Tab 栏
    let cursor = element;
    while (cursor && cursor !== header) {
      let sibling = cursor.previousElementSibling;
      while (sibling) {
        if (!isOverlayOrBackground(sibling)) {
          const sr = firstVisibleLayoutRect(sibling);
          if (sr && sr.right > leftBound && sr.right < rightBound - 30) {
            const sibStyle = getComputedStyle(sibling);
            const isFlexFiller = Number(sibStyle.flexGrow) > 0 || sibling.classList?.contains('flex-1') || sibling.classList?.contains('min-w-0');
            const effectiveEdge = isFlexFiller ? Math.min(sr.right, sr.left + 180) : sr.right;
            if (effectiveEdge > leftBound && effectiveEdge < rightBound - 30) {
              leftBound = effectiveEdge;
            }
          }
        }
        sibling = sibling.previousElementSibling;
      }
      cursor = cursor.parentElement;
    }

    // 检查左侧固定导航栏（例如窗口红绿灯、返回前进、侧栏开关、start 槽位等）
    const navLeft = header.querySelector('div[class*="min-w-max"], nav, .titlebar-left, [data-app-shell-header-slot="start"]');
    if (navLeft && !navLeft.contains(element)) {
      const nlRect = firstVisibleLayoutRect(navLeft);
      if (nlRect && nlRect.right > leftBound && nlRect.right < rightBound - 60) {
        leftBound = nlRect.right;
      }
    }

    // 检查标题栏内的实际文字内容（包含叶子标题节点本身），对可压缩长标题限制保留可读宽度上限（200px）
    const titleElements = [...header.querySelectorAll('h1, h2, [class*="title"], [data-app-shell-header-title], .min-w-0.flex-1')];
    for (const te of titleElements) {
      if (te.contains(element) || isOverlayOrBackground(te)) continue;
      const teStyle = getComputedStyle(te);
      const isTruncatable = Number(teStyle.flexGrow) > 0 || teStyle.overflow === 'hidden' || te.classList?.contains('flex-1') || te.classList?.contains('min-w-0') || te.classList?.contains('truncate');
      const candidates = [te, ...te.querySelectorAll('*')].filter(c => c.children.length === 0 && c.textContent?.trim());
      for (const tc of candidates) {
        const tr = visibleRect(tc);
        if (!tr || tr.width <= 0) continue;
        const cappedRight = isTruncatable ? Math.min(tr.right, tr.left + 200) : tr.right;
        if (cappedRight > leftBound && cappedRight < rightBound - 50) {
          leftBound = Math.max(leftBound, cappedRight);
        }
      }
    }

    // 3. 只按原生元素之间的固定边界计算空间，不再把组件自己的当前宽度
    // 当作可扩展空间；否则形态变化会反过来改变测量值，形成尺寸反馈环。
    const rawPhysicalSpace = rightBound - leftBound;
    // 留出 12px 安全微间隙，避免紧贴两侧元素
    const physicalAvailable = Math.max(0, rawPhysicalSpace - 12);
    return physicalAvailable;
  }

  function renderHost() {
    if (!host) return;
    host.dataset.mode = currentMode;
    const statusText = staleIndicatorText();
    host.dataset.stale = String(Boolean(statusText));
    const dark = isDarkAppearance();
    lastRenderedDark = dark;
    const { showGpt, showAg, gptPair, agPair } = resolveHeaderPlatforms();
    const gSlot = resolvePrimarySlot(gptPair);
    const aSlot = resolvePrimarySlot(agPair);
    const gVals = [gptPair.h5, gptPair.d7].filter(Number.isFinite);
    const aVals = [agPair.h5, agPair.d7].filter(Number.isFinite);
    const anyVals = [...(showGpt ? gVals : []), ...(showAg ? aVals : [])];
    const anyWorst = anyVals.length ? energyToneFor(Math.min(...anyVals)) : null;
    const p = usageState.primary;
    const weeklyExhausted = isWeeklyExhausted(usageState.secondary);
    const detailsOpen = popoverState !== 'closed';
    const tightNano = currentMode === 'nano' && host.dataset.tightNano === 'true';

    const pairTip = (tag, pair) => pair.h5 !== null
      ? tag + ' 5h ' + pair.h5 + '% · 7d ' + (pair.d7 ?? '—') + '%'
      : pair.d7 !== null ? tag + ' 7d ' + pair.d7 + '% (' + t('weeklyOnly') + ')' : tag;

    const fullPill = (tag, slot, pair, isGpt) => {
      const units = slot.weeklyOnly
        ? '<span class="energy-unit"><span class="win-lbl">7d</span>' + energyRingSvg(slot.pct, 13.5, 2.2) + '<span class="value">' + slot.pct + '%</span></span>'
        : Number.isFinite(slot.h5)
          ? '<span class="energy-unit"><span class="win-lbl">5h</span>' + energyRingSvg(slot.h5, 13.5, 2.2)
            + '<span class="value' + (isGpt && !showAg ? ' primary-countdown' : '') + '">' + slot.h5 + '%'
            + (isGpt && !showAg && !weeklyExhausted && p ? ' · ' + formatDuration(p.secondsRemaining, 5 * 3600) : '') + '</span></span>'
            + (Number.isFinite(slot.d7) ? '<span class="energy-unit"><span class="win-lbl">7d</span>' + energyRingSvg(slot.d7, 13.5, 2.2) + '<span class="value">' + slot.d7 + '%</span></span>' : '')
          : '<span class="value">—</span>';
      return '<span class="energy-sub" title="' + esc(pairTip(tag, pair)) + '"><span class="plat-tag">' + tag + '</span>' + units + '</span>';
    };

    const compactPill = (tag, slot, pair, vals) => {
      const rings = slot.weeklyOnly
        ? '<span class="win-lbl">7d</span>' + energyRingSvg(slot.pct, 12, 2.0)
        : (Number.isFinite(slot.h5) ? energyRingSvg(slot.h5, 12, 2.0) : '')
          + (Number.isFinite(slot.d7) ? energyRingSvg(slot.d7, 12, 2.0) : '');
      const tn = vals.length ? energyToneFor(Math.min(...vals)) : null;
      return '<span class="energy-sub is-tight" title="' + esc(pairTip(tag, pair)) + '"><span class="plat-tag">' + tag + '</span>' + (rings || '—') + energyAlertBadge(tn, tag + ' ' + (tn?.label || '')) + '</span>';
    };

    const ultraPill = (tag, slot, pair, showPct) => {
      const wk = slot.weeklyOnly ? '<span class="wk-badge">7d</span>' : '';
      const val = Number.isFinite(slot.pct) ? slot.pct : null;
      return '<span class="energy-sub is-ultra" title="' + esc(pairTip(tag, pair)) + '"><span class="plat-tag">' + tag + '</span>' + wk
        + (val !== null ? energyRingSvg(val, showPct ? 10.5 : 12, 2.0) : '')
        + (showPct && val !== null ? '<span class="value-ultra">' + val + '%</span>' : '')
        + '</span>';
    };

    let content;
    if (tightNano) {
      const primarySlot = showGpt ? gSlot : aSlot;
      content = '<span class="energy-sub is-ultra">' + energySparkSvg(10.5)
        + (Number.isFinite(primarySlot.pct) ? energyRingSvg(primarySlot.pct, 13, 2.2) : '<span class="mini-pie-empty" aria-hidden="true">—</span>')
        + energyAlertBadge(anyWorst, t('lowAlert')) + '</span>';
    } else if (currentMode === 'nano') {
      // < 128px: dual-platform primary rings (5h, or 7d fallback for weekly-only)
      content = (showGpt ? ultraPill('GPT', gSlot, gptPair, false) : '')
        + (showAg ? ultraPill('AG', aSlot, agPair, false) : '');
    } else if (currentMode === 'minimal') {
      // < 150px: GPT + AG primary window (5h, or 7d fallback for weekly-only) + %
      content = (showGpt ? ultraPill('GPT', gSlot, gptPair, true) : '')
        + (showAg ? ultraPill('AG', aSlot, agPair, true) : '');
    } else if (currentMode === 'compact') {
      content = (showGpt ? compactPill('GPT', gSlot, gptPair, gVals) : '')
        + (showAg ? compactPill('AG', aSlot, agPair, aVals) : '');
    } else {
      content = (showGpt ? fullPill('GPT', gSlot, gptPair, true) : '')
        + (showAg ? fullPill('AG', aSlot, agPair, false) : '');
    }
    const staleDotHtml = statusText
      ? '<span class="capsule-status-dot" aria-hidden="true" title="' + esc(statusText) + '"></span>'
      : '';
    const style = `
      @property --energy-angle{syntax:'<angle>';initial-value:0deg;inherits:false}
      @keyframes energy-spin{to{--energy-angle:360deg}}
      *{box-sizing:border-box}
      :host{display:inline-flex;align-items:center;flex:0 0 auto;min-width:0;margin:0;position:relative;z-index:20;pointer-events:auto!important;-webkit-app-region:no-drag;font-family:-apple-system,BlinkMacSystemFont,"Google Sans Flex","SF Pro Text","PingFang SC","Segoe UI",sans-serif;user-select:none;--e-track:${dark ? 'rgba(255,255,255,0.14)' : 'rgba(28,36,54,0.12)'};--g-energy-4:conic-gradient(from var(--energy-angle),${dark ? '#5ca1ff,#38b6ff,#6ef2b6,#ffe066,#ff8fa8,#b59bff,#5ca1ff' : '#4285f4,#38b6ff,#34a853,#fbbc04,#ff6b8b,#9b72cb,#4285f4'})}
      :host([data-space-hidden="true"]){display:none!important}
      :host([data-stale="true"])::after{display:none}
      .capsule-status-dot{width:6px;height:6px;border-radius:50%;background:#FF9500;box-shadow:0 0 0 1px ${dark ? 'rgba(25,25,27,.9)' : 'rgba(255,255,255,.9)'};flex:none;margin-left:3px;margin-right:1px}
      .capsule{position:relative;isolation:isolate;height:34px;min-width:0;padding:0 0 0 3px;border-radius:999px;display:inline-flex;align-items:center;gap:0;color:${dark ? '#e7eaf0' : '#1c1d21'};background:${dark ? 'linear-gradient(120deg,rgba(66,133,244,0.20) 0%,rgba(155,114,203,0.18) 44%,rgba(56,182,255,0.14) 76%,rgba(110,242,182,0.12) 100%),linear-gradient(180deg,rgba(32,36,48,0.92),rgba(20,22,30,0.94))' : 'linear-gradient(120deg,rgba(66,133,244,0.11) 0%,rgba(155,114,203,0.08) 45%,rgba(52,168,83,0.08) 78%,rgba(251,188,4,0.08) 100%),linear-gradient(180deg,rgba(255,255,255,0.94),rgba(240,244,252,0.90))'};border:1px solid ${dark ? 'rgba(255,255,255,.12)' : 'rgba(28,36,54,.10)'};box-shadow:${dark ? 'inset 0 1px 0 rgba(255,255,255,.09),0 1px 3px rgba(0,0,0,.45)' : 'inset 0 1px 0 rgba(255,255,255,.9),0 1px 3px rgba(15,23,42,.08)'};backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);-webkit-app-region:no-drag;white-space:nowrap;outline:none;transition:border-color 220ms ease,box-shadow 260ms ease}
      .capsule::before{content:"";position:absolute;inset:-1px;border-radius:inherit;padding:1.5px;background:var(--g-energy-4);-webkit-mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);mask-composite:exclude;opacity:${dark ? '0.34' : '0.28'};pointer-events:none;transition:opacity 240ms ease,inset 200ms ease,padding 200ms ease}
      .capsule::after{content:"";position:absolute;inset:-4px;border-radius:inherit;background:var(--g-energy-4);filter:blur(4px);opacity:0;z-index:-1;pointer-events:none;transition:opacity 260ms ease}
      .capsule:hover,.capsule:focus-within,.capsule.is-expanded-shell,.capsule.is-refreshing{border-color:transparent;box-shadow:${dark ? 'inset 0 1px 0 rgba(255,255,255,.09),0 0 4px rgba(92,161,255,0.45)' : 'inset 0 1px 0 rgba(255,255,255,.9),0 0 4px rgba(66,133,244,0.34)'}}
      .capsule:hover::before,.capsule:focus-within::before,.capsule.is-expanded-shell::before,.capsule.is-refreshing::before{inset:-2px;padding:2px;opacity:1;animation:energy-spin 4.4s linear infinite}
      .capsule:hover::after,.capsule:focus-within::after,.capsule.is-expanded-shell::after,.capsule.is-refreshing::after{opacity:${dark ? '0.62' : '0.42'};animation:energy-spin 4.4s linear infinite}
      .details-trigger{height:30px;padding:0 3px 0 0;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
      .details-trigger:focus-visible,.capsule-toggle:focus-visible{outline:2px solid #4285f4;outline-offset:-2px}
      .energy-sub{height:26px;padding:0 8px;border-radius:999px;background:${dark ? 'linear-gradient(180deg,rgba(44,49,64,0.86),rgba(28,31,42,0.82))' : 'linear-gradient(180deg,rgba(255,255,255,0.96),rgba(248,250,255,0.90))'};box-shadow:${dark ? 'inset 0 1px 0 rgba(255,255,255,0.08),0 1px 2px rgba(0,0,0,0.4)' : 'inset 0 1px 0 rgba(255,255,255,0.95),0 1px 2px rgba(15,23,42,0.08)'};display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
      .energy-sub.is-tight{padding:0 5px;gap:3px}
      .energy-sub.is-ultra{height:22px;padding:0 4px;gap:2px}
      .plat-tag{font-size:10px;font-weight:750;letter-spacing:.02em;color:${dark ? '#a5abba' : '#585d66'}}
      .energy-sub.is-ultra .plat-tag{font-size:8.8px;letter-spacing:.01em}
      .energy-unit{display:inline-flex;align-items:center;gap:3px;font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums}
      .win-lbl{font-size:9.8px;font-weight:500;color:${dark ? '#a5abba' : '#585d66'}}
      .wk-badge{font-size:8px;font-weight:700;padding:1px 2.5px;border-radius:3.5px;background:${dark ? 'rgba(66,133,244,0.22)' : 'rgba(66,133,244,0.14)'};color:${dark ? '#a8c7fa' : '#0b57d0'};line-height:1}
      .value-ultra{font-size:9.2px;font-weight:650;font-variant-numeric:tabular-nums}
      .energy-alert{display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;border-radius:50%;flex:none}
      .energy-alert.is-warn{background:${dark ? 'rgba(251,188,4,0.18)' : 'rgba(251,188,4,0.20)'};color:${dark ? '#ffe066' : '#9a4b00'}}
      .energy-alert.is-crit{background:${dark ? 'rgba(255,107,139,0.20)' : 'rgba(234,67,53,0.16)'};color:${dark ? '#ff99ad' : '#b3261e'}}
      .capsule-separator{flex:none;width:1px;height:16px;margin:0 1px;background:${dark ? 'rgba(255,255,255,.15)' : 'rgba(28,36,54,.12)'}}
      .capsule-toggle{flex:none;width:20px;height:30px;padding:0;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:0 999px 999px 0;background:transparent;color:inherit;cursor:pointer;transition:background .15s ease}
      .capsule-toggle:hover{background:${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.04)'}}
      .capsule-arrow{display:block;width:13px;height:13px;opacity:.92;filter:${dark ? 'brightness(1.38)' : 'brightness(0.78)'};transition:transform .16s ease}
      .capsule-arrow.is-expanded{transform:rotate(180deg)}
      .label{flex:none;font-size:12px;font-weight:700;letter-spacing:-.15px}
      .track{flex:none;width:70px;height:12px;overflow:hidden;border-radius:999px;background:${CONFIG.colors.track}}
      .fill{display:block;height:100%;border-radius:999px;transition:width .3s ease,background .3s ease}
      .mini-pie{width:16px;height:16px;display:inline-block;border-radius:50%;background:conic-gradient(currentColor 0 var(--remaining), ${CONFIG.colors.track} var(--remaining) 100%);transform:rotate(-90deg)}
      .mini-pie-empty{width:13px;height:13px;display:inline-flex;align-items:center;justify-content:center;color:${CONFIG.colors.muted};font-size:11px;font-weight:600}
      .value{flex:none;font-size:11.5px;font-weight:620;letter-spacing:-.1px;font-variant-numeric:tabular-nums}
      .primary-countdown{min-width:0}
      .divider{flex:none;width:1px;height:16px;margin:0;background:${dark ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.12)'}}
      @keyframes quota-number-shimmer{0%{opacity:.35}50%{opacity:.85}100%{opacity:.35}}
      .capsule.is-refreshing .value,.capsule.is-refreshing .value-ultra{animation:quota-number-shimmer .75s ease-in-out infinite}
      :host([data-placement="antigravity"]){display:inline-flex;align-items:center;margin:0 6px 0 0!important;align-self:center!important;flex-shrink:0!important}
      :host([data-placement="antigravity"]) .capsule{height:28px!important;padding:0 0 0 2px!important}
      :host([data-placement="antigravity"]) .details-trigger{height:26px!important}
      :host([data-placement="antigravity"]) .energy-sub{height:22px!important;padding:0 6px!important}
      :host([data-placement="antigravity"]) .energy-sub.is-ultra{height:20px!important;padding:0 4px!important}
      :host([data-placement="antigravity"]) .capsule-toggle{width:20px!important;height:26px!important}
      :host([data-mode="minimal"]) .capsule,:host([data-mode="nano"]) .capsule{height:28px;padding:0 0 0 2px}
      :host([data-mode="minimal"]) .details-trigger,:host([data-mode="nano"]) .details-trigger{height:26px;padding:0 2px 0 0;gap:2px}
      :host([data-mode="minimal"]) .capsule-toggle,:host([data-mode="nano"]) .capsule-toggle{width:16px;height:26px}
      :host([data-mode="minimal"]) .capsule-arrow,:host([data-mode="nano"]) .capsule-arrow{width:11px;height:11px}
      :host([data-mode="minimal"]) .capsule-separator,:host([data-mode="nano"]) .capsule-separator{height:12px;margin:0}
      :host([data-tight-nano="true"]) .capsule{padding:0 0 0 2px}
      :host([data-tight-nano="true"]) .capsule-toggle{width:15px}
      @media(prefers-reduced-motion:reduce){.capsule::before,.capsule::after,.capsule.is-refreshing .value,.capsule.is-refreshing .value-ultra{animation:none!important}}
      @media(forced-colors:active){.capsule,.energy-sub{border:1px solid CanvasText!important}.capsule::before,.capsule::after{display:none!important}}
    `;
    const shadow = host.shadowRoot;
    if (!shadow.querySelector('svg[data-energy-defs]')) {
      const defsWrap = document.createElement('div');
      defsWrap.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
      defsWrap.innerHTML = ENERGY_GRADIENT_DEFS;
      shadow.appendChild(defsWrap.firstChild);
    }
    const hostThemeKey = dark ? 'dark' : 'light';
    let styleElement = shadow.querySelector('style[data-quota-header-style]');
    if (!styleElement) {
      styleElement = document.createElement('style');
      styleElement.dataset.quotaHeaderStyle = '';
      shadow.appendChild(styleElement);
    }
    if (styleElement.dataset.theme !== hostThemeKey) {
      styleElement.dataset.theme = hostThemeKey;
      styleElement.textContent = style;
    }

    let capsule = shadow.querySelector('.capsule');
    if (!capsule) {
      capsule = document.createElement('div');
      capsule.className = 'capsule';
      const trigger = document.createElement('button');
      trigger.className = 'details-trigger';
      trigger.type = 'button';
      const separator = document.createElement('span');
      separator.className = 'capsule-separator';
      separator.setAttribute('aria-hidden', 'true');
      const toggle = document.createElement('button');
      toggle.className = 'capsule-toggle';
      toggle.type = 'button';
      capsule.append(trigger, separator, toggle);
      shadow.appendChild(capsule);
    }
    capsule.classList.toggle('is-refreshing', refreshState === 'loading');
    capsule.classList.toggle('is-expanded-shell', detailsOpen);
    const trigger = capsule.querySelector('.details-trigger');
    const nextTriggerHtml = content + staleDotHtml;
    if (trigger.__lastHtml !== nextTriggerHtml) {
      trigger.innerHTML = nextTriggerHtml;
      trigger.__lastHtml = nextTriggerHtml;
    }
    trigger.setAttribute('aria-label', t('details') + (statusText ? ' · ' + statusText : ''));
    trigger.title = statusText || '';
    trigger.setAttribute('aria-describedby', POPOVER_ID);
    trigger.setAttribute('aria-controls', POPOVER_ID);
    trigger.setAttribute('aria-expanded', String(detailsOpen));
    const toggle = capsule.querySelector('.capsule-toggle');
    toggle.setAttribute('aria-label', t('toggleDetails'));
    toggle.setAttribute('aria-controls', POPOVER_ID);
    toggle.setAttribute('aria-expanded', String(detailsOpen));
    const nextToggleHtml = designIcon('chevronDown', 'capsule-arrow' + (detailsOpen ? ' is-expanded' : ''));
    if (toggle.__lastHtml !== nextToggleHtml) {
      toggle.innerHTML = nextToggleHtml;
      toggle.__lastHtml = nextToggleHtml;
    }
  }
  function updateMode() {
    if (!host) return;
    const available = measureAvailableWidth(host);
    const placement = host.dataset.placement || '';
    const { showGpt, showAg } = resolveHeaderPlatforms();
    const dual = showGpt && showAg;
    let idx;
    if (available < 96) {
      idx = 4;
    } else if (available < 128) {
      idx = 3;
    } else if (available < 150) {
      // < 150px rule: strictly show primary window (5h, or 7d fallback for weekly-only)
      idx = 2;
    } else if (placement === 'overlay') {
      idx = available >= (dual ? 380 : 250) ? 0 : 1;
    } else if (available >= (dual ? 410 : 260)) {
      idx = 0;
    } else {
      idx = 1;
    }
    const curTight = host.dataset.tightNano === 'true';
    const curIdx = Math.max(0, TIER_LADDER.findIndex(t => t.mode === currentMode && t.tightNano === curTight));
    while (idx < TIER_LADDER.length - 1) {
      const knownW = tierMinWidthCache.get(tierKey(TIER_LADDER[idx], showGpt, showAg));
      const needed = idx < curIdx ? knownW + 8 : knownW - 2;
      if (knownW && available < needed) idx += 1;
      else break;
    }
    let { mode: next, tightNano } = TIER_LADDER[idx];
    const isChatPlacement = placement === 'chat' || placement === 'thread';
    const spaceHidden = isChatPlacement && available < 64;
    const spaceHiddenChanged = host.dataset.spaceHidden !== String(spaceHidden);
    const tightNanoChanged = host.dataset.tightNano !== String(tightNano);
    host.dataset.spaceHidden = String(spaceHidden);
    host.dataset.tightNano = String(tightNano);
    host.dataset.mode = currentMode;
    host.dataset.availableWidth = String(Math.round(available));
    if (next !== currentMode || spaceHiddenChanged || tightNanoChanged) {
      currentMode = next;
      host.dataset.mode = currentMode;
      host.dataset.tightNano = String(tightNano);
      renderHost();
    }
    let measuredW = Math.ceil(host.shadowRoot?.querySelector('.capsule')?.getBoundingClientRect?.().width || 0);
    if (measuredW > 0) {
      tierMinWidthCache.set(tierKey(TIER_LADDER[idx], showGpt, showAg), measuredW);
      while (measuredW > available + 2 && idx < TIER_LADDER.length - 1) {
        idx += 1;
        next = TIER_LADDER[idx].mode;
        tightNano = TIER_LADDER[idx].tightNano;
        currentMode = next;
        host.dataset.mode = currentMode;
        host.dataset.tightNano = String(tightNano);
        renderHost();
        measuredW = Math.ceil(host.shadowRoot?.querySelector('.capsule')?.getBoundingClientRect?.().width || 0);
        if (measuredW > 0) tierMinWidthCache.set(tierKey(TIER_LADDER[idx], showGpt, showAg), measuredW);
        else break;
      }
    }
    // 顶栏可能在不改变形态的情况下重排；展开卡片也必须跟随锚点更新位置。
    if (popover?.classList.contains('is-visible')) positionPopover();
  }

  function ensureHostHitArea() {
    if (!host) return;
    host.style.setProperty('pointer-events', 'auto', 'important');
    host.style.setProperty('-webkit-app-region', 'no-drag', 'important');
    const parent = host.parentElement;
    if (parent === hitAreaParent) return;
    if (hitAreaParent) {
      if (hitAreaParentStyle === null) hitAreaParent.removeAttribute('style');
      else hitAreaParent.setAttribute('style', hitAreaParentStyle);
    }
    hitAreaParent = null;
    hitAreaParentStyle = null;
    if (parent?.classList.contains('pointer-events-none')) {
      hitAreaParent = parent;
      hitAreaParentStyle = parent.getAttribute('style');
      parent.style.setProperty('pointer-events', 'auto', 'important');
    }
  }

  function bindHostEvents() {
    ensureHostHitArea();
    if (host.__eventsBound) return;
    host.__eventsBound = true;
    // Codex 标题栏是拖拽区域，多个祖先节点上禁用了 pointer-events。
    // 将注入区域设置为明确的命中目标，并保留浏览器正常派发
    // pointer 事件时使用的事件路径。
    const openFromHost = event => {
      lastPointerX = event.clientX;
      lastPointerY = event.clientY;
      if (suppressHoverUntilLeave) return;
      const path = event.composedPath();
      if (path.some(node => node?.classList?.contains('details-trigger')) || path.includes(host)) showPopover();
    };
    host.addEventListener('pointerover', openFromHost, true);
    host.addEventListener('pointerenter', openFromHost, true);
    host.addEventListener('mouseover', openFromHost, true);
    host.addEventListener('mouseenter', openFromHost, true);
    const onHostLeave = () => {
      if (!document.hidden) suppressHoverUntilLeave = false;
      scheduleHidePopover();
    };
    host.addEventListener('pointerleave', onHostLeave, true);
    host.addEventListener('mouseleave', onHostLeave, true);
    host.addEventListener('click', event => {
      const path = event.composedPath();
      if (!path.some(node => node?.classList?.contains('details-trigger') || node?.classList?.contains('capsule-toggle'))) return;
      if (event.detail === 0) togglePopoverFromCapsule({ keyboard: true });
      else togglePopoverFromCapsule();
    }, true);
    host.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        suppressHoverUntilLeave = true;
        hidePopover(true, true);
      }
      if ((event.key === 'Enter' || event.key === ' ') && event.composedPath().some(node => node?.classList?.contains('details-trigger') || node?.classList?.contains('capsule-toggle'))) {
        event.preventDefault();
        togglePopoverFromCapsule({ keyboard: true });
      }
    }, true);

    // 坐标兜底：合并同一帧内的高频指针事件，并只保留 pointer 事件；
    // 当弹窗关闭且光标远离顶部导航区时直接短路，避免正文区移动鼠标产生 composedPath 与 rAF 开销。
    let pointerMoveFrame = 0;
    let queuedPointerMove = null;
    const handleDocumentPointerMove = event => {
      lastPointerX = event.clientX;
      lastPointerY = event.clientY;
      if (popoverState === 'closed' && !popoverShowTimer && event.clientY > 96) {
        suppressHoverUntilLeave = false;
        return;
      }
      queuedPointerMove = { x: event.clientX, y: event.clientY, path: event.composedPath() };
      if (pointerMoveFrame) return;
      pointerMoveFrame = requestAnimationFrame(() => {
        pointerMoveFrame = 0;
        const point = queuedPointerMove;
        queuedPointerMove = null;
        if (!point || !host?.isConnected) return;
        const inEventPath = point.path.includes(host);
        const rect = inEventPath ? null : host.getBoundingClientRect();
        const inside = inEventPath || (rect && point.x >= rect.left && point.x <= rect.right
          && point.y >= rect.top && point.y <= rect.bottom);
        const popRect = popoverState !== 'closed' ? popover?.getBoundingClientRect() : null;
        const insidePopover = popRect && point.x >= popRect.left && point.x <= popRect.right
          && point.y >= popRect.top && point.y <= popRect.bottom;
        if (!inside) suppressHoverUntilLeave = false;
        if (inside || insidePopover) {
          if (popoverHideTimer) clearTimeout(popoverHideTimer);
          popoverHideTimer = null;
        }
        if (inside && !suppressHoverUntilLeave) showPopover();
        else if (!insidePopover && (popoverState !== 'pinned' || isExternalHostSurface())) scheduleHidePopover();
      });
    };
    on(document, 'pointermove', handleDocumentPointerMove, true);
    if (typeof window !== 'undefined') {
      on(window, 'mouseleave', () => scheduleHidePopover(), true);
    }
  }

  function bindResizeObserver() {
    resizeObserver?.disconnect();
    resizeObserver = new ResizeObserver(() => {
      if (layoutFrame) cancelAnimationFrame(layoutFrame);
      layoutFrame = requestAnimationFrame(() => {
        layoutFrame = null;
        updateMode();
      });
    });
    // 不监听包含组件本身的弹性布局父级，避免组件宽度变化触发自身尺寸反馈。
    // 监听顶栏及两侧原生边界，覆盖窗口缩放和工具栏按钮重排。
    const toolbar = host?.closest('[data-app-shell-header-toolbar="true"]')
      || host?.closest('[role="toolbar"]');
    const header = host?.closest('header') || toolbar || document.querySelector('header');
    if (header) resizeObserver.observe(header);
    const shellToolbar = host?.closest?.('[data-app-shell-header-toolbar="true"]');
    const titleSlot = shellToolbar?.firstElementChild;
    if (titleSlot && titleSlot !== host && !titleSlot.contains(host)) {
      resizeObserver.observe(titleSlot);
    }
    const agyTitlebar = host?.closest?.('[class*="@container/titlebar"]');
    if (agyTitlebar) {
      resizeObserver.observe(agyTitlebar);
      for (const child of agyTitlebar.children || []) {
        if (child !== host && !child.contains(host)) resizeObserver.observe(child);
      }
    }
    if (header) {
      for (const child of header.children || []) {
        if (child !== host && !child.contains(host)) resizeObserver.observe(child);
      }
    }
    if (host?.previousElementSibling) resizeObserver.observe(host.previousElementSibling);
    if (host?.nextElementSibling) {
      resizeObserver.observe(host.nextElementSibling);
      const unwrappedNext = firstVisibleLayoutElement(host.nextElementSibling);
      if (unwrappedNext && unwrappedNext !== host.nextElementSibling) {
        resizeObserver.observe(unwrappedNext);
      }
    }
  }

  // __MOUNT_POINT_LOGIC_BEGIN__
  // 挂载点解析核心：只从有效顶栏中寻找锚点按钮。
  // 候选按钮不合格（例如侧栏里的同名按钮）时继续查找下一个，
  // 绝不因第一个同名按钮不合格而直接返回 null。
  // 本块为连续代码，供 test/mount-point.test.mjs 提取做回归测试。
  function visibleRect(element) {
    const rect = element?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0 ? rect : null;
  }

  function hasNonVarClassMatch(element, pattern) {
    const rawClass = typeof element?.className === 'string'
      ? element.className
      : (typeof element?.getAttribute === 'function' ? (element.getAttribute('class') || '') : '');
    if (!rawClass) return false;
    const tokens = rawClass.split(/\s+/);
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok || tok.startsWith('[') || tok.includes(':[--')) continue;
      if (tok.includes('[--')) continue;
      if (pattern.test(tok)) return true;
    }
    return false;
  }

  function hasSidebarAncestor(element, stopAt = null) {
    const headerBoundary = stopAt
      || element?.closest?.('header')
      || element?.closest?.('[data-app-shell-header-toolbar="true"]');
    let cur = element;
    while (cur) {
      const tag = String(cur.tagName || '').toUpperCase();
      if (tag === 'NAV' || tag === 'ASIDE') return true;
      const role = typeof cur.getAttribute === 'function' ? cur.getAttribute('role') : null;
      if (role === 'navigation') return true;
      if (typeof cur.hasAttribute === 'function' && cur.hasAttribute('data-sidebar')) return true;
      if (typeof cur.getAttribute === 'function' && cur.getAttribute('data-sidebar') !== null) return true;
      if (cur.classList?.contains?.('sidebar') || hasNonVarClassMatch(cur, /(?:^|[-_])sidebar(?:$|[-_])/i)) return true;
      if (headerBoundary && cur === headerBoundary) return false;
      cur = cur.parentElement;
    }
    return false;
  }

  function hasExcludedPanelAncestor(element) {
    const headerBoundary = element?.closest?.('header')
      || element?.closest?.('[data-app-shell-header-toolbar="true"]');
    let cur = element;
    while (cur) {
      if (cur.classList?.contains?.('summary-panel')) return true;
      if (typeof cur.getAttribute === 'function' && cur.getAttribute('data-summary-panel') !== null) return true;
      if (typeof cur.getAttribute === 'function' && cur.getAttribute('data-sidebar') !== null) return true;
      if (hasNonVarClassMatch(cur, /(?:^|[-_])(?:preview|drawer|dialog|modal|sidebar)(?:$|[-_])/i)) return true;
      if (headerBoundary && cur === headerBoundary) return false;
      cur = cur.parentElement;
    }
    return false;
  }

  function isVisibilityHiddenInAncestors(element) {
    let cur = element;
    while (cur && cur.nodeType !== 9) {
      const cs = getComputedStyle(cur);
      if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isVisible(element) {
    if (element?.closest?.('[hidden],[inert],[aria-hidden="true"]')) return false;
    if (element?.checkVisibility && !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const rect = visibleRect(element);
    if (!(rect && rect.top < 80 && rect.bottom > 0 && rect.right > 0 && rect.left < window.innerWidth)) return false;
    if (element?.checkVisibility) {
      const style = getComputedStyle(element);
      return Boolean(style && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0);
    }
    return !isVisibilityHiddenInAncestors(element);
  }

  const THREAD_ACTION_RE = /^聊天操作$|^chat actions?$|^more$/i;
  const NEWCHAT_ACTION_RES = [
    /^切换底部面板显示$|^toggle bottom panel visibility$|^toggle bottom panel$/i,
    /^显示\/隐藏侧边面板$|^show\/hide side panel$|^toggle side panel$/i,
    /^(?:显示|隐藏|切换)标签页$|^(?:show|hide|toggle)\s*tabs?$/i,
    /^(?:新聊天|新建聊天|开启新聊天|创建新聊天|新会话|新建会话|新标签页|新建标签页|新标签|新建标签|打开新标签页|new\s*chat|create\s*(?:new\s*)?chat|open\s*new\s*chat|start\s*new\s*chat|new\s*tab|create\s*(?:new\s*)?tab|open\s*new\s*tab|add\s*tab|new\s*conversation)(?:\s*[\(（][^\)）]+[\)）])?$/i,
    /^[+＋]$/,
  ];
  const EMPTY_CHAT_TITLE_RE = /^(?:ChatGPT|Codex|新聊天|新建聊天|New Chat|New Conversation)$/i;
  const SHARE_ACTION_RE = /^分享$|^share$/i;

  function isEmptyChatSurface(doc) {
    return EMPTY_CHAT_TITLE_RE.test(String(doc?.title || '').trim());
  }

  function isExternalHostSurface(doc = (typeof document !== 'undefined' ? document : null)) {
    if (typeof window !== 'undefined' && window.__forceMountTarget) return true;
    const href = typeof location !== 'undefined' ? String(location.href || '') : '';
    if (href.startsWith('app://-/') || /chatgpt\.com/i.test(href)) return false;
    const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
    if (/Codex/i.test(ua) || doc?.querySelector?.('[data-app-shell-header-toolbar="true"]')) return false;
    const title = String(doc?.title || '');
    return /\b(?:Claude|Antigravity)\b/i.test(ua)
      || /(?:claude\.ai|antigravity|vscode-file:\/\/|workbench\.html|claude-overlay)/i.test(href)
      || /^(?:Claude|Antigravity)\b/i.test(title);
  }

  function resolveExternalClientMountPoint(doc = document) {
    if (!doc?.body) return null;
    const winW = window.innerWidth || 1200;
    const candidates = doc.querySelectorAll
      ? [...doc.querySelectorAll('button, [role="button"], .titlebar-right > *, .window-controls-container')]
      : [];
    let minRightControlLeft = winW;
    let centerSum = 0;
    let centerCount = 0;
    for (const el of candidates) {
      if (el.closest?.('codex-usage-header-host, #codex-usage-popover-v24') || hasSidebarAncestor(el)) continue;
      const r = visibleRect(el);
      if (!r || r.top < 0 || r.top >= 48 || r.height > 44 || r.width > 220) continue;
      if (r.left >= winW - 320 && r.left > winW * 0.5) {
        if (r.left < minRightControlLeft) minRightControlLeft = r.left;
        centerSum += r.top + r.height / 2;
        centerCount += 1;
      }
    }
    const rightOffset = minRightControlLeft < winW
      ? Math.min(340, Math.max(16, Math.round(winW - minRightControlLeft + 10)))
      : 18;
    const topOffset = centerCount > 0
      ? Math.max(4, Math.min(18, Math.round(centerSum / centerCount - 17)))
      : 7;
    return {
      header: doc.body,
      toolbar: doc.body,
      container: doc.body,
      reference: null,
      placement: 'floating-top-right',
      floatingRight: rightOffset,
      floatingTop: topOffset,
    };
  }

  function isNewChatAction(button) {
    if (!button) return false;
    const label = button.getAttribute('aria-label') || button.getAttribute('title') || '';
    if (NEWCHAT_ACTION_RES.some(re => re.test(label))) return true;
    const text = button.textContent?.trim() || '';
    if (text && NEWCHAT_ACTION_RES.some(re => re.test(text))) return true;
    const testId = button.getAttribute('data-testid') || '';
    if (/^(?:new-chat|create-(?:new-)?chat|new-tab|add-tab)(?:-button)?$/i.test(testId)) return true;
    return false;
  }

  function isWindowCaptionControl(el) {
    if (!el) return false;
    // 排除非顶层抽屉、预览窗、侧边栏、卡片、模态框内部的普通按钮
    if (hasExcludedPanelAncestor(el)) {
      return false;
    }
    const label = (el.getAttribute?.('aria-label') || el.getAttribute?.('title') || el.className || '').toLowerCase();
    return /^(?:minimize|maximize|restore|close|最小化|最大化|还原|关闭)$/i.test(label)
      || /window-control|caption-button|titlebar-button/.test(label)
      || Boolean(el.closest?.('.window-controls, [data-window-controls], .caption-buttons, [data-caption-buttons], .titlebar-controls, .titlebar-button-container, [data-testid="window-controls"], [data-tauri-drag-region] button, [data-app-region="drag"] button'));
  }

  function getWindowCaptionAvoidance(doc = document) {
    // macOS 上系统红绿灯位于左上角，右上角无系统控制按钮，无需额外右避让
    const isMac = typeof navigator !== 'undefined' && (/mac/i.test(navigator.platform || '') || /macintosh|mac os x/i.test(navigator.userAgent || ''));
    if (isMac) return 0;

    const controls = doc?.querySelector?.('.window-controls, [data-window-controls], .caption-buttons, [data-caption-buttons], .titlebar-controls, .titlebar-button-container, [data-testid="window-controls"]');
    if (controls) {
      const rect = visibleRect(controls);
      if (rect && rect.width > 0 && rect.left > window.innerWidth * 0.5) {
        return Math.min(160, Math.max(0, window.innerWidth - rect.left));
      }
    }
    const buttons = doc?.querySelectorAll ? [...doc.querySelectorAll('button')] : [];
    const captionBtns = buttons.filter(b => isVisible(b) && isWindowCaptionControl(b));
    if (captionBtns.length > 0) {
      let minLeft = window.innerWidth;
      let found = false;
      for (const btn of captionBtns) {
        const r = visibleRect(btn);
        // 系统标题栏控制按钮必须紧贴屏幕顶部（top < 40）且距离最右边缘不超过 160px
        if (r && r.top < 40 && (window.innerWidth - r.left) <= 160 && r.left > window.innerWidth * 0.7) {
          found = true;
          if (r.left < minLeft) minLeft = r.left;
        }
      }
      if (found && minLeft < window.innerWidth) {
        return Math.min(160, Math.max(0, window.innerWidth - minLeft));
      }
    }
    return 0;
  }

  function resolveEndSlotNewChatPoint(button) {
    const header = button?.closest?.('header');
    const slot = button?.closest?.('[data-app-shell-header-slot="end"]')
      || button?.closest?.('[data-app-shell-header-slot-content="true"]')
      || button?.closest?.('[data-app-shell-header-slot]')
      || button?.closest?.('[class*="justify-self-end"]');
    const headerRect = visibleRect(header);
    const slotRect = visibleRect(slot);
    if (!header || !headerRect || headerRect.width < 220 || headerRect.height > 80) return null;
    if (slot && slotRect && slotRect.width === 0) return null;

    // 新版 App Shell 将 [+] 或右上角原生操作按钮放在固定的 end slot/操作行；组件必须进入其内层 inline-flex 操作行。
    // 若作为 header 的同级 flex 项，header 与 end slot 各自的 auto margin 会平分空白，
    // 把胶囊推回顶栏中间（而不是要求的右侧区域）。
    let reference = button;
    const stopAt = slot || header;
    while (reference?.parentElement && reference.parentElement !== stopAt) {
      const parent = reference.parentElement;
      if (getComputedStyle(parent).display === 'inline-flex') {
        return { header, toolbar: slot || parent, container: parent, reference, placement: 'new-chat-right' };
      }
      reference = parent;
    }
    return null;
  }

  // 校验原生按钮所在顶栏，兼容新版的 display:contents 包装及无 header 的显式工具栏。
  // 仍要求顶部位置、足够宽度和已知原生操作，不能挂载到侧栏或正文。
  // 返回挂载点描述；不合格返回 null，调用方继续尝试下一个候选。
  function validateActionAnchor(button, isNewChat) {
    const shellToolbar = button.closest('[data-app-shell-header-toolbar="true"]');
    const header = button.closest('header') || shellToolbar || button.closest('[role="toolbar"]');
    if (!header) return null;

    const headerRect = visibleRect(header);
    const buttonRect = visibleRect(button);
    if (!headerRect || !buttonRect || headerRect.height > 80 || headerRect.width < 220) return null;

    // 严禁锚定到侧边栏区域（不越过所属 header/toolbar，且排除 Tailwind CSS 变量类名 [--sidebar-...]）
    if (hasSidebarAncestor(button, header)) return null;

    // 按钮必须位于所属顶栏容器的右侧操作区，分屏预览时以 header 自身宽度与偏移判定
    const minLeft = headerRect.left + Math.max(80, headerRect.width * 0.25);
    if (buttonRect.left < minLeft) return null;

    // 从 button 自底向上寻找直接的排版定位容器（unwrap display: contents、span、capsule-* 胶囊按钮组与单个小尺寸包装 div）
    let reference = button;
    while (reference?.parentElement && reference.parentElement !== header) {
      const parent = reference.parentElement;
      const pStyle = getComputedStyle(parent);
      if (pStyle.display === 'contents' || parent.tagName === 'SPAN') {
        reference = parent;
        continue;
      }
      if (hasNonVarClassMatch(parent, /^capsule[-_]/i) && parent.parentElement) {
        const gpClass = typeof parent.parentElement.className === 'string'
          ? parent.parentElement.className
          : (typeof parent.parentElement.getAttribute === 'function' ? (parent.parentElement.getAttribute('class') || '') : '');
        if (/(?:^|\s)(?:ms-auto|justify-end)(?:\s|$)/.test(gpClass)) {
          reference = parent;
          continue;
        }
      }
      if (isNewChat) {
        const pRect = visibleRect(parent);
        if (parent.children.length === 1 && pRect && pRect.width < 80 && parent.parentElement && parent !== header) {
          reference = parent;
          continue;
        }
      }
      break;
    }

    const container = reference?.parentElement || header;
    const toolbar = (container === header) ? header : (shellToolbar || container.parentElement || header);
    if (!container || !toolbar || !header.contains(toolbar)) return null;

    const toolbarRect = visibleRect(toolbar);
    if (!toolbarRect) return null;
    if (!isNewChat && toolbarRect.width < 220) return null;

    return { header, toolbar, container, reference, placement: isNewChat ? 'new-chat' : 'thread' };
  }

  function resolveShellToolbarPoint(doc) {
    const shellToolbars = [...doc.querySelectorAll('[data-app-shell-header-toolbar="true"]')];
    const shellToolbar = shellToolbars.find(candidate => {
      const rect = visibleRect(candidate);
      return rect && rect.top < 80 && rect.height <= 80 && isVisible(candidate);
    });
    if (!shellToolbar) return null;
    const header = shellToolbar.closest('header') || shellToolbar;
    const headerRect = visibleRect(header);
    if (!headerRect || headerRect.top >= 80 || headerRect.height > 80 || headerRect.width < 220) return null;

    const minLeft = headerRect.left + Math.max(80, headerRect.width * 0.25);

    // 新版 Work 的原生操作在显式 App Shell 工具栏内，不一定有 obstacle 属性。
    for (const button of [...shellToolbar.querySelectorAll('button')].filter(isVisible)) {
      const label = button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent?.trim() || '';
      const isNewChat = isNewChatAction(button);
      if (!isNewChat && !THREAD_ACTION_RE.test(label) && !SHARE_ACTION_RE.test(label)) continue;
      if (visibleRect(button)?.left < minLeft) continue;
      const point = validateActionAnchor(button, isNewChat);
      if (point) return { ...point, placement: SHARE_ACTION_RE.test(label) ? 'chat' : point.placement };
    }

    const obstacles = [...header.querySelectorAll('[data-app-shell-header-obstacle="true"]')];
    for (const obstacle of obstacles) {
      const obstacleRect = visibleRect(obstacle);
      if (!obstacleRect || obstacleRect.left < minLeft) continue;
      const obstacleButtons = [...obstacle.querySelectorAll('button,[role="button"]')].filter(isVisible);
      const shareButton = obstacleButtons.find(button => SHARE_ACTION_RE.test(button.getAttribute('aria-label') || button.textContent || ''));
      const fallbackButton = obstacleButtons.find(button => /^(聊天操作|更多|更多选项|更多操作|chat actions?|more(?: options)?)$/i.test(button.getAttribute('aria-label') || button.textContent || ''));
      const anchorButton = shareButton || fallbackButton;
      if (!anchorButton) continue;
      let reference = anchorButton;
      while (reference.parentElement && reference.parentElement !== obstacle) reference = reference.parentElement;
      if (reference.parentElement !== obstacle) continue;
      return { header, toolbar: shellToolbar, container: obstacle, reference, placement: 'chat' };
    }
    return null;
  }

  function resolveMountPoint(doc = document) {
    if (typeof window !== 'undefined' && window.__forceMountTarget) {
      return {
        header: window.__forceMountTarget,
        toolbar: window.__forceMountTarget,
        container: window.__forceMountTarget,
        reference: null,
        placement: 'overlay',
      };
    }
    const agyActions = doc.querySelector?.('.agy-layout-vars.justify-end, [class*="agy-layout-vars"][class*="justify-end"]')
      || (isExternalHostSurface(doc) && doc.querySelector?.('[class*="@container/titlebar"] [class*="justify-end"]'));
    if (agyActions && isVisible(agyActions)) {
      const titlebarRow = agyActions.closest?.('[class*="@container/titlebar"]') || agyActions.parentElement;
      return {
        header: titlebarRow || agyActions,
        toolbar: agyActions,
        container: agyActions,
        reference: [...(agyActions.children || [])].find(child => !child.matches?.(HOST_TAG)) || null,
        placement: 'antigravity',
      };
    }
    if (isExternalHostSurface(doc)) {
      const extPoint = resolveExternalClientMountPoint(doc);
      if (extPoint) return extPoint;
    }
    // The active shell can coexist with retained, inert chat pages.
    for (const toolbar of doc.querySelectorAll('[data-app-shell-header-toolbar="true"]')) {
      if (!isVisible(toolbar) || !toolbar.closest?.('[data-app-shell-main-titlebar]')) continue;
      const group = toolbar.lastElementChild;
      if (group && group !== toolbar.firstElementChild && isVisible(group)
          && group.querySelector('button') && visibleRect(group).left > visibleRect(toolbar).left + 80) {
        return { header: toolbar.closest('header') || toolbar, toolbar, container: toolbar, reference: group, placement: 'chat' };
      }
    }
    const isInHeaderScope = btn => Boolean(
      btn.closest?.('header')
      || btn.closest?.('[data-app-shell-header-toolbar="true"]')
      || btn.closest?.('[role="toolbar"]')
    );
    const buttons = [...doc.querySelectorAll('button')].filter(btn => isInHeaderScope(btn) && isVisible(btn) && !isWindowCaptionControl(btn));
    // 按水平从右至左排序，优先匹配顶栏右侧的操作按钮
    const rightwardButtons = [...buttons].sort((a, b) => (visibleRect(b)?.left || 0) - (visibleRect(a)?.left || 0));

    // 首页/空白新聊天也可能保留「聊天操作」按钮；此时应优先锚定最右侧的新建 [+]，
    // 否则通用对话操作会抢先命中，让组件停在操作区左侧而不是 [+] 左侧。
    if (isEmptyChatSurface(doc)) {
      for (const button of rightwardButtons) {
        if (!isNewChatAction(button)) continue;
        const endSlotPoint = resolveEndSlotNewChatPoint(button);
        if (endSlotPoint) return endSlotPoint;
        const point = validateActionAnchor(button, true);
        if (point) return point;
      }
    }

    // Tier 1：对话页顶栏。遍历全部同名候选并逐个校验，
    // 侧栏里的同名按钮（不在 <header> 内）会被跳过。
    for (const button of rightwardButtons) {
      if (!THREAD_ACTION_RE.test(button.getAttribute('aria-label') || '')) continue;
      const point = validateActionAnchor(button, false);
      if (point) return point;
    }
    // Tier 2：新对话页顶栏（匹配新建聊天/新标签页/面板切换等原生操作）。
    for (const button of rightwardButtons) {
      if (!isNewChatAction(button)) continue;
      const point = validateActionAnchor(button, true);
      if (point) return point;
    }
    // Tier 3：App Shell 工具栏。
    const shellPoint = resolveShellToolbarPoint(doc);
    if (shellPoint) return shellPoint;
    // Tier 4：分享按钮兜底（同样逐个校验）。
    for (const button of rightwardButtons) {
      if (!SHARE_ACTION_RE.test(button.getAttribute('aria-label') || button.textContent || '')) continue;
      const point = validateActionAnchor(button, false);
      if (point) return point;
    }
    // Tier 5：新版主页/工作台顶栏右侧按钮兜底（聊天/工作 Tab 右侧的按钮，如 [+] 或显示标签页）。
    const candidateButtons = rightwardButtons.filter(btn => {
      if (isWindowCaptionControl(btn)) return false;
      const h = btn.closest?.('header') || btn.closest?.('[data-app-shell-header-toolbar="true"]');
      const hr = visibleRect(h);
      const r = visibleRect(btn);
      return Boolean(h && hr && r && r.left >= (hr.left + Math.max(80, hr.width * 0.25)));
    });
    if (candidateButtons.length > 0) {
      const endSlotPoint = resolveEndSlotNewChatPoint(candidateButtons[0]);
      if (endSlotPoint) return endSlotPoint;
      const point = validateActionAnchor(candidateButtons[0], true);
      if (point) return point;
    }

    // Tier 6：首页/新聊天极简顶栏兜底（优先选择可见且包含 [data-app-shell-header-toolbar="true"] 的顶栏）。
    const visibleHeaders = [...doc.querySelectorAll('header')].filter(el => {
      const rect = visibleRect(el);
      return rect && rect.height <= 80 && rect.width >= 220 && isVisible(el);
    });
    const header = visibleHeaders.find(el => Boolean(el.querySelector?.('[data-app-shell-header-toolbar="true"]')))
      || visibleHeaders[0]
      || null;
    if (header) {
      const headerRect = visibleRect(header);
      if (headerRect && headerRect.height <= 80 && headerRect.width >= 220) {
        let container = header;
        const mainChild = [...(header.children || [])].find(c => {
          const r = visibleRect(c);
          return r && r.width >= headerRect.width * 0.6;
        });
        if (mainChild) container = mainChild;
        return { header, toolbar: container, container, reference: null, placement: "new-chat" };
      }
    }

    // Tier 7：Codex 骨架屏抢先挂载。
    // 在 React 尚未渲染 <header> 的骨架屏阶段，直接浮动挂载至右上角，
    // 避免白屏空等 5.7 秒。后续 <header> 就绪后由 mountObserver 自动平滑迁入顶栏。
    if (doc?.body && typeof location !== 'undefined' && /^app:\/\/-\//i.test(String(location.href || ''))
      && !doc.querySelector?.('header,[data-app-shell-header-toolbar="true"]')) {
      const winW = typeof window !== 'undefined' ? (window.innerWidth || 1200) : 1200;
      if (winW >= 360) {
        return {
          header: doc.body,
          toolbar: doc.body,
          container: doc.body,
          reference: null,
          placement: 'floating-top-right',
          floatingRight: 16,
          floatingTop: 7,
        };
      }
    }

    return null;
  }
  // __MOUNT_POINT_LOGIC_END__

  function enforceSingleHostInstance(activeHost = null) {
    if (typeof document === 'undefined') return null;
    const allHosts = [...document.querySelectorAll(HOST_TAG)];
    if (allHosts.length <= 1) return allHosts[0] || null;
    let preserved = activeHost && activeHost.isConnected ? activeHost : null;
    for (const el of allHosts) {
      if (!preserved && el.isConnected) {
        preserved = el;
      } else if (el !== preserved) {
        try { el.remove(); } catch { /* ignore */ }
      }
    }
    return preserved;
  }

  function mountCapsule() {
    if (window.__codexUsageHeaderActiveInstanceId__ && window.__codexUsageHeaderActiveInstanceId__ !== INSTANCE_ID) {
      window.__codexUsageHeaderTeardown__?.();
      return false;
    }
    const point = resolveMountPoint();
    // 挂载前执行严格全页面单例清洗，彻底杜绝分屏或DOM重组时残留孪生实例
    const preserved = enforceSingleHostInstance(host);
    if (preserved) host = preserved;
    const existing = document.querySelector(HOST_TAG);
    if (!point) return false;
    const avoidance = getWindowCaptionAvoidance(document);
    const baseMarginRight = avoidance > 0 ? (avoidance + 8) : 16;
    if (existing?.isConnected) {
      const wasHost = host;
      host = existing;
      let changed = false;
      const hostHidden = Boolean(existing.closest?.('[hidden],[inert],[aria-hidden="true"]')) || !isVisible(existing);
      const needsMove = hostHidden
        || existing.parentElement !== point.container
        || (point.reference ? existing.nextElementSibling !== point.reference : existing.parentElement.lastElementChild !== existing);
      if (needsMove) {
        if (point.reference) point.container.insertBefore(existing, point.reference);
        else point.container.appendChild(existing);
        changed = true;
      }
      const previousPlacement = existing.dataset.placement;
      existing.dataset.placement = point.placement;
      if (point.placement === 'antigravity') {
        existing.style.removeProperty('position');
        existing.style.removeProperty('top');
        existing.style.removeProperty('right');
        existing.style.removeProperty('z-index');
        existing.style.setProperty('margin-left', '0px');
        existing.style.setProperty('margin-right', '6px');
        existing.style.setProperty('align-self', 'center');
        existing.style.setProperty('flex-shrink', '0');
      } else if (point.placement === 'overlay') {
        existing.style.setProperty('position', 'relative', 'important');
        existing.style.setProperty('margin', '0px', 'important');
      } else if (point.placement === 'floating-top-right') {
        existing.style.setProperty('position', 'fixed', 'important');
        existing.style.setProperty('top', (point.floatingTop || 7) + 'px', 'important');
        existing.style.setProperty('right', (point.floatingRight || Math.max(16, baseMarginRight)) + 'px', 'important');
        existing.style.setProperty('z-index', '2147483645', 'important');
        existing.style.setProperty('margin-left', '0px');
        existing.style.setProperty('margin-right', '0px');
      } else if (point.placement === 'new-chat-right') {
        existing.style.removeProperty('position');
        existing.style.removeProperty('top');
        existing.style.removeProperty('right');
        existing.style.removeProperty('z-index');
        existing.style.setProperty('margin-left', '0px');
        existing.style.setProperty('margin-right', baseMarginRight + 'px');
      } else if (point.placement === 'new-chat') {
        existing.style.removeProperty('position');
        existing.style.removeProperty('top');
        existing.style.removeProperty('right');
        existing.style.removeProperty('z-index');
        existing.style.setProperty('margin-left', 'auto');
        existing.style.setProperty('margin-right', baseMarginRight + 'px');
      } else {
        existing.style.removeProperty('position');
        existing.style.removeProperty('top');
        existing.style.removeProperty('right');
        existing.style.removeProperty('z-index');
        existing.style.removeProperty('margin-left');
        existing.style.setProperty('margin-right', avoidance > 0 ? (avoidance + 8) + 'px' : '0px');
      }
      if (!existing.shadowRoot) {
        existing.attachShadow({ mode: 'open' });
        changed = true;
      }
      if (previousPlacement !== point.placement) changed = true;
      bindHostEvents();
      if (changed) {
        renderHost();
        if (wasHost !== existing || !resizeObserver) bindResizeObserver();
      }
      // ResizeObserver 无法发现仅由 transform/justify 等造成的位置变化；
      // 周期性挂载巡检即使未移动宿主，也要刷新断点与展开卡片锚点。
      updateMode();
      enforceSingleHostInstance(host);
      return true;
    }
    host = document.createElement(HOST_TAG);
    host.dataset.placement = point.placement;
    if (point.placement === 'antigravity') {
      host.style.removeProperty('position');
      host.style.removeProperty('top');
      host.style.removeProperty('right');
      host.style.removeProperty('z-index');
      host.style.setProperty('margin-left', '0px');
      host.style.setProperty('margin-right', '6px');
      host.style.setProperty('align-self', 'center');
      host.style.setProperty('flex-shrink', '0');
    } else if (point.placement === 'overlay') {
      host.style.setProperty('position', 'relative', 'important');
      host.style.setProperty('margin', '0px', 'important');
    } else if (point.placement === 'floating-top-right') {
      host.style.setProperty('position', 'fixed', 'important');
      host.style.setProperty('top', (point.floatingTop || 7) + 'px', 'important');
      host.style.setProperty('right', (point.floatingRight || Math.max(16, baseMarginRight)) + 'px', 'important');
      host.style.setProperty('z-index', '2147483645', 'important');
      host.style.setProperty('margin-left', '0px');
      host.style.setProperty('margin-right', '0px');
    } else if (point.placement === 'new-chat-right') {
      host.style.setProperty('margin-left', '0px');
      host.style.setProperty('margin-right', baseMarginRight + 'px');
    } else if (point.placement === 'new-chat') {
      host.style.setProperty('margin-left', 'auto');
      host.style.setProperty('margin-right', baseMarginRight + 'px');
    } else {
      host.style.removeProperty('margin-left');
      host.style.setProperty('margin-right', avoidance > 0 ? (avoidance + 8) + 'px' : '0px');
    }
    host.attachShadow({ mode: 'open' });
    if (point.reference) point.container.insertBefore(host, point.reference);
    else point.container.appendChild(host);
    bindHostEvents();
    renderHost();
    bindResizeObserver();
    updateMode();
    enforceSingleHostInstance(host);
    return true;
  }

  function suppressLegacyInstances() {
    enforceSingleHostInstance(host);
    LEGACY_COMPONENTS.forEach(tag => document.querySelectorAll(tag).forEach(element => {
      element.style.setProperty('display', 'none', 'important');
      element.style.setProperty('pointer-events', 'none', 'important');
      element.setAttribute('aria-hidden', 'true');
    }));
  }

  function ensureMounted() {
    if (mountTimer) clearTimeout(mountTimer);
    if (mountCapsule()) { mountTimer = null; ensureMounted.attempt = 0; return; }
    mountTimer = setTimeout(ensureMounted, Math.min(2000, 180 + (++ensureMounted.attempt || 1) * 80));
  }

  function initObserver() {
    ensureMounted();
    mountObserver?.disconnect();
    const headerSelectors = 'header,[role="toolbar"],[data-app-shell-header-toolbar="true"],[data-app-shell-header-obstacle="true"]';
    const isHeaderMutation = record => {
      const target = record.target?.nodeType === 1 ? record.target : record.target?.parentElement;
      if (record.type === 'attributes') return target?.matches?.(headerSelectors) || target?.querySelector?.(headerSelectors);
      if (target?.closest?.(headerSelectors)) return true;
      const containsHeader = [...(record.addedNodes || []), ...(record.removedNodes || [])].some(node => {
        if (node.nodeType !== 1) return false;
        return node.matches?.(headerSelectors) || Boolean(node.querySelector?.(headerSelectors));
      });
      if (containsHeader) return true;
      // 当页面分屏或预览面板打开时，根容器或 main 发生结构重组，需触发重新核验挂载
      if (target?.parentElement === document.body || target?.tagName === 'MAIN' || target?.dataset?.summaryPanelVariant) return true;
      return false;
    };
    let mountCheckFrame = 0;
    mountObserver = new MutationObserver(records => {
      if (window.__codexUsageHeaderActiveInstanceId__ && window.__codexUsageHeaderActiveInstanceId__ !== INSTANCE_ID) {
        mountObserver?.disconnect();
        return;
      }
      if (mountCheckFrame) return;
      if (!records.some(isHeaderMutation)) return;
      mountCheckFrame = requestAnimationFrame(() => {
        mountCheckFrame = 0;
        if (window.__codexUsageHeaderActiveInstanceId__ && window.__codexUsageHeaderActiveInstanceId__ !== INSTANCE_ID) return;
        suppressLegacyInstances();
        const point = resolveMountPoint();
        if (!host?.isConnected || (point && (host.parentElement !== point.container
          || host.nextElementSibling !== point.reference || host.dataset.placement !== point.placement))) {
          ensureMounted();
        } else {
          updateMode();
        }
      });
    });
    mountObserver.observe(document.documentElement, { childList: true, subtree: true,
      attributes: true, attributeFilter: ['inert', 'hidden', 'aria-hidden'] });
    rootThemeObserver?.disconnect();
    rootThemeObserver = new MutationObserver(() => {
      const nextDark = isDarkAppearance();
      if (nextDark === lastRenderedDark) return;
      renderHost();
      if (popover?.classList.contains('is-visible')) {
        renderPopover();
        positionPopover();
      }
    });
    rootThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-scheme', 'data-mode'] });
    if (document.body) {
      rootThemeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-scheme', 'data-mode', 'data-newux-theme', 'data-agy-theme'] });
    }
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    on(systemTheme, 'change', () => {
      if (document.documentElement.classList.contains('dark') || document.documentElement.classList.contains('light')) return;
      renderHost();
      if (popover?.classList.contains('is-visible')) renderPopover();
    });
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = document.hidden ? null : setInterval(() => { suppressLegacyInstances(); ensureMounted(); }, 3000);
  }

  window.__codexUsageHeaderRemount = ensureMounted;
  window.__codexUsageHeaderRelayout = updateMode;
  window.__codexUsageHeaderSetUsage__ = applyUsagePayload;
  window.__codexUsageHeaderSetRefreshError__ = applyRefreshError;
  window.__codexUsageHeaderSetUsageError__ = applyUsageError;
  window.__codexUsageHeaderSetCommandAck__ = applyCommandAck;

  function applyExtendedUsagePayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    const previousStatus = staleIndicatorText();
    if (payload.settings && typeof payload.settings === 'object' && !readLocalSetting(SETTINGS_KEY)) {
      if (typeof payload.settings.enableGoogleAiPro === 'boolean') settings.enableGoogleAiPro = payload.settings.enableGoogleAiPro;
      if (typeof payload.settings.enableTokenUsage === 'boolean') settings.enableTokenUsage = payload.settings.enableTokenUsage;
      if (typeof payload.settings.enableResetCredits === 'boolean') settings.enableResetCredits = payload.settings.enableResetCredits;
      persistSettings();
    }
    if (typeof payload.timezone === 'string' && payload.timezone) extendedUsageState.timezone = payload.timezone;
    if (payload.antigravity && typeof payload.antigravity === 'object') {
      extendedUsageState.antigravity = {
        ...extendedUsageState.antigravity,
        ...payload.antigravity,
      };
      tierMinWidthCache.clear();
      updateMode();
      renderHost();
    }
    if (payload.failover && typeof payload.failover === 'object') {
      extendedUsageState.failover = {
        ...extendedUsageState.failover,
        ...payload.failover,
      };
      // 快照每秒都带 failover 字段；只有模式真正发生变化才结束切换态，
      // 否则加载反馈会被下一次广播立刻清掉，点击看起来像没反应。
      if (failoverSwitching && payload.failover.mode && payload.failover.mode !== failoverSwitchFrom) {
        finishFailoverFeedback('success');
      }
    }
    if (payload.tokens && typeof payload.tokens === 'object') {
      const savedRange = extendedUsageState.tokens.selectedRange ||
        readLocalSetting('codexQuotaHeader.selectedTokenRange') ||
        'today';
      const savedModel = extendedUsageState.tokens.selectedModel ||
        readLocalSetting('codexQuotaHeader.selectedTokenModel') || 'all';
      extendedUsageState.tokens = {
        ...extendedUsageState.tokens,
        ...payload.tokens,
        selectedRange: savedRange,
        selectedModel: savedModel,
      };
      const rangeData = extendedUsageState.tokens.ranges?.[savedRange];
      if (savedModel !== 'all' && rangeData && !hasTokenModelUsage(rangeData, savedModel)) {
        persistTokenModel('all');
        tokenModelMenuOpen = false;
      }
    }
    if (refreshState === 'loading') {
      const isOverlayHost = host?.dataset?.placement === 'overlay';
      if (settings.enableGoogleAiPro && refreshSources.google === 'loading') {
        const googleFresh = !isOverlayHost || (Number(payload.antigravity?.fetchedAt) || 0) >= refreshStartedWallClockMs;
        if (!payload.inFlight?.gemini && googleFresh) {
          refreshSources.google = payload.antigravity?.error ? 'error' : 'success';
        }
      }
      if (settings.enableTokenUsage && refreshSources.tokens === 'loading') {
        if (!payload.inFlight?.tokens) {
          refreshSources.tokens = payload.tokens?.error ? 'error' : 'success';
        }
      }
      checkRefreshSettlement();
    }
    if (staleIndicatorText() !== previousStatus) renderHost();
    if (popover && popover.classList.contains('is-visible')) {
      renderPopover();
      positionPopover();
    }
  }

  window.__codexUsageHeaderSetExtendedUsage__ = applyExtendedUsagePayload;
  window.__codexUsageHeaderSetCommandAck__ = applyCommandAck;
  // 完整 teardown：清理全部定时器、document/window 监听器与 DOM，
  // 再由新版本判断内容哈希决定是否重装。重复注入不得叠加组件。
  window.__codexUsageHeaderTeardown__ = () => {
    if (mountTimer) clearTimeout(mountTimer);
    mountTimer = null;
    if (failoverTimeoutTimer) clearTimeout(failoverTimeoutTimer);
    failoverTimeoutTimer = null;
    if (rebalanceFeedbackTimer) clearTimeout(rebalanceFeedbackTimer);
    rebalanceFeedbackTimer = null;
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = null;
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = null;
    if (layoutFrame) cancelAnimationFrame(layoutFrame);
    layoutFrame = null;
    clearRefreshTimers();
    offAllTrackedListeners();
    mountObserver?.disconnect();
    mountObserver = null;
    rootThemeObserver?.disconnect();
    rootThemeObserver = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (!window.__codexUsageHeaderActiveInstanceId__ || window.__codexUsageHeaderActiveInstanceId__ === INSTANCE_ID) {
      document.querySelectorAll(HOST_TAG).forEach(el => { try { el.remove(); } catch {} });
      document.querySelectorAll('.' + POPOVER_CLASS).forEach(item => { try { item.remove(); } catch {} });
      document.getElementById('codex-usage-popover-style-v24')?.remove();
      LEGACY_COMPONENTS.forEach(tag => document.querySelectorAll(tag).forEach(el => { try { el.remove(); } catch {} }));
      document.querySelectorAll('[data-quota-capsule]').forEach(el => { try { el.remove(); } catch {} });
      window.__codexUsageHeaderActiveInstanceId__ = null;
    }
    if (hitAreaParent) {
      if (hitAreaParentStyle === null) hitAreaParent.removeAttribute('style');
      else hitAreaParent.setAttribute('style', hitAreaParentStyle);
    }
    hitAreaParent = null;
    hitAreaParentStyle = null;
    host = null;
    popover = null;
    window.__codexUsageHeaderInstalled__ = null;
    window.__codexUsageHeaderContentHash__ = null;
  };
  window.__codexUsageHeaderDebug__ = {
    getSanitizedDiagnostics: buildSanitizedDiagnostics,
    getState: () => ({ ...usageState, refreshState, refreshRequestId, settings: { ...settings } }),
    getMode: () => currentMode,
    getAvailableWidth: () => measureAvailableWidth(host),
    getMountPoint: () => {
      const point = resolveMountPoint();
      if (!point) return null;
      const rect = visibleRect(point.reference);
      return { placement: point.placement, referenceX: rect ? Math.round(rect.left) : null };
    },
    showPopover: (options = {}) => showPopover({ immediate: true, ...options }),
    hidePopover: () => hidePopover(true),
    getExtendedState: () => ({ ...extendedUsageState }),
  };

  on(document, 'pointerdown', event => {
    const insideHost = host?.contains(event.target) || host?.shadowRoot?.contains(event.target);
    const insidePopover = popover?.contains(event.target);
    if (!insideHost && !insidePopover) hidePopover(true);
  }, true);
  on(document, 'keydown', event => {
    const modelButton = popover?.querySelector('.quota-extension-model-button');
    const modelOptions = [...(popover?.querySelectorAll('.quota-extension-model-option') || [])];
    const foldToggle = event.target?.closest?.('.token-folded-toggle');
    if ((event.key === 'Enter' || event.key === ' ') && foldToggle && popover?.contains(foldToggle)) {
      event.preventDefault();
      const expanding = !extendedUsageState.tokens.otherModelsExpanded;
      extendedUsageState.tokens.otherModelsExpanded = expanding;
      renderPopover();
      positionPopover();
      requestAnimationFrame(() => popover?.querySelector(expanding ? '.token-collapse-btn' : '.token-folded-toggle')?.focus({ preventScroll: true }));
      return;
    }
    if (tokenModelMenuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const currentIndex = modelOptions.indexOf(document.activeElement);
      if (document.activeElement === modelButton || currentIndex >= 0) {
        event.preventDefault();
        const nextIndex = currentIndex < 0
          ? (event.key === 'ArrowDown' ? 0 : modelOptions.length - 1)
          : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + modelOptions.length) % modelOptions.length;
        modelOptions[nextIndex]?.focus();
        return;
      }
    }
    if (event.key === 'Escape' && tokenModelMenuOpen) {
      tokenModelMenuOpen = false;
      renderPopover();
      positionPopover();
      popover?.querySelector('.quota-extension-model-button')?.focus();
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key === 'Escape') {
      hidePopover(true, true);
    }
  }, true);
  on(window, 'resize', () => {
    if (layoutFrame) cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = null;
      if (host?.dataset?.placement === 'floating-top-right') {
        const extPoint = isExternalHostSurface() ? resolveExternalClientMountPoint(document) : null;
        if (extPoint?.floatingRight) {
          host.style.setProperty('right', extPoint.floatingRight + 'px', 'important');
        }
      }
      updateMode();
    });
  });
  on(window, 'scroll', positionPopover, true);
  on(document, 'visibilitychange', () => {
    if (document.hidden) {
      if (popoverState !== 'closed') suppressHoverUntilLeave = true;
      hidePopover(true);
      if (countdownTimer) clearInterval(countdownTimer);
      countdownTimer = null;
      if (healthTimer) clearInterval(healthTimer);
      healthTimer = null;
    } else {
      updateCountdowns();
      if (!countdownTimer) countdownTimer = setInterval(updateCountdowns, 60000);
      if (!healthTimer) healthTimer = setInterval(() => { suppressLegacyInstances(); ensureMounted(); }, 3000);
    }
    emitLifecycle(!document.hidden);
  });
  on(window, 'focus', () => {
    updateCountdowns();
    if (!document.hidden && !countdownTimer) countdownTimer = setInterval(updateCountdowns, 60000);
    if (!document.hidden && !healthTimer) healthTimer = setInterval(() => { suppressLegacyInstances(); ensureMounted(); }, 3000);
    emitLifecycle(true);
  });
  on(window, 'storage', event => { if (event.key === SETTINGS_KEY) { settings = safeSettings(); renderAll(); } });

  function applyInitialSnapshot() {
    try {
      const snap = window.__codexUsageHeaderInitialSnapshot__;
      if (!snap || typeof snap !== 'object') return;
      if (snap.codex?.value && usageState.status === 'loading') {
        applyUsagePayload(snap.codex.value, { fetchedAt: snap.codex.fetchedAt });
      }
      if (snap.extended) {
        applyExtendedUsagePayload(snap.extended);
      }
    } catch { /* ignore initial snapshot parse error */ }
  }

  if (document.readyState === 'loading') {
    on(document, 'DOMContentLoaded', () => { applyInitialSnapshot(); initObserver(); requestUsage(); });
  } else {
    applyInitialSnapshot();
    initObserver();
    requestUsage();
  }
  if (!document.hidden) countdownTimer = setInterval(updateCountdowns, 60000);

  window.__codexUsageHeaderInstalled__ = RUNTIME_VERSION;
  window.__codexUsageHeaderContentHash__ = CONTENT_HASH;
  return {
    installed: true,
    version: RUNTIME_VERSION,
    contentHash: CONTENT_HASH,
    mounted: Boolean(host && host.isConnected),
    placement: host?.dataset?.placement || null,
    mountable: window.__codexUsageHeaderDebug__?.getMountPoint?.()?.placement || null,
    url: typeof location !== 'undefined' ? location.href : '',
    title: typeof document !== 'undefined' ? document.title : '',
  };
})();

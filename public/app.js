const REVIEW_STAGES = [
  { key: 'queued', en: 'Queued', zh: '入队等待' },
  { key: 'starting', en: 'Starting', zh: '启动引擎' },
  { key: 'reviewing', en: 'Reviewing', zh: '审查上下文' },
  { key: 'parallel_subagents', en: 'Parallel', zh: '并行分析' },
  { key: 'writing_report', en: 'Report', zh: '生成报告' },
  { key: 'publishing', en: 'Publishing', zh: '回评落账' },
];

const PREF_KEYS = {
  theme: 'rg_theme_v3',
  lang: 'rg_lang_v3',
  sidebarCollapsed: 'rg_sb_collapsed_v3',
  resolved: 'rg_resolved_v3',
  checklist: 'rg_checklist_v3',
};

const SAFE_REPORT_RE = /^[a-zA-Z0-9._-]+\.md$/;

const I18N = {
  en: {
    'brand.sub': 'Code & Release Gate',
    'sec.overview': 'Overview',
    'sec.code': 'Code Gate',
    'sec.release': 'Release Gate',
    'nav.home': 'Workspace Home',
    'nav.inbox': 'Review Inbox',
    'nav.live': 'Live Monitor',
    'nav.insights': 'Insights',
    'nav.ledger': 'Review Ledger',
    'nav.release': 'Release Gate',
    'nav.collapse': 'Collapse or expand sidebar',
    'nav.langTitle': 'Switch language (EN / 中文)',
    'nav.themeTitle': 'Switch Light / Dark theme',
    'btn.trigger': 'Trigger Review',
    'btn.refresh': 'Refresh',
    'btn.cancel': 'Cancel',
    'btn.resetFilters': 'Reset Filters',
    'btn.dryRun': 'Dry-Run',
    'btn.runReview': 'Run Review',
    'btn.copy': 'Copy',
    'pop.title': 'Runner & Policy',
    'sse.connecting': 'Connecting…',
    'sse.live': 'SSE Connected',
    'sse.reconnecting': 'Reconnecting…',
    'live.idleBadge': 'Idle',
    'live.runningBadge': 'Running',
    'home.title': 'Review Gate Workbench',
    'home.subtitle': 'Unified command center for AI PR reviews (Code Gate) and 6-stage production rollouts (Release Gate)',
    'home.goRelease': 'Open Release Gate',
    'home.actionTitle': 'Action Required',
    'home.actionSub': 'Prioritized across production PRs, post-deploy drift alerts, and blocking code reviews',
    'home.codeFeedTitle': 'Code Gate Activity',
    'home.codeFeedSub': 'In-flight reviews and recent completed PR reports',
    'home.releaseFeedTitle': 'Release Gate & 6-Stage Runs',
    'home.releaseFeedSub': 'Protected production rules and closed-loop rollouts',
    'home.openInbox': 'Open Inbox →',
    'home.openRelease': 'Release Gate →',
    'home.kpiOpen': 'Open PRs',
    'home.kpiEngine': 'Code Gate Engine',
    'home.kpiEngineSub': 'Running / Queued',
    'home.kpiRelease': 'Release Activity',
    'home.kpiReleaseSub': 'Active runs / Prod PRs',
    'home.kpiHealth': 'Closed-Loop Health',
    'home.kpiHealthSub': 'Verified / Drift / Failed',
    'home.allClear': 'All clear',
    'home.allClearSub': 'No blocking PRs, pending prod merges, or post-deploy drift alerts.',
    'inbox.watching': 'Live SSE stream active',
    'inbox.searchPh': 'Search PR, title, branch…',
    'inbox.all': 'All',
    'inbox.fix': 'Needs Fix',
    'inbox.pending': 'Pending',
    'inbox.ok': 'Ready',
    'inbox.emptyTitle': 'No matching PRs',
    'inbox.emptyDesc': 'Adjust your filter or trigger a review manually.',
    'inbox.selectPrompt': 'Select a pull request from the left queue to inspect its structured AI review report.',
    'inbox.tabOverview': 'Overview',
    'inbox.tabFindings': 'Findings',
    'inbox.tabChecklist': 'Checklist',
    'inbox.tabMarkdown': 'Raw Markdown',
    'inbox.prodImpact': 'Production Impact',
    'inbox.jumpRelease': 'Inspect / Approve Release →',
    'inbox.noReport': 'No review report yet for this PR.',
    'inbox.noFindings': 'No structured findings detected in this report.',
    'inbox.noChecklist': 'No checklist items found in this report.',
    'inbox.resolved': 'Resolved',
    'filter.allRepos': 'All repos',
    'filter.allVerdicts': 'All verdicts',
    'live.title': 'Live Mission Control',
    'live.subtitle': '6-stage SSE streaming progress, elapsed budget, and active review queue',
    'live.queueTitle': 'Review Queue',
    'live.policyTitle': 'Engine Configuration & Guardrails',
    'live.idleTitle': 'All quiet — watching for pull request events',
    'live.idleDesc': 'Trigger a sample dry-run right now to watch the 6-stage SSE pipeline stream live.',
    'live.sampleBtn': 'Run Sample Dry-Run',
    'live.queueEmpty': 'Queue is empty.',
    'insights.title': 'Insights & Repositories',
    'insights.subtitle': 'Click any repository card to jump into the Review Inbox filtered to that repo',
    'insights.trendTitle': '14-Day Review & Risk Trend',
    'insights.trendSub': 'Total review runs vs. Blocker/High detections',
    'insights.repoMatrix': 'Repository Quality Matrix',
    'ledger.title': 'Review Ledger',
    'ledger.subtitle': 'Click any row to open the full structured review report inside the Inbox',
    'ledger.searchPh': 'Search PR, title, SHA…',
    'ledger.sortLatest': 'Newest first',
    'ledger.sortDuration': 'Longest duration',
    'ledger.sortFindings': 'Most findings',
    'ledger.emptyTitle': 'No matching records',
    'col.time': 'Time',
    'col.source': 'Source',
    'col.verdict': 'Verdict',
    'col.duration': 'Duration',
    'col.action': 'Action',
    'col.ruleTarget': 'Rule / Target',
    'col.ref': 'PR / Ref',
    'col.gate': 'Gate',
    'col.closed': 'Closed-Loop / Pipeline',
    'col.actor': 'Approver',
    'col.reason': 'Reason & Detail',
    'rg.title': 'Production Release Gate',
    'rg.subtitle': 'Hard-isolated 6-stage pipeline: Preflight → Approval → Trigger → Pipeline → Live Verify → Closed Audit',
    'rg.guardTitle': 'Hard Production Safety Guardrail',
    'rg.guardDesc': 'Read-only pre-flight checks run automatically or on demand. Executing merges or deployments always requires typing the exact target identifier.',
    'rg.tokenRequired': 'APPROVAL TOKEN REQUIRED',
    'rg.rulesTitle': 'Production Rules & Pre-flight Readiness',
    'rg.auditTitle': 'Release Approval Audit Ledger',
    'rg.auditSub': 'Append-only JSONL history (click any row to inspect its 6-stage run)',
    'rg.auditEmpty': 'No approval records yet',
    'rg.preflightBtn': 'Run Pre-flight',
    'rg.preflightRunning': 'Checking…',
    'rg.approveExecBtn': 'Approve & Execute…',
    'rg.approveAckBtn': 'Ack / Specify PR…',
    'rg.syncBtn': 'Sync Pipeline & Verify',
    'rg.jobsTitle': 'Pipeline Jobs',
    'rg.verifyTitle': 'Post-Deploy Live Probes',
    'rg.eventsTitle': 'Live Event Timeline',
    'rg.viewLog': 'View Log',
    'rg.logTitle': 'Job Log',
    'rg.jumpError': 'Jump to Error',
    'rg.logUnavailable': 'Log unavailable for this job.',
    'rg.stepsLabel': 'Steps',
    'rg.modalTitle': 'Approve Production Release',
    'rg.modeLabel': 'Execution Mode',
    'rg.modeExec': 'Approve & Execute (merge / dispatch + track 6-stage loop)',
    'rg.modeAck': 'Record Manual Approval Only (no PR merge; tags / manual rollout)',
    'rg.prLabel': 'PR Number',
    'rg.refLabel': 'Branch / Tag',
    'rg.reasonLabel': 'Approval / Rejection Reason (required)',
    'rg.confirmPrefix': 'Type target',
    'rg.confirmSuffix': 'to unlock',
    'rg.overrideTitle': 'Explicitly Override NO_GO Gate',
    'rg.overrideDesc': 'Requires reason length >= 10 characters; permanently audited.',
    'rg.dryRunTitle': 'Dry-Run Simulation',
    'rg.dryRunDesc': 'Record audit entry without executing external merge / dispatch.',
    'rg.reject': 'Reject',
    'rg.confirm': 'Confirm Execute',
    'rg.confirmAck': 'Record Approval',
    'rg.noOpenPr': 'No open PR targeting',
    'rg.createPr': 'Create PR',
    'rg.noPreflight': 'No pre-flight report yet. Click Run Pre-flight to evaluate read-only checks.',
    'trig.title': 'Trigger PR Review',
    'trig.subtitle': 'Streams live 6-stage SSE progress inside Live Mission Control',
    'trig.quickRepos': 'Quick Select Repository',
    'trig.repo': 'Repository',
    'trig.mode': 'Review Strategy',
    'trig.modeAuto': 'auto (3-tier smart)',
    'trig.modeInc': 'incremental (delta only)',
    'trig.modeFull': 'full (ignore cache)',
    'trig.dryTitle': 'Dry-Run Mode',
    'trig.dryDesc': 'Generate report & stream live progress without mutating the PR.',
    'trig.submit': 'Queue Review',
  },
  zh: {
    'brand.sub': '代码与发布门禁',
    'sec.overview': '总览',
    'sec.code': '代码审阅（Code Gate）',
    'sec.release': '生产发布（Release Gate）',
    'nav.home': '工作台首页',
    'nav.inbox': '审核收件箱',
    'nav.live': '实时监控',
    'nav.insights': '效能洞察与分仓',
    'nav.ledger': '审阅流水台账',
    'nav.release': '生产发布门禁',
    'nav.collapse': '折叠或展开侧边栏',
    'nav.langTitle': '切换语言（EN / 中文）',
    'nav.themeTitle': '切换浅色 / 暗黑石墨主题',
    'btn.trigger': '手动触发审阅',
    'btn.refresh': '刷新',
    'btn.cancel': '取消',
    'btn.resetFilters': '重置筛选',
    'btn.dryRun': 'Dry-Run 演练',
    'btn.runReview': '发起审阅',
    'btn.copy': '复制',
    'pop.title': '引擎策略与运行状态',
    'sse.connecting': 'SSE 连接中…',
    'sse.live': 'SSE 已连接',
    'sse.reconnecting': '正在重连…',
    'live.idleBadge': '守候中',
    'live.runningBadge': '运行中',
    'home.title': 'Review Gate 工作台首页',
    'home.subtitle': '统一指挥台：AI PR 代码审阅门禁（Code Gate）与 6 阶段生产发布闭环（Release Gate）',
    'home.goRelease': '进入生产发布门禁',
    'home.actionTitle': '待我立即处理',
    'home.actionSub': '按触达生产 PR、发布后漂移告警与代码阻塞项优先级聚合',
    'home.codeFeedTitle': '代码审阅动态',
    'home.codeFeedSub': '实时进行中的审阅任务与最近完成的 PR 报告',
    'home.releaseFeedTitle': '生产发布门禁与闭环动态',
    'home.releaseFeedSub': '受保护的生产规则与 6 阶段闭环执行',
    'home.openInbox': '打开收件箱 →',
    'home.openRelease': '生产发布门禁 →',
    'home.kpiOpen': '待处理 Open PR',
    'home.kpiEngine': 'AI 审阅实时引擎',
    'home.kpiEngineSub': '运行中 / 队列等待',
    'home.kpiRelease': '生产发布运行',
    'home.kpiReleaseSub': '活跃流水线 / 生产 PR',
    'home.kpiHealth': '闭环验活健康度',
    'home.kpiHealthSub': '已验活 / 漂移 / 失败',
    'home.allClear': '全链路绿灯',
    'home.allClearSub': '当前无阻塞 PR、待批生产合并或线上漂移告警。',
    'inbox.watching': '实时 SSE 监听中',
    'inbox.searchPh': '搜索 PR 编号、标题或分支…',
    'inbox.all': '全部',
    'inbox.fix': '需修复',
    'inbox.pending': '待审阅',
    'inbox.ok': '可合入',
    'inbox.emptyTitle': '没有匹配的 PR',
    'inbox.emptyDesc': '可调整筛选条件或点击手动触发审阅。',
    'inbox.selectPrompt': '请从左侧队列选择任意 PR，查看结构化 AI 审阅报告。',
    'inbox.tabOverview': '概览',
    'inbox.tabFindings': '缺陷定位',
    'inbox.tabChecklist': '验收清单',
    'inbox.tabMarkdown': '原始 Markdown',
    'inbox.prodImpact': '触达生产环境',
    'inbox.jumpRelease': '去体检 / 审批发布 →',
    'inbox.noReport': '该 PR 暂未生成审阅报告。',
    'inbox.noFindings': '报告中未解析出结构化缺陷项。',
    'inbox.noChecklist': '报告中未包含可勾选验收项。',
    'inbox.resolved': '已修复',
    'filter.allRepos': '全部仓库',
    'filter.allVerdicts': '全部结论',
    'live.title': '实时监控与队列',
    'live.subtitle': '6 步 SSE 进度直播、耗时预算与多任务队列',
    'live.queueTitle': '等待审阅队列',
    'live.policyTitle': '审阅引擎配置与保护策略',
    'live.idleTitle': '当前空闲 · 正在守候 PR 事件',
    'live.idleDesc': '可以立即运行一次示例 Dry-Run，实时观看 6 步 SSE 进度直播。',
    'live.sampleBtn': '运行示例 Dry-Run',
    'live.queueEmpty': '当前队列为空。',
    'insights.title': '效能洞察与分仓',
    'insights.subtitle': '点击任意仓库健康卡片，可直接跳转至「审核收件箱」并按该仓筛选',
    'insights.trendTitle': '近 14 天审阅与风险趋势',
    'insights.trendSub': '审阅总次数 vs. Blocker / High 命中数',
    'insights.repoMatrix': '仓库质量健康矩阵',
    'ledger.title': '审阅流水台账',
    'ledger.subtitle': '点击任意流水行，直接在收件箱内打开对应 PR 报告',
    'ledger.searchPh': '搜索 PR、标题或 SHA…',
    'ledger.sortLatest': '最新时间优先',
    'ledger.sortDuration': '耗时最长优先',
    'ledger.sortFindings': '缺陷最多优先',
    'ledger.emptyTitle': '没有匹配的审阅流水',
    'col.time': '时间',
    'col.source': '来源',
    'col.verdict': '结论',
    'col.duration': '耗时',
    'col.action': '操作',
    'col.ruleTarget': '规则 / 目标节点',
    'col.ref': '关联 PR / Ref',
    'col.gate': '体检门禁',
    'col.closed': '闭环状态 / 流水线',
    'col.actor': '审批人',
    'col.reason': '理由与明细',
    'rg.title': '生产发布门禁与审批',
    'rg.subtitle': '硬隔离 6 阶段闭环：发版体检 → 人工审批 → 合并触发 → 部署流水线 → 线上验活 → 闭环回执',
    'rg.guardTitle': '生产安全硬红线',
    'rg.guardDesc': '只读发版预检可自动或按需执行；所有正式合并或部署必须由人工精确输入目标标识确认。',
    'rg.tokenRequired': '需审批令牌',
    'rg.rulesTitle': '生产发布规则与实时体检',
    'rg.auditTitle': '生产发布审批审计台账',
    'rg.auditSub': 'Append-only JSONL 不可变留痕（点击行可回看 6 阶段闭环详情）',
    'rg.auditEmpty': '暂无生产审批记录',
    'rg.preflightBtn': '执行只读体检',
    'rg.preflightRunning': '体检中…',
    'rg.approveExecBtn': '审批并执行合并…',
    'rg.approveAckBtn': '登记审批 / 指定 PR…',
    'rg.syncBtn': '同步流水线与验活',
    'rg.jobsTitle': '部署流水线 Jobs',
    'rg.verifyTitle': '发布后线上验活探针',
    'rg.eventsTitle': '实时执行事件流',
    'rg.viewLog': '查看日志',
    'rg.logTitle': 'Job 日志',
    'rg.jumpError': '跳转到错误',
    'rg.logUnavailable': '当前 Job 暂无可内嵌展示的日志。',
    'rg.stepsLabel': '步骤',
    'rg.modalTitle': '审批生产发布',
    'rg.modeLabel': '执行模式',
    'rg.modeExec': '审批并执行（合并 PR / 触发部署并追踪 6 阶段闭环）',
    'rg.modeAck': '仅登记人工审批留痕（不合并 PR，适用于 Tag / 手工发版）',
    'rg.prLabel': 'PR 编号',
    'rg.refLabel': '目标分支 / Tag',
    'rg.reasonLabel': '审批 / 拒绝理由（必填）',
    'rg.confirmPrefix': '请精确输入目标标识',
    'rg.confirmSuffix': '以解锁执行',
    'rg.overrideTitle': '显式豁免 NO_GO 门禁',
    'rg.overrideDesc': '理由须不少于 10 个字符，并永久记入审计台账。',
    'rg.dryRunTitle': 'Dry-Run 模拟演练',
    'rg.dryRunDesc': '仅写入审计台账，不真正调用合并或发布接口。',
    'rg.reject': '拒绝发布',
    'rg.confirm': '确认正式执行',
    'rg.confirmAck': '确认登记审批',
    'rg.noOpenPr': '当前暂无待合入 Open PR 指向',
    'rg.createPr': '去发起 PR',
    'rg.noPreflight': '尚未执行只读体检，点击「执行只读体检」开始核验。',
    'trig.title': '手动触发 PR 审阅',
    'trig.subtitle': '入队后自动切换至「实时监控」直播 6 步 SSE 进度',
    'trig.quickRepos': '快捷选择仓库',
    'trig.repo': '仓库名称',
    'trig.mode': '审阅策略',
    'trig.modeAuto': 'auto（三层智能策略）',
    'trig.modeInc': 'incremental（增量复审）',
    'trig.modeFull': 'full（强制全量审阅）',
    'trig.dryTitle': 'Dry-Run 干跑模式',
    'trig.dryDesc': '仅生成报告并直播进度，不向 PR 回评或改变状态。',
    'trig.submit': '立即入队审阅',
  },
};

const state = {
  lang: 'en',
  theme: 'light',
  view: 'home',
  sseStatus: 'connecting',
  dashboard: null,
  openPrs: [],
  pinnedPrs: new Map(),
  selectedPrKey: '',
  selectedReportFile: '',
  wbTab: 'overview',
  inboxIntent: 'all',
  inboxRepo: 'all',
  inboxSearch: '',
  ledgerSearch: '',
  ledgerRepo: 'all',
  ledgerVerdict: 'all',
  ledgerSort: 'latest',
  highlightRuleId: '',
  selectedReleaseRunId: '',
  livePreflights: {},
  reportCache: new Map(),
  reportLoading: new Set(),
  resolvedIds: new Set(),
  checklistOverrides: new Map(),
  deepLinkHandled: false,
  es: null,
  tickTimer: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function t(key) {
  return (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;
}

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url) {
  const s = String(url || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

function shortRepo(repo) {
  const s = String(repo || '');
  return s.includes('/') ? s.split('/').pop() : s;
}

function prKey(repo, num) {
  return `${repo}#${Number(num || 0)}`;
}

function readPref(key, fallback) {
  try {
    const v = window.localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

function writePref(key, val) {
  try {
    window.localStorage.setItem(key, val);
  } catch {
    // ignore storage errors
  }
}

function loadLocalSets() {
  try {
    const r = JSON.parse(readPref(PREF_KEYS.resolved, '[]'));
    if (Array.isArray(r)) state.resolvedIds = new Set(r);
  } catch {
    state.resolvedIds = new Set();
  }
  try {
    const c = JSON.parse(readPref(PREF_KEYS.checklist, '{}'));
    if (c && typeof c === 'object') {
      state.checklistOverrides = new Map(Object.entries(c).map(([k, v]) => [k, Boolean(v)]));
    }
  } catch {
    state.checklistOverrides = new Map();
  }
}

function saveLocalSets() {
  writePref(PREF_KEYS.resolved, JSON.stringify(Array.from(state.resolvedIds)));
  writePref(PREF_KEYS.checklist, JSON.stringify(Object.fromEntries(state.checklistOverrides.entries())));
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtShortTime(iso) {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '--:--:--' : d.toTimeString().slice(0, 8);
}

function fmtDur(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1000) return `${Math.round(n)}ms`;
  const sec = Math.round(n / 1000);
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
}

function fmtMmSs(ms) {
  const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function toast(msg, isError = false) {
  const host = $('#toastHost');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = msg;
  host.appendChild(el);
  window.setTimeout(() => el.remove(), 3200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    toast(state.lang === 'zh' ? '已复制到剪贴板' : 'Copied to clipboard');
  } catch {
    toast(state.lang === 'zh' ? '复制失败' : 'Copy failed', true);
  }
}

function applyStaticI18n() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  $$('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  $$('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  });
  $$('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.dataset.i18nTitle));
  });
  const langText = $('#sbLangText');
  if (langText) langText.textContent = state.lang === 'zh' ? 'EN' : '中文';
  updateThemeButton();
}

function updateThemeButton() {
  const txt = $('#sbThemeText');
  const icon = $('#sbThemeIcon');
  if (txt) {
    txt.textContent = state.theme === 'dark'
      ? (state.lang === 'zh' ? '浅色' : 'Light')
      : (state.lang === 'zh' ? '暗黑' : 'Dark');
  }
  if (icon) {
    icon.innerHTML = state.theme === 'dark'
      ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'
      : '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>';
  }
}

function setTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = state.theme;
  writePref(PREF_KEYS.theme, state.theme);
  updateThemeButton();
  if (state.view === 'insights') renderInsights();
}

function setLang(lang) {
  state.lang = lang === 'zh' ? 'zh' : 'en';
  writePref(PREF_KEYS.lang, state.lang);
  applyStaticI18n();
  renderActiveView();
}

function verdictBadge(verdict, status) {
  if (status === 'failed') return '<span class="badge badge-red">FAILED</span>';
  if (verdict === 'APPROVE') return '<span class="badge badge-green">APPROVE</span>';
  if (verdict === 'REQUEST_CHANGES') return '<span class="badge badge-red">REQ_CHG</span>';
  if (verdict === 'OVERRIDE_PASS') return '<span class="badge badge-amber">OVERRIDE</span>';
  if (verdict) return `<span class="badge badge-blue">${esc(verdict)}</span>`;
  return `<span class="badge badge-gray">${state.lang === 'zh' ? '待审' : 'PENDING'}</span>`;
}

function decisionBadge(decision) {
  if (decision === 'GO') return `<span class="badge badge-green">GO</span>`;
  if (decision === 'NO_GO') return `<span class="badge badge-red">NO_GO</span>`;
  if (decision === 'CONDITIONAL_GO') return `<span class="badge badge-amber">COND_GO</span>`;
  return `<span class="badge badge-gray">${state.lang === 'zh' ? '待体检' : 'PENDING'}</span>`;
}

function checkStatusBadge(status) {
  if (status === 'pass') return `<span class="badge badge-green">${state.lang === 'zh' ? '通过' : 'PASS'}</span>`;
  if (status === 'warn') return `<span class="badge badge-amber">${state.lang === 'zh' ? '警告' : 'WARN'}</span>`;
  if (status === 'fail') return `<span class="badge badge-red">${state.lang === 'zh' ? '阻断' : 'FAIL'}</span>`;
  return `<span class="badge badge-gray">${state.lang === 'zh' ? '跳过' : 'SKIP'}</span>`;
}

function closedBadge(status) {
  const zh = state.lang === 'zh';
  if (status === 'running') return `<span class="badge badge-blue">⏳ ${zh ? '运行中' : 'RUNNING'}</span>`;
  if (status === 'verified') return `<span class="badge badge-green">✅ ${zh ? '已验活闭环' : 'VERIFIED'}</span>`;
  if (status === 'verify_warn') return `<span class="badge badge-amber">⚠️ ${zh ? '漂移告警' : 'DRIFT WARN'}</span>`;
  if (status === 'deploy_failed') return `<span class="badge badge-red">❌ ${zh ? '部署失败' : 'DEPLOY FAIL'}</span>`;
  if (status === 'merge_failed') return `<span class="badge badge-red">❌ ${zh ? '执行失败' : 'EXEC FAIL'}</span>`;
  if (status === 'recorded') return `<span class="badge badge-blue">${zh ? '审批留痕' : 'RECORDED'}</span>`;
  if (status === 'dry_run') return '<span class="badge badge-purple">DRY_RUN</span>';
  if (status === 'rejected') return `<span class="badge badge-amber">${zh ? '已拒绝' : 'REJECTED'}</span>`;
  return `<span class="badge badge-gray">${esc(status || '—')}</span>`;
}

function stageBadge(status) {
  const zh = state.lang === 'zh';
  if (status === 'running') return `<span class="badge badge-blue">${zh ? '进行中' : 'RUN'}</span>`;
  if (status === 'pass') return `<span class="badge badge-green">${zh ? '完成' : 'OK'}</span>`;
  if (status === 'warn') return `<span class="badge badge-amber">${zh ? '告警' : 'WARN'}</span>`;
  if (status === 'fail') return `<span class="badge badge-red">${zh ? '失败' : 'FAIL'}</span>`;
  return `<span class="badge badge-gray">${zh ? '跳过' : 'SKIP'}</span>`;
}

function bhmlGrid(counts) {
  const c = counts || {};
  const cell = (v, cls) => `<span class="bhml-c ${v > 0 ? cls : 'bhml-z'}">${Number(v || 0)}</span>`;
  return `<span class="bhml-grid">${cell(c.blocker, 'badge-red')}${cell(c.high, 'badge-amber')}${cell(c.medium, 'badge-blue')}${cell(c.low, 'badge-gray')}</span>`;
}

function renderInlineMd(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--brand);text-decoration:underline;">$1</a>');
}

function renderMarkdownSafe(md) {
  const cleaned = String(md || '').replace(/<!--[\s\S]*?-->/g, '').trim();
  const lines = cleaned.split(/\r?\n/);
  const out = [];
  let inCode = false;
  let codeBuf = [];
  let inList = false;
  let inTable = false;
  const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  const closeTable = () => { if (inTable) { out.push('</tbody></table>'); inTable = false; } };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      closeList(); closeTable();
      if (inCode) { out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`); codeBuf = []; inCode = false; }
      else inCode = true;
      continue;
    }
    if (inCode) { codeBuf.push(raw); continue; }
    if (!trimmed) { closeList(); closeTable(); continue; }
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cells = trimmed.slice(1, -1).split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      closeList();
      if (!inTable) {
        out.push(`<table><thead><tr>${cells.map((c) => `<th>${renderInlineMd(esc(c))}</th>`).join('')}</tr></thead><tbody>`);
        inTable = true;
      } else {
        out.push(`<tr>${cells.map((c) => `<td>${renderInlineMd(esc(c))}</td>`).join('')}</tr>`);
      }
      continue;
    }
    closeTable();
    const h = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (h) { closeList(); out.push(`<h${h[1].length}>${renderInlineMd(esc(h[2]))}</h${h[1].length}>`); continue; }
    if (trimmed.startsWith('> ')) { closeList(); out.push(`<blockquote>${renderInlineMd(esc(trimmed.slice(2)))}</blockquote>`); continue; }
    const li = trimmed.match(/^[-*]\s+(.*)$/);
    if (li) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${renderInlineMd(esc(li[1]))}</li>`); continue; }
    closeList();
    out.push(`<p>${renderInlineMd(esc(trimmed))}</p>`);
  }
  closeList(); closeTable();
  if (inCode) out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`);
  return out.join('\n');
}

function parseReport(raw) {
  const md = String(raw || '');
  const sumMatch = md.match(/<!--\s*REVIEW_SUMMARY([\s\S]*?)-->/i);
  let verdict = '';
  const counts = { blocker: 0, high: 0, medium: 0, low: 0 };
  if (sumMatch) {
    const vm = sumMatch[1].match(/VERDICT:\s*([A-Z_]+)/i);
    if (vm) verdict = vm[1].toUpperCase();
    const bm = sumMatch[1].match(/Blocker=(\d+)/i);
    const hm = sumMatch[1].match(/High=(\d+)/i);
    const mm = sumMatch[1].match(/Medium=(\d+)/i);
    const lm = sumMatch[1].match(/Low=(\d+)/i);
    if (bm) counts.blocker = Number(bm[1]);
    if (hm) counts.high = Number(hm[1]);
    if (mm) counts.medium = Number(mm[1]);
    if (lm) counts.low = Number(lm[1]);
  }
  const findings = [];
  const checklist = [];
  let curSev = '';
  for (const rawLine of md.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^###?\s*.*Blocker/i.test(line)) curSev = 'B';
    else if (/^###?\s*.*High/i.test(line)) curSev = 'H';
    else if (/^###?\s*.*Medium/i.test(line)) curSev = 'M';
    else if (/^###?\s*.*Low/i.test(line)) curSev = 'L';
    else if (/^##\s+/.test(line)) curSev = '';

    const chk = line.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (chk) {
      checklist.push({ idx: checklist.length, done: chk[1].toLowerCase() === 'x', text: chk[2] });
      continue;
    }
    if (curSev && /^[-*]\s+/.test(line)) {
      findings.push({
        id: `${curSev}-${findings.length + 1}`,
        sev: curSev,
        text: line.replace(/^[-*]\s+/, ''),
      });
    }
    if (line.startsWith('|') && line.endsWith('|') && !/^\|\s*:?-/.test(line)) {
      const cols = line.slice(1, -1).split('|').map((c) => c.trim());
      if (cols.length >= 4 && /^(B|H|M|L)-?\d+/i.test(cols[0])) {
        const s = /^b/i.test(cols[1] || cols[0]) ? 'B' : (/^h/i.test(cols[1] || cols[0]) ? 'H' : (/^m/i.test(cols[1] || cols[0]) ? 'M' : 'L'));
        findings.push({ id: cols[0], sev: s, text: `${cols[2] || ''} ${cols[3] || ''} ${cols[4] || ''}`.trim() });
      }
    }
  }
  const summarySec = md.match(/##\s*(?:Summary|概览|摘要)\s*\n+([\s\S]*?)(?=\n##|$)/i);
  const summary = summarySec ? summarySec[1].trim().split(/\n\n/)[0] : '';
  return { verdict, counts, summary, findings, checklist };
}

async function ensureReportLoaded(reportFile) {
  if (!reportFile || !SAFE_REPORT_RE.test(reportFile)) return null;
  if (state.reportCache.has(reportFile)) return state.reportCache.get(reportFile);
  if (state.reportLoading.has(reportFile)) return null;
  state.reportLoading.add(reportFile);
  try {
    const resp = await fetch(`/api/v1/reports/${encodeURIComponent(reportFile)}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const raw = await resp.text();
    const entry = { raw, parsed: parseReport(raw) };
    state.reportCache.set(reportFile, entry);
    return entry;
  } catch {
    return null;
  } finally {
    state.reportLoading.delete(reportFile);
  }
}

function getActionItems() {
  const dash = state.dashboard || {};
  const rg = dash.releaseGate || { rules: [], runs: [], latestPreflights: {} };
  const openPrs = state.openPrs || [];
  const history = dash.history || [];
  const runs = rg.runs || [];
  const prodPrs = openPrs.filter((p) => Boolean(p.production_impact));
  const latestByPr = new Map();
  for (const h of history) {
    const k = prKey(h.repo, h.pr);
    if (!latestByPr.has(k)) latestByPr.set(k, h);
  }
  const blockingPrs = openPrs.filter((p) => {
    if (p.production_impact) return false;
    const rev = latestByPr.get(prKey(p.repo, p.number));
    const c = rev?.counts || {};
    return rev && (rev.verdict === 'REQUEST_CHANGES' || Number(c.blocker || 0) > 0 || Number(c.high || 0) > 0);
  });

  const zh = state.lang === 'zh';
  const actions = [];
  for (const p of prodPrs) {
    const imp = p.production_impact || {};
    const pf = (rg.latestPreflights || {})[imp.ruleId] || null;
    actions.push({
      priority: 'p0',
      tag: zh ? '触达生产 PR' : 'PROD PR',
      title: `${shortRepo(p.repo)}#${p.number} ${p.title || ''}`,
      sub: `${zh ? '目标' : 'Target'}: ${imp.target || '—'} · ${pf?.decision || (zh ? '待体检' : 'PENDING')}`,
      buttons: [
        { label: zh ? '看报告' : 'Inspect', kind: 'openPr', repo: p.repo, pr: p.number, cls: 'btn-secondary' },
        { label: zh ? '体检 / 审批' : 'Approve Gate', kind: 'openRule', ruleId: imp.ruleId || '', cls: 'btn-danger' },
      ],
    });
  }
  for (const r of runs) {
    if (r.closedStatus !== 'verify_warn' && r.closedStatus !== 'deploy_failed') continue;
    const failV = (r.verifyResults || []).find((v) => v.status === 'fail');
    actions.push({
      priority: 'p0',
      tag: r.closedStatus === 'deploy_failed' ? (zh ? '部署失败' : 'DEPLOY FAIL') : (zh ? '线上漂移告警' : 'DRIFT ALERT'),
      title: `${r.ruleName || r.ruleId}${r.prNumber ? ` (#${r.prNumber})` : ''}`,
      sub: failV ? `${failV.name}: ${failV.summary}` : `${zh ? '目标' : 'Target'}: ${r.target}`,
      buttons: [
        { label: zh ? '查看 6 阶段闭环' : '6-Stage Run', kind: 'openRun', approvalId: r.approvalId, cls: 'btn-danger' },
      ],
    });
  }
  for (const p of blockingPrs) {
    const rev = latestByPr.get(prKey(p.repo, p.number));
    actions.push({
      priority: 'p1',
      tag: zh ? '代码阻塞' : 'CODE BLOCK',
      title: `${shortRepo(p.repo)}#${p.number} ${p.title || ''}`,
      sub: `${rev?.verdict || 'REQUEST_CHANGES'} · B:${rev?.counts?.blocker || 0} H:${rev?.counts?.high || 0}`,
      buttons: [
        { label: zh ? '定位缺陷' : 'View Findings', kind: 'openPr', repo: p.repo, pr: p.number, reportFile: rev?.report_file || '', cls: 'btn-secondary' },
      ],
    });
  }
  return { actions, prodPrs, blockingPrs };
}

function renderSidebarAndService() {
  const dash = state.dashboard || {};
  const svc = dash.service || {};
  if (svc.dashboardTitle && $('#brandTitle')) {
    $('#brandTitle').textContent = svc.demoMode ? 'Review Gate' : (svc.dashboardTitle || 'Review Gate');
  }
  const demoBadge = $('#demoBadge');
  if (demoBadge) demoBadge.hidden = !svc.demoMode;

  const dot = $('#sseDot');
  const txt = $('#sseStatusText');
  if (dot && txt) {
    if (state.sseStatus === 'connected') { dot.style.color = 'var(--green)'; txt.textContent = t('sse.live'); }
    else if (state.sseStatus === 'reconnecting') { dot.style.color = 'var(--red)'; txt.textContent = t('sse.reconnecting'); }
    else { dot.style.color = 'var(--amber)'; txt.textContent = t('sse.connecting'); }
  }
  const sub = $('#modelSubtitle');
  if (sub) sub.textContent = `${svc.runnerType || 'runner'} · ${svc.model || '—'}`;

  const popGrid = $('#popGrid');
  if (popGrid) {
    popGrid.innerHTML = [
      ['Runner', svc.runnerType || '—'],
      ['Model', svc.model || '—'],
      ['Org', svc.forgejoOrg || '—'],
      ['Timeout', `${svc.timeoutSeconds || 600}s`],
      ['Auto Comment', String(Boolean(svc.autoPostPrComment))],
      ['Status Gate', svc.commitStatusContext || 'Review Gate'],
    ].map(([k, v]) => `<div class="pop-row"><span style="color:var(--text-tertiary);">${esc(k)}</span><code style="font-size:11px;">${esc(v)}</code></div>`).join('');
  }

  const inf = dash.inFlight || null;
  const liveText = $('#navLiveText');
  if (liveText) liveText.textContent = inf ? t('live.runningBadge') : t('live.idleBadge');
  const liveBadge = $('#navLiveBadge');
  if (liveBadge) liveBadge.style.color = inf ? 'var(--brand)' : 'var(--green)';

  const { actions, prodPrs } = getActionItems();
  if ($('#navHomeBadge')) $('#navHomeBadge').textContent = String(actions.length);
  if ($('#navInboxBadge')) $('#navInboxBadge').textContent = String((state.openPrs || []).length);
  if ($('#navLedgerBadge')) $('#navLedgerBadge').textContent = String((dash.history || []).length);
  const rgSum = dash.releaseGate?.summary || {};
  if ($('#navReleaseBadge')) $('#navReleaseBadge').textContent = String(rgSum.activeRuns || prodPrs.length || rgSum.noGo || rgSum.rulesCount || 0);

  const watchTime = $('#watchSyncTime');
  if (watchTime) watchTime.textContent = fmtShortTime(dash.generatedAt).slice(0, 5);
  const miniCard = $('#inboxLiveCard');
  if (miniCard) {
    miniCard.classList.toggle('visible', Boolean(inf));
    if (inf) {
      $('#miniLivePr').textContent = `${shortRepo(inf.repo)}#${inf.pr}`;
      $('#miniLiveStage').textContent = inf.stage || 'reviewing';
    }
  }
}

function buildInboxItems() {
  const dash = state.dashboard || {};
  const history = dash.history || [];
  const inf = dash.inFlight || null;
  const map = new Map();

  for (const p of state.openPrs || []) {
    const k = prKey(p.repo, p.number);
    map.set(k, {
      key: k,
      repo: p.repo,
      num: Number(p.number),
      title: p.title || '',
      headSha: p.head_sha || '',
      headRef: p.head_ref || '',
      baseRef: p.base_ref || '',
      htmlUrl: p.html_url || '',
      updatedAt: p.updated_at || '',
      productionImpact: p.production_impact || null,
      isOpen: true,
      latestRun: null,
      isRunning: false,
    });
  }
  for (const h of history) {
    const k = prKey(h.repo, h.pr);
    if (!map.has(k)) {
      map.set(k, {
        key: k,
        repo: h.repo,
        num: Number(h.pr),
        title: h.title || `${shortRepo(h.repo)}#${h.pr}`,
        headSha: h.head_sha || '',
        headRef: h.head_ref || '',
        baseRef: h.base_ref || '',
        htmlUrl: h.html_url || '',
        updatedAt: h.finished_at || h.started_at || '',
        productionImpact: null,
        isOpen: false,
        latestRun: h,
        isRunning: false,
      });
    } else if (!map.get(k).latestRun) {
      map.get(k).latestRun = h;
    }
  }
  for (const [k, pinned] of state.pinnedPrs.entries()) {
    if (!map.has(k)) map.set(k, { ...pinned, key: k, isOpen: false, isRunning: false });
  }
  if (inf) {
    const k = prKey(inf.repo, inf.pr);
    if (map.has(k)) map.get(k).isRunning = true;
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
    if (Boolean(a.productionImpact) !== Boolean(b.productionImpact)) return a.productionImpact ? -1 : 1;
    if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

function renderHomeView() {
  const dash = state.dashboard || {};
  const rg = dash.releaseGate || { rules: [], runs: [], latestPreflights: {}, summary: {} };
  const rgSum = rg.summary || {};
  const { actions, prodPrs, blockingPrs } = getActionItems();
  const inf = dash.inFlight || null;
  const qLen = (dash.queue || []).length;

  $('#homeKpiGrid').innerHTML = `
    <div class="card kpi-card"><div class="kpi-label">${t('home.kpiOpen')}</div><div class="kpi-value tnum" style="color:${(prodPrs.length + blockingPrs.length) ? 'var(--red)' : 'var(--text-primary)'};">${(state.openPrs || []).length}</div><div class="kpi-sub">${state.lang === 'zh' ? '生产 PR' : 'Prod'} ${prodPrs.length} · ${state.lang === 'zh' ? '阻塞' : 'Block'} ${blockingPrs.length}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${t('home.kpiEngine')}</div><div class="kpi-value tnum" style="color:${inf ? 'var(--brand)' : 'var(--text-primary)'};">${inf ? 1 : 0} / ${qLen}</div><div class="kpi-sub">${t('home.kpiEngineSub')}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${t('home.kpiRelease')}</div><div class="kpi-value tnum" style="color:${rgSum.activeRuns ? 'var(--brand)' : (prodPrs.length ? 'var(--red)' : 'var(--text-primary)')};">${rgSum.activeRuns || 0} / ${prodPrs.length}</div><div class="kpi-sub">${t('home.kpiReleaseSub')}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${t('home.kpiHealth')}</div><div class="kpi-value tnum" style="font-size:21px;">${rgSum.verified || 0} / ${rgSum.verifyWarn || 0} / ${rgSum.deployFailed || 0}</div><div class="kpi-sub">${t('home.kpiHealthSub')}</div></div>
  `;

  const actionBadge = $('#homeActionBadge');
  actionBadge.textContent = `${actions.length}`;
  actionBadge.className = `badge tnum ${actions.some((a) => a.priority === 'p0') ? 'badge-red' : (actions.length ? 'badge-amber' : 'badge-green')}`;

  const actionList = $('#homeActionList');
  if (!actions.length) {
    actionList.innerHTML = `<div class="home-action-item is-ok"><div><div class="home-action-title"><span class="badge badge-green">${t('home.allClear')}</span></div><div class="home-action-sub">${t('home.allClearSub')}</div></div></div>`;
  } else {
    actionList.innerHTML = actions.map((item, idx) => `
      <div class="home-action-item is-${item.priority}">
        <div style="min-width:0;flex:1;">
          <div class="home-action-title"><span class="badge ${item.priority === 'p0' ? 'badge-red' : 'badge-amber'}">${esc(item.tag)}</span><span>${esc(item.title)}</span></div>
          <div class="home-action-sub">${esc(item.sub)}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${item.buttons.map((b, bi) => `<button type="button" class="btn btn-sm ${b.cls}" data-home-act="${idx}:${bi}">${esc(b.label)}</button>`).join('')}
        </div>
      </div>`).join('');
    $$('[data-home-act]', actionList).forEach((btn) => {
      btn.addEventListener('click', () => {
        const [ii, bi] = btn.dataset.homeAct.split(':').map(Number);
        const act = actions[ii]?.buttons?.[bi];
        if (!act) return;
        if (act.kind === 'openRule') switchView('release', { highlightRuleId: act.ruleId });
        else if (act.kind === 'openRun') { switchView('release'); focusReleaseRun(act.approvalId); }
        else if (act.kind === 'openPr') openPrInInbox(act.repo, act.pr, act.reportFile || '');
      });
    });
  }

  const codeParts = [];
  if (inf) {
    codeParts.push(`<div class="home-feed-lbl">${state.lang === 'zh' ? '正在执行' : 'In Flight'}</div>`);
    codeParts.push(`<button type="button" class="home-feed-row" data-home-live="1"><div style="min-width:0;"><div style="font-weight:660;"><span class="pulse-dot" style="color:var(--brand);margin-right:6px;"></span>${esc(shortRepo(inf.repo))}#${esc(inf.pr)} ${esc(inf.title || '')}</div><div style="font-size:11px;color:var(--text-tertiary);margin-top:2px;">${esc(inf.stage || 'reviewing')}</div></div><span class="badge badge-blue">${t('live.runningBadge')}</span></button>`);
  }
  codeParts.push(`<div class="home-feed-lbl">${state.lang === 'zh' ? '最近审阅流水' : 'Recent PR Reviews'}</div>`);
  const recent = (dash.history || []).slice(0, 5);
  codeParts.push(...recent.map((h, i) => `<button type="button" class="home-feed-row" data-home-hist="${i}"><div style="min-width:0;overflow:hidden;"><div style="font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(shortRepo(h.repo))}#${esc(h.pr)} ${esc(h.title || '')}</div><div style="font-size:11px;color:var(--text-tertiary);margin-top:2px;" class="tnum">${esc(fmtTime(h.finished_at || h.started_at))} · B${h.counts?.blocker || 0}/H${h.counts?.high || 0}/M${h.counts?.medium || 0}/L${h.counts?.low || 0}</div></div>${verdictBadge(h.verdict, h.status)}</button>`));
  const codeFeed = $('#homeCodeFeed');
  codeFeed.innerHTML = codeParts.join('');
  $$('[data-home-live]', codeFeed).forEach((b) => b.addEventListener('click', () => switchView('live')));
  $$('[data-home-hist]', codeFeed).forEach((b) => b.addEventListener('click', () => {
    const h = recent[Number(b.dataset.homeHist)];
    if (h) openPrInInbox(h.repo, Number(h.pr), h.report_file || '');
  }));

  const relParts = [`<div class="home-feed-lbl">${state.lang === 'zh' ? '受保护生产规则' : 'Production Rules'}</div>`];
  for (const rule of rg.rules || []) {
    const pf = (rg.latestPreflights || {})[rule.id] || null;
    const mPr = prodPrs.find((p) => p.production_impact?.ruleId === rule.id);
    relParts.push(`<button type="button" class="home-feed-row" data-home-rule="${esc(rule.id)}"><div style="min-width:0;"><div style="font-weight:650;">${esc(rule.name || rule.id)}</div><div style="font-size:11px;color:var(--text-tertiary);margin-top:2px;"><code>${esc(shortRepo(rule.repo))}</code> · ${mPr ? `PR #${esc(mPr.number)}` : (state.lang === 'zh' ? '无待批 PR' : 'No open PR')}</div></div>${decisionBadge(pf?.decision || '')}</button>`);
  }
  relParts.push(`<div class="home-feed-lbl">${state.lang === 'zh' ? '最近 6 阶段发布执行' : 'Recent 6-Stage Runs'}</div>`);
  for (const rr of (rg.runs || []).slice(0, 4)) {
    relParts.push(`<button type="button" class="home-feed-row" data-home-run="${esc(rr.approvalId)}"><div style="min-width:0;"><div style="font-weight:650;">${esc(shortRepo(rr.repo))}${rr.prNumber ? `#${esc(rr.prNumber)}` : (rr.ref ? `@${esc(rr.ref)}` : '')} · ${esc(rr.actor || '')}</div><div style="font-size:11px;color:var(--text-tertiary);margin-top:2px;" class="tnum">${esc(fmtTime(rr.startedAt))} · ${esc(rr.target)}</div></div>${closedBadge(rr.closedStatus)}</button>`);
  }
  const relFeed = $('#homeReleaseFeed');
  relFeed.innerHTML = relParts.join('');
  $$('[data-home-rule]', relFeed).forEach((b) => b.addEventListener('click', () => switchView('release', { highlightRuleId: b.dataset.homeRule })));
  $$('[data-home-run]', relFeed).forEach((b) => b.addEventListener('click', () => { switchView('release'); focusReleaseRun(b.dataset.homeRun); }));
}

function renderInbox() {
  const all = buildInboxItems();
  const repoSel = $('#inboxRepoSelect');
  const repos = Array.from(new Set(all.map((i) => i.repo).filter(Boolean))).sort();
  repoSel.innerHTML = `<option value="all">${t('filter.allRepos')}</option>` + repos.map((r) => `<option value="${esc(r)}"${state.inboxRepo === r ? ' selected' : ''}>${esc(shortRepo(r))}</option>`).join('');

  $$('#inboxIntentSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.intent === state.inboxIntent));

  const q = state.inboxSearch.trim().toLowerCase();
  const filtered = all.filter((item) => {
    if (state.inboxRepo !== 'all' && item.repo !== state.inboxRepo) return false;
    if (q && !`${item.repo} #${item.num} ${item.title} ${item.headRef} ${item.baseRef}`.toLowerCase().includes(q)) return false;
    const v = item.latestRun?.verdict || '';
    if (state.inboxIntent === 'fix') return v === 'REQUEST_CHANGES' || Number(item.latestRun?.counts?.blocker || 0) > 0 || Number(item.latestRun?.counts?.high || 0) > 0;
    if (state.inboxIntent === 'pending') return !item.latestRun;
    if (state.inboxIntent === 'ok') return v === 'APPROVE' || v === 'COMMENT';
    return true;
  });

  if ((!state.selectedPrKey || !all.some((x) => x.key === state.selectedPrKey)) && filtered.length) {
    state.selectedPrKey = filtered[0].key;
    state.selectedReportFile = filtered[0].latestRun?.report_file || '';
  }

  const list = $('#prQueueList');
  if (!filtered.length) {
    list.innerHTML = `<div class="empty-box"><div class="empty-title">${t('inbox.emptyTitle')}</div><div class="empty-desc">${t('inbox.emptyDesc')}</div></div>`;
  } else {
    list.innerHTML = filtered.map((item) => {
      const sel = item.key === state.selectedPrKey ? ' selected' : '';
      const prodChip = item.productionImpact ? `<span class="badge badge-red" style="height:18px;font-size:9.8px;padding:0 5px;">PROD</span>` : '';
      const vBadge = item.isRunning
        ? `<span class="badge badge-blue" style="height:18px;font-size:9.8px;padding:0 6px;">${t('live.runningBadge')}</span>`
        : verdictBadge(item.latestRun?.verdict, item.latestRun?.status);
      return `<button type="button" class="pr-card${sel}" data-select-pr="${esc(item.key)}">
        <div class="pr-card-meta"><span><code>${esc(shortRepo(item.repo))}#${esc(item.num)}</code> ${prodChip}</span>${vBadge}</div>
        <div class="pr-card-title">${esc(item.title)}</div>
        <div class="pr-card-meta"><span>${esc(item.headRef)} → ${esc(item.baseRef)}</span><span class="tnum">${esc(fmtTime(item.updatedAt))}</span></div>
      </button>`;
    }).join('');
    $$('[data-select-pr]', list).forEach((b) => {
      b.addEventListener('click', () => {
        const picked = all.find((x) => x.key === b.dataset.selectPr);
        if (!picked) return;
        state.selectedPrKey = picked.key;
        state.selectedReportFile = picked.latestRun?.report_file || '';
        renderInbox();
      });
    });
  }

  const cur = all.find((x) => x.key === state.selectedPrKey) || null;
  renderWorkbench(cur);
}

function renderWorkbench(item) {
  const head = $('#wbHeader');
  const body = $('#wbBody');
  if (!item) {
    head.innerHTML = '';
    body.innerHTML = `<div class="empty-box" style="margin:auto;"><div class="empty-title">${t('inbox.selectPrompt')}</div></div>`;
    return;
  }

  const reportFile = state.selectedReportFile || item.latestRun?.report_file || '';
  const shaShort = (item.headSha || '').slice(0, 8);
  const prUrl = safeHref(item.htmlUrl);
  const prodBanner = item.productionImpact
    ? `<div class="wb-prod-banner">
        <span><strong>${t('inbox.prodImpact')}:</strong> <code>${esc(item.productionImpact.target)}</code> — ${esc(item.productionImpact.effect)}</span>
        <button type="button" class="btn btn-sm btn-danger" id="wbJumpReleaseBtn">${t('inbox.jumpRelease')}</button>
      </div>`
    : '';

  head.innerHTML = `
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;">
      <div style="min-width:0;flex:1;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px;">
          <code>${esc(item.repo)}#${esc(item.num)}</code>
          ${verdictBadge(item.latestRun?.verdict, item.latestRun?.status)}
          ${shaShort ? `<button type="button" class="sha-chip" data-copy="${esc(item.headSha)}">${esc(shaShort)}</button>` : ''}
          <span style="font-size:11.5px;color:var(--text-tertiary);">${esc(item.headRef)} → ${esc(item.baseRef)}</span>
        </div>
        <h2 style="margin:0;font-size:17px;font-weight:750;letter-spacing:-0.015em;">${esc(item.title)}</h2>
      </div>
      <div style="display:flex;gap:7px;flex-wrap:wrap;flex-shrink:0;">
        ${prUrl ? `<a class="btn btn-sm btn-secondary" href="${esc(prUrl)}" target="_blank" rel="noopener noreferrer">PR ↗</a>` : ''}
        <button class="btn btn-sm btn-secondary" id="wbDryRunBtn" type="button">${t('btn.dryRun')}</button>
        <button class="btn btn-sm btn-primary" id="wbRunBtn" type="button">${t('btn.runReview')}</button>
      </div>
    </div>
    ${prodBanner}
    <div class="wb-tabs">
      <button type="button" class="wb-tab${state.wbTab === 'overview' ? ' active' : ''}" data-wb-tab="overview">${t('inbox.tabOverview')}</button>
      <button type="button" class="wb-tab${state.wbTab === 'findings' ? ' active' : ''}" data-wb-tab="findings">${t('inbox.tabFindings')}</button>
      <button type="button" class="wb-tab${state.wbTab === 'checklist' ? ' active' : ''}" data-wb-tab="checklist">${t('inbox.tabChecklist')}</button>
      <button type="button" class="wb-tab${state.wbTab === 'markdown' ? ' active' : ''}" data-wb-tab="markdown">${t('inbox.tabMarkdown')}</button>
    </div>`;

  $$('[data-wb-tab]', head).forEach((b) => b.addEventListener('click', () => { state.wbTab = b.dataset.wbTab; renderWorkbench(item); }));
  const jumpBtn = $('#wbJumpReleaseBtn', head);
  if (jumpBtn) jumpBtn.addEventListener('click', () => switchView('release', { highlightRuleId: item.productionImpact.ruleId }));
  $('#wbDryRunBtn', head).addEventListener('click', () => triggerReviewAction({ repo: item.repo, pr: item.num, dryRun: true, mode: 'auto' }));
  $('#wbRunBtn', head).addEventListener('click', () => triggerReviewAction({ repo: item.repo, pr: item.num, dryRun: false, mode: 'auto' }));

  if (!reportFile) {
    body.innerHTML = `<div class="card" style="padding:28px;text-align:center;"><div class="empty-title">${t('inbox.noReport')}</div><div style="margin-top:12px;"><button class="btn btn-primary btn-sm" id="wbEmptyTrigger" type="button">${t('btn.dryRun')}</button></div></div>`;
    $('#wbEmptyTrigger', body).addEventListener('click', () => triggerReviewAction({ repo: item.repo, pr: item.num, dryRun: true, mode: 'auto' }));
    return;
  }

  const cached = state.reportCache.get(reportFile);
  if (!cached) {
    body.innerHTML = `<div class="card" style="padding:24px;color:var(--text-tertiary);">Loading ${esc(reportFile)}…</div>`;
    ensureReportLoaded(reportFile).then(() => {
      if (state.view === 'inbox' && state.selectedPrKey === item.key) renderWorkbench(item);
    });
    return;
  }

  const { raw, parsed } = cached;
  const c = item.latestRun?.counts || parsed.counts;

  if (state.wbTab === 'overview') {
    body.innerHTML = `
      <div class="risk-grid">
        <div class="risk-card"><div class="kpi-label">Blocker</div><div class="kpi-value tnum" style="color:var(--red);">${c.blocker || 0}</div></div>
        <div class="risk-card"><div class="kpi-label">High</div><div class="kpi-value tnum" style="color:var(--amber);">${c.high || 0}</div></div>
        <div class="risk-card"><div class="kpi-label">Medium</div><div class="kpi-value tnum" style="color:var(--blue);">${c.medium || 0}</div></div>
        <div class="risk-card"><div class="kpi-label">Low</div><div class="kpi-value tnum" style="color:var(--text-secondary);">${c.low || 0}</div></div>
      </div>
      <div class="card" style="padding:18px 20px;">
        <div class="card-head"><div class="card-title">${t('inbox.tabOverview')}</div><button class="btn btn-sm btn-secondary" id="wbCopyMdBtn" type="button">${t('btn.copy')} Markdown</button></div>
        <div class="md-body">${renderMarkdownSafe(raw)}</div>
      </div>`;
    $('#wbCopyMdBtn', body).addEventListener('click', () => copyText(raw));
  } else if (state.wbTab === 'findings') {
    if (!parsed.findings.length) {
      body.innerHTML = `<div class="card empty-box">${t('inbox.noFindings')}</div>`;
      return;
    }
    const sevCls = { B: 'badge-red', H: 'badge-amber', M: 'badge-blue', L: 'badge-gray' };
    body.innerHTML = parsed.findings.map((f) => {
      const key = `${reportFile}::${f.id}`;
      const done = state.resolvedIds.has(key);
      return `<div class="finding-card${done ? ' is-resolved' : ''}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="display:flex;align-items:center;gap:7px;">
            <input type="checkbox" data-resolve-finding="${esc(key)}" ${done ? 'checked' : ''} />
            <span class="badge ${sevCls[f.sev] || 'badge-gray'}">${esc(f.id)}</span>
            ${done ? `<span class="badge badge-green">${t('inbox.resolved')}</span>` : ''}
          </div>
        </div>
        <div class="md-body" style="font-size:12.6px;">${renderInlineMd(esc(f.text))}</div>
      </div>`;
    }).join('');
    $$('[data-resolve-finding]', body).forEach((cb) => cb.addEventListener('change', () => {
      if (cb.checked) state.resolvedIds.add(cb.dataset.resolveFinding);
      else state.resolvedIds.delete(cb.dataset.resolveFinding);
      saveLocalSets();
      renderWorkbench(item);
    }));
  } else if (state.wbTab === 'checklist') {
    if (!parsed.checklist.length) {
      body.innerHTML = `<div class="card empty-box">${t('inbox.noChecklist')}</div>`;
      return;
    }
    body.innerHTML = `<div class="card" style="padding:16px;display:flex;flex-direction:column;gap:8px;">${parsed.checklist.map((ch) => {
      const key = `${reportFile}::${ch.idx}`;
      const checked = state.checklistOverrides.has(key) ? state.checklistOverrides.get(key) : ch.done;
      return `<label class="check-item"><input type="checkbox" data-chk-key="${esc(key)}" ${checked ? 'checked' : ''} /><span style="${checked ? 'text-decoration:line-through;opacity:.65;' : ''}">${renderInlineMd(esc(ch.text))}</span></label>`;
    }).join('')}</div>`;
    $$('[data-chk-key]', body).forEach((cb) => cb.addEventListener('change', () => {
      state.checklistOverrides.set(cb.dataset.chkKey, cb.checked);
      saveLocalSets();
      renderWorkbench(item);
    }));
  } else {
    body.innerHTML = `<div class="card" style="padding:18px 20px;">
      <div class="card-head"><div class="card-title">${esc(reportFile)}</div><button class="btn btn-sm btn-secondary" id="wbCopyRawBtn" type="button">${t('btn.copy')}</button></div>
      <pre style="background:var(--bg-terminal);color:#e2e8f0;padding:14px;border-radius:10px;overflow-x:auto;font-size:12px;margin:0;white-space:pre-wrap;">${esc(raw)}</pre>
    </div>`;
    $('#wbCopyRawBtn', body).addEventListener('click', () => copyText(raw));
  }
}

function renderLiveView() {
  const dash = state.dashboard || {};
  const inf = dash.inFlight || null;
  const svc = dash.service || {};
  $('#liveSyncMeta').textContent = fmtShortTime(dash.generatedAt);

  const hero = $('#liveHeroCard');
  if (!inf) {
    const samplePr = (state.openPrs || [])[0] || { repo: 'acme/api-gateway', number: 42 };
    hero.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;">
        <div>
          <div style="font-size:16px;font-weight:750;">${t('live.idleTitle')}</div>
          <div style="font-size:12.5px;color:var(--text-tertiary);margin-top:4px;">${t('live.idleDesc')}</div>
        </div>
        <button class="btn btn-primary btn-sm" id="liveSampleBtn" type="button">${t('live.sampleBtn')} (${esc(shortRepo(samplePr.repo))}#${esc(samplePr.number)})</button>
      </div>`;
    $('#liveSampleBtn', hero).addEventListener('click', () => triggerReviewAction({ repo: samplePr.repo, pr: Number(samplePr.number), dryRun: true, mode: 'auto' }));
  } else {
    const elapsedMs = inf.startedAt ? Math.max(0, Date.now() - Date.parse(inf.startedAt)) : 0;
    const budgetMs = (inf.timeoutSeconds || svc.timeoutSeconds || 600) * 1000;
    const pct = Math.min(100, (elapsedMs / budgetMs) * 100);
    const circ = 2 * Math.PI * 28;
    const curIdx = REVIEW_STAGES.findIndex((s) => s.key === inf.stage);
    const stepsHtml = REVIEW_STAGES.map((st, idx) => {
      const cls = idx < curIdx ? 'done' : (idx === curIdx ? 'active' : '');
      const lbl = state.lang === 'zh' ? st.zh : st.en;
      return `<div class="step-node ${cls}">${idx + 1}. ${esc(lbl)}</div>`;
    }).join('');
    const evs = (inf.events || []).map((ev) => `<div><span style="color:#64748b;">${esc(fmtShortTime(ev.ts))}</span> ${esc(ev.message)}</div>`).join('');
    hero.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:14px;min-width:0;">
          <svg width="68" height="68" viewBox="0 0 68 68" style="flex-shrink:0;">
            <circle cx="34" cy="34" r="28" fill="none" stroke="var(--border-strong)" stroke-width="5"/>
            <circle id="liveHeroArc" cx="34" cy="34" r="28" fill="none" stroke="var(--brand)" stroke-width="5" stroke-linecap="round" transform="rotate(-90 34 34)" stroke-dasharray="${((pct / 100) * circ).toFixed(1)} ${circ.toFixed(1)}"/>
            <text x="34" y="38" text-anchor="middle" fill="var(--text-primary)" font-size="11" font-weight="700" id="liveHeroPct">${pct.toFixed(0)}%</text>
          </svg>
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;"><span class="badge badge-blue">${esc(inf.reviewMode || 'full')}</span><strong>${esc(inf.repo)}#${esc(inf.pr)}</strong></div>
            <div style="font-size:13.5px;font-weight:660;margin-top:3px;">${esc(inf.title || '')}</div>
          </div>
        </div>
        <div style="text-align:right;" class="tnum">
          <div style="font-size:22px;font-weight:760;" id="liveHeroTimer">${fmtMmSs(elapsedMs)}</div>
          <div style="font-size:11px;color:var(--text-tertiary);">Turns: ${inf.llmTurns || 0} · Workers: ${inf.activeWorkers || 1}/${inf.totalWorkers || 1}</div>
        </div>
      </div>
      <div class="steps-track">${stepsHtml}</div>
      <div class="terminal-log">${evs || '<div style="color:#64748b;">Waiting for events…</div>'}</div>`;
  }

  const queue = dash.queue || [];
  $('#queueCountBadge').textContent = String(queue.length);
  $('#queueListWrap').innerHTML = queue.length
    ? queue.map((q) => `<div class="home-feed-row" style="cursor:default;"><span><strong>${esc(shortRepo(q.repo))}#${esc(q.pr)}</strong> ${esc(q.title || '')}</span><span class="badge badge-blue">${esc(q.reviewMode || 'full')}</span></div>`).join('')
    : `<div style="font-size:12.5px;color:var(--text-tertiary);">${t('live.queueEmpty')}</div>`;

  $('#policyKvWrap').innerHTML = [
    ['Runner', svc.runnerType || '—'],
    ['Model', svc.model || '—'],
    ['Timeout Budget', `${svc.timeoutSeconds || 600}s`],
    ['Commit Status Gate', svc.commitStatusContext || 'Review Gate'],
    ['Auto PR Comment', String(Boolean(svc.autoPostPrComment))],
    ['Auto Request Changes', String(Boolean(svc.autoRequestChanges))],
    ['Review Draft PRs', String(Boolean(svc.reviewDraftPrs))],
  ].map(([k, v]) => `<div class="policy-kv"><span style="color:var(--text-secondary);">${esc(k)}</span><code style="font-size:11.6px;">${esc(v)}</code></div>`).join('');
}

function renderInsights() {
  const stats = state.dashboard?.stats || {};
  const vc = stats.verdictCounts || {};
  const st = stats.severityTotals || {};
  const totalV = (vc.APPROVE || 0) + (vc.COMMENT || 0) + (vc.REQUEST_CHANGES || 0);
  const seg = (n, color) => totalV ? `<span style="width:${((n / totalV) * 100).toFixed(1)}%;background:${color};"></span>` : '';
  const zh = state.lang === 'zh';

  $('#kpiGrid').innerHTML = `
    <div class="card kpi-card"><div class="kpi-label">${zh ? '累计审阅次数' : 'Total Reviews'}</div><div class="kpi-value tnum">${stats.totalRuns || 0}</div><div class="kpi-sub">Live ${stats.realRuns || 0} · Dry ${stats.dryRuns || 0}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${zh ? '审阅成功率' : 'Success Rate'}</div><div class="kpi-value tnum">${stats.successRate ?? '—'}${stats.successRate !== undefined ? '%' : ''}</div><div class="kpi-sub">OK ${stats.completedRuns || 0} · Fail ${stats.failedRuns || 0}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${zh ? '平均耗时' : 'Avg Duration'}</div><div class="kpi-value tnum">${fmtDur(stats.avgDurationMs)}</div><div class="kpi-sub">P90: ${fmtDur(stats.p90DurationMs)}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${zh ? '累计发现问题' : 'Total Findings'}</div><div class="kpi-value tnum">${(st.blocker || 0) + (st.high || 0) + (st.medium || 0) + (st.low || 0)}</div><div class="kpi-sub">B:${st.blocker || 0} H:${st.high || 0} M:${st.medium || 0} L:${st.low || 0}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${zh ? '结论分布' : 'Verdicts'}</div><div class="mini-bar">${seg(vc.APPROVE || 0, 'var(--green)')}${seg(vc.COMMENT || 0, 'var(--blue)')}${seg(vc.REQUEST_CHANGES || 0, 'var(--red)')}</div><div class="kpi-sub">A:${vc.APPROVE || 0} C:${vc.COMMENT || 0} R:${vc.REQUEST_CHANGES || 0}</div></div>
  `;

  const trend = stats.dailyTrend || [];
  const svg = $('#trendSvg');
  const tip = $('#trendTooltip');
  const W = 820; const H = 220; const padL = 36; const padR = 20; const padT = 18; const padB = 34;
  const maxVal = Math.max(1, ...trend.map((d) => Math.max(d.runs || 0, d.riskHits || 0)));
  const xStep = trend.length > 1 ? (W - padL - padR) / (trend.length - 1) : 0;
  const yAt = (v) => H - padB - ((v / maxVal) * (H - padT - padB));
  const barW = Math.min(26, Math.max(10, xStep * 0.42));
  const linePts = trend.map((d, i) => `${(padL + i * xStep).toFixed(1)},${yAt(d.riskHits || 0).toFixed(1)}`).join(' ');

  svg.innerHTML = [
    ...[0, 0.5, 1].map((r) => {
      const y = yAt(maxVal * r).toFixed(1);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border-strong)" stroke-dasharray="3 4"/><text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="10.5" fill="var(--text-tertiary)">${Math.round(maxVal * r)}</text>`;
    }),
    ...trend.map((d, i) => {
      const cx = padL + i * xStep;
      const by = yAt(d.runs || 0);
      const bh = Math.max(2, H - padB - by);
      return `<rect data-ti="${i}" x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="var(--brand)" opacity="0.72" style="cursor:pointer;"/>`
        + (i % 2 === 0 || trend.length <= 7 ? `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="10.5" fill="var(--text-tertiary)">${esc(String(d.date || '').slice(5))}</text>` : '');
    }),
    trend.length > 1 ? `<polyline fill="none" stroke="var(--red)" stroke-width="2.4" stroke-linejoin="round" points="${linePts}"/>` : '',
    ...trend.map((d, i) => `<circle cx="${(padL + i * xStep).toFixed(1)}" cy="${yAt(d.riskHits || 0).toFixed(1)}" r="3.6" fill="var(--red)"/>`),
  ].join('');

  $$('[data-ti]', svg).forEach((el) => {
    el.addEventListener('mouseenter', () => {
      const d = trend[Number(el.dataset.ti)];
      if (!d) return;
      tip.innerHTML = `<strong>${esc(d.date)}</strong><div style="margin-top:3px;">Runs: <b>${d.runs || 0}</b> · Risks: <b style="color:var(--red);">${d.riskHits || 0}</b></div>`;
      tip.style.left = `${(Number(el.getAttribute('x')) / W) * 100}%`;
      tip.style.top = `${(Number(el.getAttribute('y')) / H) * 100}%`;
      tip.classList.add('visible');
    });
    el.addEventListener('mouseleave', () => tip.classList.remove('visible'));
  });

  const repos = stats.byRepo || [];
  $('#repoHealthGrid').innerHTML = repos.map((r) => `
    <button type="button" class="card repo-health-card" data-jump-repo="${esc(r.repo)}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong style="font-size:13.5px;">${esc(shortRepo(r.repo))}</strong>
        <span class="badge badge-blue tnum">${r.runs || 0}</span>
      </div>
      <div style="font-size:11.5px;color:var(--text-tertiary);">Avg ${fmtDur(r.avgDurationMs)} · ${fmtTime(r.lastAt)}</div>
      ${bhmlGrid(r.counts)}
    </button>`).join('');
  $$('[data-jump-repo]', $('#repoHealthGrid')).forEach((b) => b.addEventListener('click', () => {
    state.inboxRepo = b.dataset.jumpRepo;
    state.inboxIntent = 'all';
    switchView('inbox');
  }));
}

function renderLedger() {
  const history = state.dashboard?.history || [];
  const repoSel = $('#ledgerRepo');
  const repos = Array.from(new Set(history.map((h) => h.repo).filter(Boolean))).sort();
  repoSel.innerHTML = `<option value="all">${t('filter.allRepos')}</option>` + repos.map((r) => `<option value="${esc(r)}"${state.ledgerRepo === r ? ' selected' : ''}>${esc(shortRepo(r))}</option>`).join('');

  const q = state.ledgerSearch.trim().toLowerCase();
  const rows = history.filter((h) => {
    if (state.ledgerRepo !== 'all' && h.repo !== state.ledgerRepo) return false;
    if (state.ledgerVerdict === 'FAILED' && h.status !== 'failed') return false;
    if (state.ledgerVerdict !== 'all' && state.ledgerVerdict !== 'FAILED' && h.verdict !== state.ledgerVerdict) return false;
    if (q && !`${h.repo} #${h.pr} ${h.title} ${h.head_sha} ${h.source}`.toLowerCase().includes(q)) return false;
    return true;
  });

  if (state.ledgerSort === 'duration') rows.sort((a, b) => Number(b.duration_ms || 0) - Number(a.duration_ms || 0));
  else if (state.ledgerSort === 'findings') {
    const sum = (c) => (c?.blocker || 0) + (c?.high || 0) + (c?.medium || 0) + (c?.low || 0);
    rows.sort((a, b) => sum(b.counts) - sum(a.counts));
  }

  $('#ledgerCountBadge').textContent = String(rows.length);
  const tbody = $('#ledgerTbody');
  const empty = $('#ledgerEmpty');
  if (!rows.length) { tbody.innerHTML = ''; empty.style.display = 'flex'; return; }
  empty.style.display = 'none';
  tbody.innerHTML = rows.map((h, i) => `
    <tr class="clickable" data-ledger-idx="${i}">
      <td class="tnum" style="white-space:nowrap;color:var(--text-tertiary);">${esc(fmtTime(h.finished_at || h.started_at))}</td>
      <td><strong>${esc(shortRepo(h.repo))}#${esc(h.pr)}</strong><div style="font-size:11px;color:var(--text-tertiary);max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(h.title || '')}</div></td>
      <td><span class="sha-chip">${esc((h.head_sha || '').slice(0, 8))}</span></td>
      <td><span class="badge badge-gray">${esc(h.source || '—')}${h.dry_run ? ' · dry' : ''}</span></td>
      <td>${verdictBadge(h.verdict, h.status)}</td>
      <td>${bhmlGrid(h.counts)}</td>
      <td class="tnum" style="text-align:right;">${esc(fmtDur(h.duration_ms))}</td>
      <td style="text-align:right;"><span class="btn btn-sm btn-subtle">${state.lang === 'zh' ? '查看' : 'Open'} →</span></td>
    </tr>`).join('');
  $$('[data-ledger-idx]', tbody).forEach((tr) => tr.addEventListener('click', () => {
    const h = rows[Number(tr.dataset.ledgerIdx)];
    if (h) openPrInInbox(h.repo, Number(h.pr), h.report_file || '');
  }));
}

function renderReleasePipeline(rg) {
  const host = $('#rgPipelineHost');
  const runs = rg?.runs || [];
  if (!runs.length) {
    host.innerHTML = `<div class="rg-pipeline-card"><div style="color:var(--text-tertiary);font-size:12.5px;">${t('rg.subtitle')}</div></div>`;
    return;
  }
  let selected = runs.find((r) => r.approvalId === state.selectedReleaseRunId);
  if (!selected) {
    selected = runs.find((r) => r.closedStatus === 'running') || runs[0];
    state.selectedReleaseRunId = selected.approvalId;
  }
  const cls = selected.closedStatus === 'running' ? 'is-running'
    : selected.closedStatus === 'verified' ? 'is-verified'
      : selected.closedStatus === 'verify_warn' ? 'is-warn'
        : (selected.closedStatus === 'deploy_failed' || selected.closedStatus === 'merge_failed') ? 'is-fail' : '';

  const tabs = runs.slice(0, 6).map((r) => {
    const icon = r.closedStatus === 'verified' ? '✅' : (r.closedStatus === 'verify_warn' ? '⚠️' : (r.closedStatus === 'running' ? '⏳' : '•'));
    return `<button type="button" class="rg-run-tab${r.approvalId === selected.approvalId ? ' active' : ''}" data-rg-select-run="${esc(r.approvalId)}">${icon} ${esc(shortRepo(r.repo))}${r.prNumber ? `#${esc(r.prNumber)}` : (r.ref ? `@${esc(r.ref)}` : '')}</button>`;
  }).join('');

  const stagesHtml = (selected.stages || []).map((st, idx) => `
    <div class="rg-step is-${esc(st.status || 'pending')}">
      <div class="rg-step-top"><span>0${idx + 1} ${esc(st.label)}</span>${stageBadge(st.status)}</div>
      <div class="rg-step-summary">${esc(st.summary || '')}</div>
    </div>`).join('');

  const jobs = selected.jobs || [];
  const jobsHtml = jobs.length
    ? jobs.map((j) => {
        const steps = Array.isArray(j.steps) ? j.steps : [];
        const stepsHtml = steps.length
          ? `<div class="rg-step-pills">${steps.map((st) => {
              const sCls = st.status === 'completed'
                ? (st.conclusion === 'success' ? 'is-ok' : (st.conclusion === 'skipped' ? 'is-skip' : 'is-fail'))
                : (st.status === 'in_progress' ? 'is-run' : '');
              const icon = st.status === 'completed'
                ? (st.conclusion === 'success' ? '✓' : (st.conclusion === 'skipped' ? '–' : '✗'))
                : (st.status === 'in_progress' ? '●' : '○');
              return `<span class="rg-step-pill ${sCls}" title="${esc(st.name)} (${esc(st.conclusion || st.status)})">${icon} ${esc(st.name)}</span>`;
            }).join('')}</div>`
          : '';
        const jobHref = safeHref(j.url);
        const stNorm = j.status === 'success' ? 'pass'
          : (j.status === 'failure' || j.status === 'failed' || j.status === 'cancelled' || j.status === 'timed_out' ? 'fail'
            : (j.status === 'running' || j.status === 'in_progress' || j.status === 'queued' ? 'running' : 'skipped'));
        return `<div class="rg-job-row" style="flex-direction:column;align-items:stretch;gap:7px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="min-width:0;"><strong>${esc(j.name)}</strong><div style="font-size:11px;color:var(--text-tertiary);"><code>${esc(j.workflowId)}</code> · #${esc(j.runNumber)} · ${esc(fmtDur(j.durationMs))}</div></div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${stageBadge(stNorm)}
              <button class="btn btn-sm btn-subtle" type="button" data-rg-job-log="${esc(j.id)}" data-rg-job-run="${esc(selected.approvalId)}" data-rg-job-name="${esc(j.name)}">${t('rg.viewLog')}</button>
              ${jobHref ? `<a class="btn btn-sm btn-subtle" href="${esc(jobHref)}" target="_blank" rel="noopener noreferrer">↗</a>` : ''}
            </div>
          </div>
          ${stepsHtml}
        </div>`;
      }).join('')
    : `<div style="font-size:12px;color:var(--text-tertiary);">—</div>`;

  const verifies = selected.verifyResults || [];
  const verifiesHtml = verifies.length
    ? verifies.map((v) => `<div class="rg-verify-row is-${esc(v.status)}"><div><strong>${esc(v.name)}</strong><div style="font-size:11px;color:var(--text-tertiary);"><code>${esc(v.url)}</code></div><div style="font-size:11.5px;margin-top:2px;">${esc(v.summary || '')}</div></div><div style="text-align:right;flex-shrink:0;">${checkStatusBadge(v.status)}<div style="font-size:10.5px;color:var(--text-tertiary);margin-top:2px;">${v.httpStatus ? `HTTP ${esc(v.httpStatus)}` : 'ERR'}</div></div></div>`).join('')
    : `<div style="font-size:12px;color:var(--text-tertiary);">—</div>`;

  const events = selected.events || [];
  const eventsHtml = events.map((ev) => `<div class="rg-event-line is-${esc(ev.level || 'info')}"><span class="rg-event-ts">${esc(fmtShortTime(ev.ts))}</span><span class="rg-event-stage">[${esc(ev.stage)}]</span><span class="rg-event-msg">${esc(ev.message)}</span></div>`).join('');
  const wfHref = safeHref(selected.workflowRun?.htmlUrl);
  const canSync = selected.action === 'approve_and_execute' && !selected.dryRun && selected.closedStatus !== 'rejected' && selected.closedStatus !== 'merge_failed';

  host.innerHTML = `
    <div>
      <div class="rg-run-tabs">${tabs}</div>
      <div class="rg-pipeline-card ${cls}">
        <div class="card-head" style="margin-bottom:0;">
          <div>
            <div style="font-size:15.5px;font-weight:750;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">${esc(selected.ruleName || selected.ruleId)} ${closedBadge(selected.closedStatus)}</div>
            <div style="font-size:11.6px;color:var(--text-tertiary);margin-top:3px;"><code>${esc(selected.repo)}${selected.prNumber ? `#${esc(selected.prNumber)}` : (selected.ref ? `@${esc(selected.ref)}` : '')}</code> → <code>${esc(selected.target)}</code> · ${esc(selected.actor)}</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${wfHref ? `<a class="btn btn-sm btn-secondary" href="${esc(wfHref)}" target="_blank" rel="noopener noreferrer">Run #${esc(selected.workflowRun.runNumber)} ↗</a>` : ''}
            ${canSync ? `<button class="btn btn-sm btn-secondary" type="button" data-rg-sync="${esc(selected.approvalId)}">${t('rg.syncBtn')}</button>` : ''}
          </div>
        </div>
        <div class="rg-stepper">${stagesHtml}</div>
        <div class="rg-pipe-split">
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div class="rg-sub-panel"><div style="font-size:12px;font-weight:700;">${t('rg.jobsTitle')} (${jobs.length})</div>${jobsHtml}</div>
            <div class="rg-sub-panel"><div style="font-size:12px;font-weight:700;">${t('rg.verifyTitle')} (${verifies.length})</div>${verifiesHtml}</div>
          </div>
          <div class="rg-sub-panel"><div style="font-size:12px;font-weight:700;">${t('rg.eventsTitle')} (${events.length})</div><div class="rg-events-log">${eventsHtml}</div></div>
        </div>
      </div>
    </div>`;

  $$('[data-rg-select-run]', host).forEach((b) => b.addEventListener('click', () => {
    state.selectedReleaseRunId = b.dataset.rgSelectRun;
    renderReleasePipeline(rg);
  }));
  $$('[data-rg-job-log]', host).forEach((b) => b.addEventListener('click', () => {
    openJobLogModal(b.dataset.rgJobRun, b.dataset.rgJobLog, b.dataset.rgJobName);
  }));
  const syncBtn = $('[data-rg-sync]', host);
  if (syncBtn) syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    try {
      const resp = await fetch('/api/v1/release/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId: syncBtn.dataset.rgSync }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      await refreshDashboard();
      toast(state.lang === 'zh' ? '已同步 6 阶段闭环状态' : 'Synced 6-stage run');
    } catch (err) {
      toast(err.message, true);
    } finally {
      syncBtn.disabled = false;
    }
  });
}

function renderReleaseView() {
  const rg = state.dashboard?.releaseGate || { rules: [], runs: [], latestPreflights: {}, recentApprovals: [], summary: {} };
  const s = rg.summary || {};
  const prodPrs = (state.openPrs || []).filter((p) => Boolean(p.production_impact));
  const runsByApproval = new Map((rg.runs || []).map((r) => [r.approvalId, r]));

  $('#releaseTokenBadge').hidden = !rg.approvalTokenRequired;
  $('#rgKpiGrid').innerHTML = `
    <div class="card kpi-card"><div class="kpi-label">${state.lang === 'zh' ? '生产保护规则' : 'Production Rules'}</div><div class="kpi-value tnum">${s.rulesCount || 0}</div><div class="kpi-sub">${esc(rg.policyPath ? rg.policyPath.split('/').pop() : 'release-gate.json')}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${state.lang === 'zh' ? '待批生产 PR' : 'Open Prod PRs'}</div><div class="kpi-value tnum" style="color:${prodPrs.length ? 'var(--red)' : 'var(--text-primary)'};">${prodPrs.length}</div><div class="kpi-sub">${t('home.kpiReleaseSub')}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${t('home.kpiHealth')}</div><div class="kpi-value tnum" style="font-size:21px;">${s.verified || 0} / ${s.verifyWarn || 0} / ${s.deployFailed || 0}</div><div class="kpi-sub">${t('home.kpiHealthSub')}</div></div>
    <div class="card kpi-card"><div class="kpi-label">${state.lang === 'zh' ? '审计台账记录' : 'Audit Ledger'}</div><div class="kpi-value tnum">${s.totalApprovals || 0}</div><div class="kpi-sub">Append-only JSONL</div></div>
  `;

  renderReleasePipeline(rg);
  $('#rgRulesCountBadge').textContent = String((rg.rules || []).length);

  const grid = $('#releaseRulesGrid');
  grid.innerHTML = (rg.rules || []).map((rule) => {
    const pf = (rg.latestPreflights || {})[rule.id] || null;
    const livePf = state.livePreflights[rule.id] || null;
    const mPr = prodPrs.find((p) => p.production_impact?.ruleId === rule.id) || null;
    const lastRun = (rg.runs || []).find((r) => r.ruleId === rule.id) || null;
    const baseForgejo = (state.dashboard?.service?.forgejoPublicBaseUrl || '').replace(/\/+$/, '');
    const gitProvider = state.dashboard?.service?.gitProvider || 'forgejo';
    const compareSeg = gitProvider === 'gitlab' ? '/-/compare/' : '/compare/';
    const compareUrl = rule.sourceBranch && rule.branch && baseForgejo
      ? `${baseForgejo}/${rule.repo}${compareSeg}${encodeURIComponent(rule.branch)}...${encodeURIComponent(rule.sourceBranch)}`
      : '';
    const prStrip = mPr
      ? `<div class="rg-pr-strip"><span>PR: <strong>${esc(shortRepo(mPr.repo))}#${esc(mPr.number)}</strong> ${esc(mPr.title || '')}</span></div>`
      : `<div class="rg-pr-strip" style="color:var(--text-tertiary);"><span>${t('rg.noOpenPr')} <code>${esc(rule.branch || 'main')}</code></span>${compareUrl ? `<a href="${esc(safeHref(compareUrl))}" target="_blank" rel="noopener noreferrer" style="color:var(--brand);font-weight:600;">${t('rg.createPr')} ↗</a>` : ''}</div>`;
    const liveHtml = livePf
      ? `<div class="rg-live-preflight"><strong>Live (${livePf.completedProbes}/${livePf.totalProbes})</strong>${(livePf.steps || []).map((st) => `<div style="display:flex;justify-content:space-between;gap:8px;"><span>${esc(st.name)}</span>${stageBadge(st.status)}</div>`).join('')}</div>`
      : '';
    const checksHtml = liveHtml || (pf?.checks?.length
      ? pf.checks.map((c) => `<div class="rg-check-item"><div style="display:flex;justify-content:space-between;gap:8px;"><strong>${esc(c.name)}</strong>${checkStatusBadge(c.status)}</div><div style="color:var(--text-secondary);margin-top:2px;">${esc(c.summary || '')}</div></div>`).join('')
      : `<div style="font-size:12px;color:var(--text-tertiary);">${t('rg.noPreflight')}</div>`);
    return `
      <article class="rg-card${state.highlightRuleId === rule.id ? ' rg-highlight' : ''}" data-rg-card="${esc(rule.id)}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
          <div>
            <div style="font-size:15px;font-weight:750;">${esc(rule.name || rule.id)}</div>
            <div style="font-size:11.4px;color:var(--text-tertiary);margin-top:2px;"><code>${esc(rule.repo)}</code> → <code>${esc(rule.target)}</code></div>
          </div>
          ${decisionBadge(pf?.decision || '')}
        </div>
        <div class="rg-effect">${esc(rule.effect || '')}</div>
        ${prStrip}
        <div style="display:flex;flex-direction:column;gap:6px;">${checksHtml}</div>
        <div style="margin-top:auto;padding-top:6px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div>${lastRun ? `<button type="button" style="background:none;border:0;padding:0;" data-rg-focus="${esc(lastRun.approvalId)}">${closedBadge(lastRun.closedStatus)}</button>` : ''}</div>
          <div style="display:flex;gap:7px;">
            <button class="btn btn-sm btn-secondary" type="button" data-rg-pf="${esc(rule.id)}" data-rg-pr="${mPr ? esc(mPr.number) : ''}">${t('rg.preflightBtn')}</button>
            <button class="btn btn-sm ${mPr ? 'btn-danger' : 'btn-secondary'}" type="button" data-rg-app="${esc(rule.id)}" data-rg-pr="${mPr ? esc(mPr.number) : ''}" data-rg-ref="${esc(mPr?.base_ref || rule.branch || 'main')}">${mPr ? t('rg.approveExecBtn') : t('rg.approveAckBtn')}</button>
          </div>
        </div>
      </article>`;
  }).join('');

  $$('[data-rg-focus]', grid).forEach((b) => b.addEventListener('click', () => focusReleaseRun(b.dataset.rgFocus)));
  $$('[data-rg-pf]', grid).forEach((btn) => btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = t('rg.preflightRunning');
    try {
      const resp = await fetch('/api/v1/release/preflight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ruleId: btn.dataset.rgPf, prNumber: btn.dataset.rgPr ? Number(btn.dataset.rgPr) : null, evaluatedBy: 'dashboard' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      delete state.livePreflights[btn.dataset.rgPf];
      await refreshDashboard();
      toast(`Preflight: ${data.decision}`);
    } catch (err) {
      delete state.livePreflights[btn.dataset.rgPf];
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = t('rg.preflightBtn');
    }
  }));
  $$('[data-rg-app]', grid).forEach((b) => b.addEventListener('click', () => openReleaseModal(b.dataset.rgApp, b.dataset.rgPr || '', b.dataset.rgRef || 'main')));

  const approvals = rg.recentApprovals || [];
  $('#rgAuditCountBadge').textContent = String(approvals.length);
  const tbody = $('#releaseAuditTbody');
  const empty = $('#rgAuditEmpty');
  if (!approvals.length) { tbody.innerHTML = ''; empty.style.display = 'flex'; return; }
  empty.style.display = 'none';
  tbody.innerHTML = approvals.map((a) => {
    const matched = runsByApproval.get(a.approvalId);
    const badge = matched ? closedBadge(matched.closedStatus) : `<span class="badge badge-gray">${esc(a.executionStatus)}</span>`;
    return `<tr class="clickable" data-audit-run="${esc(a.approvalId)}">
      <td class="tnum" style="white-space:nowrap;color:var(--text-tertiary);">${esc(fmtTime(a.recordedAt))}</td>
      <td><strong>${esc(a.ruleId)}</strong><div style="font-size:11px;color:var(--text-tertiary);"><code>${esc(a.target)}</code></div></td>
      <td><code>${esc(shortRepo(a.repo))}${a.prNumber ? `#${esc(a.prNumber)}` : (a.ref ? `@${esc(a.ref)}` : '')}</code></td>
      <td>${decisionBadge(a.decisionAtApproval)}</td>
      <td>${badge}</td>
      <td>${esc(a.actor)}</td>
      <td><div>${esc(a.reason)}</div><div style="font-size:11px;color:var(--text-tertiary);margin-top:2px;">${esc(a.executionDetail || '')}</div></td>
    </tr>`;
  }).join('');
  $$('[data-audit-run]', tbody).forEach((tr) => tr.addEventListener('click', () => focusReleaseRun(tr.dataset.auditRun)));
}

function renderJobLogLines(excerpt, errorLineSet) {
  if (!excerpt) return `<div style="padding:18px;color:#94a3b8;font-size:12px;">${t('rg.logUnavailable')}</div>`;
  const lines = String(excerpt).split(/\r?\n/);
  return lines.map((line, i) => {
    const lineNo = i + 1;
    let cls = '';
    if (errorLineSet.has(lineNo) || line.includes('##[error]')) cls = 'is-err';
    else if (line.includes('##[warning]')) cls = 'is-warn';
    else if (line.includes('##[group]') || line.includes('##[endgroup]')) cls = 'is-group';
    return `<div class="job-log-line ${cls}" data-log-line="${lineNo}"><span class="job-log-ln">${lineNo}</span><span class="job-log-txt">${esc(line)}</span></div>`;
  }).join('');
}

async function openJobLogModal(approvalId, jobId, jobName) {
  const modal = $('#jobLogModal');
  const body = $('#jobLogBody');
  const noteEl = $('#jobLogNote');
  const metaEl = $('#jobLogMeta');
  const badgesEl = $('#jobLogBadges');
  const jumpBtn = $('#jobLogJumpErrBtn');
  const copyBtn = $('#jobLogCopyBtn');
  const extLink = $('#jobLogExtLink');
  if (!modal) return;

  $('#jobLogTitle').textContent = `${t('rg.logTitle')}: ${jobName || `#${jobId}`}`;
  metaEl.textContent = `${approvalId} · Job #${jobId}`;
  badgesEl.innerHTML = '';
  noteEl.hidden = true;
  jumpBtn.hidden = true;
  extLink.hidden = true;
  copyBtn.dataset.copy = '';
  body.innerHTML = '<div style="padding:18px;color:#94a3b8;font-size:12px;">Loading log…</div>';
  modal.classList.add('open');

  try {
    const resp = await fetch(`/api/v1/release/runs/${encodeURIComponent(approvalId)}/jobs/${encodeURIComponent(jobId)}/log`);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    const errLines = Array.isArray(data.errorLines) ? data.errorLines : [];
    const errSet = new Set(errLines);
    metaEl.textContent = `${data.provider || 'git'} · Job #${data.jobId} · ${data.totalLines || 0} lines${data.truncated ? ' (truncated)' : ''}`;
    const stNorm = data.status === 'success' ? 'pass' : (data.status === 'failure' || data.status === 'failed' ? 'fail' : 'skipped');
    badgesEl.innerHTML = `${stageBadge(stNorm)}${errLines.length ? `<span class="badge badge-red tnum">${errLines.length} error line(s)</span>` : ''}${data.truncated ? '<span class="badge badge-amber">truncated</span>' : ''}`;
    const href = safeHref(data.htmlUrl);
    if (href) { extLink.href = href; extLink.hidden = false; }
    if (data.note) { noteEl.textContent = data.note; noteEl.hidden = false; }
    if (data.available && data.excerpt) {
      copyBtn.dataset.copy = data.excerpt;
      body.innerHTML = renderJobLogLines(data.excerpt, errSet);
      if (errLines.length > 0) {
        jumpBtn.hidden = false;
        jumpBtn.onclick = () => {
          const target = $(`[data-log-line="${errLines[0]}"]`, body);
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
      }
    } else {
      body.innerHTML = `<div style="padding:18px;color:#94a3b8;font-size:12px;">${esc(data.note || t('rg.logUnavailable'))}</div>`;
    }
  } catch (err) {
    noteEl.textContent = err.message;
    noteEl.hidden = false;
    body.innerHTML = `<div style="padding:18px;color:#fda4af;font-size:12px;">${esc(err.message)}</div>`;
  }
}

function focusReleaseRun(approvalId) {
  if (!approvalId) return;
  state.selectedReleaseRunId = approvalId;
  renderReleasePipeline(state.dashboard?.releaseGate || {});
  const host = $('#rgPipelineHost');
  if (host) host.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function openPrInInbox(repo, num, reportFile = '') {
  const k = prKey(repo, num);
  state.selectedPrKey = k;
  state.selectedReportFile = reportFile;
  state.inboxRepo = 'all';
  state.inboxIntent = 'all';
  state.wbTab = 'overview';
  switchView('inbox');
}

function switchView(view, opts = {}) {
  const allowed = new Set(['home', 'inbox', 'live', 'insights', 'ledger', 'release']);
  state.view = allowed.has(view) ? view : 'home';
  if (opts.highlightRuleId) state.highlightRuleId = opts.highlightRuleId;
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  $$('.view-pane').forEach((p) => p.classList.toggle('active', p.id === `view-${state.view}`));
  const pane = $(`#view-${state.view}`);
  if (pane) pane.scrollTop = 0;
  renderActiveView();
}

function renderActiveView() {
  renderSidebarAndService();
  if (state.view === 'home') renderHomeView();
  else if (state.view === 'inbox') renderInbox();
  else if (state.view === 'live') renderLiveView();
  else if (state.view === 'insights') renderInsights();
  else if (state.view === 'ledger') renderLedger();
  else if (state.view === 'release') renderReleaseView();
}

function syncReleaseConfirmState() {
  const mode = $('#rgModeSelect').value || 'approve_and_execute';
  const isExec = mode === 'approve_and_execute';
  const dryRun = $('#rgDryRunToggle').checked;
  $('#rgPrFieldWrap').style.display = isExec ? '' : 'none';
  const rule = (state.dashboard?.releaseGate?.rules || []).find((r) => r.id === $('#rgRuleIdInput').value);
  const needsPr = isExec && !dryRun && (rule?.actionType || 'merge_pr') === 'merge_pr';
  const prNum = Number($('#rgPrNumInput').value.trim());
  const prValid = !needsPr || (Number.isInteger(prNum) && prNum > 0);
  $('#rgPrHint').textContent = needsPr ? (state.lang === 'zh' ? '合并模式必填正整数 PR' : 'Required for merge_pr') : '';
  const expected = $('#rgExpectedTargetInput').value;
  const typed = $('#rgConfirmTargetInput').value.trim();
  const needsOverride = $('#rgOverrideWrap').style.display !== 'none';
  const overridden = $('#rgOverrideToggle').checked;
  const btn = $('#rgConfirmBtn');
  btn.textContent = isExec ? t('rg.confirm') : t('rg.confirmAck');
  btn.disabled = (typed !== expected) || (needsOverride && !overridden) || !prValid;
}

function openReleaseModal(ruleId, prNum, ref) {
  const rg = state.dashboard?.releaseGate || {};
  const rule = (rg.rules || []).find((r) => r.id === ruleId);
  if (!rule) return;
  const pf = (rg.latestPreflights || {})[ruleId] || null;
  const resolvedPr = prNum || (pf?.prNumber ? String(pf.prNumber) : '');
  $('#rgRuleIdInput').value = ruleId;
  $('#rgModeSelect').value = (resolvedPr || rule.actionType === 'workflow_dispatch') ? 'approve_and_execute' : 'approve_ack';
  $('#rgPrNumInput').value = resolvedPr;
  $('#rgExpectedTargetInput').value = rule.target;
  $('#rgRefInput').value = ref || pf?.ref || rule.branch || 'main';
  $('#rgModalTitle').textContent = `${t('rg.modalTitle')}: ${rule.name || rule.id}`;
  $('#rgModalSubtitle').textContent = `${rule.repo}${resolvedPr ? ` #${resolvedPr}` : ''} → ${rule.target}`;
  $('#rgModalWarning').innerHTML = `<strong>${esc(rule.target)}</strong> — ${esc(rule.effect || '')} (<strong>${esc(pf?.decision || 'PENDING')}</strong>)`;
  $('#rgConfirmLabel').textContent = rule.target;
  $('#rgConfirmTargetInput').value = '';
  $('#rgReasonInput').value = '';
  $('#rgApprovalTokenInput').value = '';
  $('#rgTokenWrap').hidden = !rg.approvalTokenRequired;
  $('#rgOverrideWrap').style.display = pf?.decision === 'NO_GO' ? 'flex' : 'none';
  $('#rgOverrideToggle').checked = false;
  $('#rgDryRunToggle').checked = Boolean(state.dashboard?.service?.demoMode);
  $('#rgModalError').hidden = true;
  syncReleaseConfirmState();
  $('#releaseApproveModal').classList.add('open');
}

function openTriggerModal() {
  $('#modalError').hidden = true;
  const suggestions = state.dashboard?.service?.repoSuggestions || ['acme/api-gateway', 'acme/web-console', 'acme/mobile-sdk', 'acme/legal-docs'];
  $('#modalRepoChips').innerHTML = suggestions.map((r) => `<button type="button" class="repo-chip" data-chip-repo="${esc(r)}">${esc(shortRepo(r))}</button>`).join('');
  $$('[data-chip-repo]', $('#modalRepoChips')).forEach((b) => b.addEventListener('click', () => { $('#modalRepoInput').value = b.dataset.chipRepo; }));
  if (!$('#modalRepoInput').value.trim()) $('#modalRepoInput').value = suggestions[0];
  if (!$('#modalPrInput').value.trim()) $('#modalPrInput').value = '42';
  $('#triggerModal').classList.add('open');
}

async function triggerReviewAction({ repo, pr, dryRun, mode }) {
  const resp = await fetch('/api/v1/trigger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo, pr: Number(pr), dryRun: Boolean(dryRun), mode: mode || 'auto' }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  toast(`${state.lang === 'zh' ? '已入队' : 'Queued'}: ${repo}#${pr}`);
  switchView('live');
  return data;
}

async function refreshDashboard() {
  const resp = await fetch('/api/v1/dashboard');
  if (resp.ok) {
    state.dashboard = await resp.json();
    renderActiveView();
  }
}

async function loadOpenPrs(force = false) {
  try {
    const resp = await fetch(`/api/v1/open-prs${force ? '?refresh=1' : ''}`);
    if (resp.ok) {
      const data = await resp.json();
      state.openPrs = Array.isArray(data.pulls) ? data.pulls : [];
    }
  } finally {
    renderActiveView();
  }
}

function connectSse() {
  if (state.es) state.es.close();
  state.sseStatus = 'connecting';
  renderSidebarAndService();
  const es = new EventSource('/api/v1/stream');
  state.es = es;
  es.onopen = () => { state.sseStatus = 'connected'; renderSidebarAndService(); };
  es.addEventListener('snapshot', (e) => {
    try { state.dashboard = JSON.parse(e.data); renderActiveView(); } catch { /* ignore */ }
  });
  es.addEventListener('progress', (e) => {
    try {
      if (!state.dashboard) return;
      state.dashboard.inFlight = JSON.parse(e.data);
      state.dashboard.generatedAt = new Date().toISOString();
      renderSidebarAndService();
      if (state.view === 'live') renderLiveView();
      else if (state.view === 'home') renderHomeView();
    } catch { /* ignore */ }
  });
  es.addEventListener('release_run', (e) => {
    try {
      if (!state.dashboard) return;
      const run = JSON.parse(e.data);
      if (!run?.approvalId) return;
      const rg = state.dashboard.releaseGate || (state.dashboard.releaseGate = { rules: [], runs: [], latestPreflights: {}, recentApprovals: [], summary: {} });
      const idx = (rg.runs || []).findIndex((x) => x.approvalId === run.approvalId);
      if (idx >= 0) rg.runs[idx] = run;
      else rg.runs.unshift(run);
      renderSidebarAndService();
      if (state.view === 'release') renderReleaseView();
      else if (state.view === 'home') renderHomeView();
    } catch { /* ignore */ }
  });
  es.addEventListener('release_preflight', (e) => {
    try {
      const frame = JSON.parse(e.data);
      if (!frame?.ruleId) return;
      if (!frame.currentProbe && frame.completedProbes >= frame.totalProbes) delete state.livePreflights[frame.ruleId];
      else state.livePreflights[frame.ruleId] = frame;
      if (state.view === 'release') renderReleaseView();
    } catch { /* ignore */ }
  });
  es.onerror = () => { state.sseStatus = 'reconnecting'; renderSidebarAndService(); };
}

function applyDeepLinkIfNeeded() {
  if (state.deepLinkHandled) return;
  state.deepLinkHandled = true;
  const params = new URLSearchParams(window.location.search);
  const viewParam = params.get('view');
  const reportParam = params.get('report');
  if (reportParam && SAFE_REPORT_RE.test(reportParam)) {
    const match = (state.dashboard?.history || []).find((h) => h.report_file === reportParam);
    if (match) { openPrInInbox(match.repo, Number(match.pr), reportParam); return; }
  }
  if (viewParam) switchView(viewParam);
}

function wireEvents() {
  document.body.addEventListener('click', (e) => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { e.stopPropagation(); copyText(cp.dataset.copy); }
  });
  $('#sbCollapseBtn').addEventListener('click', () => {
    const c = document.body.classList.toggle('sidebar-collapsed');
    writePref(PREF_KEYS.sidebarCollapsed, c ? '1' : '0');
  });
  $('#sbThemeToggle').addEventListener('click', () => setTheme(state.theme === 'dark' ? 'light' : 'dark'));
  $('#sbLangToggle').addEventListener('click', () => setLang(state.lang === 'zh' ? 'en' : 'zh'));
  $$('.nav-item').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  $('#policyToggleBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#policyWrap').classList.toggle('open');
  });
  document.addEventListener('click', () => $('#policyWrap').classList.remove('open'));
  $('#inboxLiveCard').addEventListener('click', () => switchView('live'));

  const doRefresh = async (btn) => {
    btn.disabled = true;
    try { await Promise.all([loadOpenPrs(true), refreshDashboard()]); toast(state.lang === 'zh' ? '已刷新' : 'Refreshed'); }
    finally { btn.disabled = false; }
  };
  $('#homeRefreshBtn').addEventListener('click', (e) => doRefresh(e.currentTarget));
  $('#refreshPrBtn').addEventListener('click', (e) => doRefresh(e.currentTarget));
  $('#rgRefreshBtn').addEventListener('click', (e) => doRefresh(e.currentTarget));

  $('#homeTriggerBtn').addEventListener('click', openTriggerModal);
  $('#openTriggerBtn').addEventListener('click', openTriggerModal);
  $('#liveManualBtn').addEventListener('click', openTriggerModal);
  $('#homeGoReleaseBtn').addEventListener('click', () => switchView('release'));
  $('#homeGoReleaseLinkBtn').addEventListener('click', () => switchView('release'));
  $('#homeGoInboxBtn').addEventListener('click', () => switchView('inbox'));

  $('#inboxSearch').addEventListener('input', (e) => { state.inboxSearch = e.target.value; renderInbox(); });
  $('#inboxRepoSelect').addEventListener('change', (e) => { state.inboxRepo = e.target.value; renderInbox(); });
  $$('#inboxIntentSeg .seg-btn').forEach((b) => b.addEventListener('click', () => { state.inboxIntent = b.dataset.intent; renderInbox(); }));

  ['ledgerSearch', 'ledgerRepo', 'ledgerVerdict', 'ledgerSort'].forEach((id) => {
    $(`#${id}`).addEventListener(id === 'ledgerSearch' ? 'input' : 'change', () => {
      state.ledgerSearch = $('#ledgerSearch').value;
      state.ledgerRepo = $('#ledgerRepo').value;
      state.ledgerVerdict = $('#ledgerVerdict').value;
      state.ledgerSort = $('#ledgerSort').value;
      renderLedger();
    });
  });
  $('#resetLedgerBtn').addEventListener('click', () => {
    state.ledgerSearch = ''; state.ledgerRepo = 'all'; state.ledgerVerdict = 'all';
    $('#ledgerSearch').value = ''; $('#ledgerRepo').value = 'all'; $('#ledgerVerdict').value = 'all';
    renderLedger();
  });

  $$('[data-close-modal]').forEach((el) => el.addEventListener('click', () => $(`#${el.dataset.closeModal}`).classList.remove('open')));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $$('.modal-wrap.open').forEach((m) => m.classList.remove('open'));
  });

  ['rgConfirmTargetInput', 'rgOverrideToggle', 'rgModeSelect', 'rgPrNumInput', 'rgDryRunToggle'].forEach((id) => {
    $(`#${id}`).addEventListener(id.includes('Input') ? 'input' : 'change', syncReleaseConfirmState);
  });
  const submitRelease = async (action) => {
    const errBox = $('#rgModalError');
    errBox.hidden = true;
    const resolvedAction = action === 'reject' ? 'reject' : ($('#rgModeSelect').value || 'approve_and_execute');
    const prRaw = $('#rgPrNumInput').value.trim();
    try {
      const resp = await fetch('/api/v1/release/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ruleId: $('#rgRuleIdInput').value,
          prNumber: resolvedAction === 'approve_and_execute' && prRaw ? Number(prRaw) : null,
          ref: $('#rgRefInput').value.trim(),
          action: resolvedAction,
          actor: $('#rgActorInput').value.trim(),
          reason: $('#rgReasonInput').value.trim(),
          confirmTarget: $('#rgConfirmTargetInput').value.trim(),
          approvalToken: $('#rgApprovalTokenInput').value,
          overrideNoGo: $('#rgOverrideToggle').checked,
          dryRun: $('#rgDryRunToggle').checked,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      if (data.approvalId) state.selectedReleaseRunId = data.approvalId;
      $('#releaseApproveModal').classList.remove('open');
      await refreshDashboard();
      toast(data.executionDetail || data.executionStatus);
      focusReleaseRun(data.approvalId);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  };
  $('#rgApproveForm').addEventListener('submit', (e) => { e.preventDefault(); submitRelease('approve_and_execute'); });
  $('#rgRejectBtn').addEventListener('click', () => submitRelease('reject'));

  $('#triggerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#modalError');
    errBox.hidden = true;
    try {
      await triggerReviewAction({
        repo: $('#modalRepoInput').value.trim(),
        pr: Number($('#modalPrInput').value),
        dryRun: $('#modalDryToggle').checked,
        mode: $('#modalModeSelect').value,
      });
      $('#triggerModal').classList.remove('open');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });
}

function startClock() {
  if (state.tickTimer) clearInterval(state.tickTimer);
  state.tickTimer = window.setInterval(() => {
    const inf = state.dashboard?.inFlight;
    if (!inf?.startedAt) return;
    const el = $('#liveHeroTimer');
    const mini = $('#miniLiveTimer');
    const elapsed = fmtMmSs(Date.now() - Date.parse(inf.startedAt));
    if (el) el.textContent = elapsed;
    if (mini) mini.textContent = elapsed;
  }, 1000);
}

(async function init() {
  loadLocalSets();
  const params = new URLSearchParams(window.location.search);
  const urlLang = params.get('lang');
  const defaultLang = (navigator.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  state.lang = urlLang === 'zh' || urlLang === 'en' ? urlLang : readPref(PREF_KEYS.lang, defaultLang);
  setTheme(readPref(PREF_KEYS.theme, 'light'));
  if (readPref(PREF_KEYS.sidebarCollapsed, '0') === '1') document.body.classList.add('sidebar-collapsed');
  applyStaticI18n();
  wireEvents();
  startClock();

  await Promise.allSettled([refreshDashboard(), loadOpenPrs(false)]);
  applyDeepLinkIfNeeded();
  renderActiveView();
  connectSse();
}());

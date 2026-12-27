import fs from 'node:fs';
import path from 'node:path';
import type { ReviewGateConfig, RunnerType } from './types.ts';

export const DEFAULT_COMMIT_STATUS_CONTEXT = 'Review Gate';
export const DEFAULT_COMMENT_MARKER_PREFIX = '<!-- review-gate:v1';
export const DEFAULT_NON_LOGIC_DOC_PATH_RE =
  /^(?:\.agent\/tasks\/[^/]+\.md|\.agent\/reports\/.*\.md|docs\/.*\.md|README\.md|CHANGELOG\.md)$/i;

export function parseEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    if (!fs.existsSync(filePath)) return out;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    // Ignore unreadable env file and fall back to process env / defaults
  }
  return out;
}

function parseBool(value: string, fallback: boolean): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(normalized);
}

function parseIntOr(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseFloatOr(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseCsv(value: string, fallback: string[]): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [...fallback];
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeRunnerType(raw: string, hasLlmKey: boolean, hasCommand: boolean): RunnerType {
  const lower = raw.trim().toLowerCase();
  if (lower === 'openai-compatible' || lower === 'openai') return 'openai-compatible';
  if (lower === 'command' || lower === 'cli') return 'command';
  if (lower === 'agy' || lower === 'antigravity') return 'agy';
  if (lower === 'mock') return 'mock';
  if (hasLlmKey) return 'openai-compatible';
  if (hasCommand) return 'command';
  return 'openai-compatible';
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

export type LoadConfigOptions = {
  envFile?: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
  overrides?: Partial<ReviewGateConfig>;
};

export function loadConfig(options: LoadConfigOptions = {}): ReviewGateConfig {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const procEnv = options.env ?? process.env;
  const envFile = options.envFile || procEnv.REVIEW_GATE_ENV_FILE || path.join(cwd, '.env');
  const fileEnv = parseEnvFile(envFile);

  const get = (key: string, fallback = ''): string => {
    const fromProc = procEnv[key];
    if (fromProc !== undefined && String(fromProc).trim() !== '') return String(fromProc).trim();
    const fromFile = fileEnv[key];
    if (fromFile !== undefined && fromFile.trim() !== '') return fromFile.trim();
    return fallback;
  };

  const dataDirRaw = options.overrides?.dataDir || get('DATA_DIR', path.join(cwd, 'data'));
  const dataDir = path.resolve(cwd, dataDirRaw);

  const llmApiKey = get('LLM_API_KEY', get('OPENAI_API_KEY', ''));
  const runnerCommand = get('RUNNER_COMMAND', '');
  const runnerType = options.overrides?.runnerType
    ?? normalizeRunnerType(get('RUNNER_TYPE', ''), Boolean(llmApiKey), Boolean(runnerCommand));

  const docPattern = get('NON_LOGIC_DOC_PATH_REGEX', '');
  let nonLogicDocPathRegex = DEFAULT_NON_LOGIC_DOC_PATH_RE;
  if (docPattern) {
    try {
      nonLogicDocPathRegex = new RegExp(docPattern, 'i');
    } catch {
      nonLogicDocPathRegex = DEFAULT_NON_LOGIC_DOC_PATH_RE;
    }
  }

  const forgejoBaseUrl = stripTrailingSlashes(get('FORGEJO_BASE_URL', 'http://127.0.0.1:3000'));
  const forgejoPublicBaseUrl = stripTrailingSlashes(get('FORGEJO_PUBLIC_BASE_URL', forgejoBaseUrl));

  const explicitPolicyPath = get('RELEASE_POLICY_FILE', '');
  const autoPolicyPath = path.join(cwd, 'release-gate.json');
  const releasePolicyPath = options.overrides?.releasePolicyPath !== undefined
    ? options.overrides.releasePolicyPath
    : explicitPolicyPath
      ? path.resolve(cwd, explicitPolicyPath)
      : (fs.existsSync(autoPolicyPath) ? autoPolicyPath : '');

  const cfg: ReviewGateConfig = {
    port: parseIntOr(get('PORT', '48097'), 48097),
    host: get('HOST', '0.0.0.0'),
    dataDir,
    reportsDir: path.join(dataDir, 'reports'),
    logsDir: path.join(dataDir, 'logs'),
    deltasDir: path.join(dataDir, 'deltas'),
    statePath: path.join(dataDir, 'reviewed_state.json'),
    historyPath: path.join(dataDir, 'run_history.jsonl'),
    allowPublicDashboard: parseBool(get('ALLOW_PUBLIC_DASHBOARD', 'false'), false),

    releasePolicyPath,
    releasePreflightsPath: path.join(dataDir, 'release_preflights.json'),
    releaseAuditPath: path.join(dataDir, 'release_audit.jsonl'),
    releaseRunsPath: path.join(dataDir, 'release_runs.json'),
    releaseApprovalToken: get('RELEASE_APPROVAL_TOKEN', ''),

    dashboardUrl: stripTrailingSlashes(get('DASHBOARD_URL', '')),
    dashboardTitle: get('DASHBOARD_TITLE', 'Review Gate'),
    repoSuggestions: parseCsv(get('REPO_SUGGESTIONS', ''), []),

    forgejoBaseUrl,
    forgejoPublicBaseUrl,
    forgejoToken: get('FORGEJO_TOKEN', ''),
    forgejoOrg: get('FORGEJO_ORG', 'acme'),
    webhookSecret: get('WEBHOOK_SECRET', ''),

    commitStatusContext: get('COMMIT_STATUS_CONTEXT', DEFAULT_COMMIT_STATUS_CONTEXT),
    commentMarkerPrefix: get('COMMENT_MARKER_PREFIX', DEFAULT_COMMENT_MARKER_PREFIX),
    botLogins: parseCsv(get('BOT_LOGINS', ''), ['review-bot']).map((s) => s.toLowerCase()),
    nonLogicDocPathRegex,
    autoPostPrComment: parseBool(get('AUTO_POST_PR_COMMENT', 'true'), true),
    autoRequestChanges: parseBool(get('AUTO_REQUEST_CHANGES', 'true'), true),
    autoCommitStatus: parseBool(get('AUTO_COMMIT_STATUS', 'true'), true),
    reviewDraftPrs: parseBool(get('REVIEW_DRAFT_PRS', 'false'), false),

    runnerType,
    runnerTimeoutSeconds: Math.max(30, parseIntOr(get('RUNNER_TIMEOUT_SECONDS', '600'), 600)),

    llmBaseUrl: stripTrailingSlashes(get('LLM_BASE_URL', 'https://api.openai.com/v1')),
    llmApiKey,
    llmModel: get('LLM_MODEL', 'gpt-4o-mini'),
    llmTemperature: parseFloatOr(get('LLM_TEMPERATURE', '0.1'), 0.1),
    llmMaxTokens: Math.max(256, parseIntOr(get('LLM_MAX_TOKENS', '4096'), 4096)),

    runnerCommand,

    agyBin: get('AGY_BIN', 'agy'),
    agyAgent: get('AGY_AGENT', 'pr_reviewer'),
    agyModel: get('AGY_MODEL', ''),
    agyEffort: get('AGY_EFFORT', 'high'),

    mockRunnerDelayMs: Math.max(0, parseIntOr(get('MOCK_RUNNER_DELAY_MS', '0'), 0)),

    localProjectsRoot: get('LOCAL_PROJECTS_ROOT', ''),
    reviewPromptFile: get('REVIEW_PROMPT_FILE', ''),

    alertWebhookUrl: stripTrailingSlashes(get('ALERT_WEBHOOK_URL', '')),
    alertWebhookToken: get('ALERT_WEBHOOK_TOKEN', ''),
  };

  if (options.overrides) {
    Object.assign(cfg, options.overrides);
    cfg.reportsDir = options.overrides.reportsDir ?? path.join(cfg.dataDir, 'reports');
    cfg.logsDir = options.overrides.logsDir ?? path.join(cfg.dataDir, 'logs');
    cfg.deltasDir = options.overrides.deltasDir ?? path.join(cfg.dataDir, 'deltas');
    cfg.statePath = options.overrides.statePath ?? path.join(cfg.dataDir, 'reviewed_state.json');
    cfg.historyPath = options.overrides.historyPath ?? path.join(cfg.dataDir, 'run_history.jsonl');
    cfg.releasePreflightsPath = options.overrides.releasePreflightsPath ?? path.join(cfg.dataDir, 'release_preflights.json');
    cfg.releaseAuditPath = options.overrides.releaseAuditPath ?? path.join(cfg.dataDir, 'release_audit.jsonl');
    cfg.releaseRunsPath = options.overrides.releaseRunsPath ?? path.join(cfg.dataDir, 'release_runs.json');
  }

  return cfg;
}

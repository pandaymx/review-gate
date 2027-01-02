export type ReviewVerdict = 'APPROVE' | 'COMMENT' | 'REQUEST_CHANGES';

export type ReviewMode = 'full' | 'incremental' | 'carry_forward';

export type RequestedReviewMode = 'auto' | 'full' | 'incremental';

export type RunnerType = 'openai-compatible' | 'command' | 'agy' | 'mock';

export type GitProviderType = 'forgejo' | 'gitea' | 'gitlab' | 'github';

export type CommitStatusState = 'pending' | 'success' | 'failure' | 'error' | 'warning';

export type ProgressStage =
  | 'queued'
  | 'starting'
  | 'reviewing'
  | 'parallel_subagents'
  | 'writing_report'
  | 'publishing'
  | 'completed'
  | 'failed';

export type SeverityCounts = {
  blocker: number;
  high: number;
  medium: number;
  low: number;
};

export type ReviewGateConfig = {
  port: number;
  host: string;
  dataDir: string;
  reportsDir: string;
  logsDir: string;
  deltasDir: string;
  statePath: string;
  historyPath: string;
  allowPublicDashboard: boolean;

  releasePolicyPath: string;
  releasePreflightsPath: string;
  releaseAuditPath: string;
  releaseRunsPath: string;
  releaseApprovalToken: string;

  dashboardUrl: string;
  dashboardTitle: string;
  repoSuggestions: string[];

  gitProvider: GitProviderType;
  gitBaseUrl: string;
  gitPublicBaseUrl: string;
  gitToken: string;
  gitOrg: string;

  forgejoBaseUrl: string;
  forgejoPublicBaseUrl: string;
  forgejoToken: string;
  forgejoOrg: string;
  webhookSecret: string;

  commitStatusContext: string;
  commentMarkerPrefix: string;
  botLogins: string[];
  nonLogicDocPathRegex: RegExp;
  autoPostPrComment: boolean;
  autoRequestChanges: boolean;
  autoCommitStatus: boolean;
  reviewDraftPrs: boolean;
  pollIntervalSeconds: number;

  runnerType: RunnerType;
  runnerTimeoutSeconds: number;

  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  llmTemperature: number;
  llmMaxTokens: number;

  runnerCommand: string;

  agyBin: string;
  agyAgent: string;
  agyModel: string;
  agyEffort: string;

  mockRunnerDelayMs: number;

  localProjectsRoot: string;
  reviewPromptFile: string;

  alertWebhookUrl: string;
  alertWebhookToken: string;
};

export type PrFileInfo = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
};

export type PrCommitInfo = {
  sha: string;
  shortSha?: string;
  message: string;
  author: string;
};

export type PrReviewSummary = {
  id: number | string | null;
  user: string;
  state: string;
  body: string;
  submitted_at?: string;
};

export type PrCommentSummary = {
  id: number | string | null;
  user: string;
  has_marker: boolean;
  body_preview: string;
  updated_at?: string;
};

export type DiffMeta = {
  truncated: boolean;
  total_bytes: number;
  truncated_files: string[];
};

export type PrContext = {
  provider: 'forgejo' | 'gitea' | 'gitlab' | 'github';
  repo: string;
  number: number;
  state: string;
  merged: boolean;
  draft: boolean;
  title: string;
  body: string;
  author: string;
  head: { ref: string; sha: string; label?: string };
  base: { ref: string; sha?: string; label?: string };
  html_url: string;
  updated_at?: string;
  stats: {
    changed_files: number;
    additions: number;
    deletions: number;
  };
  files: PrFileInfo[];
  commits: PrCommitInfo[];
  existing_reviews: PrReviewSummary[];
  existing_comments: PrCommentSummary[];
  local_repo: {
    exists: boolean;
    path: string | null;
    has_agents_md: boolean;
    has_rules_md: boolean;
  };
  diff_meta: DiffMeta;
  diff: string;
};

export type CompareDelta = {
  ok: boolean;
  repo?: string;
  baseSha: string;
  headSha: string;
  totalCommits?: number;
  commits?: Array<{ sha: string; shortSha: string; author: string; message: string }>;
  files?: Array<{ filename: string; status: string }>;
  deltaDiff?: string;
  diffBytes?: number;
  diffTruncated?: boolean;
  error?: string;
};

export type ReviewStateEntry = {
  repo: string;
  pr: number;
  status: 'queued' | 'running' | 'completed' | 'reviewed' | 'failed';
  head_sha: string;
  verdict?: ReviewVerdict;
  counts?: SeverityCounts;
  report_path?: string;
  comment_id?: number | string | null;
  comment_action?: string;
  comment_url?: string;
  round?: number | null;
  archived_comment_id?: number | string | null;
  alert_sent?: boolean;
  duration_ms?: number;
  action?: string;
  source?: string;
  run_id?: string;
  review_mode?: ReviewMode;
  prev_sha?: string;
  carried_from_sha?: string;
  base_reviewed_sha?: string;
  queued_at?: string;
  error?: string;
  updated_at: string;
};

export type ReviewStateFile = {
  reviews: Record<string, ReviewStateEntry>;
};

export type ReviewStrategyDecision = {
  mode: 'full' | 'incremental' | 'carry_forward' | 'skip_already_reviewed';
  reason: string;
  prevSha?: string;
  baseReviewedSha?: string;
  prevReportPath?: string;
  deltaCommits?: Array<{ sha: string; shortSha: string; author: string; message: string }>;
  deltaFiles?: string[];
  diffBytes?: number;
};

export type CommentMarkerMeta = {
  matched: boolean;
  repo: string;
  pr: number;
  sha: string;
  round: number;
  archived: boolean;
};

export type ParsedCommentEntry = CommentMarkerMeta & {
  id: number | string | null;
  body: string;
  html_url: string;
};

export type CommentPlacementDecision = {
  action: 'create' | 'patch' | 'create_and_archive';
  round: number;
  targetCommentId: number | string | null;
  archiveComment: ParsedCommentEntry | null;
};

export type FormalReviewDecision = {
  action: 'noop' | 'skipped_self_pr' | 'noop_already_requested' | 'request_changes' | 'unblock_approve';
  reason: string;
  event?: 'REQUEST_CHANGES' | 'APPROVED';
  priorReviewId?: number | string | null;
};

export type ProgressEvent = {
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
};

export type ActiveProgress = {
  runId: string;
  repo: string;
  pr: number;
  title: string;
  headSha: string;
  headRef: string;
  baseRef: string;
  htmlUrl: string;
  action: string;
  source: string;
  dryRun: boolean;
  reviewMode: ReviewMode;
  reportPath: string;
  reportFile: string;
  stage: ProgressStage;
  startedAt: string;
  lastActivityAt: string;
  timeoutSeconds: number;
  llmTurns: number;
  activeWorkers: number;
  totalWorkers: number;
  completedWorkers: number;
  reportBytes: number;
  logSource: string;
  events: ProgressEvent[];
};

export type DeltaSummary = {
  commits: number;
  files: string[];
  diffBytes: number;
};

export type ReviewTask = {
  runId: string;
  repo: string;
  repoName: string;
  prNumber: number;
  headSha: string;
  headRef: string;
  baseRef: string;
  title: string;
  htmlUrl: string;
  prAuthor: string;
  action: string;
  source: string;
  dryRun: boolean;
  reviewMode: 'full' | 'incremental';
  prevSha: string;
  prevReportPath: string;
  prevCounts: SeverityCounts | null;
  deltaPath: string;
  deltaSummary: DeltaSummary | null;
  reportPath: string;
  logPath: string;
  enqueuedAt: string;
};

export type ProgressUpdate = {
  stage?: ProgressStage;
  message?: string;
  level?: 'info' | 'warn' | 'error';
  llmTurns?: number;
  activeWorkers?: number;
  totalWorkers?: number;
  completedWorkers?: number;
  reportBytes?: number;
  logSource?: string;
};

export type RunnerContext = {
  cfg: ReviewGateConfig;
  task: ReviewTask;
  prompt: string;
  timeoutSeconds: number;
  localRepoPath: string | null;
  prContext?: PrContext | null;
  onProgress: (update: ProgressUpdate) => void;
};

export type RunnerResult = {
  durationMs: number;
  llmTurns?: number;
  maxWorkers?: number;
  stdout?: string;
  stderr?: string;
};

export type ReviewRunner = {
  readonly name: string;
  readonly modelLabel: string;
  run: (ctx: RunnerContext) => Promise<RunnerResult>;
};

export type RunHistoryRecord = {
  run_id: string;
  repo: string;
  pr: number;
  title?: string;
  head_sha: string;
  head_ref?: string;
  base_ref?: string;
  html_url?: string;
  action: string;
  source: string;
  actor?: string;
  reason?: string;
  dry_run: boolean;
  status: 'completed' | 'failed' | 'carried_forward' | 'overridden';
  review_mode?: ReviewMode;
  prev_sha?: string;
  carried_from_sha?: string;
  verdict: ReviewVerdict | 'OVERRIDE_PASS' | null;
  counts?: SeverityCounts;
  report_path?: string;
  report_file?: string;
  comment_id?: number | string | null;
  comment_action?: string;
  round?: number | null;
  archived_comment_id?: number | string | null;
  alert_sent?: boolean;
  error?: string;
  duration_ms?: number;
  llm_turns?: number;
  max_workers?: number;
  started_at?: string;
  finished_at?: string;
  recorded_at?: string;
};

export type OpenPrItem = {
  repo: string;
  number: number;
  title: string;
  author: string;
  draft: boolean;
  head_sha: string;
  head_ref: string;
  base_ref: string;
  html_url: string;
  updated_at: string;
  already_reviewed: boolean;
  production_impact?: ProductionImpactBadge | null;
};

export type RepoStatItem = {
  repo: string;
  runs: number;
  avgDurationMs: number;
  counts: SeverityCounts;
  lastAt: string;
};

export type DailyTrendItem = {
  date: string;
  runs: number;
  riskHits: number;
};

export type DashboardStats = {
  totalRuns: number;
  realRuns: number;
  dryRuns: number;
  completedRuns: number;
  failedRuns: number;
  successRate: number;
  avgDurationMs: number;
  p90DurationMs: number;
  verdictCounts: Record<ReviewVerdict, number>;
  severityTotals: SeverityCounts;
  uniqueTrackedPrs: number;
  byRepo: RepoStatItem[];
  dailyTrend: DailyTrendItem[];
};

export type DashboardSnapshot = {
  generatedAt: string;
  service: {
    status: 'ok';
    port: number;
    runnerType: string;
    model: string;
    timeoutSeconds: number;
    autoPostPrComment: boolean;
    autoRequestChanges: boolean;
    autoCommitStatus: boolean;
    commitStatusContext: string;
    reviewDraftPrs: boolean;
    pollIntervalSeconds?: number;
    gitProvider: GitProviderType;
    forgejoOrg: string;
    forgejoPublicBaseUrl: string;
    dashboardUrl: string;
    dashboardTitle: string;
    repoSuggestions: string[];
    demoMode: boolean;
  };
  inFlight: ActiveProgress | null;
  queue: Array<{
    runId: string;
    repo: string;
    pr: number;
    title: string;
    headSha: string;
    source: string;
    dryRun: boolean;
    reviewMode: 'full' | 'incremental';
    enqueuedAt: string;
  }>;
  stats: DashboardStats;
  history: RunHistoryRecord[];
  releaseGate?: ReleaseGateSnapshot;
};

export type ReleaseDecision = 'GO' | 'CONDITIONAL_GO' | 'NO_GO';

export type ReleaseCheckStatus = 'pass' | 'warn' | 'fail' | 'skipped';

export type ReleaseCheckType =
  | 'forgejo-issues'
  | 'git-issues'
  | 'sql-migrations'
  | 'http-artifact'
  | 'sonar-gate'
  | 'command';

export type ReleaseActionType = 'merge_pr' | 'workflow_dispatch' | 'manual_ack';

export type ReleaseCheckConfig = {
  id: string;
  name: string;
  type: ReleaseCheckType;
  required?: boolean;
  blockerLabels?: string[];
  warnLabels?: string[];
  dir?: string;
  urls?: string[];
  method?: 'HEAD' | 'GET';
  timeoutMs?: number;
  baseUrl?: string;
  projectKey?: string;
  tokenEnv?: string;
  command?: string;
};

export type PostDeployCheckSpec = {
  id: string;
  name: string;
  url: string;
  connectHost?: string;
  expectJsonField?: string;
  compareWithUrl?: string;
  compareConnectHost?: string;
  timeoutMs?: number;
};

export type ProductionRule = {
  id: string;
  name: string;
  repo: string;
  sourceBranch?: string;
  branch?: string;
  tagPattern?: string;
  target: string;
  effect: string;
  actionType?: ReleaseActionType;
  workflowId?: string;
  mergeMethod?: 'squash' | 'merge' | 'rebase';
  requireConfirmPhrase?: boolean;
  checks?: ReleaseCheckConfig[];
  deployWorkflows?: string[];
  postDeployChecks?: PostDeployCheckSpec[];
};

export type ReleaseGatePolicyFile = {
  version?: number;
  productionRules: ProductionRule[];
};

export type ReleaseCheckResult = {
  id: string;
  name: string;
  type: ReleaseCheckType;
  status: ReleaseCheckStatus;
  blocking: boolean;
  summary: string;
  details?: string[];
  durationMs: number;
};

export type ReleasePreflightReport = {
  preflightId: string;
  ruleId: string;
  ruleName: string;
  repo: string;
  ref: string;
  prNumber?: number | null;
  headSha?: string;
  target: string;
  effect: string;
  decision: ReleaseDecision;
  blockers: number;
  warnings: number;
  checks: ReleaseCheckResult[];
  evaluatedAt: string;
  evaluatedBy: string;
};

export type ReleaseApprovalAction = 'approve_and_execute' | 'approve_ack' | 'reject';

export type ReleaseExecutionStatus = 'executed' | 'recorded' | 'dry_run' | 'rejected' | 'failed';

export type ReleaseStageKey = 'preflight' | 'approval' | 'merge' | 'pipeline' | 'verify' | 'closed';

export type ReleaseStageStatus = 'pending' | 'running' | 'pass' | 'warn' | 'fail' | 'skipped';

export type ReleaseClosedStatus =
  | 'running'
  | 'verified'
  | 'verify_warn'
  | 'deploy_failed'
  | 'merge_failed'
  | 'recorded'
  | 'dry_run'
  | 'rejected';

export type ReleasePipelineJobStep = {
  number: number;
  name: string;
  status: string;
  conclusion: string;
  startedAt: string;
  completedAt: string;
};

export type ReleaseJobLogResult = {
  jobId: number;
  jobName: string;
  provider: GitProviderType;
  status: string;
  available: boolean;
  truncated: boolean;
  totalLines: number;
  errorLines: number[];
  excerpt: string;
  htmlUrl: string;
  fetchedAt: string;
  note?: string;
};

export type ReleasePipelineJob = {
  id: number;
  name: string;
  workflowId: string;
  runNumber: number;
  status: string;
  conclusion?: string;
  url: string;
  startedAt: string;
  updatedAt: string;
  durationMs: number;
  steps?: ReleasePipelineJobStep[];
  hasLogs?: boolean;
};

export type ReleaseVerifyResult = {
  id: string;
  name: string;
  url: string;
  status: 'pass' | 'warn' | 'fail';
  httpStatus: number | null;
  summary: string;
  durationMs: number;
};

export type ReleaseRunEvent = {
  ts: string;
  stage: ReleaseStageKey;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
};

export type ReleaseStageState = {
  key: ReleaseStageKey;
  label: string;
  status: ReleaseStageStatus;
  summary: string;
  startedAt?: string;
  finishedAt?: string;
};

export type ReleaseWorkflowRunInfo = {
  id: number;
  runNumber: number;
  workflowId: string;
  status: string;
  htmlUrl: string;
  startedAt: string;
  stoppedAt: string;
  durationMs: number;
};

export type ReleaseRunRecord = {
  runId: string;
  approvalId: string;
  preflightId?: string;
  ruleId: string;
  ruleName: string;
  repo: string;
  prNumber?: number | null;
  ref: string;
  headSha: string;
  mergeCommitSha: string;
  target: string;
  action: ReleaseApprovalAction;
  actor: string;
  reason: string;
  dryRun: boolean;
  decisionAtApproval: ReleaseDecision;
  overrideNoGo?: boolean;
  closedStatus: ReleaseClosedStatus;
  currentStage: ReleaseStageKey;
  stages: ReleaseStageState[];
  workflowRun: ReleaseWorkflowRunInfo | null;
  jobs: ReleasePipelineJob[];
  verifyResults: ReleaseVerifyResult[];
  events: ReleaseRunEvent[];
  startedAt: string;
  updatedAt: string;
  finishedAt: string;
};

export type LivePreflightStep = {
  id: string;
  name: string;
  status: ReleaseStageStatus;
  summary: string;
  durationMs: number;
};

export type LivePreflightProgress = {
  ruleId: string;
  ruleName: string;
  startedAt: string;
  updatedAt: string;
  totalProbes: number;
  completedProbes: number;
  currentProbe: string;
  steps: LivePreflightStep[];
};

export type ReleaseApprovalRecord = {
  approvalId: string;
  preflightId?: string;
  ruleId: string;
  repo: string;
  prNumber?: number | null;
  ref?: string;
  headSha?: string;
  mergeCommitSha?: string;
  target: string;
  effect: string;
  action: ReleaseApprovalAction;
  decisionAtApproval: ReleaseDecision;
  overrideNoGo?: boolean;
  actor: string;
  reason: string;
  dryRun: boolean;
  executionStatus: ReleaseExecutionStatus;
  executionDetail: string;
  recordedAt: string;
  closedStatus?: ReleaseClosedStatus;
  workflowRunUrl?: string;
};

export type ProductionImpactBadge = {
  ruleId: string;
  ruleName: string;
  target: string;
  effect: string;
  actionType: ReleaseActionType;
};

export type ReleaseGateSummary = {
  rulesCount: number;
  go: number;
  conditionalGo: number;
  noGo: number;
  totalApprovals: number;
  activeRuns: number;
  verified: number;
  verifyWarn: number;
  deployFailed: number;
};

export type ReleaseGateSnapshot = {
  enabled: boolean;
  policyPath: string;
  approvalTokenRequired: boolean;
  rules: ProductionRule[];
  latestPreflights: Record<string, ReleasePreflightReport>;
  recentApprovals: ReleaseApprovalRecord[];
  runs: ReleaseRunRecord[];
  activePreflights: LivePreflightProgress[];
  summary: ReleaseGateSummary;
};

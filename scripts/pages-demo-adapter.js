/* Browser-side static sandbox adapter for GitHub Pages demo.
 * Intercepts same-origin /api/v1/* fetch requests and /api/v1/stream SSE
 * using seeded demo-data.json in memory — zero backend required.
 */
(function () {
  'use strict';

  const nativeFetch = window.fetch.bind(window);
  const NativeEventSource = window.EventSource;
  const sseClients = new Set();
  let sandbox = null;
  let loadPromise = null;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function makeJsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  function makeTextResponse(text, status = 200, contentType = 'text/markdown; charset=utf-8') {
    return new Response(text, {
      status,
      headers: { 'Content-Type': contentType },
    });
  }

  function patchDemoBanner() {
    const badge = document.getElementById('demoBadge');
    if (badge) {
      badge.textContent = 'SANDBOX';
      badge.title = 'Static interactive sandbox running in your browser (GitHub Pages)';
      badge.hidden = false;
    }
  }

  function ensureLoaded() {
    if (sandbox) return Promise.resolve(sandbox);
    if (!loadPromise) {
      loadPromise = nativeFetch('./demo-data.json', { cache: 'no-store' })
        .then((res) => {
          if (!res.ok) throw new Error(`Failed to load demo-data.json (HTTP ${res.status})`);
          return res.json();
        })
        .then((raw) => {
          const data = clone(raw);
          if (!data.dashboard) data.dashboard = {};
          if (!data.dashboard.service) data.dashboard.service = {};
          data.dashboard.service.demoMode = true;
          data.dashboard.service.dashboardTitle = 'Review Gate · Static Sandbox';
          data.dashboard.service.runnerType = 'browser-sandbox';
          data.dashboard.service.model = 'sandbox-mock';
          data.dashboard.inFlight = data.dashboard.inFlight || null;
          data.dashboard.queue = Array.isArray(data.dashboard.queue) ? data.dashboard.queue : [];
          data.dashboard.history = Array.isArray(data.dashboard.history) ? data.dashboard.history : [];
          if (!data.dashboard.releaseGate) {
            data.dashboard.releaseGate = {
              enabled: false,
              rules: [],
              latestPreflights: {},
              recentApprovals: [],
              runs: [],
              activePreflights: [],
              summary: {
                rulesCount: 0,
                go: 0,
                conditionalGo: 0,
                noGo: 0,
                totalApprovals: 0,
                activeRuns: 0,
                verified: 0,
                verifyWarn: 0,
                deployFailed: 0,
              },
            };
          }
          data.openPrs = Array.isArray(data.openPrs) ? data.openPrs : [];
          data.reports = data.reports && typeof data.reports === 'object' ? data.reports : {};
          sandbox = data;
          patchDemoBanner();
          return sandbox;
        });
    }
    return loadPromise;
  }

  function recomputeReleaseSummary(rg) {
    const rules = Array.isArray(rg.rules) ? rg.rules : [];
    const preflights = rg.latestPreflights || {};
    const runs = Array.isArray(rg.runs) ? rg.runs : [];
    const approvals = Array.isArray(rg.recentApprovals) ? rg.recentApprovals : [];
    let go = 0;
    let conditionalGo = 0;
    let noGo = 0;
    for (const rule of rules) {
      const pf = preflights[rule.id];
      if (!pf) continue;
      if (pf.decision === 'GO') go += 1;
      else if (pf.decision === 'CONDITIONAL_GO') conditionalGo += 1;
      else if (pf.decision === 'NO_GO') noGo += 1;
    }
    rg.summary = {
      rulesCount: rules.length,
      go,
      conditionalGo,
      noGo,
      totalApprovals: approvals.length,
      activeRuns: runs.filter((r) => r.closedStatus === 'running').length,
      verified: runs.filter((r) => r.closedStatus === 'verified').length,
      verifyWarn: runs.filter((r) => r.closedStatus === 'verify_warn').length,
      deployFailed: runs.filter((r) => r.closedStatus === 'deploy_failed').length,
    };
  }

  function broadcastSse(eventName, payload) {
    const serialized = JSON.stringify(payload);
    for (const client of sseClients) {
      client._emit(eventName, serialized);
    }
    if (eventName === 'snapshot') {
      patchDemoBanner();
    }
  }

  function SandboxEventSource(url, init) {
    let parsed = null;
    try {
      parsed = new URL(String(url), window.location.href);
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.origin !== window.location.origin || !parsed.pathname.endsWith('/api/v1/stream')) {
      if (NativeEventSource) return new NativeEventSource(url, init);
    }

    this.url = String(url);
    this.readyState = 0;
    this.onopen = null;
    this.onerror = null;
    this.onmessage = null;
    this._listeners = new Map();
    this._closed = false;
    sseClients.add(this);

    ensureLoaded()
      .then((data) => {
        if (this._closed) return;
        this.readyState = 1;
        if (typeof this.onopen === 'function') this.onopen({ type: 'open' });
        this._emit('snapshot', JSON.stringify(data.dashboard));
      })
      .catch((err) => {
        if (this._closed) return;
        this.readyState = 2;
        if (typeof this.onerror === 'function') this.onerror(err);
      });
  }

  SandboxEventSource.CONNECTING = 0;
  SandboxEventSource.OPEN = 1;
  SandboxEventSource.CLOSED = 2;

  SandboxEventSource.prototype.addEventListener = function (type, listener) {
    if (typeof listener !== 'function') return;
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(listener);
  };

  SandboxEventSource.prototype.removeEventListener = function (type, listener) {
    const set = this._listeners.get(type);
    if (set) set.delete(listener);
  };

  SandboxEventSource.prototype.close = function () {
    this._closed = true;
    this.readyState = 2;
    sseClients.delete(this);
  };

  SandboxEventSource.prototype._emit = function (type, dataStr) {
    if (this._closed) return;
    const evt = { type, data: dataStr };
    if (type === 'message' && typeof this.onmessage === 'function') {
      try { this.onmessage(evt); } catch { /* ignore listener errors */ }
    }
    const set = this._listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      try { fn(evt); } catch { /* ignore listener errors */ }
    }
  };

  window.EventSource = SandboxEventSource;

  function delay(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function makeSampleReport(repo, pr, headSha, mode) {
    return [
      '<!-- REVIEW_SUMMARY',
      'VERDICT: COMMENT',
      'COUNTS: Blocker=0 High=0 Medium=1 Low=1',
      '-->',
      '',
      `# Sandbox PR Review: ${repo}#${pr}`,
      '',
      `- **Head SHA**: \`${headSha.slice(0, 12)}\``,
      `- **Mode**: \`${mode || 'auto'}\` (Browser static sandbox)`,
      '- **Verdict**: `COMMENT` (0 Blocker, 0 High, 1 Medium, 1 Low)',
      '',
      '## Summary',
      'Simulated 6-stage review executed completely inside your browser via `demo-adapter.js`.',
      '',
      '### Medium',
      '- `src/handlers/callback.ts:48` Consider persisting the idempotency key TTL alongside the transaction commit so retries after timeout stay deterministic.',
      '',
      '### Low',
      '- `test/callback.test.ts:19` Add a concurrent replay assertion covering duplicate webhook deliveries.',
      '',
      '## Verification Checklist',
      '- [x] No secrets or credentials detected.',
      '- [x] Live sandbox SSE progress streamed end-to-end.',
      '',
    ].join('\n');
  }

  function runSimulatedReview(data, payload) {
    const repo = String(payload.repo || '').trim();
    const pr = Number(payload.pr);
    const dryRun = Boolean(payload.dryRun);
    const mode = String(payload.mode || 'auto');
    const matched = data.openPrs.find((p) => p.repo === repo && Number(p.number) === pr);
    const headSha = matched?.head_sha || 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const shortSha = headSha.slice(0, 12);
    const repoShort = repo.split('/').pop() || 'repo';
    const runId = `sandbox-${Date.now()}-${repoShort}-pr${pr}`;
    const reportFile = `${repoShort}_pr${pr}_${shortSha}${dryRun ? '_dryrun' : ''}.md`;
    const startedAt = new Date().toISOString();

    const stages = [
      { key: 'queued', msg: `Queued ${repo}#${pr} (${dryRun ? 'dry-run' : 'sandbox'})` },
      { key: 'starting', msg: 'Initializing browser sandbox review runner…' },
      { key: 'reviewing', msg: `Inspecting diff context (${matched?.head_ref || 'feature'} → ${matched?.base_ref || 'main'})` },
      { key: 'parallel_subagents', msg: 'Running simulated security, logic, and test-gap analyzers (2 workers)' },
      { key: 'writing_report', msg: `Writing Markdown report ${reportFile}` },
      { key: 'publishing', msg: dryRun ? 'Dry-run complete (no external PR mutation)' : 'Recording sandbox result & refreshing snapshot' },
    ];

    const progress = {
      runId,
      repo,
      pr,
      title: matched?.title || `Sandbox review for ${repo}#${pr}`,
      headSha,
      headRef: matched?.head_ref || 'feat/sandbox',
      baseRef: matched?.base_ref || 'main',
      htmlUrl: matched?.html_url || '',
      action: 'manual_trigger',
      source: 'sandbox',
      dryRun,
      reviewMode: mode === 'incremental' ? 'incremental' : 'full',
      reportPath: reportFile,
      reportFile,
      stage: 'queued',
      startedAt,
      lastActivityAt: startedAt,
      timeoutSeconds: 600,
      llmTurns: 0,
      activeWorkers: 1,
      totalWorkers: 2,
      completedWorkers: 0,
      reportBytes: 0,
      logSource: 'browser-sandbox',
      events: [],
    };

    data.dashboard.inFlight = progress;
    broadcastSse('snapshot', data.dashboard);

    (async () => {
      for (let i = 0; i < stages.length; i += 1) {
        await delay(350);
        const now = new Date().toISOString();
        progress.stage = stages[i].key;
        progress.lastActivityAt = now;
        progress.llmTurns = i + 1;
        progress.activeWorkers = i === 3 ? 2 : 1;
        progress.completedWorkers = i >= 4 ? 2 : (i === 3 ? 1 : 0);
        progress.reportBytes = i >= 4 ? 860 : i * 120;
        progress.events.push({ ts: now, level: 'info', message: stages[i].msg });
        broadcastSse('progress', progress);
      }

      await delay(250);
      const finishedAt = new Date().toISOString();
      data.reports[reportFile] = makeSampleReport(repo, pr, headSha, mode);
      data.dashboard.history.unshift({
        run_id: runId,
        repo,
        pr,
        title: progress.title,
        head_sha: headSha,
        head_ref: progress.headRef,
        base_ref: progress.baseRef,
        html_url: progress.htmlUrl,
        action: 'manual_trigger',
        source: 'sandbox',
        dry_run: dryRun,
        status: 'completed',
        review_mode: progress.reviewMode,
        verdict: 'COMMENT',
        counts: { blocker: 0, high: 0, medium: 1, low: 1 },
        report_file: reportFile,
        comment_action: dryRun ? 'dry_run' : 'sandbox_simulated',
        round: 1,
        alert_sent: false,
        duration_ms: 2350,
        llm_turns: stages.length,
        max_workers: 2,
        started_at: startedAt,
        finished_at: finishedAt,
      });

      const stats = data.dashboard.stats || {};
      stats.totalRuns = Number(stats.totalRuns || 0) + 1;
      stats.completedRuns = Number(stats.completedRuns || 0) + 1;
      if (dryRun) stats.dryRuns = Number(stats.dryRuns || 0) + 1;
      else stats.realRuns = Number(stats.realRuns || 0) + 1;
      if (stats.verdictCounts) {
        stats.verdictCounts.COMMENT = Number(stats.verdictCounts.COMMENT || 0) + 1;
      }
      data.dashboard.stats = stats;
      data.dashboard.inFlight = null;
      data.dashboard.generatedAt = finishedAt;
      broadcastSse('snapshot', data.dashboard);
    })();

    return {
      status: 'accepted',
      run_id: runId,
      repo,
      pr,
      report_file: reportFile,
      queue_length: 0,
    };
  }

  async function handlePreflight(data, payload) {
    const rg = data.dashboard.releaseGate;
    const ruleId = String(payload.ruleId || '').trim();
    const rule = (rg.rules || []).find((r) => r.id === ruleId);
    if (!rule) return makeJsonResponse({ error: `Production rule not found: ${ruleId}` }, 404);

    const existing = rg.latestPreflights[ruleId];
    const checkDefs = existing && Array.isArray(existing.checks) && existing.checks.length
      ? existing.checks
      : (rule.checks || []).map((c) => ({
          id: c.id,
          name: c.name,
          type: c.type,
          status: 'pass',
          blocking: c.required !== false,
          summary: 'Sandbox check passed.',
          details: [],
          durationMs: 45,
        }));

    const steps = checkDefs.map((c) => ({
      id: c.id,
      name: c.name,
      status: 'pending',
      summary: 'Pending',
      durationMs: 0,
    }));

    for (let i = 0; i < checkDefs.length; i += 1) {
      steps[i].status = 'running';
      steps[i].summary = 'Checking…';
      broadcastSse('release_preflight', {
        ruleId,
        ruleName: rule.name || ruleId,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        totalProbes: checkDefs.length,
        completedProbes: i,
        currentProbe: checkDefs[i].id,
        steps: clone(steps),
      });
      await delay(180);
      steps[i].status = checkDefs[i].status || 'pass';
      steps[i].summary = checkDefs[i].summary || 'OK';
      steps[i].durationMs = checkDefs[i].durationMs || 42;
      broadcastSse('release_preflight', {
        ruleId,
        ruleName: rule.name || ruleId,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        totalProbes: checkDefs.length,
        completedProbes: i + 1,
        currentProbe: '',
        steps: clone(steps),
      });
    }

    const now = new Date().toISOString();
    const blockers = checkDefs.filter((c) => c.status === 'fail' && c.blocking).length;
    const warnings = checkDefs.filter((c) => c.status === 'warn' || (c.status === 'fail' && !c.blocking)).length;
    const decision = blockers > 0 ? 'NO_GO' : (warnings > 0 ? 'CONDITIONAL_GO' : 'GO');

    const report = {
      preflightId: `sandbox-pf-${Date.now()}-${ruleId}`,
      ruleId,
      ruleName: rule.name || ruleId,
      repo: rule.repo,
      ref: payload.ref || rule.branch || rule.tagPattern || 'main',
      prNumber: payload.prNumber ? Number(payload.prNumber) : (existing?.prNumber ?? null),
      headSha: existing?.headSha || '',
      target: rule.target,
      effect: rule.effect || '',
      decision,
      blockers,
      warnings,
      checks: clone(checkDefs),
      evaluatedAt: now,
      evaluatedBy: String(payload.evaluatedBy || 'sandbox'),
    };
    rg.latestPreflights[ruleId] = report;
    recomputeReleaseSummary(rg);
    data.dashboard.generatedAt = now;
    broadcastSse('snapshot', data.dashboard);
    return makeJsonResponse(report, 200);
  }

  function animateSimulatedRelease(data, run) {
    const rg = data.dashboard.releaseGate;
    const setStage = (key, patch) => {
      const s = run.stages.find((x) => x.key === key);
      if (s) Object.assign(s, patch);
    };

    (async () => {
      await delay(500);
      const t1 = new Date().toISOString();
      run.jobs = [
        { id: 9101, name: 'validate', workflowId: 'deploy.yml', runNumber: 24, status: 'running', url: '', startedAt: t1, updatedAt: t1, durationMs: 0 },
        { id: 9102, name: 'build-bundle', workflowId: 'deploy.yml', runNumber: 24, status: 'waiting', url: '', startedAt: t1, updatedAt: t1, durationMs: 0 },
        { id: 9103, name: 'sync-target', workflowId: 'deploy.yml', runNumber: 24, status: 'waiting', url: '', startedAt: t1, updatedAt: t1, durationMs: 0 },
      ];
      run.workflowRun = {
        id: 9100,
        runNumber: 24,
        workflowId: 'deploy.yml',
        status: 'running',
        htmlUrl: '',
        startedAt: t1,
        stoppedAt: '',
        durationMs: 0,
      };
      setStage('pipeline', { status: 'running', summary: 'Run #24 running (0/3 jobs)' });
      run.events.push({ ts: t1, stage: 'pipeline', level: 'info', message: 'Simulated CI/CD workflow Run #24 started' });
      run.updatedAt = t1;
      broadcastSse('release_run', run);

      await delay(550);
      const t2 = new Date().toISOString();
      run.jobs[0].status = 'success';
      run.jobs[0].durationMs = 1200;
      run.jobs[1].status = 'success';
      run.jobs[1].durationMs = 2400;
      run.jobs[2].status = 'success';
      run.jobs[2].durationMs = 1800;
      run.workflowRun.status = 'success';
      run.workflowRun.stoppedAt = t2;
      run.workflowRun.durationMs = 5400;
      setStage('pipeline', { status: 'pass', summary: 'Run #24 passed (3/3 jobs)', finishedAt: t2 });
      setStage('verify', { status: 'running', summary: 'Running sandbox live verification probes…', startedAt: t2 });
      run.events.push({ ts: t2, stage: 'pipeline', level: 'success', message: 'All 3 simulated pipeline jobs passed' });
      run.currentStage = 'verify';
      run.updatedAt = t2;
      broadcastSse('release_run', run);

      await delay(500);
      const t3 = new Date().toISOString();
      run.verifyResults = [
        {
          id: 'sandbox-live-probe',
          name: 'Sandbox Post-Deploy Health Probe',
          url: `https://example.com/${run.target}`,
          status: 'pass',
          httpStatus: 200,
          summary: 'HTTP 200 · baseline match confirmed (simulated)',
          durationMs: 36,
        },
      ];
      setStage('verify', { status: 'pass', summary: '1/1 probe passed', finishedAt: t3 });
      setStage('closed', { status: 'pass', summary: 'Deployed and verified in sandbox', finishedAt: t3 });
      run.closedStatus = 'verified';
      run.currentStage = 'closed';
      run.finishedAt = t3;
      run.updatedAt = t3;
      run.events.push({ ts: t3, stage: 'verify', level: 'success', message: 'Post-deploy probe HTTP 200 · matches baseline' });
      run.events.push({ ts: t3, stage: 'closed', level: 'success', message: '6-stage sandbox release closed.' });
      recomputeReleaseSummary(rg);
      data.dashboard.generatedAt = t3;
      broadcastSse('release_run', run);
      broadcastSse('snapshot', data.dashboard);
    })();
  }

  function handleApprove(data, payload) {
    const rg = data.dashboard.releaseGate;
    const ruleId = String(payload.ruleId || '').trim();
    const rule = (rg.rules || []).find((r) => r.id === ruleId);
    if (!rule) return makeJsonResponse({ error: `Production rule not found: ${ruleId}` }, 404);

    const action = payload.action === 'reject' || payload.action === 'approve_ack'
      ? payload.action
      : 'approve_and_execute';
    const actor = String(payload.actor || '').trim();
    const reason = String(payload.reason || '').trim();
    if (!actor) return makeJsonResponse({ error: 'Approver (actor) is required.' }, 400);
    if (reason.length < 4) return makeJsonResponse({ error: 'Approval reason must be at least 4 characters.' }, 400);

    const latest = rg.latestPreflights[ruleId] || null;
    const decisionAtApproval = latest?.decision || 'CONDITIONAL_GO';
    const confirmTarget = String(payload.confirmTarget || '').trim();
    const overrideNoGo = Boolean(payload.overrideNoGo);
    const dryRun = Boolean(payload.dryRun);
    const prNumber = payload.prNumber ? Number(payload.prNumber) : (latest?.prNumber ?? null);

    if (action !== 'reject') {
      if (rule.requireConfirmPhrase !== false && confirmTarget !== rule.target) {
        return makeJsonResponse({ error: `Confirmation phrase mismatch. Type "${rule.target}" exactly to confirm.` }, 400);
      }
      if (decisionAtApproval === 'NO_GO') {
        if (!overrideNoGo) {
          return makeJsonResponse({ error: 'Release gate is NO_GO. Enable overrideNoGo with a detailed reason (>=10 chars).' }, 409);
        }
        if (reason.length < 10) {
          return makeJsonResponse({ error: 'Overriding a NO_GO decision requires a reason of at least 10 characters.' }, 400);
        }
      }
      if (action === 'approve_and_execute' && !dryRun && (rule.actionType || 'merge_pr') === 'merge_pr') {
        if (!Number.isInteger(prNumber) || prNumber <= 0) {
          return makeJsonResponse({ error: 'prNumber is required for merge_pr action.' }, 400);
        }
      }
    }

    const now = new Date().toISOString();
    const approvalId = `sandbox-rel-${Date.now()}-${ruleId}`;
    const isRejected = action === 'reject';
    const isAck = action === 'approve_ack' || rule.actionType === 'manual_ack';
    const isLiveExec = action === 'approve_and_execute' && !dryRun && !isAck;
    const executionStatus = isRejected ? 'rejected' : (dryRun ? 'dry_run' : (isAck ? 'recorded' : 'executed'));
    const executionDetail = isRejected
      ? `Rejected by ${actor} (sandbox).`
      : (dryRun
          ? `[sandbox dry-run] Would execute ${rule.actionType || 'merge_pr'} for ${rule.repo}${prNumber ? `#${prNumber}` : ''} -> ${rule.target}.`
          : (isAck
              ? `Manual approval recorded for ${rule.target} (sandbox).`
              : `[sandbox] Simulated execution for ${rule.repo}${prNumber ? `#${prNumber}` : ''} -> ${rule.target}.`));
    const closedStatus = isRejected ? 'rejected' : (dryRun ? 'dry_run' : (isAck ? 'recorded' : 'running'));

    const record = {
      approvalId,
      preflightId: latest?.preflightId,
      ruleId,
      repo: rule.repo,
      prNumber,
      ref: payload.ref || rule.branch || 'main',
      headSha: latest?.headSha || '',
      target: rule.target,
      effect: rule.effect || '',
      action,
      decisionAtApproval,
      overrideNoGo,
      actor,
      reason,
      dryRun,
      executionStatus,
      executionDetail,
      recordedAt: now,
      closedStatus,
    };

    const run = {
      runId: approvalId,
      approvalId,
      preflightId: latest?.preflightId,
      ruleId,
      ruleName: rule.name || ruleId,
      repo: rule.repo,
      prNumber,
      ref: record.ref,
      headSha: record.headSha,
      mergeCommitSha: isLiveExec ? 'deadbeefcafebabe1234567890abcdef12345678' : '',
      target: rule.target,
      action,
      actor,
      reason,
      dryRun,
      decisionAtApproval,
      overrideNoGo,
      closedStatus,
      currentStage: isLiveExec ? 'pipeline' : 'closed',
      stages: [
        { key: 'preflight', label: 'Preflight', status: decisionAtApproval === 'NO_GO' ? 'fail' : (decisionAtApproval === 'CONDITIONAL_GO' ? 'warn' : 'pass'), summary: decisionAtApproval, finishedAt: now },
        { key: 'approval', label: 'Approval', status: isRejected ? 'fail' : 'pass', summary: isRejected ? `Rejected by ${actor}` : `Approved by ${actor}`, finishedAt: now },
        { key: 'merge', label: 'Trigger', status: isLiveExec ? 'pass' : 'skipped', summary: isLiveExec ? 'Simulated trigger accepted' : executionStatus, finishedAt: isLiveExec ? now : undefined },
        { key: 'pipeline', label: 'Pipeline', status: isLiveExec ? 'running' : 'skipped', summary: isLiveExec ? 'Starting simulated pipeline…' : 'Skipped' },
        { key: 'verify', label: 'Live Verify', status: isLiveExec ? 'pending' : 'skipped', summary: isLiveExec ? 'Pending' : 'Skipped' },
        { key: 'closed', label: 'Closed', status: isLiveExec ? 'pending' : (isRejected ? 'warn' : 'pass'), summary: isLiveExec ? 'Pending' : executionStatus, finishedAt: isLiveExec ? undefined : now },
      ],
      workflowRun: null,
      jobs: [],
      verifyResults: [],
      events: [{ ts: now, stage: isLiveExec ? 'merge' : 'closed', level: isRejected ? 'warn' : 'success', message: executionDetail }],
      startedAt: now,
      updatedAt: now,
      finishedAt: isLiveExec ? '' : now,
    };

    rg.recentApprovals = [record, ...(rg.recentApprovals || [])];
    rg.runs = [run, ...(rg.runs || [])];
    recomputeReleaseSummary(rg);
    data.dashboard.generatedAt = now;
    broadcastSse('release_run', run);
    broadcastSse('snapshot', data.dashboard);

    if (isLiveExec) animateSimulatedRelease(data, run);
    return makeJsonResponse({ ...record, run }, 200);
  }

  function handleSync(data, payload) {
    const rg = data.dashboard.releaseGate;
    const approvalId = String(payload.approvalId || '').trim();
    const run = (rg.runs || []).find((r) => r.approvalId === approvalId);
    if (!run) return makeJsonResponse({ error: `Release run not found: ${approvalId}` }, 404);
    const now = new Date().toISOString();
    run.updatedAt = now;
    run.events = Array.isArray(run.events) ? run.events : [];
    run.events.push({ ts: now, stage: run.currentStage || 'closed', level: 'info', message: 'Live sandbox re-sync completed.' });
    broadcastSse('release_run', run);
    broadcastSse('snapshot', data.dashboard);
    return makeJsonResponse(run, 200);
  }

  async function readBodyJson(input, init) {
    if (init && typeof init.body === 'string') {
      try { return JSON.parse(init.body); } catch { return {}; }
    }
    if (input instanceof Request) {
      try { return await input.json(); } catch { return {}; }
    }
    return {};
  }

  window.fetch = async function (input, init) {
    const rawUrl = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
    let parsed = null;
    try {
      parsed = new URL(rawUrl, window.location.href);
    } catch {
      return nativeFetch(input, init);
    }
    if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith('/api/v1/')) {
      return nativeFetch(input, init);
    }

    const method = String((init && init.method) || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const data = await ensureLoaded();

    if (method === 'GET' && parsed.pathname === '/api/v1/dashboard') {
      return makeJsonResponse(data.dashboard, 200);
    }
    if (method === 'GET' && parsed.pathname === '/api/v1/open-prs') {
      return makeJsonResponse({
        org: data.dashboard.service.forgejoOrg || 'acme',
        count: data.openPrs.length,
        pulls: data.openPrs,
      }, 200);
    }
    if (method === 'GET' && parsed.pathname.startsWith('/api/v1/reports/')) {
      const filename = decodeURIComponent(parsed.pathname.slice('/api/v1/reports/'.length));
      if (!Object.prototype.hasOwnProperty.call(data.reports, filename)) {
        return makeJsonResponse({ error: 'report not found' }, 404);
      }
      return makeTextResponse(data.reports[filename], 200);
    }
    if (method === 'GET' && parsed.pathname === '/api/v1/release/overview') {
      return makeJsonResponse(data.dashboard.releaseGate, 200);
    }
    const jobLogMatch = parsed.pathname.match(/^\/api\/v1\/release\/runs\/([^/]+)\/jobs\/(\d+)\/log$/);
    if (method === 'GET' && jobLogMatch) {
      const approvalId = decodeURIComponent(jobLogMatch[1]);
      const jobId = Number.parseInt(jobLogMatch[2], 10);
      const rg = data.dashboard.releaseGate || {};
      const run = (rg.runs || []).find((r) => r.approvalId === approvalId);
      const job = run && (run.jobs || []).find((j) => Number(j.id) === jobId);
      if (!run || !job) {
        return makeJsonResponse({ error: `Job ${jobId} not found in ${approvalId}` }, 404);
      }
      const excerpt = [
        `##[group]Run ${job.name}`,
        `2026-12-31T08:10:01.000Z Starting job ${job.name} (run #${job.runNumber})`,
        `2026-12-31T08:10:04.220Z Target environment: ${run.target}`,
        job.status === 'failure' || job.status === 'failed'
          ? '##[error]Deployment probe failed with HTTP 503'
          : `2026-12-31T08:10:12.100Z Completed ${job.name} cleanly (exit code 0).`,
        '##[endgroup]',
      ].join('\n');
      const lines = excerpt.split('\n');
      const errorLines = lines
        .map((l, idx) => (/##\[error\]|\bERROR\b|FAILED/.test(l) ? idx + 1 : 0))
        .filter((n) => n > 0);
      return makeJsonResponse({
        jobId: job.id,
        jobName: job.name,
        provider: 'github',
        status: job.status,
        available: true,
        truncated: false,
        totalLines: lines.length,
        errorLines,
        excerpt,
        htmlUrl: job.url || '',
        fetchedAt: new Date().toISOString(),
        note: 'Static sandbox preview log (GitHub Pages).',
      }, 200);
    }
    if (method === 'GET' && parsed.pathname === '/api/v1/release/runs') {
      return makeJsonResponse({ runs: data.dashboard.releaseGate.runs || [], activePreflights: [] }, 200);
    }
    if (method === 'POST' && parsed.pathname === '/api/v1/trigger') {
      const payload = await readBodyJson(input, init);
      const repo = String(payload.repo || '').trim();
      const pr = Number(payload.pr);
      if (!repo || !Number.isFinite(pr) || pr <= 0) {
        return makeJsonResponse({ error: 'repo and positive pr number are required' }, 400);
      }
      return makeJsonResponse(runSimulatedReview(data, payload), 202);
    }
    if (method === 'POST' && parsed.pathname === '/api/v1/release/preflight') {
      const payload = await readBodyJson(input, init);
      return handlePreflight(data, payload);
    }
    if (method === 'POST' && parsed.pathname === '/api/v1/release/approve') {
      const payload = await readBodyJson(input, init);
      return handleApprove(data, payload);
    }
    if (method === 'POST' && parsed.pathname === '/api/v1/release/sync') {
      const payload = await readBodyJson(input, init);
      return handleSync(data, payload);
    }
    return makeJsonResponse({ error: `Sandbox route not implemented: ${method} ${parsed.pathname}` }, 404);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', patchDemoBanner);
  } else {
    patchDemoBanner();
  }
}());

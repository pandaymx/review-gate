const STAGES = [
  { key: 'queued', label: '1. Queued' },
  { key: 'starting', label: '2. Starting' },
  { key: 'reviewing', label: '3. Reviewing' },
  { key: 'parallel_subagents', label: '4. Parallel' },
  { key: 'writing_report', label: '5. Report' },
  { key: 'publishing', label: '6. Publishing' },
];

const state = {
  dashboard: null,
  openPrs: [],
  currentMarkdown: '',
  tickTimer: null,
  es: null,
  deepLinkHandled: false,
  highlightedRunId: '',
  activeTab: 'overview',
  highlightRuleId: '',
  selectedReleaseRunId: '',
  livePreflights: {},
};

const $ = (id) => document.getElementById(id);

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '-';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function fmtTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function safeHref(raw) {
  const s = String(raw || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

function renderTopbar(svc) {
  const dot = $('serviceDot');
  dot.className = `brand-dot ${svc?.status === 'ok' ? 'online' : 'offline'}`;
  const title = svc?.dashboardTitle || 'Review Gate';
  $('brandTitle').textContent = title;
  document.title = `${title} — Live PR Merge Gate Dashboard`;
  $('demoBadge').hidden = !svc?.demoMode;
  $('runnerBadge').textContent = `Runner: ${svc?.runnerType || '-'} · ${svc?.model || '-'}`;
  const flags = [];
  flags.push(svc?.autoPostPrComment ? 'Auto comment' : 'Report only');
  if (svc?.autoRequestChanges) flags.push('Blocking review');
  flags.push(`Timeout ${svc?.timeoutSeconds || '-'}s`);
  $('policyBadge').textContent = flags.join(' · ');
  $('openPrsHeading').textContent = svc?.forgejoOrg ? `Open PRs (${svc.forgejoOrg})` : 'Open PRs';
}

function populateRepoSuggestions(svc, history) {
  const list = $('repoSuggestions');
  if (!list) return;
  const set = new Set();
  for (const r of svc?.repoSuggestions || []) if (r) set.add(r);
  for (const h of history || []) if (h.repo) set.add(h.repo);
  for (const p of state.openPrs || []) if (p.repo) set.add(p.repo);
  list.innerHTML = [...set].sort().map((r) => `<option value="${esc(r)}"></option>`).join('');
}

function renderLiveCard(inFlight, queue) {
  const card = $('liveSection');
  const body = $('liveBody');

  if (!inFlight) {
    card.classList.remove('running');
    const qHtml = queue && queue.length
      ? `<div class="queue-strip">Queued (${queue.length}): ${queue.map((q) => `<code>${esc(q.repo)}#${esc(q.pr)}</code>`).join(', ')}</div>`
      : '';
    body.innerHTML = `
      <div class="idle-box">
        <div>Idle and ready — listening for <code>pull_request</code> / <code>pull_request_sync</code> webhooks (serial queue).</div>
        <div>Trigger a dry-run or live review from the <strong>Open PRs</strong> table below.</div>
      </div>
      ${qHtml}
    `;
    return;
  }

  card.classList.add('running');
  const stageIdx = Math.max(0, STAGES.findIndex((s) => s.key === inFlight.stage));
  const stepsHtml = STAGES.map((st, idx) => {
    let cls = 'stage-step';
    if (inFlight.stage === 'failed' && idx === stageIdx) cls += ' failed';
    else if (inFlight.stage === 'completed' || idx < stageIdx) cls += ' done';
    else if (idx === stageIdx) cls += ' active';
    return `<div class="${cls}">${esc(st.label)}</div>`;
  }).join('');

  const elapsedMs = Math.max(0, Date.now() - Date.parse(inFlight.startedAt || new Date().toISOString()));
  const budgetMs = (inFlight.timeoutSeconds || 600) * 1000;
  const pct = Math.min(100, (elapsedMs / budgetMs) * 100);
  const prUrl = safeHref(inFlight.htmlUrl);
  const prLink = prUrl
    ? `<a href="${esc(prUrl)}" target="_blank" rel="noopener noreferrer">${esc(inFlight.repo)}#${esc(inFlight.pr)}</a>`
    : `${esc(inFlight.repo)}#${esc(inFlight.pr)}`;

  const eventsHtml = (inFlight.events || []).slice().reverse().map((ev) => (
    `<div class="event-line"><span class="event-ts">${esc(fmtTime(ev.ts))}</span><span class="event-msg ${esc(ev.level || '')}">${esc(ev.message)}</span></div>`
  )).join('') || '<div class="muted">Waiting for first event…</div>';

  const queueHtml = queue && queue.length
    ? `<div class="queue-strip">Waiting in queue (${queue.length}): ${queue.map((q) => `<code>${esc(q.repo)}#${esc(q.pr)}</code>`).join(', ')}</div>`
    : '';

  body.innerHTML = `
    <div class="live-header">
      <div class="live-title">
        <span class="pulse-dot"></span>
        <span>${prLink}</span>
        ${inFlight.dryRun ? '<span class="badge b-dry">DRY-RUN</span>' : '<span class="badge b-comment">LIVE</span>'}
        <span class="badge b-muted">${esc(inFlight.reviewMode || 'full')}</span>
        <span class="badge b-muted">${esc((inFlight.headSha || '').slice(0, 12))}</span>
        <span class="badge b-muted">${esc(inFlight.source || 'webhook')}</span>
      </div>
      <div class="muted">${esc(inFlight.title || '')}</div>
    </div>
    <div class="stage-steps">${stepsHtml}</div>
    <div class="budget-wrap">
      <div class="budget-meta">
        <span>Elapsed <strong id="liveElapsed">${esc(fmtDuration(elapsedMs))}</strong></span>
        <span>Budget ${esc(fmtDuration(budgetMs))} (${pct.toFixed(0)}%)</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill ${pct > 75 ? 'warn' : ''}" id="liveProgressBar" style="width:${pct.toFixed(1)}%"></div>
      </div>
    </div>
    <div class="live-metrics">
      <div class="mini-metric"><div class="lbl">Inference Turns</div><div class="val">${esc(inFlight.llmTurns ?? 0)}</div></div>
      <div class="mini-metric"><div class="lbl">Channels (active / total / done)</div><div class="val">${esc(inFlight.activeWorkers ?? 0)} / ${esc(inFlight.totalWorkers ?? 1)} / ${esc(inFlight.completedWorkers ?? 0)}</div></div>
      <div class="mini-metric"><div class="lbl">Report Size</div><div class="val">${inFlight.reportBytes ? `${(inFlight.reportBytes / 1024).toFixed(1)} KB` : '0 KB'}</div></div>
      <div class="mini-metric"><div class="lbl">Last Activity</div><div class="val" style="font-size:14px">${esc(fmtTime(inFlight.lastActivityAt))}</div></div>
    </div>
    <div class="event-log">${eventsHtml}</div>
    ${queueHtml}
  `;
}

function renderKpis(stats) {
  $('kpiTotalRuns').textContent = stats.totalRuns ?? 0;
  $('kpiRunsBreakdown').textContent = `Live ${stats.realRuns ?? 0} · Dry-run ${stats.dryRuns ?? 0}`;
  $('kpiSuccessRate').textContent = stats.totalRuns ? `${stats.successRate ?? 0}%` : '-';
  $('kpiSuccessSub').textContent = `Completed ${stats.completedRuns ?? 0} · Failed ${stats.failedRuns ?? 0}`;
  $('kpiAvgDuration').textContent = fmtDuration(stats.avgDurationMs);
  $('kpiP90Duration').textContent = `P90: ${fmtDuration(stats.p90DurationMs)}`;

  const sev = stats.severityTotals || {};
  const totalIssues = (sev.blocker || 0) + (sev.high || 0) + (sev.medium || 0) + (sev.low || 0);
  $('kpiTotalIssues').textContent = totalIssues;
  $('kpiIssuesBreakdown').textContent = `B:${sev.blocker || 0} H:${sev.high || 0} M:${sev.medium || 0} L:${sev.low || 0}`;

  const vc = stats.verdictCounts || {};
  const vSum = (vc.APPROVE || 0) + (vc.COMMENT || 0) + (vc.REQUEST_CHANGES || 0);
  const bar = $('verdictBar');
  if (vSum > 0) {
    bar.innerHTML = [
      `<div class="vb-approve" style="width:${((vc.APPROVE || 0) / vSum) * 100}%" title="APPROVE: ${vc.APPROVE || 0}"></div>`,
      `<div class="vb-comment" style="width:${((vc.COMMENT || 0) / vSum) * 100}%" title="COMMENT: ${vc.COMMENT || 0}"></div>`,
      `<div class="vb-req" style="width:${((vc.REQUEST_CHANGES || 0) / vSum) * 100}%" title="REQUEST_CHANGES: ${vc.REQUEST_CHANGES || 0}"></div>`,
    ].join('');
  } else {
    bar.innerHTML = '';
  }
  $('verdictLegend').textContent = `APPROVE ${vc.APPROVE || 0} · COMMENT ${vc.COMMENT || 0} · REQ_CHG ${vc.REQUEST_CHANGES || 0}`;
}

function renderTrendChart(days) {
  const wrap = $('trendChart');
  if (!Array.isArray(days) || days.length === 0) {
    wrap.innerHTML = '<div class="muted">No trend data yet</div>';
    return;
  }
  const W = 680;
  const H = 210;
  const padL = 32;
  const padR = 12;
  const padT = 16;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxVal = Math.max(2, ...days.map((d) => Math.max(d.runs || 0, d.riskHits || 0)));
  const step = innerW / days.length;
  const barW = Math.max(6, Math.min(18, step * 0.34));

  const gridLines = [0, 0.5, 1].map((r) => {
    const y = padT + innerH * (1 - r);
    const val = Math.round(maxVal * r);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#243248" stroke-dasharray="3 3" />
            <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#8ea0b8">${val}</text>`;
  }).join('');

  const bars = days.map((d, i) => {
    const cx = padL + i * step + step / 2;
    const hRuns = ((d.runs || 0) / maxVal) * innerH;
    const hRisk = ((d.riskHits || 0) / maxVal) * innerH;
    const label = String(d.date || '').slice(5);
    return `<g>
      <rect x="${cx - barW - 1}" y="${padT + innerH - hRuns}" width="${barW}" height="${hRuns}" rx="2" fill="#3b82f6">
        <title>${esc(d.date)}: ${d.runs || 0} review(s)</title>
      </rect>
      <rect x="${cx + 1}" y="${padT + innerH - hRisk}" width="${barW}" height="${hRisk}" rx="2" fill="#f59e0b">
        <title>${esc(d.date)}: ${d.riskHits || 0} Blocker/High hit(s)</title>
      </rect>
      ${i % 2 === 0 || i === days.length - 1 ? `<text x="${cx}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#8ea0b8">${esc(label)}</text>` : ''}
    </g>`;
  }).join('');

  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${gridLines}${bars}</svg>`;
}

function renderRepoStats(byRepo) {
  $('repoCountText').textContent = `${(byRepo || []).length} repositories`;
  const tbody = $('repoStatsBody');
  if (!byRepo || byRepo.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No repository stats yet</td></tr>';
    return;
  }
  tbody.innerHTML = byRepo.map((r) => `
    <tr>
      <td><code>${esc(r.repo)}</code></td>
      <td>${esc(r.runs)}</td>
      <td>${esc(fmtDuration(r.avgDurationMs))}</td>
      <td class="issue-chips">
        <span class="${r.counts.blocker ? 'ic-b' : ''}">${r.counts.blocker}</span>/
        <span class="${r.counts.high ? 'ic-h' : ''}">${r.counts.high}</span>/
        ${r.counts.medium}/${r.counts.low}
      </td>
      <td class="muted">${esc(fmtTime(r.lastAt))}</td>
    </tr>
  `).join('');
}

function renderOpenPrs(pulls) {
  $('openPrCountText').textContent = `${pulls.length} open PR(s)`;
  $('tabCodeBadge').textContent = String(pulls.length);
  const prodMatches = pulls.filter((p) => Boolean(p.production_impact));
  $('rgKpiProdPrs').textContent = String(prodMatches.length);
  const tbody = $('openPrsBody');
  if (!pulls.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No open pull requests found</td></tr>';
    return;
  }
  tbody.innerHTML = pulls.map((p) => {
    const url = safeHref(p.html_url);
    const impact = p.production_impact;
    const prodBadge = impact
      ? ` <span class="badge b-prod" title="${esc(impact.effect || '')}">PROD · ${esc(impact.target)}</span>`
      : '';
    const releaseBtn = impact
      ? ` <button class="btn btn-sm btn-danger" data-jump-rule="${esc(impact.ruleId)}" type="button">Release Gate</button>`
      : '';
    return `
      <tr>
        <td>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(p.repo)}#${esc(p.number)}</a>` : `${esc(p.repo)}#${esc(p.number)}`}</td>
        <td>${esc(p.title)}${p.draft ? ' <span class="badge b-muted">DRAFT</span>' : ''}${prodBadge}</td>
        <td class="muted"><code>${esc(p.head_ref)}</code> → <code>${esc(p.base_ref)}</code></td>
        <td><code>${esc((p.head_sha || '').slice(0, 12))}</code></td>
        <td>${p.already_reviewed ? '<span class="badge b-approve">Reviewed</span>' : '<span class="badge b-warn">Pending</span>'}</td>
        <td>
          <button class="btn btn-sm" data-trigger-repo="${esc(p.repo)}" data-trigger-pr="${esc(p.number)}" data-trigger-dry="true" type="button">Dry-Run</button>
          <button class="btn btn-sm btn-primary" data-trigger-repo="${esc(p.repo)}" data-trigger-pr="${esc(p.number)}" data-trigger-dry="false" type="button">Review</button>${releaseBtn}
        </td>
      </tr>
    `;
  }).join('');
}

function decisionBadge(decision) {
  if (decision === 'GO') return '<span class="badge b-approve">GO</span>';
  if (decision === 'NO_GO') return '<span class="badge b-req">NO_GO</span>';
  if (decision === 'CONDITIONAL_GO') return '<span class="badge b-warn">CONDITIONAL_GO</span>';
  return '<span class="badge b-muted">NOT EVALUATED</span>';
}

function checkStatusBadge(status) {
  if (status === 'pass') return '<span class="badge b-approve">PASS</span>';
  if (status === 'warn') return '<span class="badge b-warn">WARN</span>';
  if (status === 'fail') return '<span class="badge b-req">FAIL</span>';
  return '<span class="badge b-muted">SKIP</span>';
}

function closedStatusBadge(status) {
  if (status === 'running') return '<span class="badge b-comment">⏳ RUNNING</span>';
  if (status === 'verified') return '<span class="badge b-approve">✅ VERIFIED</span>';
  if (status === 'verify_warn') return '<span class="badge b-warn">⚠️ DRIFT WARN</span>';
  if (status === 'deploy_failed') return '<span class="badge b-req">❌ DEPLOY FAIL</span>';
  if (status === 'merge_failed') return '<span class="badge b-req">❌ EXEC FAIL</span>';
  if (status === 'recorded') return '<span class="badge b-comment">ACK RECORDED</span>';
  if (status === 'dry_run') return '<span class="badge b-dry">DRY_RUN</span>';
  if (status === 'rejected') return '<span class="badge b-warn">REJECTED</span>';
  return `<span class="badge b-muted">${esc(status || 'UNKNOWN')}</span>`;
}

function stageBadge(status) {
  if (status === 'running') return '<span class="badge b-comment">RUN</span>';
  if (status === 'pass') return '<span class="badge b-approve">OK</span>';
  if (status === 'warn') return '<span class="badge b-warn">WARN</span>';
  if (status === 'fail') return '<span class="badge b-req">FAIL</span>';
  return '<span class="badge b-muted">SKIP</span>';
}

function shortTime(iso) {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '--:--:--' : d.toTimeString().slice(0, 8);
}

function focusReleaseRun(approvalId) {
  if (!approvalId) return;
  state.selectedReleaseRunId = approvalId;
  renderReleasePipeline(state.dashboard?.releaseGate || {});
  const host = $('rgPipelineHost');
  if (host && typeof host.scrollIntoView === 'function') host.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderReleasePipeline(rg) {
  const host = $('rgPipelineHost');
  if (!host) return;
  const runs = Array.isArray(rg?.runs) ? rg.runs : [];
  if (!runs.length) {
    host.innerHTML = '<div class="rg-pipeline-card"><div class="muted">6-stage closed loop: Preflight → Approval → Trigger → Pipeline → Live Verify → Closed Audit. Approve a rule below to stream execution here.</div></div>';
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
    const active = r.approvalId === selected.approvalId ? ' active' : '';
    const icon = r.closedStatus === 'verified' ? '✅' : (r.closedStatus === 'verify_warn' ? '⚠️' : (r.closedStatus === 'running' ? '⏳' : '•'));
    return `<button type="button" class="rg-run-tab${active}" data-rg-select-run="${esc(r.approvalId)}">${icon} ${esc(r.repo.split('/').pop())}${r.prNumber ? `#${esc(r.prNumber)}` : (r.ref ? `@${esc(r.ref)}` : '')}</button>`;
  }).join('');
  const stages = (selected.stages || []).map((st, idx) => `
    <div class="rg-step is-${esc(st.status || 'pending')}">
      <div class="rg-step-top"><span>0${idx + 1} ${esc(st.label)}</span>${stageBadge(st.status)}</div>
      <div class="rg-step-summary">${esc(st.summary || '')}</div>
    </div>`).join('');
  const jobs = Array.isArray(selected.jobs) ? selected.jobs : [];
  const jobsHtml = jobs.length
    ? jobs.map((j) => `<div class="rg-job-row"><div><strong>${esc(j.name)}</strong><div class="muted"><code>${esc(j.workflowId)}</code> · #${esc(j.runNumber)} · ${esc(fmtDuration(j.durationMs))}</div></div>${stageBadge(j.status === 'success' ? 'pass' : (j.status === 'failure' || j.status === 'failed' ? 'fail' : (j.status === 'running' ? 'running' : 'skipped')))}</div>`).join('')
    : '<div class="muted">No CI/CD jobs linked for this execution.</div>';
  const verifies = Array.isArray(selected.verifyResults) ? selected.verifyResults : [];
  const verifiesHtml = verifies.length
    ? verifies.map((v) => `<div class="rg-verify-row is-${esc(v.status)}"><div><strong>${esc(v.name)}</strong><div class="muted"><code>${esc(v.url)}</code></div><div>${esc(v.summary || '')}</div></div><div style="text-align:right;">${checkStatusBadge(v.status)}<div class="muted">${v.httpStatus ? `HTTP ${esc(v.httpStatus)}` : 'ERR'}</div></div></div>`).join('')
    : '<div class="muted">No post-deploy probes executed.</div>';
  const events = Array.isArray(selected.events) ? selected.events : [];
  const eventsHtml = events.length
    ? events.map((ev) => `<div class="rg-event-line is-${esc(ev.level || 'info')}"><span class="rg-event-ts">${esc(shortTime(ev.ts))}</span><span class="rg-event-stage">[${esc(ev.stage)}]</span><span class="rg-event-msg">${esc(ev.message)}</span></div>`).join('')
    : '<div class="muted">No events recorded.</div>';
  const wfUrl = safeHref(selected.workflowRun?.htmlUrl);
  const canSync = selected.action === 'approve_and_execute' && !selected.dryRun && selected.closedStatus !== 'rejected' && selected.closedStatus !== 'merge_failed';
  host.innerHTML = `
    <div class="rg-run-tabs">${tabs}</div>
    <section class="rg-pipeline-card ${cls}">
      <div class="card-head" style="margin-bottom:0;">
        <div>
          <h2 style="margin:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">${esc(selected.ruleName || selected.ruleId)} ${closedStatusBadge(selected.closedStatus)}</h2>
          <div class="muted"><code>${esc(selected.repo)}${selected.prNumber ? `#${esc(selected.prNumber)}` : (selected.ref ? `@${esc(selected.ref)}` : '')}</code> → <code>${esc(selected.target)}</code> · Actor: ${esc(selected.actor)}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${wfUrl ? `<a class="btn btn-ghost btn-sm" href="${esc(wfUrl)}" target="_blank" rel="noopener noreferrer">Run #${esc(selected.workflowRun.runNumber)} ↗</a>` : ''}
          ${canSync ? `<button class="btn btn-sm" type="button" data-rg-sync="${esc(selected.approvalId)}">Sync Pipeline &amp; Verify</button>` : ''}
        </div>
      </div>
      <div class="rg-stepper">${stages}</div>
      <div class="rg-pipe-split">
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="rg-sub-panel"><strong>Pipeline Jobs (${jobs.length})</strong>${jobsHtml}</div>
          <div class="rg-sub-panel"><strong>Post-Deploy Live Probes (${verifies.length})</strong>${verifiesHtml}</div>
        </div>
        <div class="rg-sub-panel"><strong>Live Event Timeline (${events.length})</strong><div class="rg-events-log">${eventsHtml}</div></div>
      </div>
    </section>`;
}

function renderOverview(dashboard) {
  if (!dashboard) return;
  const rg = dashboard.releaseGate || { rules: [], runs: [], latestPreflights: {}, summary: {} };
  const rgSum = rg.summary || {};
  const openPrs = Array.isArray(state.openPrs) ? state.openPrs : [];
  const prodPrs = openPrs.filter((p) => Boolean(p.production_impact));
  const history = Array.isArray(dashboard.history) ? dashboard.history : [];
  const runs = Array.isArray(rg.runs) ? rg.runs : [];
  const latestByPr = new Map();
  for (const h of history) {
    const k = `${h.repo}#${h.pr}`;
    if (!latestByPr.has(k)) latestByPr.set(k, h);
  }
  const blockingPrs = openPrs.filter((p) => {
    if (p.production_impact) return false;
    const rev = latestByPr.get(`${p.repo}#${p.number}`);
    const c = rev?.counts || {};
    return rev && (rev.verdict === 'REQUEST_CHANGES' || Number(c.blocker || 0) > 0 || Number(c.high || 0) > 0);
  });

  const actions = [];
  for (const p of prodPrs) {
    actions.push({
      priority: 'p0',
      tag: 'PROD PR',
      title: `${p.repo}#${p.number} ${p.title || ''}`,
      sub: `Target: ${p.production_impact?.target || '-'} · ${p.head_ref || ''} → ${p.base_ref || ''}`,
      kind: 'rule',
      ruleId: p.production_impact?.ruleId || '',
      btnLabel: 'Inspect / Approve',
    });
  }
  for (const r of runs) {
    if (r.closedStatus !== 'verify_warn' && r.closedStatus !== 'deploy_failed') continue;
    const failV = (r.verifyResults || []).find((v) => v.status === 'fail');
    actions.push({
      priority: 'p0',
      tag: r.closedStatus === 'deploy_failed' ? 'DEPLOY FAIL' : 'DRIFT ALERT',
      title: `${r.ruleName || r.ruleId}${r.prNumber ? ` (#${r.prNumber})` : ''}`,
      sub: failV ? `${failV.name}: ${failV.summary}` : `Target: ${r.target}`,
      kind: 'run',
      approvalId: r.approvalId,
      btnLabel: 'Open 6-Stage Run',
    });
  }
  for (const p of blockingPrs) {
    const rev = latestByPr.get(`${p.repo}#${p.number}`);
    actions.push({
      priority: 'p1',
      tag: 'CODE BLOCK',
      title: `${p.repo}#${p.number} ${p.title || ''}`,
      sub: `Verdict: ${rev?.verdict || 'REQUEST_CHANGES'} · B:${rev?.counts?.blocker || 0} H:${rev?.counts?.high || 0}`,
      kind: 'code',
      btnLabel: 'Open Code Gate',
    });
  }

  $('tabOverviewBadge').textContent = String(actions.length);
  $('ovKpiOpenPrs').textContent = String(openPrs.length);
  $('ovKpiOpenSub').textContent = `Prod ${prodPrs.length} · Blocking ${blockingPrs.length}`;
  $('ovKpiLive').textContent = `${dashboard.inFlight ? 1 : 0} / ${(dashboard.queue || []).length}`;
  $('ovKpiRelease').textContent = `${rgSum.activeRuns || 0} / ${prodPrs.length}`;
  $('ovKpiHealth').textContent = `${rgSum.verified || 0} / ${rgSum.verifyWarn || 0} / ${rgSum.deployFailed || 0}`;
  $('ovActionBadge').textContent = `${actions.length} item(s)`;

  const actionList = $('ovActionList');
  if (!actions.length) {
    actionList.innerHTML = '<div class="ov-action-item is-ok"><div><strong>All clear</strong><div class="muted">No blocking PRs, pending prod merges, or post-deploy drift alerts.</div></div></div>';
  } else {
    actionList.innerHTML = actions.map((a) => `
      <div class="ov-action-item is-${a.priority}">
        <div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="badge ${a.priority === 'p0' ? 'b-req' : 'b-warn'}">${esc(a.tag)}</span><strong>${esc(a.title)}</strong></div>
          <div class="muted" style="margin-top:3px;">${esc(a.sub)}</div>
        </div>
        <button class="btn btn-sm ${a.priority === 'p0' ? 'btn-danger' : ''}" type="button" data-ov-kind="${esc(a.kind)}" data-ov-rule="${esc(a.ruleId || '')}" data-ov-run="${esc(a.approvalId || '')}">${esc(a.btnLabel)}</button>
      </div>`).join('');
  }

  const codeParts = ['<div class="ov-feed-lbl">Recent PR Reviews</div>'];
  for (const h of history.slice(0, 5)) {
    codeParts.push(`<button type="button" class="ov-feed-row" data-ov-open-report="${esc(h.report_file || '')}" data-ov-title="${esc(`${h.repo}#${h.pr} ${h.title || ''}`)}"><span><strong>${esc(h.repo)}#${esc(h.pr)}</strong> ${esc(h.title || '')}</span>${verdictBadge(h)}</button>`);
  }
  $('ovCodeFeed').innerHTML = codeParts.join('') || '<div class="muted">No reviews yet.</div>';

  const relParts = ['<div class="ov-feed-lbl">Production Rules</div>'];
  for (const rule of rg.rules || []) {
    const pf = (rg.latestPreflights || {})[rule.id] || null;
    const matchedPr = prodPrs.find((p) => p.production_impact?.ruleId === rule.id) || null;
    relParts.push(`<button type="button" class="ov-feed-row" data-ov-rule="${esc(rule.id)}"><span><strong>${esc(rule.name || rule.id)}</strong><div class="muted"><code>${esc(rule.repo)}</code> · ${matchedPr ? `PR #${esc(matchedPr.number)}` : 'No open PR'}</div></span>${decisionBadge(pf?.decision || '')}</button>`);
  }
  relParts.push('<div class="ov-feed-lbl">Recent 6-Stage Runs</div>');
  for (const rr of runs.slice(0, 4)) {
    relParts.push(`<button type="button" class="ov-feed-row" data-ov-run="${esc(rr.approvalId)}"><span><strong>${esc(rr.repo)}${rr.prNumber ? `#${esc(rr.prNumber)}` : (rr.ref ? `@${esc(rr.ref)}` : '')}</strong> · ${esc(rr.actor || '')}</span>${closedStatusBadge(rr.closedStatus)}</button>`);
  }
  $('ovReleaseFeed').innerHTML = relParts.join('');
}

function renderReleaseGate(rg) {
  const safeRg = rg || { enabled: false, rules: [], latestPreflights: {}, recentApprovals: [], runs: [], summary: { rulesCount: 0, go: 0, conditionalGo: 0, noGo: 0, totalApprovals: 0, activeRuns: 0, verified: 0, verifyWarn: 0, deployFailed: 0 } };
  const s = safeRg.summary || {};
  const runs = Array.isArray(safeRg.runs) ? safeRg.runs : [];
  const runsByApproval = new Map(runs.map((r) => [r.approvalId, r]));
  $('rgKpiRules').textContent = String(s.rulesCount || 0);
  $('rgKpiPolicyPath').textContent = safeRg.policyPath ? safeRg.policyPath.split('/').pop() : 'Configure release-gate.json';
  $('rgKpiHealth').textContent = `${s.verified || 0} / ${s.verifyWarn || 0} / ${s.deployFailed || 0}`;
  $('rgKpiApprovals').textContent = String(s.totalApprovals || 0);
  $('rgKpiProdPrs').textContent = String((state.openPrs || []).filter((p) => Boolean(p.production_impact)).length);
  $('releaseTokenBadge').hidden = !safeRg.approvalTokenRequired;
  const badgeCount = (s.activeRuns || 0) || (s.noGo || 0) || (safeRg.rules || []).length;
  $('tabReleaseBadge').textContent = String(badgeCount);
  $('rgRulesStatus').textContent = safeRg.enabled ? `${safeRg.rules.length} rule(s) active` : 'No production rules configured';

  renderReleasePipeline(safeRg);

  const container = $('rgRulesContainer');
  if (!safeRg.rules || safeRg.rules.length === 0) {
    container.innerHTML = '<div class="empty-cell">No production release rules configured. Copy <code>release-gate.example.json</code> to <code>release-gate.json</code> or set <code>RELEASE_POLICY_FILE</code>.</div>';
  } else {
    container.innerHTML = safeRg.rules.map((rule) => {
      const pf = (safeRg.latestPreflights || {})[rule.id] || null;
      const livePf = state.livePreflights[rule.id] || null;
      const matchedPr = (state.openPrs || []).find((p) => p.production_impact && p.production_impact.ruleId === rule.id) || null;
      const lastRun = runs.find((r) => r.ruleId === rule.id) || null;
      const baseForgejo = (state.dashboard?.service?.forgejoPublicBaseUrl || '').replace(/\/+$/, '');
      const compareUrl = rule.sourceBranch && rule.branch && baseForgejo
        ? `${baseForgejo}/${rule.repo}/compare/${encodeURIComponent(rule.branch)}...${encodeURIComponent(rule.sourceBranch)}`
        : '';
      const prInfo = matchedPr
        ? `<div>Open PR: <code>${esc(matchedPr.repo)}#${esc(matchedPr.number)}</code> (${esc(matchedPr.head_ref)} → ${esc(matchedPr.base_ref)})</div>`
        : `<div class="muted">No open PR targeting <code>${esc(rule.branch || 'main')}</code>${compareUrl ? ` · <a href="${esc(safeHref(compareUrl))}" target="_blank" rel="noopener noreferrer">Create ${esc(rule.sourceBranch)} → ${esc(rule.branch)} PR ↗</a>` : ''}</div>`;
      const liveHtml = livePf
        ? `<div class="rg-live-preflight"><strong>Live Pre-flight (${esc(livePf.completedProbes)}/${esc(livePf.totalProbes)})</strong>${(livePf.steps || []).map((st) => `<div class="rg-live-pf-step"><span>${esc(st.name)}</span>${stageBadge(st.status)}</div>`).join('')}</div>`
        : '';
      const checksHtml = liveHtml || (pf && Array.isArray(pf.checks) && pf.checks.length
        ? pf.checks.map((c) => {
            const details = Array.isArray(c.details) && c.details.length
              ? `<ul class="rg-check-details">${c.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`
              : '';
            return `
              <div class="rg-check-row">
                <div class="rg-check-top">
                  <span><strong>${esc(c.name)}</strong> <span class="muted">(${esc(c.type)}${c.blocking ? '' : ', optional'})</span></span>
                  ${checkStatusBadge(c.status)}
                </div>
                <div class="muted">${esc(c.summary || '')}</div>
                ${details}
              </div>
            `;
          }).join('')
        : '<div class="muted">No pre-flight report yet. Click <strong>Run Pre-flight</strong> to evaluate read-only probes.</div>');
      const hl = state.highlightRuleId === rule.id ? ' rg-highlight' : '';
      const prNumAttr = matchedPr ? String(matchedPr.number) : '';
      const refAttr = matchedPr ? (matchedPr.base_ref || rule.branch || 'main') : (pf?.ref || rule.branch || 'main');
      const approveBtnCls = matchedPr ? 'btn btn-sm btn-danger' : 'btn btn-sm';
      const approveBtnTxt = matchedPr ? 'Approve &amp; Execute…' : 'Ack / Specify PR…';
      return `
        <article class="rg-rule-card${hl}" data-rule-card="${esc(rule.id)}">
          <div class="rg-rule-head">
            <div>
              <div class="rg-rule-title">${esc(rule.name || rule.id)}</div>
              <div class="muted"><code>${esc(rule.repo)}</code> · ${esc(rule.branch ? `branch:${rule.branch}` : '')}${rule.tagPattern ? ` tag:${esc(rule.tagPattern)}` : ''} → <code>${esc(rule.target)}</code></div>
            </div>
            ${decisionBadge(pf?.decision || '')}
          </div>
          <div class="rg-effect">${esc(rule.effect || `Impacts ${rule.target}`)}</div>
          ${prInfo}
          <div class="rg-checks">${checksHtml}</div>
          <div class="rg-rule-actions">
            <span class="muted" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span>${pf ? `Evaluated ${esc(fmtTime(pf.evaluatedAt))} · B:${pf.blockers} W:${pf.warnings}` : `Action: ${esc(rule.actionType || 'merge_pr')}`}</span>
              ${lastRun ? `<button type="button" class="rg-last-run-btn" data-rg-focus-run="${esc(lastRun.approvalId)}">${closedStatusBadge(lastRun.closedStatus)}</button>` : ''}
            </span>
            <div>
              <button class="btn btn-sm" data-rg-preflight="${esc(rule.id)}" data-rg-pr="${esc(prNumAttr)}" data-rg-ref="${esc(refAttr)}" type="button">Run Pre-flight</button>
              <button class="${approveBtnCls}" data-rg-approve="${esc(rule.id)}" data-rg-pr="${esc(prNumAttr)}" data-rg-ref="${esc(refAttr)}" type="button">${approveBtnTxt}</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  const auditBody = $('rgAuditBody');
  const approvals = safeRg.recentApprovals || [];
  if (!approvals.length) {
    auditBody.innerHTML = '<tr><td colspan="7" class="empty-cell">No approval records yet</td></tr>';
  } else {
    auditBody.innerHTML = approvals.map((a) => {
      const matchedRun = runsByApproval.get(a.approvalId);
      const badge = matchedRun
        ? closedStatusBadge(matchedRun.closedStatus)
        : `<span class="badge ${a.executionStatus === 'executed' ? 'b-approve' : (a.executionStatus === 'rejected' || a.executionStatus === 'failed' ? 'b-req' : (a.executionStatus === 'dry_run' ? 'b-dry' : 'b-comment'))}">${esc(a.executionStatus)}</span>`;
      const wfUrl = safeHref(matchedRun?.workflowRun?.htmlUrl || a.workflowRunUrl);
      return `
        <tr class="rg-audit-row" data-rg-audit-run="${esc(a.approvalId)}">
          <td class="muted">${esc(fmtTime(a.recordedAt))}</td>
          <td><strong>${esc(a.ruleId)}</strong><div class="muted"><code>${esc(a.target)}</code></div></td>
          <td><code>${esc(a.repo)}${a.prNumber ? `#${esc(a.prNumber)}` : (a.ref ? `@${esc(a.ref)}` : '')}</code></td>
          <td>${decisionBadge(a.decisionAtApproval)}${a.overrideNoGo ? ' <span class="badge b-warn">OVERRIDE</span>' : ''}</td>
          <td>${badge}${wfUrl ? ` <a href="${esc(wfUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">Run ↗</a>` : ''}</td>
          <td>${esc(a.actor)}</td>
          <td><div>${esc(a.reason)}</div><div class="muted">${esc(a.executionDetail || '')}</div></td>
        </tr>
      `;
    }).join('');
  }
}

function switchTab(tab, highlightRuleId = '') {
  state.activeTab = tab === 'release' ? 'release' : (tab === 'code' ? 'code' : 'overview');
  if (highlightRuleId) state.highlightRuleId = highlightRuleId;
  $('paneOverview').hidden = state.activeTab !== 'overview';
  $('paneCodeGate').hidden = state.activeTab !== 'code';
  $('paneReleaseGate').hidden = state.activeTab !== 'release';
  $('tabOverview').classList.toggle('active', state.activeTab === 'overview');
  $('tabCodeGate').classList.toggle('active', state.activeTab === 'code');
  $('tabReleaseGate').classList.toggle('active', state.activeTab === 'release');
  if (state.activeTab === 'overview') renderOverview(state.dashboard);
  if (state.activeTab === 'release') {
    renderReleaseGate(state.dashboard?.releaseGate);
    if (highlightRuleId) {
      const card = document.querySelector(`[data-rule-card="${CSS.escape(highlightRuleId)}"]`);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function verdictBadge(item) {
  if (item.status === 'failed') return '<span class="badge b-failed">FAILED</span>';
  if (item.verdict === 'APPROVE') return '<span class="badge b-approve">APPROVE</span>';
  if (item.verdict === 'REQUEST_CHANGES') return '<span class="badge b-req">REQ_CHG</span>';
  if (item.verdict === 'OVERRIDE_PASS') return '<span class="badge b-warn">OVERRIDE</span>';
  return `<span class="badge b-comment">${esc(item.verdict || 'COMMENT')}</span>`;
}

function renderHistory(history) {
  const repoSel = $('filterRepo');
  const currentRepo = repoSel.value;
  const repos = [...new Set((history || []).map((h) => h.repo).filter(Boolean))].sort();
  repoSel.innerHTML = '<option value="">All repositories</option>' + repos.map((r) => `<option value="${esc(r)}"${r === currentRepo ? ' selected' : ''}>${esc(r)}</option>`).join('');

  const verdictFilter = $('filterVerdict').value;
  const filtered = (history || []).filter((item) => {
    if (currentRepo && item.repo !== currentRepo) return false;
    if (verdictFilter === 'FAILED' && item.status !== 'failed') return false;
    if (verdictFilter && verdictFilter !== 'FAILED' && item.verdict !== verdictFilter) return false;
    return true;
  });

  const tbody = $('historyBody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty-cell">No matching review records</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map((item) => {
    const c = item.counts || {};
    const reportFile = item.report_file || '';
    const hasReport = Boolean(reportFile);
    const commentText = item.comment_id ? `#${item.comment_id}` : (item.comment_action || '-');
    const isHighlighted = Boolean(state.highlightedRunId && item.run_id === state.highlightedRunId);
    const rowStyle = isHighlighted ? ' style="background:rgba(59,130,246,.16);outline:1px solid rgba(96,165,250,.55);"' : '';
    const modeLabel = item.review_mode ? ` · ${item.review_mode}` : '';
    return `
      <tr class="${hasReport ? 'clickable' : ''}"${rowStyle} data-run-id="${esc(item.run_id || '')}" data-report="${esc(reportFile)}" data-title="${esc(`${item.repo}#${item.pr}`)}" data-url="${esc(item.html_url || '')}" data-sub="${esc(`${fmtTime(item.finished_at || item.started_at)} · ${item.verdict || item.status}`)}">
        <td class="muted">${esc(fmtTime(item.finished_at || item.started_at))}</td>
        <td><strong>${esc(item.repo)}#${esc(item.pr)}</strong>${item.dry_run ? ' <span class="badge b-dry">DRY</span>' : ''}</td>
        <td><code>${esc((item.head_sha || '').slice(0, 12))}</code></td>
        <td class="muted">${esc(`${item.source || '-'}${modeLabel}`)}</td>
        <td>${verdictBadge(item)}</td>
        <td class="issue-chips">
          <span class="${c.blocker ? 'ic-b' : ''}">${c.blocker || 0}</span>/
          <span class="${c.high ? 'ic-h' : ''}">${c.high || 0}</span>/
          ${c.medium || 0}/${c.low || 0}
        </td>
        <td>${esc(fmtDuration(item.duration_ms))}</td>
        <td class="muted">${esc(commentText)}${item.alert_sent ? ' · <span class="badge b-warn">alerted</span>' : ''}</td>
        <td>${hasReport ? '<span class="badge b-comment">View</span>' : '<span class="muted">-</span>'}</td>
      </tr>
    `;
  }).join('');
}

function applyDeepLinkFromUrl(dashboard) {
  if (state.deepLinkHandled || !dashboard) return;
  const params = new URLSearchParams(window.location.search);
  const reportParam = String(params.get('report') || '').trim();
  const runParam = String(params.get('run') || '').trim();
  if (!reportParam && !runParam) {
    state.deepLinkHandled = true;
    return;
  }

  const history = Array.isArray(dashboard.history) ? dashboard.history : [];
  const safeReportRe = /^[a-zA-Z0-9._-]+\.md$/;

  if (reportParam && !reportParam.includes('..') && safeReportRe.test(reportParam)) {
    const matched = history.find((h) => h.report_file === reportParam) || (runParam ? history.find((h) => h.run_id === runParam) : null);
    state.deepLinkHandled = true;
    if (matched?.run_id) {
      state.highlightedRunId = matched.run_id;
      renderHistory(history);
    }
    const title = matched ? `${matched.repo}#${matched.pr}` : reportParam;
    const url = matched?.html_url || '';
    const sub = matched ? `${fmtTime(matched.finished_at || matched.started_at)} · ${matched.verdict || matched.status}` : reportParam;
    openReport(reportParam, title, url, sub);
    return;
  }

  if (runParam) {
    const isLive = dashboard.inFlight?.runId === runParam || (dashboard.queue || []).some((q) => q.runId === runParam);
    if (isLive) {
      state.deepLinkHandled = true;
      const liveEl = $('liveSection');
      if (liveEl) liveEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const matched = history.find((h) => h.run_id === runParam);
    if (matched) {
      state.deepLinkHandled = true;
      state.highlightedRunId = runParam;
      renderHistory(history);
      if (matched.report_file) {
        openReport(
          matched.report_file,
          `${matched.repo}#${matched.pr}`,
          matched.html_url || '',
          `${fmtTime(matched.finished_at || matched.started_at)} · ${matched.verdict || matched.status}`,
        );
      }
    }
  }
}

function renderAll(dashboard) {
  state.dashboard = dashboard;
  $('lastUpdateText').textContent = `Synced: ${fmtTime(dashboard.generatedAt)}`;
  renderTopbar(dashboard.service);
  populateRepoSuggestions(dashboard.service, dashboard.history);
  renderLiveCard(dashboard.inFlight, dashboard.queue);
  renderKpis(dashboard.stats || {});
  renderTrendChart(dashboard.stats?.dailyTrend || []);
  renderRepoStats(dashboard.stats?.byRepo || []);
  renderHistory(dashboard.history || []);
  renderReleaseGate(dashboard.releaseGate);
  renderOverview(dashboard);
  applyDeepLinkFromUrl(dashboard);
}

/* Safe Markdown Renderer (strictly escapes HTML first) */
function renderInlineMd(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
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

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trim().startsWith('```')) {
      closeList(); closeTable();
      if (inCode) {
        out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(raw);
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      closeList(); closeTable();
      continue;
    }
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cells = trimmed.slice(1, -1).split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      closeList();
      if (!inTable) {
        out.push('<table><thead><tr>' + cells.map((c) => `<th>${renderInlineMd(esc(c))}</th>`).join('') + '</tr></thead><tbody>');
        inTable = true;
      } else {
        out.push('<tr>' + cells.map((c) => `<td>${renderInlineMd(esc(c))}</td>`).join('') + '</tr>');
      }
      continue;
    }
    closeTable();

    const h = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      closeList();
      const lvl = h[1].length;
      out.push(`<h${lvl}>${renderInlineMd(esc(h[2]))}</h${lvl}>`);
      continue;
    }
    if (trimmed.startsWith('> ')) {
      closeList();
      out.push(`<blockquote>${renderInlineMd(esc(trimmed.slice(2)))}</blockquote>`);
      continue;
    }
    const li = trimmed.match(/^[-*]\s+(.*)$/);
    if (li) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${renderInlineMd(esc(li[1]))}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${renderInlineMd(esc(trimmed))}</p>`);
  }
  closeList(); closeTable();
  if (inCode) out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`);
  return out.join('\n');
}

async function openReport(file, title, url, sub) {
  if (!file) return;
  $('drawerTitle').textContent = title || file;
  $('drawerSubtitle').textContent = sub || file;
  const link = $('drawerPrLink');
  const safeUrl = safeHref(url);
  if (safeUrl) { link.href = safeUrl; link.hidden = false; } else { link.hidden = true; }
  $('drawerContent').innerHTML = '<div class="muted">Loading report…</div>';
  $('reportBackdrop').hidden = false;
  $('reportDrawer').hidden = false;

  try {
    const resp = await fetch(`/api/v1/reports/${encodeURIComponent(file)}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const md = await resp.text();
    state.currentMarkdown = md;
    $('drawerContent').innerHTML = renderMarkdownSafe(md);
  } catch (err) {
    $('drawerContent').innerHTML = `<div class="form-error">Failed to load report: ${esc(err.message)}</div>`;
  }
}

function closeReport() {
  $('reportBackdrop').hidden = true;
  $('reportDrawer').hidden = true;
  if (window.location.search.includes('report=')) {
    window.history.replaceState({}, '', window.location.pathname);
  }
}

async function loadOpenPrs(force = false) {
  try {
    const resp = await fetch(`/api/v1/open-prs${force ? '?refresh=1' : ''}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    state.openPrs = data.pulls || [];
    renderOpenPrs(state.openPrs);
    renderOverview(state.dashboard);
    populateRepoSuggestions(state.dashboard?.service, state.dashboard?.history);
  } catch (err) {
    $('openPrCountText').textContent = `Load failed: ${err.message}`;
  }
}

async function triggerReview(repo, pr, dryRun, mode = 'auto') {
  const resp = await fetch('/api/v1/trigger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo, pr: Number(pr), dryRun: Boolean(dryRun), mode }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  return data;
}

function connectSse() {
  if (state.es) state.es.close();
  const badge = $('sseBadge');
  badge.textContent = 'SSE connecting…';
  badge.className = 'pill pill-sse reconnecting';

  const es = new EventSource('/api/v1/stream');
  state.es = es;
  es.onopen = () => {
    badge.textContent = 'SSE live';
    badge.className = 'pill pill-sse connected';
  };
  es.addEventListener('snapshot', (e) => {
    try {
      renderAll(JSON.parse(e.data));
    } catch { /* ignore */ }
  });
  es.addEventListener('progress', (e) => {
    try {
      if (!state.dashboard) return;
      state.dashboard.inFlight = JSON.parse(e.data);
      $('lastUpdateText').textContent = `Stream: ${fmtTime(new Date().toISOString())}`;
      renderLiveCard(state.dashboard.inFlight, state.dashboard.queue);
    } catch { /* ignore */ }
  });
  es.addEventListener('release_run', (e) => {
    try {
      if (!state.dashboard) return;
      const run = JSON.parse(e.data);
      if (!run || !run.approvalId) return;
      if (!state.dashboard.releaseGate) state.dashboard.releaseGate = { rules: [], runs: [], latestPreflights: {}, recentApprovals: [], summary: {} };
      const list = Array.isArray(state.dashboard.releaseGate.runs) ? [...state.dashboard.releaseGate.runs] : [];
      const idx = list.findIndex((x) => x.approvalId === run.approvalId);
      if (idx >= 0) list[idx] = run;
      else list.unshift(run);
      state.dashboard.releaseGate.runs = list.slice(0, 30);
      renderReleaseGate(state.dashboard.releaseGate);
      renderOverview(state.dashboard);
    } catch { /* ignore */ }
  });
  es.addEventListener('release_preflight', (e) => {
    try {
      const frame = JSON.parse(e.data);
      if (!frame || !frame.ruleId) return;
      if (!frame.currentProbe && frame.completedProbes >= frame.totalProbes) delete state.livePreflights[frame.ruleId];
      else state.livePreflights[frame.ruleId] = frame;
      renderReleaseGate(state.dashboard?.releaseGate);
    } catch { /* ignore */ }
  });
  es.onerror = () => {
    badge.textContent = 'SSE reconnecting…';
    badge.className = 'pill pill-sse reconnecting';
  };
}

function startClock() {
  if (state.tickTimer) clearInterval(state.tickTimer);
  state.tickTimer = setInterval(() => {
    const inf = state.dashboard?.inFlight;
    if (!inf || !inf.startedAt) return;
    const elapsedEl = $('liveElapsed');
    const barEl = $('liveProgressBar');
    if (!elapsedEl || !barEl) return;
    const elapsedMs = Math.max(0, Date.now() - Date.parse(inf.startedAt));
    const budgetMs = (inf.timeoutSeconds || 600) * 1000;
    const pct = Math.min(100, (elapsedMs / budgetMs) * 100);
    elapsedEl.textContent = fmtDuration(elapsedMs);
    barEl.style.width = `${pct.toFixed(1)}%`;
    barEl.className = `progress-fill ${pct > 75 ? 'warn' : ''}`;
  }, 1000);
}

function wireEvents() {
  $('btnRefreshOpenPrs').addEventListener('click', () => loadOpenPrs(true));
  $('filterRepo').addEventListener('change', () => renderHistory(state.dashboard?.history || []));
  $('filterVerdict').addEventListener('change', () => renderHistory(state.dashboard?.history || []));
  $('historyBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-report]');
    if (!tr || !tr.dataset.report) return;
    openReport(tr.dataset.report, tr.dataset.title, tr.dataset.url, tr.dataset.sub);
  });
  $('openPrsBody').addEventListener('click', async (e) => {
    const jumpBtn = e.target.closest('button[data-jump-rule]');
    if (jumpBtn) {
      switchTab('release', jumpBtn.dataset.jumpRule || '');
      return;
    }
    const btn = e.target.closest('button[data-trigger-repo]');
    if (!btn) return;
    const repo = btn.dataset.triggerRepo;
    const pr = Number(btn.dataset.triggerPr);
    const dryRun = btn.dataset.triggerDry === 'true';
    btn.disabled = true;
    try {
      await triggerReview(repo, pr, dryRun, 'auto');
    } catch (err) {
      alert(`Trigger failed: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  $('tabOverview').addEventListener('click', () => switchTab('overview'));
  $('tabCodeGate').addEventListener('click', () => switchTab('code'));
  $('tabReleaseGate').addEventListener('click', () => switchTab('release'));
  $('ovGoCodeBtn').addEventListener('click', () => switchTab('code'));
  $('ovGoReleaseBtn').addEventListener('click', () => switchTab('release'));

  $('paneOverview').addEventListener('click', (e) => {
    const openRep = e.target.closest('[data-ov-open-report]');
    if (openRep && openRep.dataset.ovOpenReport) {
      openReport(openRep.dataset.ovOpenReport, openRep.dataset.ovTitle || '', '', '');
      return;
    }
    const ruleEl = e.target.closest('[data-ov-rule]');
    if (ruleEl && ruleEl.dataset.ovRule) {
      switchTab('release', ruleEl.dataset.ovRule);
      return;
    }
    const runEl = e.target.closest('[data-ov-run]');
    if (runEl && runEl.dataset.ovRun) {
      switchTab('release');
      focusReleaseRun(runEl.dataset.ovRun);
      return;
    }
    const kindEl = e.target.closest('[data-ov-kind="code"]');
    if (kindEl) switchTab('code');
  });

  $('rgPipelineHost').addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-rg-select-run]');
    if (tabBtn) {
      state.selectedReleaseRunId = tabBtn.dataset.rgSelectRun || '';
      renderReleasePipeline(state.dashboard?.releaseGate || {});
      return;
    }
    const syncBtn = e.target.closest('[data-rg-sync]');
    if (syncBtn) {
      syncBtn.disabled = true;
      try {
        const resp = await fetch('/api/v1/release/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ approvalId: syncBtn.dataset.rgSync }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const dResp = await fetch('/api/v1/dashboard');
        if (dResp.ok) renderAll(await dResp.json());
      } catch (err) {
        alert(`Sync failed: ${err.message}`);
      } finally {
        syncBtn.disabled = false;
      }
    }
  });

  $('rgAuditBody').addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-rg-audit-run]');
    if (row && row.dataset.rgAuditRun) focusReleaseRun(row.dataset.rgAuditRun);
  });

  const rgModal = $('releaseModal');
  const closeRgModal = () => { rgModal.hidden = true; $('rgModalError').hidden = true; };
  const syncRgConfirmState = () => {
    const mode = $('rgModeSelect').value || 'approve_and_execute';
    const isExec = mode === 'approve_and_execute';
    const dryRun = $('rgDryRun').checked;
    $('rgPrFieldWrap').hidden = !isExec;
    const prVal = $('rgPrNumber').value.trim();
    const prNum = Number(prVal);
    const rg = state.dashboard?.releaseGate || {};
    const rule = (rg.rules || []).find((r) => r.id === $('rgRuleId').value);
    const needsPr = isExec && !dryRun && (rule?.actionType || 'merge_pr') === 'merge_pr';
    const prValid = !needsPr || (Number.isInteger(prNum) && prNum > 0);
    const expected = $('rgTargetExpected').value;
    const actual = $('rgConfirmTarget').value.trim();
    const isNoGo = !$('rgOverrideWrap').hidden;
    const overridden = $('rgOverrideNoGo').checked;
    $('btnConfirmRelease').disabled = (actual !== expected) || (isNoGo && !overridden) || !prValid;
    $('btnConfirmRelease').textContent = isExec ? 'Confirm Execute' : 'Record Approval';
  };
  const openRgModal = (ruleId, prNumber, ref) => {
    const rg = state.dashboard?.releaseGate || {};
    const rule = (rg.rules || []).find((r) => r.id === ruleId);
    if (!rule) return;
    const pf = (rg.latestPreflights || {})[ruleId] || null;
    $('rgRuleId').value = ruleId;
    const resolvedPr = prNumber || (pf?.prNumber ? String(pf.prNumber) : '');
    $('rgModeSelect').value = (resolvedPr || rule.actionType === 'workflow_dispatch') ? 'approve_and_execute' : 'approve_ack';
    $('rgPrNumber').value = resolvedPr;
    $('rgTargetExpected').value = rule.target;
    $('rgRef').value = ref || rule.branch || 'main';
    $('rgModalTitle').textContent = `Approve Release: ${rule.name || rule.id}`;
    $('rgModalWarning').textContent = `Target: ${rule.target} — ${rule.effect || 'Production impact'} (Decision: ${pf?.decision || 'NOT_EVALUATED'})`;
    $('rgConfirmLabel').textContent = rule.target;
    $('rgConfirmTarget').value = '';
    $('rgApprovalToken').value = '';
    $('rgReason').value = '';
    $('rgTokenWrap').hidden = !rg.approvalTokenRequired;
    $('rgOverrideWrap').hidden = pf?.decision !== 'NO_GO';
    $('rgOverrideNoGo').checked = false;
    $('rgDryRun').checked = Boolean(state.dashboard?.service?.demoMode);
    $('rgModalError').hidden = true;
    syncRgConfirmState();
    rgModal.hidden = false;
  };
  $('rgConfirmTarget').addEventListener('input', syncRgConfirmState);
  $('rgOverrideNoGo').addEventListener('change', syncRgConfirmState);
  $('rgModeSelect').addEventListener('change', syncRgConfirmState);
  $('rgPrNumber').addEventListener('input', syncRgConfirmState);
  $('rgDryRun').addEventListener('change', syncRgConfirmState);
  $('btnCloseRgModal').addEventListener('click', closeRgModal);
  $('btnCancelRgModal').addEventListener('click', closeRgModal);

  $('rgRulesContainer').addEventListener('click', async (e) => {
    const focusBtn = e.target.closest('button[data-rg-focus-run]');
    if (focusBtn) {
      focusReleaseRun(focusBtn.dataset.rgFocusRun || '');
      return;
    }
    const pfBtn = e.target.closest('button[data-rg-preflight]');
    if (pfBtn) {
      pfBtn.disabled = true;
      try {
        const resp = await fetch('/api/v1/release/preflight', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ruleId: pfBtn.dataset.rgPreflight,
            prNumber: pfBtn.dataset.rgPr ? Number(pfBtn.dataset.rgPr) : null,
            ref: pfBtn.dataset.rgRef || undefined,
            evaluatedBy: 'dashboard',
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        const dResp = await fetch('/api/v1/dashboard');
        if (dResp.ok) renderAll(await dResp.json());
      } catch (err) {
        alert(`Pre-flight failed: ${err.message}`);
      } finally {
        pfBtn.disabled = false;
      }
      return;
    }
    const appBtn = e.target.closest('button[data-rg-approve]');
    if (appBtn) {
      openRgModal(appBtn.dataset.rgApprove, appBtn.dataset.rgPr || '', appBtn.dataset.rgRef || '');
    }
  });

  const submitReleaseAction = async (action) => {
    const errBox = $('rgModalError');
    errBox.hidden = true;
    const resolvedAction = action === 'reject' ? 'reject' : ($('rgModeSelect').value || 'approve_and_execute');
    const prRaw = $('rgPrNumber').value.trim();
    try {
      const resp = await fetch('/api/v1/release/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ruleId: $('rgRuleId').value,
          prNumber: resolvedAction === 'approve_and_execute' && prRaw ? Number(prRaw) : null,
          ref: $('rgRef').value.trim(),
          action: resolvedAction,
          actor: $('rgActor').value.trim(),
          reason: $('rgReason').value.trim(),
          confirmTarget: $('rgConfirmTarget').value.trim(),
          approvalToken: $('rgApprovalToken').value,
          overrideNoGo: $('rgOverrideNoGo').checked,
          dryRun: $('rgDryRun').checked,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      if (data.approvalId) state.selectedReleaseRunId = data.approvalId;
      closeRgModal();
      const dResp = await fetch('/api/v1/dashboard');
      if (dResp.ok) renderAll(await dResp.json());
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  };
  $('rgApproveForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitReleaseAction('approve_and_execute');
  });
  $('btnRejectRelease').addEventListener('click', () => submitReleaseAction('reject'));
  $('btnCloseDrawer').addEventListener('click', closeReport);
  $('reportBackdrop').addEventListener('click', closeReport);
  $('btnCopyMarkdown').addEventListener('click', async () => {
    if (!state.currentMarkdown) return;
    try {
      await navigator.clipboard.writeText(state.currentMarkdown);
      $('btnCopyMarkdown').textContent = 'Copied';
      setTimeout(() => { $('btnCopyMarkdown').textContent = 'Copy Markdown'; }, 1500);
    } catch { /* ignore */ }
  });

  const modal = $('triggerModal');
  const closeModal = () => { modal.hidden = true; $('triggerError').hidden = true; };
  $('btnOpenTrigger').addEventListener('click', () => { modal.hidden = false; });
  $('btnCloseTrigger').addEventListener('click', closeModal);
  $('btnCancelTrigger').addEventListener('click', closeModal);
  $('triggerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('triggerError');
    errBox.hidden = true;
    try {
      await triggerReview(
        $('triggerRepo').value.trim(),
        $('triggerPr').value,
        $('triggerDryRun').checked,
        $('triggerMode').value,
      );
      closeModal();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });
}

(async function init() {
  wireEvents();
  startClock();
  try {
    const resp = await fetch('/api/v1/dashboard');
    if (resp.ok) renderAll(await resp.json());
  } catch { /* SSE will recover */ }
  loadOpenPrs(false);
  connectSse();
}());

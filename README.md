# review-gate

English | [简体中文](./README.zh-CN.md)

**[Live Interactive Demo (GitHub Pages)](https://pandaymx.github.io/review-gate/)** — browser-side static sandbox seeded with the exact same demo dataset (`Overview`, `Code Gate`, `Release Gate`, 6-stage pipelines & drift alerts; zero backend required).

**Zero-runtime-dependency, self-hosted & serverless AI PR/MR review & production release gate for GitHub, Forgejo, Gitea & GitLab** — combining a **Code Gate** (3-tier smart re-review, round-based collapsible PR/MR comments, formal lock/unlock, pluggable runners, live SSE dashboard, and zero-server `review-gate ci` GitHub Actions mode) with a hard-isolated **Release Gate** (declarative production-impact badges, read-only preflight checks, exact target-phrase approval guard, optional approval token, Actions step/job log viewer, and append-only JSONL audit ledger).

Built with **TypeScript (erasable syntax)** using standard `node:*` and Web APIs: runs directly on **Bun** or **Node.js 22.18+/24+**, and compiles into a single self-contained binary with embedded UI assets.

## Architecture

```mermaid
flowchart LR
  Forgejo["GitHub / Forgejo / Gitea / GitLab Webhook"] -->|"HMAC SHA-256 / X-Gitlab-Token"| Gate["review-gate Server"]
  Gate --> Code["Code Gate\n(3-Tier Smart PR Review)"]
  Gate --> Release["Release Gate\n(Production Pre-flight & Approval)"]
  Code --> Runner["Pluggable Runner\n(openai-compatible / command / agy / mock)"]
  Code --> Comment["Round-Based Visual Comment\n+ Commit Status Lock/Unlock"]
  Release --> Probes["Read-Only Probes\n(issues / sql-ddl / http / sonar / command)"]
  Probes --> Decision["GO / CONDITIONAL_GO / NO_GO"]
  Decision -->|"Exact Target Confirm + Audit"| Action["Merge PR / Dispatch Workflow"]
  Gate -->|"SSE /api/v1/stream"| UI["Dual-Pane Console\n(LAN / Tailscale Guarded)"]
```

## Key Features

- **3-Tier Smart Re-Review** (`carry_forward` / `incremental` / `full`):
  - `carry_forward`: Bot-authored formatting/docs-only follow-up commits carry forward the prior verdict with zero LLM tokens.
  - `incremental`: Small follow-up diffs (up to 15 commits / 20 files / 60 KB) run a delta re-review that checks whether prior findings were fixed before auditing new lines.
  - `full`: Initial reviews, rebased/force-pushed branches, missing baseline reports, or oversized changes fall back cleanly to full review.
- **True Merge Gate Lifecycle**:
  - Posts `pending` → `success` / `failure` / `error` Commit Status checks on Forgejo/Gitea (or `pending` → `success` / `failed` on GitLab) with 140-char bounded summaries and deep-link URLs to the dashboard report.
  - Submits formal `REQUEST_CHANGES` on blocking findings in Forgejo/Gitea (or creates an unresolved **Resolvable Discussion** lock thread on GitLab CE/EE), skips self-authored PRs/MRs to avoid `422`, deduplicates repeat pushes, and automatically submits `APPROVE` / resolves the lock discussion once resolved.
  - Ships an audited `override-pass` escape hatch for repository Owners / Maintainers.
- **Round-Based Visual PR Comments**:
  - Re-running the same SHA updates the active comment in place (`PATCH`).
  - Pushing a new SHA posts a fresh Round `N` report (with `B 1→0` delta summary) and archives the previous round inside a collapsed `<details>` block.
  - Auto-links `` `path/to/file.ext:line` `` references to exact commit lines, renders a risk progress meter, and collapses verbose `Medium`/`Low` sections.
- **Unified Overview Workbench (v0.3.0)**:
  - Default **Overview** landing tab unifying Open PRs, live Code Gate engine status, Release Gate rules, **Action Required** priority triage (production PRs, post-deploy drift alerts, blocking code reviews), and quick feeds into both consoles.
- **6-Stage Closed-Loop Release Pipeline (v0.3.0)**:
  - Every release execution tracks `Preflight → Approval → Trigger → Pipeline → Live Verify → Closed Audit` in `data/release_runs.json` with live SSE streaming (`release_preflight`, `release_run`).
  - Matches Forgejo/Gitea Actions `runs` / `tasks` (with graceful `404` fallback on Gitea 1.22) or GitLab `/pipelines` + `/jobs` by `merge_commit_sha`, executes post-deploy read-only HTTP & JSON-field baseline drift probes (`postDeployChecks[]`), and appends immutable `recordType: "closure"` receipts to `data/release_audit.jsonl`.
  - Exposes `GET /api/v1/release/runs` and `POST /api/v1/release/sync` (both guarded by LAN/Tailscale internal access checks).
  - Approval modal provides an explicit execution mode selector (`Approve & Execute` vs `Record Manual Approval Only`) and visible PR number validation.
- **Live SSE Mission Control Workbench (Tailwind CSS v4 · Light/Dark · EN/中文)**:
  - Collapsible-sidebar 6-view workbench (`Workspace Home`, `Review Inbox` Master-Detail, `Live Monitor`, `Insights`, `Review Ledger`, `Release Gate`) compiled with **Tailwind CSS v4** into a single offline stylesheet (`public/styles.css`, keeping `"dependencies": {}` zero runtime dependencies).
  - Supports **Light Workbench / Dark Graphite** dual themes and instant **EN / 中文** bilingual switching persisted in `localStorage`.
  - Includes 6-stage live progress ring, 14-day SVG trend chart with hover tooltips, clickable repository health cards, resolvable finding cards & checklists persisted locally, and a safe HTML-escaped Markdown reader.
- **Pluggable Zero-Dependency Runners**:
  - `openai-compatible`: Native `fetch` to OpenAI, DeepSeek, Ollama, vLLM, or Gemini OpenAI-compatible endpoints (API key optional for loopback/private hosts like local Ollama).
  - `command`: Shell command adapter with safe POSIX single-quote escaped placeholders (`{promptFile}`, `{reportPath}`, `{repo}`, `{pr}`, `{headSha}`, `{mode}`, `{timeoutSeconds}`, `{repoDir}`, `{deltaPath}`) and `RG_*` env vars.
  - `agy`: Native Antigravity CLI adapter with live log turn/worker tracking.
  - `mock`: Deterministic offline runner powering `review-gate demo` and tests.
- **Multi-Provider Git Support (Forgejo · Gitea 1.21+ · GitLab CE/EE)**:
  - Unified `GIT_PROVIDER=forgejo|gitea|gitlab` + `GIT_BASE_URL` / `GIT_PUBLIC_BASE_URL` / `GIT_TOKEN` / `GIT_ORG` config (100% backward compatible with `FORGEJO_*`).
  - **Gitea 1.22+**: Automatically falls back to linear first-parent ancestry walk (`/git/commits/{sha}`) when `/compare/{baseSha}...{headSha}` returns `404 BaseNotExist`, and degrades gracefully when `/actions/runs` or `/actions/tasks` returns `404`.
  - **GitLab REST v4**: Supports nested subgroups (`group/sub/project`), ignores noisy MR `update` webhooks without `oldrev`, converts JSON `/diffs` to unified diff, renders GitLab-safe `/-/blob` & `/-/commit` links (no raw GitHub alert tags), uses Resolvable Discussions for CE-compatible lock/unlock, polls async `merge_commit_sha`, and tracks `/pipelines` + `/jobs`.
- **Security by Default**:
  - Webhooks enforce HMAC SHA-256 (`x-forgejo-signature`, `x-gitea-signature`, `x-hub-signature-256`) or `X-Gitlab-Token` via `crypto.timingSafeEqual`.
  - Dashboard HTML, assets, read APIs, SSE stream, reports, and control endpoints enforce loopback / RFC1918 / Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) checks across peer IP, **every** `X-Forwarded-For` hop, and `X-Real-IP` unless `ALLOW_PUBLIC_DASHBOARD=true`.

## Supported Git Providers & Verified Versions

| Provider | Minimum / Recommended Version | Verified Version (E2E) | Webhook Auth | Merge Lock / Unlock | Release Pipeline Tracking |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **GitHub** | REST API v3 (`2022-11-28`) / GitHub Actions | Mock E2E (`test/github.test.ts`) + `review-gate ci` | HMAC SHA-256 (`x-hub-signature-256`) or optional `POLL_INTERVAL_SECONDS` | Formal Review (`REQUEST_CHANGES` / `APPROVE`, graceful `422` skip on self-PR) + Commit Status (`warning`→`success`) | Native `/actions/runs?head_sha=` + `/jobs` (live `steps[]`) + ETag `304` cache + **302-safe Job Log Viewer** |
| **Forgejo** | v7+ (Actions API v10+) | Forgejo v16 / v17 | HMAC SHA-256 (`x-forgejo-signature`) | Formal Review (`REQUEST_CHANGES` / `APPROVED`) + Commit Status | Native `/actions/runs` + `/actions/tasks` + `workflow_dispatch` |
| **Gitea** | **v1.21+** (v1.23+ for `workflow_dispatch`, v1.24+ for `/actions/runs`) | **Gitea v1.22.6** (`gitea/gitea:1.22-rootless`) | HMAC SHA-256 (`x-gitea-signature`) | Formal Review (`REQUEST_CHANGES` / `APPROVED`) + Commit Status | Auto-fallback on `404` for `/compare` (via `/git/commits/{sha}` ancestry walk) and `/actions/runs` & `/actions/tasks` |
| **GitLab (CE / EE)** | **v15.7+** (REST API v4; `/changes` fallback for older versions) | **GitLab CE v19.7.0** (`gitlab/gitlab-ce`) | Secret token (`X-Gitlab-Token`, timing-safe) | **Resolvable Discussion** thread (auto-resolve on pass, works on CE Free & EE) + Commit Status (`failed` / `success`) | Native `/pipelines?sha=` + `/pipelines/:id/jobs` + `POST /pipeline` + async `merge_commit_sha` polling |

## 10-Second Quickstart (Offline Demo)

Try the live Mission Control dashboard, seeded history, report drawer, and interactive dry-run queue immediately without any Forgejo server or API key:

```bash
# With Bun
bun run demo

# Or with Node.js 24+
node bin/review-gate.ts demo
```

Open `http://127.0.0.1:48097` and click **Dry-Run** on `acme/api-gateway#42` to watch the live SSE progress pipeline.

> Tip: You can also download prebuilt standalone Linux x64 / macOS arm64 binaries directly from [GitHub Releases](https://github.com/pandaymx/review-gate/releases) with zero runtime installation required.

## Production Setup (Forgejo / Gitea / GitLab)

1. Copy `.env.example` to `.env` and fill in your bot token, webhook secret, and runner settings:
   ```bash
   cp .env.example .env
   ```
2. Start the service:
   ```bash
   # Bun
   bun run serve

   # Node.js 24+
   node bin/review-gate.ts serve

   # Single standalone binary
   bun run build:binary
   ./dist/review-gate serve --env ./.env
   ```
3. Configure a **Webhook** (repository, group, or organization level):
   - GitHub: `https://<your-host>/api/v1/webhooks/github/pr` (HMAC SHA-256 `WEBHOOK_SECRET`, event: `Pull requests` including `synchronize`). No public endpoint? Set `POLL_INTERVAL_SECONDS=60` to poll open PRs directly via REST API v3.
   - Forgejo: `https://<your-host>/api/v1/webhooks/forgejo/pr` (HMAC SHA-256 `WEBHOOK_SECRET`, events: `Pull Request`, `Pull Request Synchronized`)
   - Gitea: `https://<your-host>/api/v1/webhooks/gitea/pr` (HMAC SHA-256 `WEBHOOK_SECRET`, events: `Pull Request`)
   - GitLab: `https://<your-host>/api/v1/webhooks/gitlab/mr` (`Secret token = WEBHOOK_SECRET` sent via `X-Gitlab-Token`, trigger: `Merge request events`; title/label edits without `oldrev` are ignored automatically)
   - Generic auto-detected route: `https://<your-host>/api/v1/webhooks/pr`

## Serverless GitHub Actions Mode (`review-gate ci`)

Don't want to self-host a server or expose a public webhook? Copy [`examples/github-actions-review-gate.yml`](./examples/github-actions-review-gate.yml) into `.github/workflows/review-gate.yml` and set `LLM_API_KEY` in repository secrets:

- Runs stateless 3-tier re-review (`carry_forward` / `incremental` / `full`) by recovering the previous round directly from PR comment markers.
- Groups progress logs with `::group::` / `::endgroup::`, emits inline `::error` / `::warning` diff annotations, and writes formatted reports to `$GITHUB_STEP_SUMMARY`.
- Exits with code `1` when `--fail-on-blocker` is set and the verdict is `REQUEST_CHANGES`.

### Self-Hosted GitHub Actions Job Logs

In `Release Gate`, GitHub Actions jobs display live `steps[]` pills while running and expose an inline **View Log** drawer powered by `GET /api/v1/release/runs/:approvalId/jobs/:jobId/log`. Log downloads handle GitHub's `302` redirect to Azure Blob SAS URLs with `redirect: 'manual'` (never forwarding `Authorization`), strip ANSI sequences, redact secrets, and highlight `##[error]` lines.
4. Enable Branch Protection on target branches:
   - Forgejo / Gitea: require status check `Review Gate` (or `COMMIT_STATUS_CONTEXT`) and enable `Block on rejected reviews` if using `AUTO_REQUEST_CHANGES=true`.
   - GitLab: enable *Pipelines must succeed* (for `Review Gate` commit status) and *All threads must be resolved* (for Resolvable Discussion lock/unlock on both GitLab CE and EE).

## Runner Configuration Examples

### OpenAI / DeepSeek / Ollama / Gemini (OpenAI-compatible API — Untested / Experimental)
> Unit-tested against a local mock server only; live external LLM providers have not been tested end-to-end.
```env
RUNNER_TYPE=openai-compatible
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=gpt-4o-mini

# Local Ollama (no API key required on loopback/private host)
# LLM_BASE_URL=http://127.0.0.1:11434/v1
# LLM_API_KEY=
# LLM_MODEL=qwen2.5-coder:14b
```

### Generic CLI Adapter (`codex` / `gemini` / custom script — Untested / Experimental)
> Unit-tested with shell stubs only; `codex` and `gemini` CLIs have not been tested end-to-end.
```env
RUNNER_TYPE=command
RUNNER_COMMAND=codex exec --full-auto -o {reportPath} "$(cat {promptFile})"
# RUNNER_COMMAND=gemini -p "$(cat {promptFile})" > {reportPath}
```

### Antigravity CLI (`agy` — Verified)
> End-to-end verified runner using the bundled [`agents/pr_reviewer.md`](./agents/pr_reviewer.md) agent template.
```env
RUNNER_TYPE=agy
AGY_BIN=/usr/local/bin/agy
AGY_AGENT=pr_reviewer
AGY_MODEL=
AGY_EFFORT=high
```

## AI Agent & Skill Integration

> [!NOTE]
> **Testing Status Disclosure**: Only **Google Antigravity** (`agy` CLI + `pr_reviewer` agent) has been tested end-to-end with `review-gate`. Other agents, CLIs (`codex`, `gemini`), live `openai-compatible` providers, and running `skills/review-gate/SKILL.md` in non-Antigravity hosts have **not** been tested in real environments (covered by mock unit tests only).

### Three Review Depth Modes

| Mode | Runner | Best For | Key Capabilities |
| :--- | :--- | :--- | :--- |
| **1. Stateless Single-Turn LLM** *(untested live)* | `openai-compatible` | Fastest setup without local checkouts | Uses [`prompts/default-review.md`](./prompts/default-review.md) + API key for single-pass diff review |
| **2. Deep Codebase Agent** *(`agy` verified; `command` untested)* | `agy` / `command` | Production-grade deep reviews | Combines `LOCAL_PROJECTS_ROOT` + [`agents/pr_reviewer.md`](./agents/pr_reviewer.md) to trace callers, schemas & conventions; `agy` streams live multi-channel subagent telemetry |
| **3. Interactive CLI Skill** *(Antigravity verified)* | Any `SKILL.md`-capable agent | Developer pre-review & release checks | Load [`skills/review-gate/SKILL.md`](./skills/review-gate/SKILL.md) to invoke `review-gate` CLI commands directly from chat |

### Bundled Agent, Skill & Plugin Assets

- [`plugin.json`](./plugin.json) — Antigravity plugin manifest bundling the agent, skill, and starter prompts.
- [`agents/pr_reviewer.md`](./agents/pr_reviewer.md) — Strict read-only `pr_reviewer` agent (Mode 1 orchestrator + Mode 2 parallel slice subagent, 5 non-negotiable redlines, `[Testable]` / `[Hard-to-Test]` verification rules, and `<!-- REVIEW_SUMMARY ... -->` protocol).
- [`skills/review-gate/SKILL.md`](./skills/review-gate/SKILL.md) — Interactive `review-gate` CLI skill covering `list-open`, `fetch`, `fetch-delta`, `plan-strategy`, `preview-visual`, `post-comment`, `post-review`, `post-status`, `override-pass`, `release-check`, and `release-audit`.

Install into **Google Antigravity** as a local plugin:

```bash
mkdir -p ~/.gemini/config/plugins/review-gate
cp -r plugin.json agents skills ~/.gemini/config/plugins/review-gate/
```

### Live Telemetry in Mission Control (`agy` Runner)

When running with `RUNNER_TYPE=agy`, [`src/runners/agy.ts`](./src/runners/agy.ts) parses the runner log in real time and streams progress to **Live Monitor** over SSE:
- Language server initialization and context loading state
- Inference turn counter (`llmTurns`)
- Parallel subagent channel tracking (`parallel_subagents`, active/completed/total workers)
- Incremental report file byte growth (`reportBytes`)
- Hard timeout protection (`SIGTERM` → grace period → `SIGKILL`)

## Reverse Proxy Example (Caddy — LAN / Tailscale Only)

```caddyfile
https://pr-review.example.com {
	@external_blocked {
		not remote_ip 127.0.0.1 ::1 192.168.0.0/16 10.0.0.0/8 172.16.0.0/12 100.64.0.0/10 fd7a:115c:a1e0::/48 fe80::/10
	}
	respond @external_blocked "Forbidden" 403
	reverse_proxy 127.0.0.1:48097 {
		header_up X-Real-IP {remote_host}
		flush_interval -1
	}
}
```

## Production Release Gate (Hard-Isolated)

Keep high-frequency PR reviews and high-risk production approvals inside **one self-hosted console** with strict execution guardrails:

1. Copy `release-gate.example.json` to `release-gate.json` (or set `RELEASE_POLICY_FILE`):
   - Define `productionRules[]` matching `repo` + `branch` / `tagPattern` (e.g., static docs synced to edge CDN on merge, or service `v*` rolling deploys).
   - Open PRs matching a rule automatically receive a red **`PROD · <target>`** badge in **Code Gate** with a one-click jump to **Release Gate**.
2. Attach pluggable read-only pre-flight checks (`checks[]`):
   - `git-issues` (alias `forgejo-issues`): fails on open `pre-prod` / `release-blocker` issues, warns on `qa:verify` across Forgejo, Gitea, and GitLab.
   - `sql-migrations`: static scanner for `DROP TABLE`, `DROP COLUMN`, `TRUNCATE TABLE`, `ADD ... NOT NULL` without `DEFAULT`, and locking `CREATE INDEX` without `CONCURRENTLY`.
   - `http-artifact`: HEAD/GET check for published artifacts/manifests.
   - `sonar-gate`: queries SonarQube `/api/qualitygates/project_status`.
   - `command`: executes any custom read-only script returning JSON `{ status, summary, details }`.
3. Human-in-the-loop approval guardrails:
   - Aggregates probes into `GO`, `CONDITIONAL_GO`, or `NO_GO`.
   - Requires typing the **exact target name** (`confirmTarget === rule.target`), an actor, and a reason before executing `merge_pr` or `workflow_dispatch`.
   - Optional `RELEASE_APPROVAL_TOKEN` verified via `crypto.timingSafeEqual`.
   - `NO_GO` decisions are blocked with HTTP `409` unless explicitly overridden with a reason (`>= 10` chars).
   - Every approve, reject, dry-run, or override is appended to `data/release_audit.jsonl`.

## CLI Reference

```text
review-gate serve          [--port <n>] [--host <h>] [--env <file>] [--data-dir <dir>]
review-gate demo           [--port <n>] [--host <h>] [--data-dir <dir>]
review-gate ci             [--repo <o/r>] [--pr <num>] [--mode auto|incremental|full] [--dry-run] [--fail-on-blocker] [--no-annotations] [--no-summary]
review-gate list-open      [--org <org>] [--repos r1,r2]
review-gate fetch          --repo <owner/repo|group/sub/project|url> [--pr <num>] [--provider forgejo|gitea|gitlab|github]
review-gate fetch-delta    --repo <owner/repo|group/sub/project|url> --base <sha> --head <sha>
review-gate plan-strategy  --repo <owner/repo|group/sub/project|url> --pr <num> [--mode auto|incremental|full]
review-gate post-comment   --repo <owner/repo|group/sub/project|url> --pr <num> --body-file <md> [--submit-review] [--provider forgejo|gitea|gitlab|github] [--dry-run]
review-gate preview-visual --repo <owner/repo|url> --pr <num> --body-file <md>
review-gate post-review    --repo <owner/repo|url> --pr <num> --review-json <json> [--dry-run]
review-gate post-status    --repo <owner/repo|url> --sha <sha> --state <pending|success|failure|error|warning>
review-gate override-pass  --repo <owner/repo|url> --pr <num> --reason "<reason>" [--actor owner]
review-gate notify         --repo <owner/repo|url> --pr <num> --verdict <v> --severity <INFO|WARNING|CRITICAL>
review-gate release-check  --rule <id> [--policy <file>] [--pr <num>] [--ref <ref>] [--out <file>]
review-gate release-audit  [--limit 20]
```

## Docker

```bash
docker build -t review-gate .
docker run --rm -p 48097:48097 --env-file .env -v $(pwd)/data:/data review-gate
```

## Development & Dual-Runtime Testing

```bash
bun install
bun run build:css
bun run sync:assets
bun run build:pages
bun run typecheck
bun test
node --test test/*.test.ts
bun run build:binary
```

## License

Licensed under **`MITNC-1.0`** (`LicenseRef-MITNC-1.0`). See [LICENSE](./LICENSE).

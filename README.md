# review-gate

**Zero-runtime-dependency, self-hosted AI PR merge gate for Forgejo & Gitea** — featuring a 3-tier smart re-review engine, round-based collapsible PR comments, formal Merge Gate locking/auto-unlocking, pluggable runners (OpenAI-compatible API, generic CLI, Antigravity CLI, offline mock), and a live SSE Mission Control dashboard.

Built with **TypeScript (erasable syntax)** using standard `node:*` and Web APIs: runs directly on **Bun** or **Node.js 22.18+/24+**, and compiles into a single self-contained binary with embedded UI assets.

## Architecture

```mermaid
flowchart LR
  Forgejo["Forgejo / Gitea Webhook"] -->|"HMAC SHA-256"| Gate["review-gate Server"]
  Gate --> Strategy["3-Tier Strategy\n(carry_forward / incremental / full)"]
  Strategy -->|"0 tokens"| Status["Commit Status + History"]
  Strategy --> Runner["Pluggable Runner\n(openai-compatible / command / agy / mock)"]
  Runner --> Report["Markdown Report\n(REVIEW_SUMMARY)"]
  Report --> Comment["Round-Based Visual Comment\n+ Formal Review Lock/Unlock"]
  Report --> Status
  Gate -->|"SSE /api/v1/stream"| UI["Mission Control Dashboard\n(LAN / Tailscale Guarded)"]
```

## Key Features

- **3-Tier Smart Re-Review** (`carry_forward` / `incremental` / `full`):
  - `carry_forward`: Bot-authored formatting/docs-only follow-up commits carry forward the prior verdict with zero LLM tokens.
  - `incremental`: Small follow-up diffs (up to 15 commits / 20 files / 60 KB) run a delta re-review that checks whether prior findings were fixed before auditing new lines.
  - `full`: Initial reviews, rebased/force-pushed branches, missing baseline reports, or oversized changes fall back cleanly to full review.
- **True Merge Gate Lifecycle**:
  - Posts `pending` → `success` / `failure` / `error` Commit Status checks (140-char bounded with deep-link URLs to the dashboard report).
  - Submits formal `REQUEST_CHANGES` on blocking findings, skips self-authored PRs to avoid `422`, deduplicates repeat pushes, and automatically submits `APPROVE` to lift its own prior block once resolved.
  - Ships an audited `override-pass` escape hatch for repository Owners.
- **Round-Based Visual PR Comments**:
  - Re-running the same SHA updates the active comment in place (`PATCH`).
  - Pushing a new SHA posts a fresh Round `N` report (with `B 1→0` delta summary) and archives the previous round inside a collapsed `<details>` block.
  - Auto-links `` `path/to/file.ext:line` `` references to exact commit lines, renders a risk progress meter, and collapses verbose `Medium`/`Low` sections.
- **Live SSE Mission Control Dashboard**:
  - 6-stage live progress tracker, elapsed/budget bar, inference turns & active channels, 5 KPI cards, 14-day SVG trend chart, repository breakdown, Open PRs list with Dry-Run / Review actions, history filters, deep links (`?report=...&run=...`), and a safe HTML-escaped Markdown reader drawer.
- **Pluggable Zero-Dependency Runners**:
  - `openai-compatible`: Native `fetch` to OpenAI, DeepSeek, Ollama, vLLM, or Gemini OpenAI-compatible endpoints (API key optional for loopback/private hosts like local Ollama).
  - `command`: Shell command adapter with safe POSIX single-quote escaped placeholders (`{promptFile}`, `{reportPath}`, `{repo}`, `{pr}`, `{headSha}`, `{mode}`, `{timeoutSeconds}`, `{repoDir}`, `{deltaPath}`) and `RG_*` env vars.
  - `agy`: Native Antigravity CLI adapter with live log turn/worker tracking.
  - `mock`: Deterministic offline runner powering `review-gate demo` and tests.
- **Security by Default**:
  - Webhooks enforce HMAC SHA-256 (`x-forgejo-signature`, `x-gitea-signature`, `x-hub-signature-256`) via `crypto.timingSafeEqual`.
  - Dashboard HTML, assets, read APIs, SSE stream, reports, and control endpoints enforce loopback / RFC1918 / Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) checks across peer IP, **every** `X-Forwarded-For` hop, and `X-Real-IP` unless `ALLOW_PUBLIC_DASHBOARD=true`.

## 10-Second Quickstart (Offline Demo)

Try the live Mission Control dashboard, seeded history, report drawer, and interactive dry-run queue immediately without any Forgejo server or API key:

```bash
# With Bun
bun run demo

# Or with Node.js 24+
node bin/review-gate.ts demo
```

Open `http://127.0.0.1:48097` and click **Dry-Run** on `acme/api-gateway#42` to watch the live SSE progress pipeline.

## Production Setup (Forgejo / Gitea)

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
3. Configure a Forgejo/Gitea **Webhook** (repository or organization level):
   - Target URL: `https://<your-host>/api/v1/webhooks/forgejo/pr`
   - Secret: same value as `WEBHOOK_SECRET`
   - Events: `Pull Request`, `Pull Request Synchronized`
4. Enable Branch Protection on target branches:
   - Require status check: `Review Gate` (or your `COMMIT_STATUS_CONTEXT`)
   - Enable `Block on rejected reviews` if using `AUTO_REQUEST_CHANGES=true`

## Runner Configuration Examples

### OpenAI / DeepSeek / Ollama / Gemini (OpenAI-compatible API)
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

### Generic CLI Adapter (`codex` / `gemini` / custom script)
```env
RUNNER_TYPE=command
RUNNER_COMMAND=codex exec --full-auto -o {reportPath} "$(cat {promptFile})"
# RUNNER_COMMAND=gemini -p "$(cat {promptFile})" > {reportPath}
```

### Antigravity CLI
```env
RUNNER_TYPE=agy
AGY_BIN=/usr/local/bin/agy
AGY_AGENT=pr_reviewer
AGY_MODEL=
AGY_EFFORT=high
```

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

## CLI Reference

```text
review-gate serve          [--port <n>] [--host <h>] [--env <file>] [--data-dir <dir>]
review-gate demo           [--port <n>] [--host <h>] [--data-dir <dir>]
review-gate list-open      [--org <org>] [--repos r1,r2]
review-gate fetch          --repo <owner/repo|url> [--pr <num>] [--provider forgejo|github]
review-gate fetch-delta    --repo <owner/repo|url> --base <sha> --head <sha>
review-gate plan-strategy  --repo <owner/repo|url> --pr <num> [--mode auto|incremental|full]
review-gate post-comment   --repo <owner/repo|url> --pr <num> --body-file <md> [--submit-review] [--dry-run]
review-gate preview-visual --repo <owner/repo|url> --pr <num> --body-file <md>
review-gate post-review    --repo <owner/repo|url> --pr <num> --review-json <json> [--dry-run]
review-gate post-status    --repo <owner/repo|url> --sha <sha> --state <pending|success|failure|error|warning>
review-gate override-pass  --repo <owner/repo|url> --pr <num> --reason "<reason>" [--actor owner]
review-gate notify         --repo <owner/repo|url> --pr <num> --verdict <v> --severity <INFO|WARNING|CRITICAL>
```

## Docker

```bash
docker build -t review-gate .
docker run --rm -p 48097:48097 --env-file .env -v $(pwd)/data:/data review-gate
```

## Development & Dual-Runtime Testing

```bash
bun install
bun run sync:assets
bun run typecheck
bun test
node --test test/*.test.ts
bun run build:binary
```

## License

Licensed under **`MITNC-1.0`** (`LicenseRef-MITNC-1.0`). See [LICENSE](./LICENSE).

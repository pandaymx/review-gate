# review-gate

[English](./README.md) | 简体中文

**[在线交互演示（GitHub Pages · 中文模式）](https://pandaymx.github.io/review-gate/?lang=zh)** — 纯浏览器静态沙箱，内置与本地演示完全一致的数据集（工作台首页、Code Gate 审阅收件箱、Release Gate 6 阶段发布闭环与基线漂移告警，无需后端或 API Key）。

**面向 GitHub、Forgejo、Gitea 与 GitLab 的零运行时依赖、自托管与无服务器 AI PR/MR 审阅与生产发布门禁** — 将 **Code Gate**（三层智能复审、按轮次折叠的 PR/MR 评论、正式锁/解锁合并、可插拔 Runner、实时 SSE 控制台以及零服务器 `review-gate ci` GitHub Actions 模式）与硬隔离的 **Release Gate**（声明式生产影响警示标、只读发版预检、精确目标名二次确认、可选审批令牌、Actions 步骤与 Job 日志抽屉及仅追加 JSONL 审计账本）整合在同一套工作台中。

基于 **TypeScript（可擦除语法）** 与标准 `node:*` / Web API 构建：可直接在 **Bun** 或 **Node.js 22.18+/24+** 上运行，也支持编译为内嵌全部前端静态资源的单一独立可执行文件。

## 架构概览

```mermaid
flowchart LR
  Forgejo["GitHub / Forgejo / Gitea / GitLab Webhook"] -->|"HMAC SHA-256 / X-Gitlab-Token"| Gate["review-gate 服务"]
  Gate --> Code["Code Gate\n（三层智能 PR 审阅）"]
  Gate --> Release["Release Gate\n（生产发版体检与审批）"]
  Code --> Runner["可插拔 Runner\n（openai-compatible / command / agy / mock）"]
  Code --> Comment["轮次可视化 PR 评论\n+ Commit Status 锁/解锁"]
  Release --> Probes["只读预检探针\n（issues / sql-ddl / http / sonar / command）"]
  Probes --> Decision["GO / CONDITIONAL_GO / NO_GO"]
  Decision -->|"精确目标名确认 + 审计"| Action["合并 PR / 触发部署工作流"]
  Gate -->|"SSE /api/v1/stream"| UI["双分区控制台\n（LAN / Tailscale 访问控制）"]
```

## 核心能力

- **三层智能复审**（`carry_forward` / `incremental` / `full`）：
  - `carry_forward`：机器人提交的纯格式化/文档跟进提交直接沿用上一轮审阅结论，零 LLM Token 消耗。
  - `incremental`：小幅增量改动（最多 15 个提交 / 20 个文件 / 60 KB）执行增量复审，先核验历史缺陷是否修复，再审查新增行。
  - `full`：首次审阅、Rebase / 强推分支、缺失基线报告或超大改动自动回退为全量审阅。
- **真正的合并门禁闭环**：
  - 在 Forgejo/Gitea 回写 `pending` → `success` / `failure` / `error` Commit Status 检查（GitLab 自动映射为 `pending` → `success` / `failed`），受限于 140 字符并附带工作台报告深链 URL。
  - 存在阻塞性缺陷时在 Forgejo/Gitea 提交正式 `REQUEST_CHANGES`（在 GitLab CE/EE 创建未解决的 **Resolvable Discussion** 讨论线程锁）；自动跳过自提 PR/MR 以避免 `422`；对重复推送自动去重；问题修复后自动提交 `APPROVE` 或将锁线程标记为 `resolved: true` 解锁。
  - 提供面向仓库 Owner / Maintainer 的审计级 `override-pass` 人工豁免通道。
- **轮次可视化 PR 评论**：
  - 同一 SHA 重跑时原地更新当前评论（`PATCH`）。
  - 推送新 SHA 时发布新的 Round `N` 报告（附 `B 1→0` 变更汇总），并将上一轮评论归档进可折叠的 `<details>` 区块。
  - 自动将 `` `path/to/file.ext:line` `` 引用转为对应提交的精确行号超链，渲染风险进度条，并自动折叠冗长的 `Medium`/`Low` 段落。
- **统一总览工作台（v0.3.0）**：
  - 默认首页 **Overview（工作台首页）** 聚合 Open PR、Code Gate 引擎实时状态、Release Gate 规则、**待处理优先队列**（生产 PR、上线后漂移告警、代码阻塞项），并提供一键跳转至双控制台的快捷动态流。
- **6 阶段闭环生产发布流水线（v0.3.0）**：
  - 每次发布执行均在 `data/release_runs.json` 中追踪 `发版体检 → 人工审批 → 合并触发 → 部署流水线 → 线上验活 → 闭环回执`，并通过 SSE（`release_preflight`、`release_run`）实时推送。
  - 按 `merge_commit_sha` 精准匹配 Forgejo/Gitea Actions `runs` / `tasks`（兼容 Gitea 1.22 的 `404` 降级）或 GitLab `/pipelines` + `/jobs`，执行上线后只读 HTTP 与 JSON 字段基线漂移探针（`postDeployChecks[]`），并向 `data/release_audit.jsonl` 追加不可变的 `recordType: "closure"` 闭环回执。
  - 暴露 `GET /api/v1/release/runs` 与 `POST /api/v1/release/sync` 接口（均受 LAN / Tailscale 内网访问校验保护）。
  - 审批弹窗提供显式执行模式选择（**审批并执行** vs **仅记录人工审批**）及可见 PR 编号校验。
- **实时 SSE 任务控制台工作台（Tailwind CSS v4 · 浅/暗双主题 · EN/中文）**：
  - 基于 **Tailwind CSS v4** 编译为单一离线样式文件（`public/styles.css`，保持 `"dependencies": {}` 零运行时依赖）的可折叠侧边栏 6 视图工作台（`Workspace Home`、`Review Inbox` 主从分栏、`Live Monitor`、`Insights`、`Review Ledger`、`Release Gate`）。
  - 支持 **浅色工作台 / 暗黑石墨** 双主题及 **EN / 中文** 一键双语切换，偏好自动持久化至 `localStorage`。
  - 内置 6 阶段实时进度环、带悬浮提示的 14 天 SVG 趋势图、可点击的仓库健康度卡片、支持本地持久化的缺陷处置与检查清单，以及 HTML 安全转义的 Markdown 报告阅读器。
- **可插拔零依赖 Runner**：
  - `openai-compatible`：原生 `fetch` 直连 OpenAI、DeepSeek、Ollama、vLLM 或 Gemini OpenAI 兼容接口（回环或内网地址如本地 Ollama 可留空 API Key）。
  - `command`：通用 Shell 命令适配器，提供安全的 POSIX 单引号转义占位符（`{promptFile}`、`{reportPath}`、`{repo}`、`{pr}`、`{headSha}`、`{mode}`、`{timeoutSeconds}`、`{repoDir}`、`{deltaPath}`）与 `RG_*` 环境变量。
  - `agy`：原生 Antigravity CLI 适配器，实时追踪日志轮次与 Worker 进展。
  - `mock`：确定性离线 Runner，驱动 `review-gate demo` 与自动化测试。
- **多平台 Git 支持（Forgejo · Gitea 1.21+ · GitLab CE/EE）**：
  - 统一使用 `GIT_PROVIDER=forgejo|gitea|gitlab` 及 `GIT_BASE_URL` / `GIT_PUBLIC_BASE_URL` / `GIT_TOKEN` / `GIT_ORG` 配置（100% 向后兼容 `FORGEJO_*`）。
  - **Gitea 1.22+ 兼容**：当 `/compare/{baseSha}...{headSha}` 返回 `404 BaseNotExist` 时自动走线性第一父节点回溯（`/git/commits/{sha}`，上限 15 个提交）以维持增量复审；当 `/actions/runs` 或 `/actions/tasks` 返回 `404` 时优雅降级而不崩溃。
  - **GitLab REST v4 原生接入**：支持多级子组（`group/sub/project`）、自动忽略无 `oldrev` 的 MR `update` 噪声事件（如改标题/标签）、将 `/diffs` JSON 还原为 unified diff、渲染 GitLab 兼容的 `/-/blob` 与 `/-/commit` 链接（去除 `[!CAUTION]` / `[!NOTE]`）、通过可解决讨论线程实现 CE 免费版可用的原生锁/解锁、自动轮询异步 `merge_commit_sha`，并追踪 `/pipelines` + `/jobs`。
- **默认安全防护**：
  - Webhook 通过 `crypto.timingSafeEqual` 强制校验 HMAC SHA-256（`x-forgejo-signature`、`x-gitea-signature`、`x-hub-signature-256`）或 GitLab `X-Gitlab-Token`。
  - 除非显式设置 `ALLOW_PUBLIC_DASHBOARD=true`，否则控制台 HTML、静态资源、只读 API、SSE 流、报告文件及控制端点均会对 peer IP、**每一跳** `X-Forwarded-For` 以及 `X-Real-IP` 校验回环 / RFC1918 / Tailscale（`100.64.0.0/10`、`fd7a:115c:a1e0::/48`）内网范围。

## 支持的 Git 平台与实测版本矩阵

| Git 平台 | 最低 / 推荐版本 | 实测验证版本（真容器 E2E） | Webhook 鉴权 | 锁/解锁合并机制 | Release Gate 流水线追踪 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **GitHub** | REST API v3（`2022-11-28`）/ GitHub Actions | Mock E2E（`test/github.test.ts`）+ `review-gate ci` | HMAC SHA-256（`x-hub-signature-256`）或可选 `POLL_INTERVAL_SECONDS` | 正式 Review（`REQUEST_CHANGES` / `APPROVE`，自审 `422` 优雅降级）+ Commit Status（`warning`→`success`） | 原生 `/actions/runs?head_sha=` + `/jobs`（实时 `steps[]`）+ ETag `304` 缓存 + **302 安全 Job 日志查看器** |
| **Forgejo** | v7+（Actions API 推荐 v10+） | Forgejo v16 / v17 | HMAC SHA-256（`x-forgejo-signature`） | 正式 Review（`REQUEST_CHANGES` / `APPROVED`）+ Commit Status | 原生 `/actions/runs` + `/actions/tasks` + `workflow_dispatch` |
| **Gitea** | **v1.21+**（`workflow_dispatch` 需 v1.23+，`/actions/runs` 需 v1.24+） | **Gitea v1.22.6**（`gitea/gitea:1.22-rootless`） | HMAC SHA-256（`x-gitea-signature`） | 正式 Review（`REQUEST_CHANGES` / `APPROVED`）+ Commit Status | `/compare` 404 时自动走 `/git/commits/{sha}` 祖先回溯；`/actions/runs` 与 `/actions/tasks` 返回 `404` 自动优雅降级 |
| **GitLab（CE / EE）** | **v15.7+**（REST API v4；旧版自动降级 `/changes`） | **GitLab CE v19.7.0**（`gitlab/gitlab-ce`） | 密钥头（`X-Gitlab-Token`，恒定时间比对） | **Resolvable Discussion** 可解决讨论线程（通过后自动 `resolved: true`，CE 免费版即可用）+ Commit Status（`failed` / `success`） | 原生 `/pipelines?sha=` + `/pipelines/:id/jobs` + `POST /pipeline` + 异步 `merge_commit_sha` 轮询 |

## 10 秒快速体验（离线 Demo）

无需 Forgejo 服务器或任何 API Key，立即可体验实时任务控制台、预置历史数据、报告抽屉与交互式 Dry-Run 队列：

```bash
# 使用 Bun
bun run demo

# 或使用 Node.js 24+
node bin/review-gate.ts demo
```

浏览器打开 `http://127.0.0.1:48097`，对 `acme/api-gateway#42` 点击 **Dry-Run** 即可观看实时 SSE 进度流水线。

> 提示：你也可以直接前往 [GitHub Releases](https://github.com/pandaymx/review-gate/releases) 下载 Linux x64 / macOS arm64 预编译单二进制可执行文件，免装运行时直接运行。

## 生产环境部署（Forgejo / Gitea / GitLab）

1. 复制 `.env.example` 为 `.env`，并填入机器人 Token、Webhook 密钥与 Runner 配置：
   ```bash
   cp .env.example .env
   ```
2. 启动服务：
   ```bash
   # Bun
   bun run serve

   # Node.js 24+
   node bin/review-gate.ts serve

   # 编译为单一独立可执行文件
   bun run build:binary
   ./dist/review-gate serve --env ./.env
   ```
3. 在 Git 平台（仓库、群组或组织级）配置 **Webhook**：
   - GitHub：`https://<your-host>/api/v1/webhooks/github/pr`（HMAC SHA-256 `WEBHOOK_SECRET`，事件：`Pull requests`，含 `synchronize`）。若无公网回调地址，可配置 `POLL_INTERVAL_SECONDS=60` 走定时轮询模式。
   - Forgejo：`https://<your-host>/api/v1/webhooks/forgejo/pr`（HMAC SHA-256 `WEBHOOK_SECRET`，事件：`Pull Request`、`Pull Request Synchronized`）
   - Gitea：`https://<your-host>/api/v1/webhooks/gitea/pr`（HMAC SHA-256 `WEBHOOK_SECRET`，事件：`Pull Request`）
   - GitLab：`https://<your-host>/api/v1/webhooks/gitlab/mr`（`Secret token = WEBHOOK_SECRET`，通过 `X-Gitlab-Token` 验签，事件：`Merge request events`；无 `oldrev` 的改标题/标签事件自动忽略）
   - 自动识别通用路径：`https://<your-host>/api/v1/webhooks/pr`

## 无服务器 GitHub Actions 模式（`review-gate ci`）

不想自托管服务器或暴露公网 Webhook？将 [`examples/github-actions-review-gate.yml`](./examples/github-actions-review-gate.yml) 复制到 `.github/workflows/review-gate.yml` 并配置 `LLM_API_KEY` Secret 即可开箱即用：

- 自动从 PR 已有隐藏标记中恢复上一轮状态，在临时 Runner 中实现**无状态三层增量复审**（`carry_forward` / `incremental` / `full`）。
- 通过 `::group::` / `::endgroup::` 折叠输出日志，在 PR Diff 上直接输出 `::error` / `::warning` 行级标注，并将可视化报告写入 `$GITHUB_STEP_SUMMARY`。
- 指定 `--fail-on-blocker` 且结论为 `REQUEST_CHANGES` 时返回退出码 `1` 拦截合并。

### 自托管控制台 GitHub Actions 日志查看器

在 **Release Gate** 中，GitHub Actions Job 运行时展示实时 `steps[]` 步骤状态胶囊，并支持点击 **查看日志** 调用 `GET /api/v1/release/runs/:approvalId/jobs/:jobId/log`：拉取日志时使用 `redirect: 'manual'` 处理 `302` 跳转到 Azure Blob SAS URL（严禁透传 `Authorization`）、自动剥离 ANSI 控制符、脱敏密钥，并高亮及一键跳转到 `##[error]` 错误行。
4. 在目标分支启用分支保护（Branch Protection）：
   - Forgejo / Gitea：设置必需状态检查 `Review Gate`（或 `COMMIT_STATUS_CONTEXT`），启用 `AUTO_REQUEST_CHANGES=true` 时同步开启“拒绝审查时阻止合并”。
   - GitLab：开启 *Pipelines must succeed*（校验 `Review Gate` Commit Status）与 *All threads must be resolved*（GitLab CE/EE 均支持通过可解决讨论线程锁/解锁合入）。

## Runner 配置示例

### OpenAI / DeepSeek / Ollama / Gemini（OpenAI 兼容接口 — 未做真实端到端测试 / 实验性）
> 仅通过本地 Mock 服务完成单元测试，尚未针对外部真实 LLM 服务进行端到端验证。
```env
RUNNER_TYPE=openai-compatible
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=gpt-4o-mini

# 本地 Ollama（回环/内网地址无需填写 API Key）
# LLM_BASE_URL=http://127.0.0.1:11434/v1
# LLM_API_KEY=
# LLM_MODEL=qwen2.5-coder:14b
```

### 通用 CLI 适配器（`codex` / `gemini` / 自定义脚本 — 未做真实端到端测试 / 实验性）
> 仅通过 Shell 桩命令完成单元测试，尚未在真实环境中测试 `codex` 与 `gemini` CLI。
```env
RUNNER_TYPE=command
RUNNER_COMMAND=codex exec --full-auto -o {reportPath} "$(cat {promptFile})"
# RUNNER_COMMAND=gemini -p "$(cat {promptFile})" > {reportPath}
```

### Antigravity CLI（`agy` — 已实测验证）
> 已配合仓库内置的 [`agents/pr_reviewer.md`](./agents/pr_reviewer.md) 模板完成端到端实测。
```env
RUNNER_TYPE=agy
AGY_BIN=/usr/local/bin/agy
AGY_AGENT=pr_reviewer
AGY_MODEL=
AGY_EFFORT=high
```

## AI Agent 与 Skill 集成

> [!NOTE]
> **实测状态说明**：目前**仅在 Google Antigravity**（`agy` CLI + `pr_reviewer` Agent）上完成端到端实测验证。其他 Agent 与 CLI（`codex`、`gemini` CLI、外部真实 `openai-compatible` 模型服务，以及在非 Antigravity 宿主中加载 `skills/review-gate/SKILL.md`）**尚未进行真实环境测试**，仅包含 Mock 单元测试覆盖。

### 三种 AI 审阅深度模式

| 模式 | Runner | 适用场景 | 核心能力 |
| :--- | :--- | :--- | :--- |
| **1. 无状态单轮 LLM**（*真实 API 未测*） | `openai-compatible` | 最快接入、无本地代码库 | 仅需 [`prompts/default-review.md`](./prompts/default-review.md) + API Key，单次分析 PR/MR Diff |
| **2. 深度代码库 Agent**（*`agy` 已实测；`command` 未测*） | `agy` / `command` | 生产级深度审阅 | 结合 `LOCAL_PROJECTS_ROOT` + [`agents/pr_reviewer.md`](./agents/pr_reviewer.md) 跨文件追踪调用链、迁移与规范；`agy` 可实时上报多通道子 Agent 并发状态 |
| **3. 对话式 Skill 协同**（*Antigravity 已实测*） | 支持 `SKILL.md` 的 Agent | 开发者手动预审 / 发版体检 | 加载 [`skills/review-gate/SKILL.md`](./skills/review-gate/SKILL.md) 后，在聊天中直接调 `review-gate` CLI 执行分析与预检 |

### 仓库内置资产

- [`plugin.json`](./plugin.json) — Antigravity 插件清单（打包 Agent、Skill 与常用提示词）。
- [`agents/pr_reviewer.md`](./agents/pr_reviewer.md) — 严格只读的 `pr_reviewer` Agent 模板（主编排模式 + 子 Agent 切片模式、5 条不可放行红线、`[Testable]` / `[Hard-to-Test]` 验证手法要求与 `<!-- REVIEW_SUMMARY ... -->` 协议）。
- [`skills/review-gate/SKILL.md`](./skills/review-gate/SKILL.md) — 通用 `review-gate` CLI Skill（覆盖 `list-open`、`fetch`、`fetch-delta`、`plan-strategy`、`preview-visual`、`post-comment`、`post-review`、`post-status`、`override-pass`、`release-check`、`release-audit`）。

安装到 **Google Antigravity** 本地插件目录：

```bash
mkdir -p ~/.gemini/config/plugins/review-gate
cp -r plugin.json agents skills ~/.gemini/config/plugins/review-gate/
```

### Live Monitor 实时遥测（`agy` Runner）

使用 `RUNNER_TYPE=agy` 时，[`src/runners/agy.ts`](./src/runners/agy.ts) 会实时解析运行日志并通过 SSE 推送至控制台 **Live Monitor**：
- Language Server 启动与上下文加载状态
- 推理轮次计数（`llmTurns`）
- 并行子 Agent 通道追踪（`parallel_subagents`，活跃 / 完成 / 总数）
- 审阅报告文件字节增长（`reportBytes`）
- 硬超时保护（`SIGTERM` → 宽限期 → `SIGKILL`）

## 反向代理示例（Caddy — 仅限局域网 / Tailscale）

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

## 生产发布门禁（硬隔离）

在**同一套自托管控制台**内同时管理高频 PR 审阅与高风险生产发布审批，并施加强执行护栏：

1. 将 `release-gate.example.json` 复制为 `release-gate.json`（或通过 `RELEASE_POLICY_FILE` 指定路径）：
   - 在 `productionRules[]` 中声明匹配 `repo` + `branch` / `tagPattern` 的生产规则（例如合并后自动同步边缘 CDN 的静态文档站，或基于 `v*` Tag 滚动发布的服务）。
   - 命中规则的 Open PR 会在 **Code Gate** 中自动显示红色 **`PROD · <target>`** 警示标，支持一键跳转至 **Release Gate**。
2. 挂载可插拔只读预检探针（`checks[]`）：
   - `git-issues`（兼容别名 `forgejo-issues`）：在 Forgejo、Gitea 与 GitLab 中检查未关闭的 `pre-prod` / `release-blocker` Issue（阻断）与 `qa:verify` Issue（告警）。
   - `sql-migrations`：静态扫描 `DROP TABLE`、`DROP COLUMN`、`TRUNCATE TABLE`、无 `DEFAULT` 的 `ADD ... NOT NULL` 以及缺少 `CONCURRENTLY` 的锁表 `CREATE INDEX`。
   - `http-artifact`：通过 HEAD/GET 检查已发布产物或清单的可达性。
   - `sonar-gate`：查询 SonarQube `/api/qualitygates/project_status`。
   - `command`：执行任意自定义只读脚本，解析返回的 JSON `{ status, summary, details }`。
3. 人工审批安全护栏：
   - 聚合所有探针结果为 `GO`、`CONDITIONAL_GO` 或 `NO_GO`。
   - 执行 `merge_pr` 或 `workflow_dispatch` 前，必须手动输入**精确的目标名称**（`confirmTarget === rule.target`）、操作人与审批理由。
   - 支持可选 `RELEASE_APPROVAL_TOKEN`（通过 `crypto.timingSafeEqual` 校验）。
   - `NO_GO` 结论默认返回 HTTP `409` 硬阻断，除非显式开启豁免并填写不少于 10 个字符（`>= 10`）的理由。
   - 每一次审批、驳回、Dry-Run 或豁免都会仅追加写入 `data/release_audit.jsonl`。

## CLI 命令参考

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

## Docker 部署

```bash
docker build -t review-gate .
docker run --rm -p 48097:48097 --env-file .env -v $(pwd)/data:/data review-gate
```

## 本地开发与双运行时测试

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

## 开源协议

本项目基于 **`MITNC-1.0`**（`LicenseRef-MITNC-1.0`）开源，详见 [LICENSE](./LICENSE)。

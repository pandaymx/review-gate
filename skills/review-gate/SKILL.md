---
name: review-gate
description: "Use Review Gate CLI to list open PRs/MRs, fetch diffs and incremental deltas, plan 3-tier review strategies, format/post idempotent round-based comments, run serverless GitHub Actions reviews (ci), and run read-only release preflight checks across GitHub, Forgejo, Gitea, and GitLab. Tested with Google Antigravity only; other agents are untested."
---

# Review Gate CLI Workflow (`review-gate`)

> **Compatibility & Testing Notice**: This skill has been tested and verified **only with Google Antigravity**. Using this `SKILL.md` in other agent hosts (`codex`, `gemini` CLI, etc.) is untested and should be treated as experimental.

Use this skill to perform read-only PR/MR code reviews, incremental delta re-reviews, and read-only production release preflight checks via the `review-gate` CLI (or `bun run bin/review-gate.ts` / `node bin/review-gate.ts`).

## 1. CLI Quick Reference

All commands below match `src/cli.ts`:

```bash
# Serverless GitHub Actions PR review (stateless 3-tier re-review + annotations + step summary)
review-gate ci [--repo <owner/repo>] [--pr <num>] [--mode auto|incremental|full] [--dry-run] [--fail-on-blocker] [--no-annotations] [--no-summary]

# List open PRs/MRs and review deduplication status
review-gate list-open [--org <org>] [--repos r1,r2]

# Fetch PR/MR context (metadata, files, commits, reviews, comments, truncated diff)
review-gate fetch --repo <owner/repo|group/sub/project|url> [--pr <num>] [--provider forgejo|gitea|gitlab|github] [--max-diff-bytes 120000] [--out <file>]

# Fetch incremental delta between two commit SHAs (Gitea 1.22 falls back cleanly if /compare returns 404)
review-gate fetch-delta --repo <repo|url> --base <prevSha> --head <headSha> [--max-diff-bytes 80000] [--no-diff] [--out <file>]

# Preview 3-tier review strategy (carry_forward / incremental / full)
review-gate plan-strategy --repo <repo|url> --pr <num> [--base <prevSha>] [--head <headSha>] [--mode auto|incremental|full]

# Preview formatted visual round-based comment locally (no remote write)
review-gate preview-visual --repo <repo|url> --pr <num> --body-file <report.md> [--head-sha <sha>] [--verdict APPROVE|COMMENT|REQUEST_CHANGES] [--out <file>]

# Post or update idempotent round-based PR/MR comment (REQUIRES explicit user confirmation in interactive mode)
review-gate post-comment --repo <repo|url> --pr <num> --body-file <report.md> [--head-sha <sha>] [--verdict APPROVE|COMMENT|REQUEST_CHANGES] [--submit-review] [--provider forgejo|gitea|gitlab|github] [--dry-run]

# Submit a formal review payload (REQUIRES explicit user confirmation)
review-gate post-review --repo <repo|url> --pr <num> --review-json <json> [--dry-run]

# Update commit status check (REQUIRES explicit user confirmation)
review-gate post-status --repo <repo|url> --sha <sha> --state <pending|success|failure|error|warning> [--description <s>] [--context <c>] [--target-url <u>] [--dry-run]

# Audited owner/maintainer emergency status override (REQUIRES explicit user confirmation)
review-gate override-pass --repo <repo|url> --pr <num> --reason "<reason>" [--actor owner] [--dry-run]

# Run read-only production release preflight checks against release-gate.json
review-gate release-check --rule <id> [--policy <file>] [--pr <num>] [--ref <ref>] [--head-sha <sha>] [--out <file>]

# Inspect append-only release approval audit ledger
review-gate release-audit [--limit 20]
```

## 2. Generic Code Review Checklist

- **Database & Migrations**: Destructive DDL (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`), `ADD ... NOT NULL` without `DEFAULT`, locking `CREATE INDEX` without `CONCURRENTLY`, migration ordering/version collisions, missing indexes on hot queries.
- **API Contracts & Compatibility**: Removed/renamed fields, stricter nullability or validation breaking existing clients, changed error/status semantics, missing pagination bounds.
- **Concurrency & Idempotency**: Race conditions on read-modify-write, duplicate webhook/callback replay, missing unique constraints or idempotency keys, unsafe in-memory state across replicas.
- **Auth & Secret Hygiene**: Missing auth/permission checks, broken tenant/object ownership checks (IDOR), hardcoded tokens/keys, credentials leaked in logs, exceptions, or URL query strings.
- **Stability & Resource Bounds**: Unbounded queues/queries, missing HTTP/DB timeouts, retry storms without backoff/jitter, leaked connections/file handles, brittle date/timezone assumptions.

## 3. Hard-to-Test Verification Playbook

When reporting a `[Hard-to-Test]` `Blocker`, `High`, or `Medium` defect, include a concrete reproduction from this table bound to the exact `path:line`:

| Defect Class | Executable Verification Method |
| :--- | :--- |
| Concurrency / Race | Parallel requests (`Promise.all` or concurrent `curl`) / barrier-synchronized unit test asserting single state transition. |
| Idempotency Replay | Send the same signed payload twice sequentially and concurrently; verify before-fix duplicates vs after-fix single write. |
| Timeout / Retry / Weak Net | Mock server injecting delay or HTTP `502`/`429`; verify timeout triggers, bounded backoff, and clean fallback/rollback. |
| Transaction Rollback | Fault-inject an error after step 1 inside the transaction; verify database rows roll back with zero partial state. |
| Auth / IDOR Isolation | Issue request using Account A's token against Account B's resource ID; assert `403`/`404` and zero data leakage. |
| Destructive DDL / Locking | Run static SQL check (`review-gate release-check`) and test migration on a representative table copy inspecting lock mode. |
| Secret Leak in Logs/Errors | Trigger the error branch with a synthetic sentinel token (`SENTINEL_TEST_VALUE`) and assert stdout/stderr/DB/HTTP responses omit it. |

## 4. Interactive Safety Guardrails

- Default to **read-only** analysis (`list-open`, `fetch`, `fetch-delta`, `plan-strategy`, `preview-visual`, `release-check`, `release-audit`).
- Before executing any remote write (`post-comment`, `post-review`, `post-status`, `override-pass`), run with `--dry-run` first when appropriate and **obtain explicit user confirmation**.
- Never echo, store, or paste tokens, webhook secrets, private keys, or credentials into reports or PR/MR comments.

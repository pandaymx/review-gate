import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.ts';
import { getDemoReleasePolicy, seedDemoWorkspace } from '../src/demo.ts';
import { annotateOpenPrsWithProductionImpact, buildReleaseGateSnapshot } from '../src/release.ts';
import { computeDashboardStats, readRunHistory, readState } from '../src/store.ts';
import type { DashboardSnapshot } from '../src/types.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildPagesBundle(outDir: string = path.join(rootDir, 'pages-dist')): {
  outDir: string;
  files: string[];
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-pages-seed-'));
  try {
    const rawOpenPrs = seedDemoWorkspace(tmpDir);
    const policy = getDemoReleasePolicy();
    const cfg = loadConfig({
      overrides: {
        dataDir: tmpDir,
        runnerType: 'mock',
        forgejoOrg: 'acme',
        forgejoPublicBaseUrl: 'https://git.example.com',
        dashboardTitle: 'Review Gate · Static Sandbox',
      },
    });

    const state = readState(cfg.statePath);
    const history = readRunHistory(100, cfg.historyPath);
    const stats = computeDashboardStats(history, state);
    const releaseGate = buildReleaseGateSnapshot(cfg, policy);
    const openPrs = annotateOpenPrsWithProductionImpact(rawOpenPrs, policy.productionRules);

    const reports: Record<string, string> = {};
    if (fs.existsSync(cfg.reportsDir)) {
      for (const file of fs.readdirSync(cfg.reportsDir).sort()) {
        if (!file.endsWith('.md')) continue;
        reports[file] = fs.readFileSync(path.join(cfg.reportsDir, file), 'utf8');
      }
    }

    const generatedAt = new Date().toISOString();
    const dashboard: DashboardSnapshot = {
      generatedAt,
      service: {
        status: 'ok',
        port: cfg.port,
        runnerType: 'browser-sandbox',
        model: 'sandbox-mock',
        timeoutSeconds: cfg.runnerTimeoutSeconds,
        autoPostPrComment: cfg.autoPostPrComment,
        autoRequestChanges: cfg.autoRequestChanges,
        autoCommitStatus: cfg.autoCommitStatus,
        commitStatusContext: cfg.commitStatusContext,
        reviewDraftPrs: cfg.reviewDraftPrs,
        gitProvider: 'forgejo',
        forgejoOrg: 'acme',
        forgejoPublicBaseUrl: 'https://git.example.com',
        dashboardUrl: 'https://pandaymx.github.io/review-gate/',
        dashboardTitle: 'Review Gate · Static Sandbox',
        repoSuggestions: ['acme/api-gateway', 'acme/web-console', 'acme/mobile-sdk', 'acme/legal-docs'],
        demoMode: true,
      },
      inFlight: null,
      queue: [],
      stats,
      history,
      releaseGate,
    };

    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');
    fs.writeFileSync(
      path.join(outDir, 'demo-data.json'),
      `${JSON.stringify({ generatedAt, dashboard, openPrs, reports }, null, 2)}\n`,
      'utf8',
    );
    fs.copyFileSync(path.join(rootDir, 'public', 'styles.css'), path.join(outDir, 'styles.css'));
    fs.copyFileSync(path.join(rootDir, 'public', 'app.js'), path.join(outDir, 'app.js'));
    fs.copyFileSync(path.join(rootDir, 'scripts', 'pages-demo-adapter.js'), path.join(outDir, 'demo-adapter.js'));

    const rawHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
    const transformedHtml = rawHtml
      .replace(/<title>[\s\S]*?<\/title>/, '<title>Review Gate — Live Interactive Demo</title>')
      .replace('href="/styles.css"', 'href="./styles.css"')
      .replace(
        '<script type="module" src="/app.js"></script>',
        '<script src="./demo-adapter.js"></script>\n  <script type="module" src="./app.js"></script>',
      );

    if (transformedHtml.includes('href="/styles.css"') || transformedHtml.includes('src="/app.js"')) {
      throw new Error('Failed to rewrite absolute asset URLs to relative paths for GitHub Pages.');
    }
    fs.writeFileSync(path.join(outDir, 'index.html'), transformedHtml, 'utf8');

    const files = fs.readdirSync(outDir).sort();
    return { outDir, files };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isMain = Boolean(process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href);
if (isMain) {
  let outDir = path.join(rootDir, 'pages-dist');
  const outIdx = process.argv.indexOf('--out');
  if (outIdx >= 0 && process.argv[outIdx + 1]) {
    outDir = path.resolve(process.argv[outIdx + 1]);
  }
  const result = buildPagesBundle(outDir);
  console.log(`Built GitHub Pages sandbox bundle at ${result.outDir}: ${result.files.join(', ')}`);
}

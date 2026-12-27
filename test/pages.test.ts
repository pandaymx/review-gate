import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildPagesBundle } from '../scripts/build-pages.ts';

test('buildPagesBundle emits self-contained GitHub Pages sandbox with relative assets and complete reports', () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-pages-out-'));
  try {
    const res = buildPagesBundle(tmpOut);
    for (const expected of ['.nojekyll', 'app.js', 'demo-adapter.js', 'demo-data.json', 'index.html', 'styles.css']) {
      assert.ok(res.files.includes(expected), `missing ${expected} in pages bundle`);
      assert.ok(fs.existsSync(path.join(tmpOut, expected)));
    }

    const html = fs.readFileSync(path.join(tmpOut, 'index.html'), 'utf8');
    assert.match(html, /href="\.\/styles\.css"/);
    assert.match(html, /src="\.\/demo-adapter\.js"/);
    assert.match(html, /src="\.\/app\.js"/);
    assert.ok(!html.includes('href="/styles.css"'));
    assert.ok(!html.includes('src="/app.js"'));

    const demoData = JSON.parse(fs.readFileSync(path.join(tmpOut, 'demo-data.json'), 'utf8')) as {
      dashboard: {
        stats: { totalRuns: number };
        history: Array<{ report_file?: string }>;
        releaseGate: { runs: unknown[] };
      };
      openPrs: unknown[];
      reports: Record<string, string>;
    };
    assert.equal(demoData.dashboard.stats.totalRuns, 5);
    assert.equal(demoData.openPrs.length, 4);
    assert.equal(demoData.dashboard.releaseGate.runs.length, 3);
    for (const h of demoData.dashboard.history) {
      if (h.report_file) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(demoData.reports, h.report_file),
          `missing report content for ${h.report_file}`,
        );
      }
    }
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

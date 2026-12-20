import express from 'express';
import http from 'node:http';
import { browserManager } from './browserManager.ts';
import { createSandboxRouter } from './sandbox.ts';
import { runTestSuite } from './testRunner.ts';

async function main() {
  const app = express();
  app.use('/sandbox', createSandboxRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  browserManager.setLocalOrigin(`http://127.0.0.1:${port}`);

  try {
    const report = await runTestSuite({ includeLiveSmoke: process.env.ATLAS_LIVE_SMOKE === 'true' });
    for (const r of report.results) {
      const icon = r.status === 'pass' ? 'PASS' : r.status === 'skipped' ? 'SKIP' : r.status.toUpperCase();
      console.log(`[${icon}] ${String(r.number).padStart(2, '0')}. ${r.name} (${r.durationMs}ms) — ${r.error || r.detail}`);
    }
    console.log(`\nSummary: ${report.passed} passed, ${report.failed} failed, ${report.skipped} skipped`);
    process.exitCode = report.failed > 0 ? 1 : 0;
  } finally {
    await browserManager.shutdown();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

// Plain JS (needs Node APIs; the TypeScript project only has Workers types).
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';

/** Fresh local D1 for the test run, built from the real migrations (same command CI and deploy use). */
const PERSIST = '.wrangler-test';

export default function setup() {
  rmSync(PERSIST, { recursive: true, force: true });
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'csg', '--local', '--persist-to', PERSIST], {
    stdio: 'pipe',
    env: { ...process.env, CI: '1' },
  });
  return () => rmSync(PERSIST, { recursive: true, force: true });
}

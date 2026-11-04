// Verification entry points (discoverable via package.json and .ai-studio/verification.json).
//   node scripts/verify.mjs quick  -> fast real tests (node:test unit/integration, no FFmpeg e2e)
//   node scripts/verify.mjs e2e    -> FFmpeg e2e (tests/e2e.test.mjs); needs node_modules (ffmpeg-static) only
//   node scripts/verify.mjs full   -> quick + e2e + cargo check of src-tauri
// Missing node_modules is reported as an environment failure (exit 2), never as a pass.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const mode = process.argv[2] ?? 'quick';

// `.package-lock.json` only records npm's own bookkeeping: it can exist while the real packages are
// gone or half-installed (observed: ERR_MODULE_NOT_FOUND for @webcode/support-ui with the marker
// present). So verify the specific packages the suites actually import at runtime. Missing ones are
// an environment failure (exit 2), never a pass.
if (!existsSync('node_modules/.package-lock.json')) {
  console.error('verify: node_modules missing - run `npm ci` first (environment problem, NOT a pass).');
  process.exit(2);
}
const criticalDeps = [
  'jsdom', // tests/support.test.mjs + account-service worker tests
  '@webcode/support-ui', // src/lib/support.ts via tests/support.test.mjs
  'remotion', // render pipeline (e2e/full)
  'ffmpeg-static', // bundled FFmpeg binary (e2e/full)
  'ai', // agent/chat streams (tests/agent.test.mjs)
];
const missing = criticalDeps.filter((d) => !existsSync(join('node_modules', ...d.split('/'), 'package.json')));
if (missing.length) {
  console.error(`verify: node_modules incomplete - missing ${missing.join(', ')} - run \`npm ci\` first (environment problem, NOT a pass).`);
  process.exit(2);
}
// ffmpeg-static ships its binary via an install script; if the exec bit is missing (seen on fresh
// npm ci), findFfmpeg silently falls back to whatever `ffmpeg` is on PATH, which may be a different
// version. Warn so the environment difference is visible, but do not fail: PATH fallback is valid.
const bundledFfmpeg = join('node_modules', 'ffmpeg-static', 'ffmpeg');
if (existsSync(bundledFfmpeg)) {
  try {
    accessSync(bundledFfmpeg, constants.X_OK);
  } catch {
    console.error(`verify: WARNING ${bundledFfmpeg} is not executable; PATH ffmpeg will be used - consider \`chmod +x ${bundledFfmpeg}\` or reinstall.`);
  }
}

const testFiles = (dir) => readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).map((f) => join(dir, f));
const nodeTest = (files) => ['node', ['--test', '--test-force-exit', ...files]];
const steps = {
  quick: () => [nodeTest([...testFiles('tests').filter((f) => !f.endsWith('e2e.test.mjs')), ...testFiles('account-service/test')])],
  e2e: () => [nodeTest(['tests/e2e.test.mjs'])],
  full: () => [...steps.quick(), ...steps.e2e(), ['cargo', ['check', '--manifest-path', 'src-tauri/Cargo.toml']]],
};
if (!steps[mode]) {
  console.error(`verify: unknown mode "${mode}" (quick | e2e | full)`);
  process.exit(64);
}
for (const [cmd, args] of steps[mode]()) {
  console.error(`verify[${mode}]: ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

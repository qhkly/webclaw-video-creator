// Verification entry points (discoverable via package.json and .ai-studio/verification.json).
//   node scripts/verify.mjs quick  -> fast real tests (node:test unit/integration, no FFmpeg e2e)
//   node scripts/verify.mjs e2e    -> FFmpeg e2e (tests/e2e.test.mjs); needs node_modules (ffmpeg-static) only
//   node scripts/verify.mjs full   -> quick + e2e + cargo check of src-tauri
// Missing node_modules is reported as an environment failure (exit 2), never as a pass.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const mode = process.argv[2] ?? 'quick';

if (!existsSync('node_modules/.package-lock.json')) {
  console.error('verify: node_modules missing - run `npm ci` first (environment problem, NOT a pass).');
  process.exit(2);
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

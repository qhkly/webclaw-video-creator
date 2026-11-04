// Adapter tests for scripts/sync-support-ui.mjs against a throwaway git "source" repo built from the
// real vendored package. No network, no npm registry, never touches the real vendor/ files.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply, verifyLocked } from '../scripts/sync-support-ui.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repo, 'scripts/sync-support-ui.mjs');
const sh = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const lockedTgz = () => JSON.parse(readFileSync(path.join(repo, 'vendor/support-ui.lock.json'), 'utf8')).file;

function consumer() {
  const dir = mkdtempSync(path.join(tmpdir(), 'ssu-consumer-'));
  for (const f of ['package.json', 'package-lock.json', 'vendor', 'scripts/check-release-security.mjs']) cpSync(path.join(repo, f), path.join(dir, f), { recursive: true });
  return dir;
}
/** A git repo with ui/ derived from the vendored tarball; `mutate(uiDir)` may break it. Publishes as origin/main. */
function source({ version = '0.9.0', mutate } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ssu-source-'));
  mkdirSync(path.join(dir, 'x'));
  execFileSync('tar', ['xzf', path.join(repo, lockedTgz()), '-C', path.join(dir, 'x')]);
  cpSync(path.join(dir, 'x/package'), path.join(dir, 'ui'), { recursive: true });
  rmSync(path.join(dir, 'x'), { recursive: true });
  const ui = path.join(dir, 'ui');
  const pj = JSON.parse(readFileSync(path.join(ui, 'package.json'), 'utf8'));
  pj.version = version;
  writeFileSync(path.join(ui, 'package.json'), JSON.stringify(pj, null, 2));
  mkdirSync(path.join(ui, 'scripts'), { recursive: true });
  writeFileSync(path.join(ui, 'scripts/build.mjs'), "import{mkdirSync,writeFileSync}from'node:fs';mkdirSync('dist',{recursive:true});writeFileSync('dist/webcode-support.js','/* built */');\n");
  rmSync(path.join(ui, 'dist'), { recursive: true, force: true });
  mutate?.(ui);
  // node_modules is untracked, like in the real source repo
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n');
  mkdirSync(path.join(ui, 'node_modules/rollup'), { recursive: true });
  writeFileSync(path.join(ui, 'node_modules/rollup/package.json'), '{"name":"rollup","version":"2.80.0"}');
  sh(dir, 'git', 'init', '-q');
  sh(dir, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A');
  sh(dir, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'release');
  sh(dir, 'git', 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { dir, commit: sh(dir, 'git', 'rev-parse', 'HEAD'), version };
}
const snapshot = (root) => {
  const out = {};
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); e.isDirectory() ? walk(f) : out[path.relative(root, f)] = createHash('sha256').update(readFileSync(f)).digest('hex'); } };
  walk(root);
  return out;
};
const args = (s, extra = {}) => ({ source: s.dir, commit: s.commit, version: s.version, publishedRef: 'origin/main', ...extra });

test('the repository locks a verified support-ui version (offline --check)', () => {
  assert.deepEqual(verifyLocked(repo).problems, []);
  const out = execFileSync(process.execPath, [cli, '--check', '--json'], { encoding: 'utf8' });
  assert.equal(JSON.parse(out).ok, true);
});

test('--check catches drift between dependency, gate pin, tarball and lockfile', () => {
  const dir = consumer();
  try {
    const gate = path.join(dir, 'scripts/check-release-security.mjs');
    writeFileSync(gate, readFileSync(gate, 'utf8').replace(/sha256: '[0-9a-f]{2}/, "sha256: 'ff"));
    assert.ok(verifyLocked(dir).problems.some((p) => /pin sha256/.test(p)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const dir2 = consumer();
  try {
    const tgz = path.join(dir2, lockedTgz());
    writeFileSync(tgz, Buffer.concat([readFileSync(tgz), Buffer.from('x')]));
    assert.ok(verifyLocked(dir2).problems.some((p) => /sha256/.test(p)));
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

test('--apply installs a published release atomically, re-running is a byte-for-byte no-op', () => {
  const dir = consumer(); const s = source();
  try {
    const r = apply(dir, args(s));
    assert.equal(r.changed, true);
    assert.deepEqual(verifyLocked(dir).problems, []);
    const lock = JSON.parse(readFileSync(path.join(dir, 'vendor/support-ui.lock.json'), 'utf8'));
    assert.equal(lock.version, '0.9.0');
    assert.equal(lock.source.commit, s.commit);
    assert.equal(lock.source.publishedRef, 'origin/main');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).dependencies['@webcode/support-ui'], 'file:vendor/webcode-support-ui-0.9.0.tgz');
    assert.deepEqual(readdirSync(path.join(dir, 'vendor')).sort(), ['support-ui.lock.json', 'webcode-support-ui-0.9.0.tgz']);
    const before = snapshot(dir);
    const again = apply(dir, args(s));
    assert.equal(again.changed, false);
    assert.deepEqual(snapshot(dir), before);
    // gate still passes on this tree's pin (the real release gate reads the rewritten constant)
    assert.match(readFileSync(path.join(dir, 'scripts/check-release-security.mjs'), 'utf8'), /webcode-support-ui-0\.9\.0\.tgz/);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(s.dir, { recursive: true, force: true }); }
});

test('failures leave the previous version untouched', () => {
  const cases = {
    'unpublished commit': [source(), { publishedRef: 'origin/missing' }, /./],
    'version does not match source': [source(), { version: '0.9.1' }, /expected/],
    'wrong expected sha256': [source(), { expectSha256: '0'.repeat(64) }, /expect-sha256/],
    'downgrade': [source({ version: '0.0.1' }), {}, /downgrade/],
    'missing host API': [source({ mutate: (ui) => { const f = path.join(ui, 'src/widget/index.js'); writeFileSync(f, readFileSync(f, 'utf8').replace(/createSupportWidget/g, 'renamedWidget')); } }), {}, /incompatible/],
    'leaked secret': [source({ mutate: (ui) => writeFileSync(path.join(ui, 'src/leak.js'), 'export const k="-----BEGIN PRIVATE KEY-----";') }), {}, /private key/],
  };
  for (const [name, [s, extra, re]] of Object.entries(cases)) {
    const dir = consumer(); const before = snapshot(dir);
    try {
      assert.throws(() => apply(dir, args(s, extra)), re, name);
      assert.deepEqual(snapshot(dir), before, `${name}: files changed`);
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(s.dir, { recursive: true, force: true }); }
  }
});

test('CLI: --apply requires a published ref; --check with a target reports update-needed (exit 3)', () => {
  const s = source();
  try {
    const run = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [cli, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: e.stdout + e.stderr }; } };
    assert.equal(run('--apply', '--source', s.dir, '--commit', s.commit, '--version', s.version).code, 1);
    const c = run('--check', '--json', '--source', s.dir, '--commit', s.commit, '--version', s.version);
    assert.equal(c.code, 3);
    assert.equal(JSON.parse(c.out).state, 'update-needed');
    assert.equal(run('--check', '--source', s.dir).code, 1);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

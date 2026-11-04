#!/usr/bin/env node
// Per-repo adapter: verified, offline sync of the vendored @webcode/support-ui tarball.
// Called by the central synchroniser with an explicit, already-committed-and-published source.
//
//   node scripts/sync-support-ui.mjs [--check] [--json]
//       Verify the LOCKED version only (no network, never fetches "latest"):
//       package.json dep, release-gate pin, tarball sha256, package-lock integrity, provenance
//       record (vendor/support-ui.lock.json), tarball content + host-API compatibility.
//   node scripts/sync-support-ui.mjs --check --source <repo> --commit <sha> --version <v>
//       Additionally report whether that target is already installed (exit 3 = update needed).
//   node scripts/sync-support-ui.mjs --apply --source <repo> --commit <sha> --version <v> \
//         --published-ref <remote-ref> [--expect-sha256 <hex>] [--allow-downgrade]
//       Build from `git archive <commit>` (working tree ignored), verify, then atomically update
//       vendor tgz + package.json + package-lock.json + release-gate pin + lock record.
//       Same version/commit again = no-op. Any failure restores the previous files.
//
// Exit codes: 0 ok / up to date, 1 failure, 3 update needed (--check with a target).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SECRET_PATTERNS } from './check-release-security.mjs';

export const PKG = '@webcode/support-ui';
export const LOCK_FILE = 'vendor/support-ui.lock.json';
const GATE = 'scripts/check-release-security.mjs';
/** What this app imports (src/lib/support.ts) and the host contract it relies on. */
export const HOST_CONTRACT = {
  exports: ['.', './widget'],
  names: { '.': ['hostCredentials', 'createSupportClient', 'createSupportSession'], './widget': ['createSupportWidget'] },
  mustContain: ['humanWaitHint'], // host `translate` callback key (src/lib/support.ts)
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sri = (buf) => 'sha512-' + createHash('sha512').update(buf).digest('base64');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const cmp = (a, b) => { const x = a.split(/[.-]/).map(Number), y = b.split(/[.-]/).map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };

export function readGatePin(root) {
  const m = readFileSync(path.join(root, GATE), 'utf8').match(/SUPPORT_UI_TGZ\s*=\s*\{\s*file:\s*'([^']+)',\s*sha256:\s*'([0-9a-f]{64})'\s*\}/);
  return m ? { file: m[1], sha256: m[2] } : null;
}

/** Safely extract a tarball into a fresh dir; returns the package dir. */
function extract(tgz, dest) {
  const rows = run('tar', ['tzvf', tgz]).split('\n').filter(Boolean);
  const names = run('tar', ['tzf', tgz]).split('\n').filter(Boolean);
  if (rows.some((r) => /^[lh]/.test(r))) throw new Error('tarball contains links');
  if (names.some((n) => path.isAbsolute(n) || n.split('/').includes('..') || !n.startsWith('package/'))) throw new Error('tarball has unsafe paths');
  const bad = names.filter((n) => /(^|\/)(test|demo|\.env|\.dev\.vars|node_modules)(\/|$|\.)/.test(n) || /\.(pem|key)$/.test(n));
  if (bad.length) throw new Error(`tarball contains ${bad.join(', ')}`);
  mkdirSync(dest, { recursive: true });
  run('tar', ['xzf', tgz, '-C', dest]);
  return path.join(dest, 'package');
}

/** Static + dynamic compatibility of an extracted package with this app's host contract. */
export function inspectPackage(dir, expectVersion) {
  const problems = [];
  const pkg = readJson(path.join(dir, 'package.json'));
  if (pkg.name !== PKG) problems.push(`package name ${pkg.name}`);
  if (expectVersion && pkg.version !== expectVersion) problems.push(`package version ${pkg.version} != ${expectVersion}`);
  if (pkg.type !== 'module') problems.push('package is not ESM');
  if (pkg.dependencies && Object.keys(pkg.dependencies).length) problems.push('package has runtime dependencies');
  for (const e of HOST_CONTRACT.exports) if (!pkg.exports?.[e]) problems.push(`missing export ${e}`);
  const src = [];
  const walkFiles = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const f = path.join(d, n.name); n.isDirectory() ? walkFiles(f) : /\.(js|json)$/.test(n.name) && src.push([f, readFileSync(f, 'utf8')]); } };
  walkFiles(dir);
  for (const [f, text] of src) for (const [re, label] of SECRET_PATTERNS) if (re.test(text)) problems.push(`${label} in ${path.relative(dir, f)}`);
  if (!src.some(([, t]) => HOST_CONTRACT.mustContain.every((k) => t.includes(k)))) problems.push(`host key ${HOST_CONTRACT.mustContain} not found`);
  if (!problems.length) {
    // Import in a separate Node process (no DOM, = SSR safety) and check the names the app uses.
    const probe = `const c=${JSON.stringify(HOST_CONTRACT.names)};const out=[];for(const [e,ns] of Object.entries(c)){const m=await import(process.argv[1]+'/'+(pkg.exports[e].replace('./','')));for(const n of ns) if(typeof m[n]!=='function') out.push(e+' lacks '+n);}console.log(JSON.stringify(out));`;
    const pre = `const pkg=JSON.parse(process.argv[2]);`;
    try {
      const out = run(process.execPath, ['--input-type=module', '-e', pre + probe, pathToFileURL(dir).href, JSON.stringify(pkg), ''], { cwd: tmpdir() });
      problems.push(...JSON.parse(out.trim().split('\n').pop()));
    } catch (e) { problems.push('import probe failed: ' + String(e.stderr || e.message).split('\n').find((l) => l.trim()) ); }
  }
  return { problems, pkg, exports: Object.keys(pkg.exports || {}) };
}

/** Verify everything about the locked version. No network. */
export function verifyLocked(root = process.cwd()) {
  const problems = [];
  const p = (m) => problems.push(m);
  let lock;
  try { lock = readJson(path.join(root, LOCK_FILE)); } catch { return { problems: [`${LOCK_FILE} missing or invalid`], lock: null }; }
  const pkg = readJson(path.join(root, 'package.json'));
  if (pkg.dependencies?.[PKG] !== `file:${lock.file}`) p(`package.json dependency must be file:${lock.file}`);
  const pin = readGatePin(root);
  if (!pin) p(`${GATE}: SUPPORT_UI_TGZ pin not found`);
  else { if (pin.file !== lock.file) p(`${GATE} pins ${pin.file}, lock says ${lock.file}`); if (pin.sha256 !== lock.sha256) p(`${GATE} pin sha256 differs from lock`); }
  const stray = existsSync(path.join(root, 'vendor')) ? readdirSync(path.join(root, 'vendor')).filter((f) => /^webcode-support-ui-.*\.tgz$/.test(f) && `vendor/${f}` !== lock.file) : [];
  if (stray.length) p(`stray tarballs: ${stray.join(', ')}`);
  const tgz = path.join(root, lock.file);
  if (!existsSync(tgz)) { p(`${lock.file} missing`); return { problems, lock }; }
  const buf = readFileSync(tgz);
  if (sha256(buf) !== lock.sha256) p(`${lock.file} sha256 ${sha256(buf)} != locked ${lock.sha256}`);
  if (sri(buf) !== lock.integrity) p('tarball integrity != lock record');
  const lp = path.join(root, 'package-lock.json');
  const entry = existsSync(lp) ? readJson(lp).packages?.[`node_modules/${PKG}`] : null;
  if (!entry || entry.version !== lock.version || entry.resolved !== `file:${lock.file}` || entry.integrity !== lock.integrity) p('package-lock.json entry does not match the locked tarball');
  const tmp = mkdtempSync(path.join(tmpdir(), 'ssu-verify-'));
  try {
    const r = inspectPackage(extract(tgz, tmp), lock.version);
    problems.push(...r.problems);
  } catch (e) { p(e.message); } finally { rmSync(tmp, { recursive: true, force: true }); }
  return { problems, lock };
}

function validateSource({ source, commit, version, publishedRef }) {
  const git = (...a) => run('git', ['-C', source, ...a]).trim();
  if (!/^[0-9a-f]{7,40}$/i.test(commit || '')) throw new Error('--commit must be a hex sha');
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('--version must be x.y.z');
  const full = git('rev-parse', '--verify', `${commit}^{commit}`);
  if (publishedRef) {
    const ref = git('rev-parse', '--symbolic-full-name', publishedRef);
    if (!/^refs\/(remotes|tags)\//.test(ref)) throw new Error(`--published-ref ${publishedRef} must be a remote-tracking ref or tag`);
    try { git('merge-base', '--is-ancestor', full, publishedRef); } catch { throw new Error(`commit ${full.slice(0, 10)} is not contained in published ref ${publishedRef}`); }
  }
  return full;
}

function build({ source, commit, version }, work) {
  const git = (...a) => run('git', ['-C', source, ...a]);
  const arc = path.join(work, 'src.tar');
  execFileSync('git', ['-C', source, 'archive', '-o', arc, commit, 'ui']);
  const tree = git('rev-parse', `${commit}:ui`).trim();
  const root = path.join(work, 'checkout');
  mkdirSync(root);
  run('tar', ['xf', arc, '-C', root]);
  const ui = path.join(root, 'ui');
  const spec = readJson(path.join(ui, 'package.json'));
  if (spec.name !== PKG || spec.version !== version) throw new Error(`source ui/package.json is ${spec.name}@${spec.version}, expected ${PKG}@${version}`);
  // Toolchain comes from the source checkout's installed node_modules (no network); pin it to the locked rollup.
  const nm = path.join(source, 'ui/node_modules');
  const rollupHave = readJson(path.join(nm, 'rollup/package.json')).version;
  const lockJson = existsSync(path.join(ui, 'package-lock.json')) ? readJson(path.join(ui, 'package-lock.json')) : null;
  const rollupWant = lockJson?.packages?.['node_modules/rollup']?.version;
  if (rollupWant && rollupWant !== rollupHave) throw new Error(`source node_modules rollup ${rollupHave} != locked ${rollupWant}; run npm ci in the source ui/`);
  symlinkSync(nm, path.join(ui, 'node_modules'), 'dir');
  run(process.execPath, ['scripts/build.mjs'], { cwd: ui });
  const out = path.join(work, 'out');
  mkdirSync(out);
  const res = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', out], { cwd: ui }));
  const tgz = path.join(out, res[0].filename);
  return { tgz, tree, rollup: rollupHave };
}

export function apply(root, opts) {
  const log = [];
  const lockPath = path.join(root, LOCK_FILE);
  const cur = readJson(lockPath);
  const pre = verifyLocked(root);
  if (pre.problems.length) throw new Error('current locked state is not valid, refusing to change it:\n  ' + pre.problems.join('\n  '));
  const full = validateSource(opts);
  if (cur.source?.commit === full && cur.version === opts.version) return { changed: false, version: cur.version, commit: full, log: ['already at this version and commit; no files changed'] };
  if (cmp(opts.version, cur.version) < 0 && !opts.allowDowngrade) throw new Error(`downgrade ${cur.version} -> ${opts.version} needs --allow-downgrade`);
  const work = mkdtempSync(path.join(tmpdir(), 'ssu-build-'));
  const backups = new Map(); // file -> Buffer|null
  const touch = (rel, data) => { const f = path.join(root, rel); backups.set(rel, existsSync(f) ? readFileSync(f) : null); mkdirSync(path.dirname(f), { recursive: true }); data === null ? rmSync(f, { force: true }) : writeFileSync(f, data); };
  try {
    const b = build({ ...opts, commit: full }, work);
    const buf = readFileSync(b.tgz);
    const digest = sha256(buf);
    if (opts.expectSha256 && opts.expectSha256 !== digest) throw new Error(`built tarball sha256 ${digest} != --expect-sha256 ${opts.expectSha256}`);
    const insp = inspectPackage(extract(b.tgz, path.join(work, 'x')), opts.version);
    if (insp.problems.length) throw new Error('incompatible / unsafe package:\n  ' + insp.problems.join('\n  '));
    const file = `vendor/webcode-support-ui-${opts.version}.tgz`;
    const lock = {
      schema: 1, package: PKG, version: opts.version, file, sha256: digest, integrity: sri(buf),
      source: { repo: path.basename(path.resolve(opts.source)), commit: full, uiTree: b.tree, publishedRef: opts.publishedRef },
      build: { rollup: b.rollup, tool: 'git archive + ui/scripts/build.mjs + npm pack --ignore-scripts' },
      exports: insp.exports,
    };
    touch(file, buf);
    touch(LOCK_FILE, JSON.stringify(lock, null, 2) + '\n');
    const pj = readJson(path.join(root, 'package.json'));
    pj.dependencies[PKG] = `file:${file}`;
    touch('package.json', JSON.stringify(pj, null, 2) + '\n');
    const lj = readJson(path.join(root, 'package-lock.json'));
    lj.packages[''].dependencies[PKG] = `file:${file}`;
    lj.packages[`node_modules/${PKG}`] = { ...lj.packages[`node_modules/${PKG}`], version: opts.version, resolved: `file:${file}`, integrity: lock.integrity };
    touch('package-lock.json', JSON.stringify(lj, null, 2) + '\n');
    const gate = readFileSync(path.join(root, GATE), 'utf8').replace(/(SUPPORT_UI_TGZ\s*=\s*\{\s*file:\s*')[^']+(',\s*sha256:\s*')[0-9a-f]{64}/, `$1${file}$2${digest}`);
    touch(GATE, gate);
    if (cur.file !== file) touch(cur.file, null);
    const post = verifyLocked(root);
    if (post.problems.length) throw new Error('post-apply verification failed:\n  ' + post.problems.join('\n  '));
    log.push(`${cur.version} -> ${opts.version} @ ${full.slice(0, 10)} sha256 ${digest}`);
    return { changed: true, version: opts.version, commit: full, sha256: digest, log };
  } catch (e) {
    for (const [rel, data] of backups) { const f = path.join(root, rel); data === null ? rmSync(f, { force: true }) : writeFileSync(f, data); }
    e.message = `${e.message}\n(previous version ${cur.version} restored)`;
    throw e;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function parseArgs(argv) {
  const o = { mode: 'check' };
  const val = (i) => { if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') o.mode = 'check'; else if (a === '--apply') o.mode = 'apply'; else if (a === '--json') o.json = true;
    else if (a === '--allow-downgrade') o.allowDowngrade = true;
    else if (a === '--source') o.source = path.resolve(val(i++)); else if (a === '--commit') o.commit = val(i++);
    else if (a === '--version') o.version = val(i++); else if (a === '--published-ref') o.publishedRef = val(i++);
    else if (a === '--expect-sha256') o.expectSha256 = val(i++); else if (a === '--root') o.root = path.resolve(val(i++));
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = (o, text) => console.log(o.json ? JSON.stringify(text.json) : text.text);
  let o = {};
  try {
    o = parseArgs(process.argv.slice(2));
    const root = o.root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const target = o.source || o.commit || o.version;
    if (target && !(o.source && o.commit && o.version)) throw new Error('--source, --commit and --version go together');
    if (o.mode === 'apply') {
      if (!target) throw new Error('--apply needs --source/--commit/--version');
      if (!o.publishedRef) throw new Error('--apply needs --published-ref (a remote-tracking ref/tag containing the commit): only published releases may be installed');
      const r = apply(root, o);
      out(o, { json: { ok: true, ...r }, text: `${r.changed ? 'updated' : 'unchanged'}: ${r.log.join('; ')}${r.changed ? '\nnext: npm ci && npm run build && npm run check:release && npm test' : ''}` });
    } else {
      const v = verifyLocked(root);
      if (v.problems.length) { out(o, { json: { ok: false, problems: v.problems }, text: v.problems.map((m) => `FAIL ${m}`).join('\n') }); process.exit(1); }
      let state = 'locked-ok';
      if (target) {
        validateSource(o);
        const full = run('git', ['-C', o.source, 'rev-parse', '--verify', `${o.commit}^{commit}`]).trim();
        state = v.lock.source?.commit === full && v.lock.version === o.version ? 'up-to-date' : 'update-needed';
      }
      out(o, { json: { ok: true, state, version: v.lock.version, sha256: v.lock.sha256, provenance: v.lock.source ? 'recorded' : 'legacy' }, text: `support-ui ${v.lock.version} ok (${state}; provenance ${v.lock.source ? v.lock.source.commit.slice(0, 10) : 'legacy, no source commit'})` });
      if (state === 'update-needed') process.exit(3);
    }
  } catch (e) {
    if (o.json) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error('FAIL ' + e.message);
    process.exit(1);
  }
}

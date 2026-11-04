// FFmpeg filter-graph-from-file option: modern `-/filter_complex` vs. legacy `-filter_complex_script`.
// Exports are real media encoded by the installed FFmpeg. Because an older ffmpeg-static binary is not
// runnable on every dev machine, the "legacy" binary here is a thin shell shim around the same real FFmpeg that
// rejects `-/filter_complex` ("Unrecognized option") and maps `-filter_complex_script <file>` to inline
// `-filter_complex`, which is exactly what FFmpeg <= 6 accepts. A genuinely old binary is covered by running
// this and plan-export.test.mjs with FFMPEG_PATH pointing at it.
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { filterComplexFileArgs, findFfmpeg, probeMedia, run } from '../scripts/lib/media.mjs';

let dir;
let realFfmpeg;
let legacyFfmpeg;
let source;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'webclaw-filterfile-'));
  realFfmpeg = await findFfmpeg();
  legacyFfmpeg = join(dir, 'ffmpeg-legacy');
  await writeFile(legacyFfmpeg, `#!/bin/sh
real='${realFfmpeg.replace(/'/g, `'\\''`)}'
n=$#
while [ $n -gt 0 ]; do
  a="$1"; shift; n=$((n - 1))
  case "$a" in
    -/filter_complex) echo "Unrecognized option '/filter_complex'." >&2; exit 8 ;;
    -filter_complex_script) set -- "$@" -filter_complex "$(cat "$1")"; shift; n=$((n - 1)) ;;
    *) set -- "$@" "$a" ;;
  esac
done
exec "$real" "$@"
`);
  await chmod(legacyFfmpeg, 0o755);
  source = join(dir, 'src.mp4');
  const { code, stderr } = await run(realFfmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x101828:size=640x360:rate=25:duration=1.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=1.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', source,
  ]);
  assert.equal(code, 0, stderr);
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('probe picks the modern option on FFmpeg >= 7', async () => {
  const [option, path] = await filterComplexFileArgs(realFfmpeg, '/x/filter.txt');
  assert.equal(path, '/x/filter.txt');
  const major = Number((await run(realFfmpeg, ['-version'])).stdout.match(/version\D*(\d+)/)?.[1]);
  assert.ok(['-/filter_complex', '-filter_complex_script'].includes(option));
  if (major >= 7) {
    assert.equal(option, '-/filter_complex');
  }
});

test('legacy FFmpeg (rejects -/filter_complex) falls back to -filter_complex_script', async () => {
  const [option] = await filterComplexFileArgs(legacyFfmpeg, '/x/filter.txt');
  assert.equal(option, '-filter_complex_script');
});

test('a binary supporting neither option fails the probe loudly', async () => {
  const broken = join(dir, 'ffmpeg-broken');
  await writeFile(broken, '#!/bin/sh\necho "Unrecognized option" >&2\nexit 8\n');
  await chmod(broken, 0o755);
  await assert.rejects(filterComplexFileArgs(broken, '/x/filter.txt'), /不支持从文件读取 filter graph/);
});

for (const [label, pick] of [['modern', () => realFfmpeg], ['legacy shim', () => legacyFfmpeg]]) {
  test(`real cut export with ${label}: size, duration, streams`, async () => {
    const output = join(dir, `${label.split(' ')[0]}.mp4`);
    const { code, stdout, stderr } = await run(process.execPath, [
      join('scripts', 'cut-export.mjs'), '--input', source, '--ranges', '[{"start":0.2,"end":1.0}]', '--output', output,
      '--maxHeight', '2160', '--watermark', '0',
    ], { env: { ...process.env, FFMPEG_PATH: pick() } });
    assert.equal(code, 0, stderr);
    assert.ok(stdout.includes('"type":"done"'));
    const media = await probeMedia(realFfmpeg, output);
    assert.equal(media.width, 640);
    assert.equal(media.height, 360);
    assert.ok(media.hasVideo && media.hasAudio);
    assert.ok(Math.abs(media.duration - 0.8) < 0.2, `duration ${media.duration}`);
  });
}

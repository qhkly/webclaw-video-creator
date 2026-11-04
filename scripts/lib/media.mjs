import { access, constants, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

/** Resolve an ffmpeg binary: FFMPEG_PATH env, then ffmpeg-static, then `ffmpeg` on PATH. */
export async function findFfmpeg() {
  const candidates = [];
  if (process.env.FFMPEG_PATH) {
    candidates.push(process.env.FFMPEG_PATH);
  }
  try {
    const bundled = (await import('ffmpeg-static')).default;
    if (bundled) {
      candidates.push(bundled);
    }
  } catch {
    // ffmpeg-static not installed; fall through to PATH.
  }
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  return 'ffmpeg';
}

const filterFileOptionCache = new Map();

/**
 * The FFmpeg option that reads a filter graph from a file. FFmpeg >= 7 spells it `-/filter_complex <file>`;
 * `-filter_complex_script` was deprecated in 2024 and removed by FFmpeg 9, while older builds (e.g. the
 * bundled ffmpeg-static v5) only know the latter. We probe once per binary with a tiny real filter graph
 * (before any export starts, so there is no partial output or misleading progress) and use the modern
 * option whenever it works. Only a clean probe failure selects the legacy option; the export itself is
 * never retried, so real encode/file errors still surface.
 */
export async function filterComplexFileArgs(ffmpeg, filterPath) {
  let option = filterFileOptionCache.get(ffmpeg);
  if (!option) {
    option = await probeFilterFileOption(ffmpeg);
    filterFileOptionCache.set(ffmpeg, option);
  }
  return [option, filterPath];
}

async function probeFilterFileOption(ffmpeg) {
  const probeDir = await mkdtemp(join(tmpdir(), 'webclaw-probe-'));
  try {
    const graphPath = join(probeDir, 'probe-filter.txt');
    await writeFile(graphPath, '[0:v]null[outv]');
    for (const option of ['-/filter_complex', '-filter_complex_script']) {
      const { code } = await run(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=16x16:r=1:d=1',
        option, graphPath, '-map', '[outv]', '-frames:v', '1', '-f', 'null', '-',
      ]);
      if (code === 0) {
        return option;
      }
    }
    throw new Error(`${ffmpeg} 不支持从文件读取 filter graph（-/filter_complex 与 -filter_complex_script 均不可用）`);
  } finally {
    await rm(probeDir, { recursive: true, force: true });
  }
}

/** Run a process, collecting stdout/stderr. `onStderrLine` receives each stderr line as it arrives. */
export function run(command, args, { onStdoutLine, onStderrLine, env } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) });
    } catch (error) {
      rejectPromise(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    const lineSplitter = (callback, append) => {
      let buffer = '';
      return (chunk) => {
        const text = chunk.toString();
        append(text);
        if (!callback) {
          return;
        }
        buffer += text;
        const lines = buffer.split(/\r?\n|\r/);
        buffer = lines.pop() ?? '';
        lines.forEach(callback);
      };
    };
    child.stdout.on('data', lineSplitter(onStdoutLine, (text) => (stdout += text)));
    child.stderr.on('data', lineSplitter(onStderrLine, (text) => (stderr += text)));
    child.on('error', (error) => rejectPromise(new Error(`无法启动 ${command}: ${error.message}`)));
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });
}

/** Probe duration and stream presence by parsing `ffmpeg -i` output (ffmpeg-static ships no ffprobe). */
export async function probeMedia(ffmpeg, input) {
  const { stderr } = await run(ffmpeg, ['-hide_banner', '-i', input]);
  if (/No such file or directory|Invalid data found/i.test(stderr)) {
    throw new Error(`无法读取媒体文件：${input}`);
  }
  const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
  const videoLine = stderr.split('\n').find((line) => /Stream #.*Video:/.test(line) && !/attached pic/.test(line));
  const size = videoLine?.match(/,\s(\d{2,5})x(\d{2,5})[\s,\[]/);
  return {
    duration,
    hasVideo: Boolean(videoLine),
    hasAudio: /Stream #.*Audio:/.test(stderr),
    width: size ? Number(size[1]) : undefined,
    height: size ? Number(size[2]) : undefined,
  };
}

export function emit(payload) {
  console.log(JSON.stringify(payload));
}

export function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item.startsWith('--')) {
      parsed[item.slice(2)] = argv[index + 1];
      index += 1;
    }
  }
  return parsed;
}

export function fail(message) {
  console.error(JSON.stringify({ error: message }));
  process.exit(1);
}

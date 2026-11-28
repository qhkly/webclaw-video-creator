#!/usr/bin/env node
// Render scenes.json with the Remotion templates.
// Plan limits (scripts/lib/plan.mjs) default to the free plan: the resolution is clamped to
// 720p and the WebClaw Video Creator watermark is rendered into every frame. The app passes
// Pro limits explicitly (--maxHeight 2160 --watermark 0).
import { mkdir, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { withModeratedRender } from './lib/render-guard.mjs';
import { stageSceneMedia } from './lib/stage-media.mjs';
import { clampResolution, limitsFromArgs } from './lib/plan.mjs';

const RESOLUTION_SCALE = { '720p': 2 / 3, '1080p': 1, '4K': 2 };
const FORMAT_CODEC = { MP4: 'h264', MOV: 'prores', WebM: 'vp8' };
const FORMAT_EXT = { MP4: 'mp4', MOV: 'mov', WebM: 'webm' };

const args = parseArgs(process.argv.slice(2));
const scenesPath = resolve(args.scenes || '');
const outputDir = resolve(args.outputDir || 'dist-video');
const format = args.format || 'MP4';
const output = resolve(args.output || `${outputDir}/raw_video.${FORMAT_EXT[format] ?? 'mp4'}`);
const aspect = args.aspect || '16:9';
const limits = limitsFromArgs(args);
const resolution = clampResolution(args.resolution || '1080p', limits.maxExportHeight);
const inputProps = { scenes: [], aspect, watermark: limits.watermark };

if (!args.scenes) {
  fail('Missing --scenes');
}

const scenes = JSON.parse(await readFile(scenesPath, 'utf8'));
await withModeratedRender({
  scenes,
  report: message => console.error(message),
  validate: async path => (await stat(path)).size > 0,
  render: async () => {
    await mkdir(outputDir, { recursive: true });
    const publicDir = resolve('.video-work/assets');
    await mkdir(publicDir, { recursive: true });
    inputProps.scenes = await stageSceneMedia(scenes, publicDir);
    if (args.captions) {
      inputProps.captions = JSON.parse(args.captions);
    }
    const entryPoint = resolve('remotion/src/index.ts');
    const serveUrl = await bundle({ entryPoint, publicDir });
    const composition = await selectComposition({
      serveUrl,
      id: 'WebClawVideo',
      inputProps,
    });

    if (!composition) {
      throw new Error('Composition WebClawVideo not found');
    }

    await renderMedia({
      composition,
      serveUrl,
      codec: FORMAT_CODEC[format] ?? 'h264',
      outputLocation: output,
      inputProps,
      scale: RESOLUTION_SCALE[resolution] ?? 1,
      onProgress: ({ progress }) => {
        console.log(JSON.stringify({ type: 'progress', percent: Math.round(progress * 100) }));
      },
    });
    return output;
  },
}).catch(error => fail(error.message));

console.log(JSON.stringify({ type: 'done', output, resolution, watermark: limits.watermark }));

function parseArgs(argv) {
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

function fail(message) {
  console.error(JSON.stringify({ error: message }));
  process.exit(1);
}

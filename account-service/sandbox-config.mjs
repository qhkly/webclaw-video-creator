// Emit a separate, deployable sandbox config; no keys or production bindings.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const sandboxConfig = (env = process.env) => {
  const production = JSON.parse(readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  const id = env.VIDEO_CREATOR_SANDBOX_KV_ID;
  const cost = Number(env.CREEM_IMAGE_CREDIT_COST);
  const videoCost = Number(env.CREEM_VIDEO_CREDIT_COST);
  const limit = Number(env.CREEM_GENERATION_HOURLY_LIMIT);
  if (!/^[a-f0-9]{32}$/.test(id ?? '') || production.kv_namespaces.some(ns => ns.id === id)) {
    throw new Error('An independent sandbox KV namespace ID is required.');
  }
  if (!Number.isSafeInteger(cost) || cost < 1 || !Number.isSafeInteger(videoCost) || videoCost < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 10) {
    throw new Error('Specify an approved test image cost, video cost and a sandbox hourly limit of 1–10.');
  }
  return {
    name: 'webclaw-video-creator-account-sandbox',
    main: production.main,
    compatibility_date: production.compatibility_date,
    workers_dev: false,
    routes: [{ pattern: 'video-api-test.qhkly.com', custom_domain: true }],
    kv_namespaces: [{ binding: 'SESSIONS', id }],
    durable_objects: production.durable_objects,
    migrations: production.migrations,
    vars: {
      ...production.vars,
      CREEM_GENERATION_MODE: 'test',
      CREEM_GENERATION_SANDBOX_ONLY: '1',
      CREEM_IMAGE_CREDIT_COST: String(cost),
      CREEM_VIDEO_CREDIT_COST: String(videoCost),
      CREEM_GENERATION_HOURLY_LIMIT: String(limit),
    },
  };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(sandboxConfig(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

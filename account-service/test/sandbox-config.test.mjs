import test from 'node:test';
import assert from 'node:assert/strict';
import { sandboxConfig } from '../sandbox-config.mjs';
import { GenerationJournal } from '../src/generation-journal.js';

const env = { VIDEO_CREATOR_SANDBOX_KV_ID: 'f'.repeat(32), CREEM_IMAGE_CREDIT_COST: '1', CREEM_VIDEO_CREDIT_COST: '2', CREEM_GENERATION_HOURLY_LIMIT: '2' };
test('sandbox configuration separates Worker, KV, hostname and test-only mode without copying secrets', () => {
  const config = sandboxConfig({ ...env, CREEM_GENERATION_API_KEY: 'not-for-output', STORE_CLIENT_SECRET: 'not-for-output' });
  assert.equal(config.name, 'webclaw-video-creator-account-sandbox');
  assert.deepEqual(config.kv_namespaces, [{ binding: 'SESSIONS', id: env.VIDEO_CREATOR_SANDBOX_KV_ID }]);
  assert.deepEqual(config.routes, [{ pattern: 'video-api-test.qhkly.com', custom_domain: true }]);
  assert.equal(config.vars.CREEM_GENERATION_MODE, 'test');
  assert.equal(config.vars.CREEM_GENERATION_SANDBOX_ONLY, '1');
  assert.equal(JSON.stringify(config).includes('not-for-output'), false);
});
test('sandbox rejects production KV, missing cost and excessive test rate', () => {
  assert.throws(() => sandboxConfig({ ...env, VIDEO_CREATOR_SANDBOX_KV_ID: '72ebf778533b4fab9500cf04ab82a0e8' }), /independent sandbox/);
  assert.throws(() => sandboxConfig({ ...env, CREEM_IMAGE_CREDIT_COST: '' }), /approved test image cost/);
  assert.throws(() => sandboxConfig({ ...env, CREEM_GENERATION_HOURLY_LIMIT: '11' }), /approved test image cost/);
});
test('sandbox-only Worker rejects live mode even with a matching live key', () => {
  const journal = new GenerationJournal({ storage: {} }, { CREEM_GENERATION_SANDBOX_ONLY: '1', CREEM_GENERATION_MODE: 'live', CREEM_GENERATION_API_KEY: 'creem_example' });
  assert.throws(() => journal.client(), error => error.code === 'generation_not_configured');
});

test('live generation cannot be enabled merely by supplying a live key', () => {
  const journal = new GenerationJournal({ storage: {} }, { CREEM_GENERATION_MODE: 'live', CREEM_GENERATION_API_KEY: 'creem_example' });
  assert.throws(() => journal.client(), error => error.code === 'generation_not_configured');
});

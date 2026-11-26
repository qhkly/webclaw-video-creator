import test from 'node:test';
import assert from 'node:assert/strict';
import { screenGeneration } from '../src/moderation.js';
const args = { apiKey: 'creem_test_example', prompt: 'A watercolor forest', externalId: 'test_generation' };
test('sandbox screening uses the documented endpoint and returns only the moderation ID', async () => {
  const result = await screenGeneration({ ...args, fetchImpl: async (url, init) => {
    assert.equal(url, 'https://test-api.creem.io/v1/moderation/prompt');
    assert.equal(init.headers['x-api-key'], args.apiKey);
    assert.deepEqual(JSON.parse(init.body), { prompt: args.prompt, external_id: args.externalId });
    assert.ok(init.signal);
    return Response.json({ decision: 'allow', id: 'test_mod', prompt: args.prompt });
  }});
  assert.deepEqual(result, { ok: true, moderationId: 'test_mod' });
});
test('production key selects production API', async () => {
  await screenGeneration({ ...args, apiKey: 'creem_example', fetchImpl: async url => {
    assert.equal(url, 'https://api.creem.io/v1/moderation/prompt');
    return Response.json({ decision: 'allow', id: 'test_mod' });
  }});
});
for (const decision of ['deny', 'flag', 'unknown']) test(`blocks ${decision}`, async () => {
  const result = await screenGeneration({ ...args, fetchImpl: async () => Response.json({ decision, id: 'test_mod' }) });
  assert.equal(result.ok, false);
});
test('fails closed on missing ID, invalid responses, network failure, missing key', async () => {
  for (const fetchImpl of [async () => Response.json({ decision: 'allow' }), async () => new Response('not json'), async () => new Response('', {status: 503}), async () => { throw new Error('timeout'); }]) {
    assert.equal((await screenGeneration({ ...args, fetchImpl })).status, 503);
  }
  assert.equal((await screenGeneration({ ...args, apiKey: '' })).status, 503);
});
test('rejects empty and oversized prompts before sending any request', async () => {
  for (const prompt of [' ', 'a'.repeat(8001)]) assert.equal((await screenGeneration({ ...args, prompt, fetchImpl: async () => { assert.fail('unexpected call'); }})).status, 400);
});

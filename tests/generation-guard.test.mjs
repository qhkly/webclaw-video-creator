import test from 'node:test';
import assert from 'node:assert/strict';
import { withModeratedGeneration } from '../mcp/generation-guard.mjs';

const setup = ({ reject = false, loseDebit = false, generationFails = false, loseFinish = false } = {}) => {
  const events = [];
  let requestId;
  const loadSession = async () => ({ origin: 'https://video-api.qhkly.com', token: 'vcs_test' });
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.headers.authorization, 'Bearer vcs_test');
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/begin')) {
      events.push('begin');
      requestId = body.requestId;
      assert.equal(body.prompt, 'The exact prompt');
      assert.equal(body.kind, 'image');
      assert.deepEqual(Object.keys(body).sort(), ['kind', 'prompt', 'requestId']);
      if (loseDebit) throw new Error('offline');
      if (reject) return Response.json({ error: 'prompt_rejected' }, { status: 422 });
      return Response.json({ generationId: 'server-id', cost: 1 });
    }
    assert.equal(body.requestId, requestId);
    events.push(body.outcome);
    if (loseFinish) throw new Error('offline');
    return Response.json({ state: body.outcome === 'success' ? 'completed' : 'refunded' });
  };
  const generate = async () => {
    events.push('model');
    if (generationFails) throw new Error('provider failed');
    return { bytes: new Uint8Array([1, 2]), mediaType: 'image/png' };
  };
  const run = () => withModeratedGeneration({ prompt: 'The exact prompt', generate, loadSession, fetchImpl, report: message => events.push(message) });
  return { events, run };
};

test('model runs only after a permit and then settles success', async () => {
  const { events, run } = setup();
  assert.equal((await run()).mediaType, 'image/png');
  assert.deepEqual(events, ['begin', 'model', 'success']);
});
test('denied moderation never reaches model or debit reversal', async () => {
  const { events, run } = setup({ reject: true });
  await assert.rejects(run(), /prompt_rejected/);
  assert.deepEqual(events, ['begin']);
});
test('ambiguous authorization asks to reconcile without generating', async () => {
  const { events, run } = setup({ loseDebit: true });
  await assert.rejects(run(), /offline/);
  assert.deepEqual(events, ['begin', 'failed']);
});
test('provider failure reverses credits', async () => {
  const { events, run } = setup({ generationFails: true });
  await assert.rejects(run(), /provider failed/);
  assert.deepEqual(events, ['begin', 'model', 'failed']);
});
test('success with a failed completion response never asks for refund', async () => {
  const { events, run } = setup({ loseFinish: true });
  assert.equal((await run()).mediaType, 'image/png');
  assert.deepEqual(events, ['begin', 'model', 'success', 'success', 'Generation completed; completion record pending.']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { runReview } from '../scripts/generation-review.mjs';
const generationId = '11111111-1111-4111-8111-111111111111';
const env = { GENERATION_REVIEW_SECRET: 'test-secret-that-is-not-a-real-credential' };
test('operator tool defaults to read-only inspection and never logs credentials', async () => {
  const logs = [];
  await runReview({ argv: ['test', 'inspect', 'usr_fixture', generationId], env, log: msg => logs.push(msg),
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://video-api-test.qhkly.com/v1/operator/generation-review');
      assert.equal(options.redirect, 'error');
      assert.equal(JSON.parse(options.body).decision, 'inspect');
      return Response.json({ state: 'failure_review_required', transactionId: 'cct_one' });
    } });
  assert.match(logs[0], /failure_review_required/);
  assert.ok(!logs[0].includes(env.GENERATION_REVIEW_SECRET));
});
test('operator tool requires explicit confirmation before reversing and rejects unknown endpoint', async () => {
  for (const argv of [['live', 'approve_refund', 'usr_fixture', generationId, 'ticket-1'], ['evil', 'inspect', 'usr_fixture', generationId]]) {
    await assert.rejects(runReview({ argv, env, fetchImpl: async () => assert.fail('must not contact server') }), /Usage/);
  }
  await assert.rejects(runReview({ argv: ['test', 'approve_refund', 'usr_fixture', generationId, 'ticket-1', '--verified-failure'], env, fetchImpl: async () => Response.json({ state: 'review_reversal_pending' }), log: () => assert.fail('must not claim refund') }), /not confirmed/);
});

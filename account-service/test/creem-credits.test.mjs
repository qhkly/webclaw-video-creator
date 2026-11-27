import test from 'node:test';
import assert from 'node:assert/strict';
import { createCreditsClient } from '../src/creem-credits.js';

const accountId = 'cca_example', userId = 'auth-user', generationId = 'uuid-example';
const success = (body, status = 200) => new Response(JSON.stringify(body), { status });
const setup = ({ decision = 'allow', balance = '10', debitStatus = 200, unavailable = false } = {}) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, path, body });
    if (path.endsWith('/balance')) return success({ balance });
    if (path.endsWith('/moderation/prompt')) {
      if (unavailable) throw new Error('offline');
      return success({ decision, id: 'mod_1' });
    }
    if (path.endsWith('/debit')) return success(debitStatus === 200 ? { id: 'cct_one', reference: 'gen:' + generationId, entries: [{ account_id: accountId, side: 'debit', amount: body.amount }] } : { error: { code: 'insufficient_balance' } }, debitStatus);
    if (path.endsWith('/reverse')) return success({ id: 'cct_reversal', reversal_of: 'cct_one' });
    throw new Error('Unexpected path');
  };
  return { client: createCreditsClient({ apiKey: 'creem_test_example', fetchImpl }), calls };
};
const authorize = client => client.authorize({ accountId, userId, generationId, prompt: 'A blue geometric illustration', cost: 2 });

test('checks balance, moderates, debits with moderation ID, then reverses exact transaction', async () => {
  const { client, calls } = setup();
  const result = await authorize(client);
  assert.deepEqual(result, { transactionId: 'cct_one', moderationId: 'mod_1' });
  assert.deepEqual(calls.map(c => c.path.split('/').at(-1)), ['balance', 'prompt', 'debit']);
  assert.deepEqual(calls[2].body, { amount: '2', reference: 'gen:' + generationId, idempotency_key: 'debit_' + generationId, moderation_id: 'mod_1' });
  assert.ok(calls.every(c => c.url.startsWith('https://test-api.creem.io/')));
  assert.equal(await client.reverse({ accountId, transactionId: result.transactionId }), 'cct_reversal');
  assert.deepEqual(calls[3].body, { transaction_id: 'cct_one' });
});
for (const decision of ['deny', 'flag', 'unknown']) test('does not debit after ' + decision, async () => {
  const { client, calls } = setup({ decision });
  await assert.rejects(authorize(client));
  assert.equal(calls.length, 2);
});
test('fails closed if moderation is offline', async () => {
  const { client, calls } = setup({ unavailable: true });
  await assert.rejects(authorize(client), { code: 'moderation_unavailable' });
  assert.equal(calls.length, 2);
});
test('insufficient balance stops early and concurrent depletion is rejected', async () => {
  const early = setup({ balance: '1' });
  await assert.rejects(authorize(early.client), { code: 'insufficient_balance' });
  assert.equal(early.calls.length, 1);
  const race = setup({ debitStatus: 422 });
  await assert.rejects(authorize(race.client), { code: 'insufficient_balance' });
});
test('customer mapping refuses foreign or legacy unlinked customer', async () => {
  for (const external_id of [null, 'someone-else']) {
    const client = createCreditsClient({ apiKey: 'creem_test_example', fetchImpl: async () => success({ id: 'cust_existing', external_id }) });
    await assert.rejects(client.customer({ sub: userId, email: 'example@example.com' }), { code: 'customer_link_required' });
  }
});
test('new customer and wallet provision without duplicate purchased credit grant', async () => {
  const calls = [];
  const client = createCreditsClient({ apiKey: 'creem_test_example', fetchImpl: async (url, init) => {
    const path = new URL(url).pathname, body = init.body && JSON.parse(init.body);
    calls.push({ path, body });
    if (path.endsWith('/customers')) return body ? success({ id: 'cust_new', external_id: userId }) : success({}, 404);
    if (path.endsWith('/accounts')) return body ? success({ id: accountId, name: 'generation', customer_id: 'cust_new', status: 'active' }) : success({ data: [], has_more: false });
    throw new Error('Unexpected API');
  }});
  assert.equal(await client.customer({ sub: userId, email: 'example@example.com' }), 'cust_new');
  assert.equal(await client.wallet('cust_new'), accountId);
  assert.deepEqual(calls.at(-1).body, { customer_id: 'cust_new', name: 'generation', unit_label: 'credits' });
});

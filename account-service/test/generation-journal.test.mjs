import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationJournal } from '../src/generation-journal.js';
import { CreditError } from '../src/creem-credits.js';

const identity = { sub: 'auth-user', email: 'example@example.com' };
const requestId = '11111111-1111-4111-8111-111111111111';
const requestId2 = '22222222-2222-4222-8222-222222222222';
const prompt = 'A geometric blue illustration';
const setup = (overrides = {}, mode = 'test') => {
  const records = new Map();
  const calls = [];
  const alarms = [];
  let failSettlement = false;
  const storage = {
    get: async k => records.get(k),
    put: async (k, v) => records.set(k, structuredClone(v)),
    delete: async k => records.delete(k),
    setAlarm: async when => { alarms.push(when); },
    transaction: async fn => {
      const staged = new Map(records);
      const tx = {
        put: async (k, v) => staged.set(k, structuredClone(v)),
        delete: async k => staged.delete(k),
      };
      await fn(tx);
      if (failSettlement) { failSettlement = false; throw new Error('transaction aborted'); }
      records.clear();
      for (const [k, v] of staged) records.set(k, v);
    },
    list: async ({ prefix }) => new Map([...records].filter(([k]) => k.startsWith(prefix))),
  };
  const journal = new GenerationJournal({ storage }, { CREEM_GENERATION_MODE: mode, CREEM_IMAGE_CREDIT_COST: '1', CREEM_VIDEO_CREDIT_COST: '3', CREEM_GENERATION_HOURLY_LIMIT: '10' });
  const client = {
    customer: async i => { assert.equal(i.sub, identity.sub); return 'cust_one'; },
    wallet: async id => { assert.equal(id, 'cust_one'); return 'cca_one'; },
    balance: async () => 20n,
    screen: async args => { calls.push(['screen', args]); return 'mod_one'; },
    debit: async args => { calls.push(['debit', args]); return 'cct_one'; },
    lookupDebit: async args => { calls.push(['lookup', args]); return 'cct_one'; },
    reverse: async args => { calls.push(['reverse', args]); return 'cct_reverse'; },
    ...overrides,
  };
  journal.client = () => client;
  const request = async (action, body) => {
    const result = await journal.fetch(new Request('https://internal/generation', { method: 'POST', body: JSON.stringify({ action, identity, body }) }));
    return { status: result.status, body: await result.json() };
  };
  return { journal, request, calls, records, alarms, failNextSettlement: () => { failSettlement = true; } };
};

test('one permit per generation, success does not refund, and replay is rejected', async () => {
  const { request, calls, records } = setup();
  const first = await request('begin', { requestId, prompt, cost: 999, accountId: 'cca_foreign' });
  assert.equal(first.status, 200);
  assert.equal(first.body.cost, 1);
  assert.equal(calls[1][1].accountId, 'cca_one');
  assert.equal(calls[1][1].moderationId, 'mod_one');
  assert.equal((await request('begin', { requestId, prompt })).status, 409);
  assert.equal((await request('finish', { requestId, outcome: 'success' })).body.state, 'completed');
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).body.state, 'completed');
  assert.equal((await request('begin', { requestId, prompt })).status, 409);
  assert.deepEqual(calls.map(c => c[0]), ['screen', 'debit']);
  assert.ok(!JSON.stringify([...records]).includes(prompt));
});

test('concurrent requests yield one authorization only', async () => {
  const { request, calls } = setup();
  const results = await Promise.all([request('begin', { requestId, prompt }), request('begin', { requestId: requestId2, prompt })]);
  assert.deepEqual(results.map(r => r.status), [200, 409]);
  assert.equal(calls.filter(c => c[0] === 'debit').length, 1);
});

test('deny blocks debit; a failed generation reverses only its exact debit', async () => {
  const deny = setup({ screen: async () => { throw new CreditError('prompt_rejected', 422); } });
  assert.equal((await deny.request('begin', { requestId, prompt })).status, 422);
  assert.ok(!deny.calls.some(c => c[0] === 'debit'));
  const { request, calls } = setup();
  await request('begin', { requestId, prompt });
  assert.equal((await request('finish', { requestId: requestId2, outcome: 'failed', transactionId: 'cct_foreign' })).status, 404);
  assert.equal((await request('finish', { requestId, outcome: 'failed', transactionId: 'cct_foreign' })).body.state, 'refunded');
  assert.deepEqual(calls.at(-1), ['reverse', { accountId: 'cca_one', transactionId: 'cct_one' }]);
  await request('finish', { requestId, outcome: 'failed' });
  assert.equal(calls.filter(c => c[0] === 'reverse').length, 1);
});

test('ambiguous debit is not permitted and is reconciled by reference', async () => {
  const { request, calls } = setup({ debit: async () => { throw new CreditError('credits_unavailable'); } });
  assert.equal((await request('begin', { requestId, prompt })).status, 503);
  assert.equal((await request('begin', { requestId: requestId2, prompt })).status, 409);
  const result = await request('finish', { requestId, outcome: 'failed' });
  assert.equal(result.body.state, 'refunded');
  assert.deepEqual(calls.map(c => c[0]), ['screen', 'lookup', 'reverse']);
});

test('failed reversal stays pending instead of claiming refund', async () => {
  let failReverse = true;
  const { request, journal, records } = setup({ reverse: async () => {
    if (failReverse) throw new CreditError('credits_unavailable');
    return 'cct_reverse';
  } });
  await request('begin', { requestId, prompt });
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).status, 503);
  assert.equal(records.get('active-generation').state, 'reversal_pending');
  failReverse = false;
  await journal.alarm();
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).body.state, 'refunded');
});

test('an abandoned authorized request is not automatically refunded', async () => {
  const { request, journal, calls } = setup();
  await request('begin', { requestId, prompt });
  await journal.alarm();
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).body.state, 'completion_unconfirmed');
  assert.ok(!calls.some(c => c[0] === 'reverse'));
});


test('failed atomic settlement leaves no contradictory result or audit and can be retried', async () => {
  const { request, records, calls, failNextSettlement } = setup();
  await request('begin', { requestId, prompt });
  failNextSettlement();
  assert.equal((await request('finish', { requestId, outcome: 'success' })).status, 503);
  assert.equal(records.get('active-generation').state, 'authorized');
  assert.equal(records.has('result:' + requestId), false);
  assert.equal([...records.keys()].some(key => key.startsWith('audit:')), false);
  assert.equal((await request('finish', { requestId, outcome: 'success' })).body.state, 'completed');
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).body.state, 'completed');
  assert.equal(calls.filter(call => call[0] === 'reverse').length, 0);
  assert.equal(records.has('active-generation'), false);
});

test('failed reversal schedules near-term recovery instead of waiting for the initial expiry', async () => {
  let unavailable = true;
  const { request, journal, records, alarms } = setup({ reverse: async () => {
    if (unavailable) throw new CreditError('credits_unavailable');
    return 'cct_reverse';
  } });
  await request('begin', { requestId, prompt });
  const originalAlarm = alarms.at(-1);
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).status, 503);
  assert.equal(records.get('active-generation').state, 'reversal_pending');
  assert.ok(alarms.at(-1) < originalAlarm);
  assert.ok(alarms.at(-1) <= Date.now() + 60_000);
  unavailable = false;
  await journal.alarm();
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).body.state, 'refunded');
});


test('video render uses a server-controlled price and records its generation type', async () => {
  const { request, calls, records } = setup();
  const res = await request('begin', { requestId, prompt: 'Template video: title and captions', kind: 'video', cost: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.cost, 3);
  assert.equal(calls.find(([name]) => name === 'debit')[1].cost, 3);
  assert.equal(records.get('active-generation').kind, 'video');
  assert.equal((await request('finish', { requestId, outcome: 'success' })).body.state, 'completed');
  assert.equal((await request('begin', { requestId: requestId2, prompt, kind: 'unsupported' })).status, 400);
});


test('live failure claims cannot automatically refund a successful local generation', async () => {
  const { request, calls, records } = setup({}, 'live');
  const first = await request('begin', { requestId, prompt });
  assert.equal(first.status, 200);
  const result = await request('finish', { requestId, outcome: 'failed' });
  assert.deepEqual(result.body, { state: 'failure_review_required', generationId: first.body.generationId });
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).body.state, 'failure_review_required');
  assert.equal((await request('finish', { requestId, outcome: 'success' })).body.state, 'failure_review_required');
  assert.equal(calls.filter(([type]) => type === 'reverse').length, 0);
  assert.equal(records.get('audit:' + first.body.generationId).transactionId, 'cct_one');
  assert.equal(records.has('active-generation'), false);
});

test('operator reconciles verified failed live generation exactly once, using only original debit', async () => {
  const { request, journal, calls } = setup({}, 'live');
  const first = await request('begin', { requestId, prompt });
  const generationId = first.body.generationId;
  const review = async (body) => {
    const response = await journal.fetch(new Request('https://internal/generation', { method: 'POST', body: JSON.stringify({ action: 'operator_review', body: { generationId, ...body } }) }));
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await review({ decision: 'approve_refund', ticket: 'ticket-1' })).status, 404);
  await request('finish', { requestId, outcome: 'failed' });
  assert.equal((await review({ decision: 'inspect' })).body.state, 'failure_review_required');
  assert.equal((await review({ decision: 'approve_refund', ticket: '' })).status, 400);
  const result = await review({ decision: 'approve_refund', ticket: 'ticket-1', transactionId: 'cct_foreign' });
  assert.equal(result.body.state, 'refunded');
  assert.equal(result.body.reversalId, 'cct_reverse');
  assert.equal((await review({ decision: 'approve_refund', ticket: 'ticket-1' })).body.state, 'refunded');
  assert.equal(calls.filter(([type]) => type === 'reverse').length, 1);
  assert.deepEqual(calls.find(([type]) => type === 'reverse')[1], { accountId: 'cca_one', transactionId: 'cct_one' });
  assert.equal((await request('finish', { requestId, outcome: 'failed' })).body.state, 'refunded');
});

test('operator cannot refund completed generations and must verify debit identity', async () => {
  const { request, journal, calls } = setup({ lookupDebit: async () => 'cct_other' }, 'live');
  const a = await request('begin', { requestId, prompt });
  await request('finish', { requestId, outcome: 'success' });
  const b = await request('begin', { requestId: requestId2, prompt });
  await request('finish', { requestId: requestId2, outcome: 'failed' });
  const review = async generationId => journal.fetch(new Request('https://internal/generation', { method: 'POST', body: JSON.stringify({ action: 'operator_review', body: { generationId, decision: 'approve_refund', ticket: 'ticket-2' } }) }));
  assert.equal((await review(a.body.generationId)).status, 409);
  assert.equal((await review(b.body.generationId)).status, 409);
  assert.ok(!calls.some(([type]) => type === 'reverse'));
});

test('operator reversal failure remains retryable with same ticket', async () => {
  let attempts = 0;
  const { request, journal } = setup({ reverse: async () => { if (++attempts === 1) throw new CreditError('credits_unavailable'); return 'cct_reverse'; } }, 'live');
  const first = await request('begin', { requestId, prompt });
  await request('finish', { requestId, outcome: 'failed' });
  const review = async (decision, ticket) => {
    const response = await journal.fetch(new Request('https://internal/generation', { method: 'POST', body: JSON.stringify({ action: 'operator_review', body: { generationId: first.body.generationId, decision, ticket } }) }));
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await review('approve_refund', 'ticket-3')).status, 503);
  assert.equal((await review('inspect')).body.state, 'review_reversal_pending');
  assert.equal((await review('approve_refund', 'other')).status, 409);
  assert.equal((await review('approve_refund', 'ticket-3')).body.state, 'refunded');
});

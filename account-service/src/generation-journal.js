// Per-user, serialized operation journal. This is not the credit ledger:
// Creem owns balances. The journal prevents replay and recovers failed debits.
import { CreditError, createCreditsClient } from './creem-credits.js';

const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (code, status = 503) => reply({ error: code }, status);
const KEY = 'active-generation';
const HOUR = 3600_000;
const MAX_PENDING_AGE = 10 * 60_000;
const REQUEST_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const validIdentity = (identity) => typeof identity?.sub === 'string' && identity.sub.length > 0 && identity.sub.length <= 200 &&
  typeof identity.email === 'string' && identity.email.includes('@');
const costFor = (env, kind = 'image') => {
  const cost = Number(kind === 'video' ? env.CREEM_VIDEO_CREDIT_COST : env.CREEM_IMAGE_CREDIT_COST);
  if (!Number.isSafeInteger(cost) || cost < 1) throw new CreditError('generation_not_configured');
  return cost;
};

export class GenerationJournal {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
    this.tail = Promise.resolve();
  }

  serial = (fn) => {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => {});
    return result;
  };

  client = () => {
    const key = this.env.CREEM_GENERATION_API_KEY;
    // Explicit environment separation. Do not accidentally charge production
    // through a test service, or report sandbox credits as real.
    const mode = this.env.CREEM_GENERATION_MODE;
    if ((this.env.CREEM_GENERATION_SANDBOX_ONLY === '1' && mode !== 'test') ||
        (mode === 'live' && this.env.CREEM_GENERATION_LIVE_READY !== '1') ||
        !['test', 'live'].includes(mode) || typeof key !== 'string' ||
        key.startsWith('creem_test_') !== (mode === 'test')) throw new CreditError('generation_not_configured');
    return createCreditsClient({ apiKey: key });
  };

  wallet = async (client, identity) => {
    const customerId = await client.customer(identity);
    const accountId = await client.wallet(customerId);
    return { customerId, accountId };
  };

  // Keep request IDs for replay prevention, even after the generation finishes.
  // Only a single active request per user. No prompt is persisted.
  begin = async (client, identity, { requestId, prompt, kind = 'image' }) => {
    if (!['image', 'video'].includes(kind) || !REQUEST_RE.test(requestId ?? '') || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) {
      return fail('invalid_generation_request', 400);
    }
    const existing = await this.storage.get(KEY);
    if (existing) return fail('generation_pending', 409);
    if (await this.storage.get('request:' + requestId)) return fail('generation_already_used', 409);

    const now = Date.now();
    const bucket = Math.floor(now / HOUR);
    const countKey = 'rate:' + bucket;
    const count = (await this.storage.get(countKey)) ?? 0;
    const limit = Number(this.env.CREEM_GENERATION_HOURLY_LIMIT ?? '10');
    if (!Number.isSafeInteger(limit) || limit < 1 || count >= limit) return fail('generation_rate_limited', 429);
    // Charge attempts against the rate limit, including rejected prompts.
    await this.storage.put(countKey, count + 1);
    await this.storage.put('request:' + requestId, now);
    await this.storage.setAlarm(now + MAX_PENDING_AGE);
    const cost = costFor(this.env, kind);
    const { accountId } = await this.wallet(client, identity);
    if (await client.balance(accountId) < BigInt(cost)) return fail('insufficient_balance', 402);
    const generationId = crypto.randomUUID(); // global merchant-wide idempotency, never chosen by a caller
    const moderationId = await client.screen({ userId: identity.sub, generationId, prompt });
    const operation = { requestId, generationId, accountId, cost, kind, moderationId, state: 'debit_pending', createdAt: now };
    await this.storage.put(KEY, operation);
    let transactionId;
    try {
      transactionId = await client.debit(operation);
    } catch (error) {
      if (error instanceof CreditError && error.code === 'insufficient_balance') await this.storage.delete(KEY);
      // An ambiguous network failure must never reach the model. The alarm
      // reconciles the possible debit using its unique reference.
      throw error;
    }
    await this.storage.put(KEY, { ...operation, transactionId, state: 'authorized', issuedAt: Date.now() });
    return reply({ generationId, cost });
  };

  finish = async (client, { requestId, outcome }) => {
    if (!REQUEST_RE.test(requestId ?? '') || !['success', 'failed'].includes(outcome)) return fail('invalid_generation_request', 400);
    const operation = await this.storage.get(KEY);
    if (!operation || operation.requestId !== requestId) {
      const settled = await this.storage.get('result:' + requestId);
      return settled ? reply(settled) : fail('generation_not_found', 404);
    }
    if (outcome === 'success') {
      if (operation.state !== 'authorized') return fail('generation_not_authorized', 409);
      return this.settle(operation, 'completed');
    }
    // Failure notifications can come from the local desktop. Restrict them to
    // this user's current authorized operation and rate-limit all attempts.
    // Untrusted local failure reporting cannot prove model failure; retain an
    // audit record and do not expose a generic transaction reversal endpoint.
    if (operation.state === 'authorized') {
      // A desktop client is not a trusted execution environment. A live
      // refund claim alone is not evidence that the provider failed.
      // Sandbox exercises automatic reversal; live disputes are reviewed
      // against provider evidence and the original Creem transaction.
      if (this.env.CREEM_GENERATION_MODE !== 'test') {
        return this.settle(operation, 'failure_review_required');
      }
      await this.storage.put(KEY, { ...operation, state: 'reversal_pending' });
      return this.reconcile(client, { ...operation, state: 'reversal_pending' });
    }
    if (operation.state === 'reversal_pending' || operation.state === 'debit_pending') return this.reconcile(client, operation);
    return fail('generation_pending', 409);
  };

  settle = async (operation, state) => {
    const result = { state, ...(state === 'failure_review_required' ? { generationId: operation.generationId } : {}) };
    // Publish the terminal result and its audit record, and release the
    // active slot in one durable transaction. A crash must not leave a
    // completed operation eligible for a later contradictory reversal.
    await this.storage.transaction(async tx => {
      await tx.put('result:' + operation.requestId, result);
      await tx.put('audit:' + operation.generationId, { ...operation, state, settledAt: Date.now() });
      await tx.delete(KEY);
    });
    return reply(result);
  };

  reconcile = async (client, operation) => {
    // Schedule recovery before calling Creem, including when a timeout or
    // storage failure interrupts the reconciliation below.
    await this.storage.setAlarm(Date.now() + 60_000);
    // If a debit request timed out, a negative lookup immediately afterwards
    // is not proof it never happened. Keep it pending for a later reconciliation.
    const transactionId = operation.transactionId || await client.lookupDebit(operation);
    if (!transactionId) {
      if (Date.now() - operation.createdAt < MAX_PENDING_AGE) {
        await this.storage.setAlarm(Date.now() + 60_000);
        return fail('reconciliation_pending');
      }
      // No automatic retry of a new generation or invented refund.
      return this.settle(operation, 'unconfirmed_debit_review_required');
    }
    await this.storage.put(KEY, { ...operation, transactionId, state: 'reversal_pending' });
    await client.reverse({ accountId: operation.accountId, transactionId });
    return this.settle({ ...operation, transactionId }, 'refunded');
  };

  fetch = (request) => this.serial(async () => {
    try {
      const { action, identity, body } = await request.json();
      if (!validIdentity(identity)) return fail('invalid_session', 401);
      const client = this.client();
      if (action === 'wallet') {
        const { customerId, accountId } = await this.wallet(client, identity);
        return reply({ customerId, balance: String(await client.balance(accountId)), imageCost: costFor(this.env), videoCost: costFor(this.env, 'video') });
      }
      if (action === 'begin') return await this.begin(client, identity, body ?? {});
      if (action === 'finish') return await this.finish(client, body ?? {});
      return fail('not_found', 404);
    } catch (error) {
      return error instanceof CreditError ? fail(error.code, error.status) : fail('generation_unavailable');
    }
  });

  alarm = () => this.serial(async () => {
    const operation = await this.storage.get(KEY);
    if (operation?.state === 'authorized') {
      // A disconnected client may have successfully generated an image.
      // Do not issue an automatic refund without a failure notification.
      await this.settle(operation, 'completion_unconfirmed');
    } else if (operation) {
      try { await this.reconcile(this.client(), operation); }
      catch { await this.storage.setAlarm(Date.now() + 60_000); return; }
    }
    // Prune rate buckets. Keep operation audit/idempotency records for now;
    // retention policy must be configured before a production rollout.
    const rate = await this.storage.list({ prefix: 'rate:' });
    const cutoff = Math.floor(Date.now() / HOUR) - 2;
    for (const key of rate.keys()) if (Number(key.slice(5)) < cutoff) await this.storage.delete(key);
  });
}

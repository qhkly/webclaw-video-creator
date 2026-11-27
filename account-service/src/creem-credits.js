// Creem is the sole source of truth for AI generation credits.
// Never expose this module's merchant key to the desktop or a model.
import { screenGeneration } from './moderation.js';

export class CreditError extends Error {
  constructor(code, status = 503) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const id = (value, prefix) => typeof value === 'string' && value.startsWith(prefix) && /^[a-zA-Z0-9_]+$/.test(value);
const assert = (condition, code = 'credits_unavailable', status = 503) => {
  if (!condition) throw new CreditError(code, status);
};

export const createCreditsClient = ({ apiKey, fetchImpl = fetch }) => {
  assert(typeof apiKey === 'string' && /^creem_(test_|live_)?[^\s]+$/.test(apiKey), 'credits_unavailable');
  const origin = apiKey.startsWith('creem_test_') ? 'https://test-api.creem.io' : 'https://api.creem.io';
  const request = async (path, body, { missing = false } = {}) => {
    let response, result;
    try {
      response = await fetchImpl(origin + '/v1' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(5000), redirect: 'error',
      });
      if (missing && response.status === 404) return null;
      result = await response.json();
    } catch {
      throw new CreditError('credits_unavailable');
    }
    if (!response.ok) {
      const code = result?.error?.code ?? result?.code;
      if (code === 'insufficient_balance') throw new CreditError(code, 402);
      if (response.status === 409) throw new CreditError('credits_conflict', 409);
      throw new CreditError('credits_unavailable');
    }
    assert(result && typeof result === 'object');
    return result;
  };

  const customer = async ({ sub, email }) => {
    assert(typeof sub === 'string' && sub.length > 0 && sub.length <= 200 && typeof email === 'string' && email.includes('@'), 'invalid_customer', 400);
    const lookup = () => request('/customers?email=' + encodeURIComponent(email), undefined, { missing: true });
    let existing = await lookup();
    if (!existing) {
      try {
        existing = await request('/customers', { email, external_id: sub });
      } catch (error) {
        if (error.code !== 'credits_conflict') throw error;
        existing = await lookup();
      }
    }
    // Never automatically claim an existing customer linked to someone else,
    // or one without a verified external ID. Legacy migration is separate.
    assert(id(existing?.id, 'cust_') && existing.external_id === sub, 'customer_link_required', 409);
    return existing.id;
  };

  const wallet = async (customerId) => {
    assert(id(customerId, 'cust_'));
    const lookup = async () => {
      const path = '/customer-credits/accounts?customer_id=' + encodeURIComponent(customerId);
      const result = await request(path);
      assert(Array.isArray(result.data) && result.has_more === false);
      const matching = result.data.filter(a => a.name === 'generation');
      assert(matching.length <= 1);
      if (!matching.length) return null;
      const account = matching[0];
      assert(id(account.id, 'cca_') && account.customer_id === customerId && account.status === 'active', 'wallet_unavailable');
      return account.id;
    };
    const existing = await lookup();
    if (existing) return existing;
    // No trial or paid grant here: credits are granted by Creem on purchase.
    // Optional signup grants need an explicit product/business decision.
    try {
      const result = await request('/customer-credits/accounts', { customer_id: customerId, name: 'generation', unit_label: 'credits' });
      assert(id(result.id, 'cca_') && result.customer_id === customerId && result.name === 'generation' && result.status === 'active');
      return result.id;
    } catch (error) {
      if (error.code !== 'credits_conflict') throw error;
      const existing = await lookup();
      assert(existing);
      return existing;
    }
  };

  const balance = async (accountId) => {
    assert(id(accountId, 'cca_'));
    const result = await request('/customer-credits/accounts/' + accountId + '/balance');
    assert(typeof result.balance === 'string' && /^\d+$/.test(result.balance));
    return BigInt(result.balance);
  };

  const screen = async ({ userId, generationId, prompt }) => {
    const moderation = await screenGeneration({ apiKey, prompt, externalId: 'user_' + userId + ':gen_' + generationId, fetchImpl });
    if (!moderation.ok) throw new CreditError(moderation.error, moderation.status);
    return moderation.moderationId;
  };

  const debit = async ({ accountId, generationId, cost, moderationId }) => {
    assert(id(accountId, 'cca_') && /^[a-zA-Z0-9_-]{1,80}$/.test(generationId) && Number.isSafeInteger(cost) && cost > 0 && typeof moderationId === 'string' && moderationId, 'invalid_generation_request', 400);
    const transaction = await request('/customer-credits/accounts/' + accountId + '/debit', {
      amount: String(cost), reference: 'gen:' + generationId, idempotency_key: 'debit_' + generationId, moderation_id: moderationId,
    });
    assert(validDebit(transaction, accountId, generationId, cost));
    return transaction.id;
  };

  const validDebit = (transaction, accountId, generationId, cost) =>
    id(transaction?.id, 'cct_') && transaction.reference === 'gen:' + generationId &&
    !transaction.reversal_of && Array.isArray(transaction.entries) &&
    transaction.entries.some(entry => entry.account_id === accountId && entry.side === 'debit' && entry.amount === String(cost));

  const lookupDebit = async ({ accountId, generationId, cost }) => {
    assert(id(accountId, 'cca_') && /^[a-zA-Z0-9_-]{1,80}$/.test(generationId));
    const result = await request('/customer-credits/transactions?reference=' + encodeURIComponent('gen:' + generationId));
    assert(Array.isArray(result.data) && result.has_more === false);
    const matches = result.data.filter(transaction => validDebit(transaction, accountId, generationId, cost));
    assert(matches.length <= 1);
    return matches[0]?.id ?? null;
  };

  const authorize = async ({ accountId, userId, generationId, prompt, cost }) => {
    assert(id(accountId, 'cca_') && typeof userId === 'string' && userId && /^[a-zA-Z0-9_-]{1,80}$/.test(generationId) && Number.isSafeInteger(cost) && cost > 0, 'invalid_generation_request', 400);
    if (await balance(accountId) < BigInt(cost)) throw new CreditError('insufficient_balance', 402);
    const moderationId = await screen({ userId, generationId, prompt });
    const transactionId = await debit({ accountId, generationId, cost, moderationId });
    return { transactionId, moderationId };
  };

  const reverse = async ({ accountId, transactionId }) => {
    assert(id(accountId, 'cca_') && id(transactionId, 'cct_'));
    const result = await request('/customer-credits/accounts/' + accountId + '/reverse', { transaction_id: transactionId });
    assert(id(result.id, 'cct_') && result.reversal_of === transactionId);
    return result.id;
  };

  return { customer, wallet, balance, screen, debit, lookupDebit, authorize, reverse };
};

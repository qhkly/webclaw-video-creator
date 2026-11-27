import test from 'node:test';
import assert from 'node:assert/strict';
import { runSandboxSmoke } from '../scripts/creem-sandbox-smoke.mjs';

const env = { CREEM_GENERATION_MODE: 'test', CREEM_GENERATION_API_KEY: 'creem_test_mock', CREEM_SMOKE_USER_ID: 'test-user', CREEM_SMOKE_USER_EMAIL: 'test@example.invalid' };
const args = ['--execute'];
const fixture = ({ ambiguous = false, reversalFails = false } = {}) => {
  let balance = 4n;
  let debitId = null;
  const calls = [];
  const client = {
    customer: async () => 'cust_test',
    wallet: async () => 'cca_test',
    balance: async () => balance,
    screen: async () => { calls.push('screen'); return 'moderation_test'; },
    debit: async () => { calls.push('debit'); balance--; debitId = 'cct_test'; if (ambiguous) throw new Error('timeout'); return debitId; },
    lookupDebit: async () => debitId,
    reverse: async () => { calls.push('reverse'); if (reversalFails) throw new Error('timeout'); balance++; },
  };
  return { calls, balance: () => balance, makeClient: () => client };
};
test('sandbox smoke refuses live mode, live keys and missing explicit execution before calling API', async () => {
  for (const opts of [
    { env: { ...env, CREEM_GENERATION_MODE: 'live' }, args },
    { env: { ...env, CREEM_GENERATION_API_KEY: 'creem_live_mock' }, args },
    { env, args: [] },
  ]) await assert.rejects(runSandboxSmoke({ ...opts, makeClient: () => assert.fail('must not call API') }), /Sandbox only/);
});
test('sandbox smoke debits exactly one credit and restores the original balance', async () => {
  const f = fixture();
  await runSandboxSmoke({ env, args, makeClient: f.makeClient, log: () => {} });
  assert.deepEqual(f.calls, ['screen', 'debit', 'reverse']);
  assert.equal(f.balance(), 4n);
});
test('ambiguous debit is reconciled and reversed but never reported as a passing smoke test', async () => {
  const f = fixture({ ambiguous: true });
  await assert.rejects(runSandboxSmoke({ env, args, makeClient: f.makeClient, log: () => assert.fail('not a pass') }), /smoke failed/);
  assert.equal(f.balance(), 4n);
});
test('failed reversal explicitly requires reconciliation', async () => {
  const f = fixture({ reversalFails: true });
  await assert.rejects(runSandboxSmoke({ env, args, makeClient: f.makeClient, log: () => assert.fail('not a pass') }), /reconciliation required/);
});

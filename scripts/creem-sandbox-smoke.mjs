import { randomUUID } from 'node:crypto';
import { createCreditsClient } from '../account-service/src/creem-credits.js';

// Run against a dedicated, already-funded sandbox customer only.
// Never log the key, customer email, prompt, or raw provider response.
export const runSandboxSmoke = async ({ env = process.env, args = process.argv.slice(2), makeClient = createCreditsClient, log = console.log } = {}) => {
  const key = env.CREEM_GENERATION_API_KEY;
  const sub = env.CREEM_SMOKE_USER_ID;
  const email = env.CREEM_SMOKE_USER_EMAIL;
  if (!args.includes('--execute') || env.CREEM_GENERATION_MODE !== 'test' ||
      typeof key !== 'string' || !/^creem_test_\S+$/.test(key) ||
      !sub || !email?.includes('@')) {
    throw new Error('Sandbox only: explicit --execute, test mode, test key and dedicated test identity required.');
  }
  const client = makeClient({ apiKey: key });
  const accountId = await client.wallet(await client.customer({ sub, email }));
  const before = await client.balance(accountId);
  if (before < 1n) throw new Error('Dedicated sandbox wallet requires at least one credit. Fund it through a test checkout first.');
  const generationId = randomUUID();
  const operation = { accountId, generationId, cost: 1 };
  let transactionId;
  let debitAttempted = false;
  let failure;
  try {
    const moderationId = await client.screen({ userId: sub, generationId, prompt: 'A simple watercolor landscape of mountains and trees.' });
    debitAttempted = true;
    transactionId = await client.debit({ ...operation, moderationId });
    if (await client.balance(accountId) !== before - 1n) throw new Error('Unexpected sandbox balance after debit.');
    if (await client.lookupDebit(operation) !== transactionId) throw new Error('Debit lookup did not return the original transaction.');
  } catch (error) {
    failure = error;
  } finally {
    // The debit may have committed even if the provider response was lost.
    if (debitAttempted) {
      try {
        transactionId ||= await client.lookupDebit(operation);
        if (!transactionId) throw new Error('Debit outcome unconfirmed.');
        await client.reverse({ accountId, transactionId });
        if (await client.balance(accountId) !== before) throw new Error('Sandbox balance did not return to baseline.');
      } catch {
        throw new Error('Sandbox reconciliation required for generation ' + generationId + '; inspect its transaction before retrying.');
      }
    }
  }
  if (failure) throw new Error('Sandbox smoke failed; no successful end-to-end assertion. Generation: ' + generationId);
  log('PASS: sandbox wallet, moderation, debit, transaction lookup, reversal and restored balance. Generation: ' + generationId);
};
if (import.meta.url === new URL(process.argv[1] || '', 'file:').href) {
  runSandboxSmoke().catch(error => { console.error(error.message); process.exitCode = 1; });
}

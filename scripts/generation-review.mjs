// Internal operations tool. Never bundle into the desktop app or expose to customers.
import { pathToFileURL } from 'node:url';

const origins = Object.freeze({ test: 'https://video-api-test.qhkly.com', live: 'https://video-api.qhkly.com' });

export const runReview = async ({ argv = process.argv.slice(2), env = process.env, fetchImpl = fetch, log = console.log } = {}) => {
  const [mode, action, authUserId, generationId, ticket, confirmation, ...extra] = argv;
  const secret = env.GENERATION_REVIEW_SECRET;
  if (!Object.hasOwn(origins, mode) || !['inspect', 'approve_refund'].includes(action) ||
      typeof authUserId !== 'string' || !authUserId || authUserId.length > 200 ||
      !/^[a-f0-9-]{36}$/i.test(generationId ?? '') || extra.length ||
      (action === 'inspect' && (ticket !== undefined || confirmation !== undefined)) ||
      (action === 'approve_refund' && (!/^[a-zA-Z0-9_-]{1,100}$/.test(ticket ?? '') || confirmation !== '--verified-failure'))) {
    throw new Error('Usage: generation-review.mjs test|live inspect USER_ID GENERATION_ID, or approve_refund USER_ID GENERATION_ID TICKET --verified-failure');
  }
  if (typeof secret !== 'string' || secret.length < 32 || secret.length > 256) throw new Error('Configure the separate operator secret securely.');
  const response = await fetchImpl(origins[mode] + '/v1/operator/generation-review', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35_000),
    headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    body: JSON.stringify({ authUserId, generationId, decision: action, ...(ticket ? { ticket } : {}) }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error('Review request failed (HTTP ' + response.status + '). Inspect the original record before retrying.');
  if (action === 'approve_refund' && result.state !== 'refunded') throw new Error('Refund not confirmed. Inspect before retrying.');
  const { state, kind, cost, transactionId, reviewTicket, reversalId } = result;
  log(JSON.stringify({ generationId, state, kind, cost, transactionId, reviewTicket, reversalId }, null, 2));
  return result;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runReview().catch(error => { console.error(error.message); process.exitCode = 1; });
}

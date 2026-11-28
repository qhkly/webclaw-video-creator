// Desktop generation guard. Only a per-user app session is used here;
// the Creem merchant key stays in the Worker.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const allowedOrigins = new Set(['https://video-api.qhkly.com', 'https://video-api-test.qhkly.com']);
const knownErrors = new Set(['invalid_session', 'insufficient_balance', 'prompt_rejected', 'moderation_unavailable', 'generation_pending', 'generation_rate_limited', 'generation_not_configured', 'customer_link_required', 'generation_unavailable', 'credits_unavailable']);

export const loadGenerationSession = async () => {
  const origin = String(process.env.VIDEO_CREATOR_GENERATION_API_URL ?? '').replace(/\/$/, '');
  const path = process.env.VIDEO_CREATOR_ACCOUNT_FILE;
  if (!allowedOrigins.has(origin) || !path) throw new Error('AI generation compliance service is not configured.');
  let session, user, generationConsentUser, generationConsentVersion;
  try { ({ session, user, generationConsentUser, generationConsentVersion } = JSON.parse(await readFile(path, 'utf8'))); } catch {}
  if (typeof session?.token !== 'string' || !session.token.startsWith('vcs_') || !(session.expiresAt > Date.now() / 1000)) {
    throw new Error('Sign in to WebClaw before generating images or video.');
  }
  if (!user?.authUserId || generationConsentUser !== user.authUserId || generationConsentVersion !== 2) throw new Error('Enable image and video generation in Settings after reading the content screening notice.');
  return { origin, token: session.token };
};

const call = async ({ origin, token }, route, body, fetchImpl) => {
  const response = await fetchImpl(origin + '/v1/generation/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(35_000),
    redirect: 'error',
  });
  const data = await response.json();
  if (!response.ok) {
    const code = knownErrors.has(data?.error) ? data.error : 'generation_unavailable';
    const error = new Error('AI generation blocked: ' + code);
    error.status = response.status;
    throw error;
  }
  return data;
};

export const withModeratedOperation = async ({ kind, prompt, generate, validate, loadSession = loadGenerationSession, fetchImpl = fetch, report = () => {} }) => {
  if (!['image', 'video'].includes(kind) || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) throw new Error('Invalid generation content; shorten the text before retrying.');
  const credentials = await loadSession();
  const requestId = randomUUID();
  const finish = async outcome => {
    let error;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await call(credentials, 'finish', { requestId, outcome }, fetchImpl);
      } catch (e) { error = e; }
    }
    throw error;
  };
  try {
    const permit = await call(credentials, 'begin', { requestId, prompt, kind }, fetchImpl);
    if (typeof permit.generationId !== 'string' || !Number.isSafeInteger(permit.cost) || permit.cost < 1) {
      throw new Error('Invalid AI generation authorization.');
    }
  } catch (error) {
    // A timeout can hide a committed debit. Do not call the model; ask the
    // server to reconcile this exact request, rather than trying another debit.
    if (!error.status || error.status >= 500) {
      try { await finish('failed'); } catch { report('Generation authorization reconciliation pending.'); }
    }
    throw error;
  }
  let result;
  try {
    result = await generate();
    if (!(await validate(result))) throw new Error('Generation returned no usable output.');
  } catch (error) {
    let settlement;
    try { settlement = await finish('failed'); } catch {
      report('Generation failed; credit reconciliation pending.');
    }
    if (settlement?.state === 'failure_review_required') {
      const reference = settlement.generationId;
      const message = 'Generation failed. Credits require review; contact support with generation reference ' + reference + '.';
      report(message);
      throw new Error(message, { cause: error });
    }
    if (settlement && settlement.state !== 'refunded') report('Generation failed; credit reconciliation requires review.');
    throw error;
  }
  // A successful model result must not be refunded just because recording
  // completion failed. Keep the generated image and the original debit.
  try { await finish('success'); } catch { report('Generation completed; completion record pending.'); }
  return result;
};

export const withModeratedGeneration = options => withModeratedOperation({
  ...options, kind: 'image',
  validate: image => image?.bytes instanceof Uint8Array && image.bytes.length > 0,
});

// Creem Gen AI: the decision must precede any model invocation. Keep keys server-side.
export const screenGeneration = async ({ apiKey, prompt, externalId, fetchImpl = fetch }) => {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000 || typeof externalId !== 'string' || !externalId) {
    return { ok: false, status: 400, error: 'invalid_generation_request' };
  }
  const unavailable = { ok: false, status: 503, error: 'moderation_unavailable' };
  if (typeof apiKey !== 'string' || !apiKey.startsWith('creem_')) return unavailable;
  const origin = apiKey.startsWith('creem_test_') ? 'https://test-api.creem.io' : 'https://api.creem.io';
  try {
    const response = await fetchImpl(`${origin}/v1/moderation/prompt`, {
      method: 'POST', headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, external_id: externalId }), signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    if (!response.ok) return unavailable;
    const result = await response.json();
    if (result.decision === 'deny' || result.decision === 'flag') return { ok: false, status: 422, error: 'prompt_rejected' };
    if (result.decision !== 'allow' || typeof result.id !== 'string' || !result.id) return unavailable;
    return { ok: true, moderationId: result.id };
  } catch {
    return unavailable;
  }
};

// Test-only local authorization fixture; never included in application code.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 'vc-render-test-account-'));
const path = join(dir, 'account.json');
writeFileSync(path, JSON.stringify({
  session: { token: 'vcs_test', expiresAt: Date.now() / 1000 + 3600 },
  user: { authUserId: 'fixture' },
  generationConsentUser: 'fixture',
  generationConsentVersion: 2,
}));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
process.env.VIDEO_CREATOR_ACCOUNT_FILE = path;
process.env.VIDEO_CREATOR_GENERATION_API_URL = 'https://video-api-test.qhkly.com';
const realFetch = globalThis.fetch;
let requestId;
globalThis.fetch = async (url, options) => {
  if (typeof url !== 'string' || !url.startsWith('https://video-api-test.qhkly.com/v1/generation/')) return realFetch(url, options);
  const body = JSON.parse(options.body);
  assert.equal(options.headers.authorization, 'Bearer vcs_test');
  if (url.endsWith('/begin')) {
    assert.equal(body.kind, 'video');
    assert.match(body.prompt, /Template: TitleSlide/);
    requestId = body.requestId;
    return Response.json({ generationId: 'fixture', cost: 2 });
  }
  assert.equal(body.requestId, requestId);
  return Response.json({ state: body.outcome === 'success' ? 'completed' : 'refunded' });
};

import test from 'node:test';
import assert from 'node:assert/strict';
import { renderModerationPrompt, withModeratedRender } from '../scripts/lib/render-guard.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGenerationSession } from '../mcp/generation-guard.mjs';

const scene = { template: 'ImageFrame', title: 'A calm landscape', text: 'Lake and trees', narration: 'Morning view', props: { imageSrc: '/private/photo.jpg', caption: 'By the lake' }, captions: [{ text: 'A caption' }], background: { assetPath: '/private/background.jpg' } };
test('fixed template moderation includes scene text and excludes local paths', () => {
  const prompt = renderModerationPrompt([scene]);
  for (const text of ['ImageFrame', 'A calm landscape', 'Lake and trees', 'Morning view', 'By the lake', 'A caption', 'selected visual asset']) assert.ok(prompt.includes(text));
  assert.ok(!prompt.includes('/private/'));
  assert.match(renderModerationPrompt([{ template: 'ImageFrame', props: { imageSrc: 'local.png' } }]), /selected visual asset/);
});
test('rejects unsupported or oversized input rather than screening a truncated prompt', () => {
  assert.throws(() => renderModerationPrompt([{ template: 'Unknown' }]), /Unsupported/);
  assert.throws(() => renderModerationPrompt([{ ...scene, text: 'x'.repeat(8001) }]), /8000/);
  assert.throws(() => renderModerationPrompt([{ ...scene, title: { hidden: 'text' } }]), /Unsupported/);
});
for (const mode of ['allow', 'deny', 'offline', 'render-failure']) {
  test('video render: ' + mode, async () => {
    const events = [];
    let requestId;
    const run = () => withModeratedRender({
      scenes: [scene],
      loadSession: async () => ({ origin: 'https://video-api-test.qhkly.com', token: 'vcs_test' }),
      fetchImpl: async (url, options) => {
        const body = JSON.parse(options.body);
        if (url.endsWith('/begin')) {
          events.push('begin');
          assert.equal(body.kind, 'video');
          assert.equal(body.prompt, renderModerationPrompt([scene]));
          requestId = body.requestId;
          if (mode === 'deny') return Response.json({ error: 'prompt_rejected' }, { status: 422 });
          if (mode === 'offline') return Response.json({ error: 'moderation_unavailable' }, { status: 503 });
          return Response.json({ generationId: 'video-test', cost: 2 });
        }
        assert.equal(body.requestId, requestId);
        events.push(body.outcome);
        return Response.json({ state: body.outcome === 'success' ? 'completed' : 'refunded' });
      },
      render: async () => { events.push('render'); if (mode === 'render-failure') throw new Error('renderer failed'); return 'video.mp4'; },
      validate: async result => result === 'video.mp4',
    });
    if (mode === 'allow') {
      assert.equal(await run(), 'video.mp4');
      assert.deepEqual(events, ['begin', 'render', 'success']);
    } else {
      await assert.rejects(run());
      assert.deepEqual(events, mode === 'deny' ? ['begin'] : mode === 'offline' ? ['begin', 'failed'] : ['begin', 'render', 'failed']);
    }
  });
}
test('image-only prior consent is not reused for video scene sharing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vc-consent-'));
  const path = join(dir, 'account.json');
  const originBefore = process.env.VIDEO_CREATOR_GENERATION_API_URL;
  const pathBefore = process.env.VIDEO_CREATOR_ACCOUNT_FILE;
  try {
    process.env.VIDEO_CREATOR_GENERATION_API_URL = 'https://video-api-test.qhkly.com';
    process.env.VIDEO_CREATOR_ACCOUNT_FILE = path;
    const account = { session: { token: 'vcs_test', expiresAt: Date.now() / 1000 + 60 }, user: { authUserId: 'u' }, generationConsentUser: 'u' };
    await writeFile(path, JSON.stringify(account));
    await assert.rejects(loadGenerationSession(), /Enable image and video generation/);
    await writeFile(path, JSON.stringify({ ...account, generationConsentVersion: 2 }));
    assert.equal((await loadGenerationSession()).token, 'vcs_test');
  } finally {
    if (originBefore === undefined) delete process.env.VIDEO_CREATOR_GENERATION_API_URL; else process.env.VIDEO_CREATOR_GENERATION_API_URL = originBefore;
    if (pathBefore === undefined) delete process.env.VIDEO_CREATOR_ACCOUNT_FILE; else process.env.VIDEO_CREATOR_ACCOUNT_FILE = pathBefore;
    await rm(dir, { recursive: true, force: true });
  }
});

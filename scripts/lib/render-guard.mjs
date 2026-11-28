// Screen the exact scene snapshot used by the renderer. Do not send local
// filenames, media bytes, credentials, or styling values to the merchant.
import { withModeratedOperation } from '../../mcp/generation-guard.mjs';

const fields = Object.freeze({
  TitleSlide: ['title', 'subtitle'],
  BulletPoints: ['title', 'bullets'],
  BigStat: ['stat', 'label'],
  Quote: ['quote', 'author'],
  CodeExplainer: ['code', 'language', 'caption'],
  ImageFrame: ['caption', 'subtitle'],
  CTA: ['kicker', 'title', 'subtitle', 'actionText'],
});

const textValue = value => {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(textValue).join('\n');
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  // Do not silently omit values the renderer could stringify.
  throw new Error('Unsupported template text value.');
};

export const renderModerationPrompt = scenes => {
  if (!Array.isArray(scenes) || !scenes.length) throw new Error('No scenes to render.');
  const parts = ['Generate a video using the following fixed templates, scene text, narration, captions and selected visual assets.'];
  for (const scene of scenes) {
    if (!scene || !Object.hasOwn(fields, scene.template)) throw new Error('Unsupported video template.');
    parts.push('Template: ' + scene.template);
    for (const key of ['title', 'text', 'narration']) {
      if (scene[key] != null) parts.push(key + ': ' + textValue(scene[key]));
    }
    for (const key of fields[scene.template]) {
      if (scene.props?.[key] != null) parts.push(key + ': ' + textValue(scene.props[key]));
    }
    if (scene.background?.assetPath || scene.props?.imageSrc || scene.props?.logoSrc) parts.push('Uses a selected visual asset.');
    if (scene.captions?.length) parts.push('Captions: ' + scene.captions.map(caption => textValue(caption.text)).join(' '));
  }
  const prompt = parts.join('\n');
  if (prompt.length > 8000) throw new Error('Video moderation text exceeds 8000 characters; shorten the scenes before rendering.');
  return prompt;
};

export const withModeratedRender = async ({ scenes, render, validate, ...options }) => withModeratedOperation({
  ...options, kind: 'video', prompt: renderModerationPrompt(scenes), generate: render, validate,
});

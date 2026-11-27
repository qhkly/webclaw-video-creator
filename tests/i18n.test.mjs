import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { getInitialLocale, translateUi, translateProgress, uiEn } from '../src/locale.ts';
import en from '../src/locales/en-US.ts';
import zh from '../src/locales/zh-CN.ts';

const flatten = (value, prefix = '') => Object.entries(value).flatMap(([key, item]) => typeof item === 'object' && item !== null ? flatten(item, prefix + key + '.') : [[prefix + key, item]]);
const han = /[\u4e00-\u9fff]/;
test('Chinese and English dictionaries have the same keys and English has no Chinese UI text', () => {
  const a = flatten(zh), b = flatten(en);
  assert.deepEqual(a.map(([key]) => key).sort(), b.map(([key]) => key).sort());
  for (const [key, value] of b) assert.ok(typeof value !== 'string' || !han.test(value), key);
});
test('all supplemental English labels are translated, and Chinese labels remain Chinese', () => {
  for (const [key, value] of Object.entries(uiEn)) {
    assert.ok(value.trim() && !han.test(value), key);
    assert.equal(translateUi('en-US', key), value);
    assert.equal(translateUi('zh-CN', key), key.replace(/&gt;/g, '>'));
  }
  assert.equal(translateUi('en-US', ' 字'), ' characters');
  assert.equal(translateUi('en-US', 'Custom project title 中文'), 'Custom project title 中文');
  assert.equal(translateUi('en-US', 'constructor'), 'constructor');
});
test('machine-generated render, export and transcription status are localized', () => {
  for (const [input, output] of [
    ['Remotion 渲染中：25%', 'Remotion rendering: 25%'],
    ['FFmpeg 编码中：50%', 'FFmpeg encoding: 50%'],
    ['开始导出 3 个片段…', 'Exporting 3 segments…'],
    ['读取媒体信息完成', 'Media information loaded'],
    ['openai 转写失败，降级为静音切分：network error', 'openai transcription failed; falling back to pause-based segmentation: network error'],
  ]) {
    assert.equal(translateProgress('en-US', input), output);
    assert.equal(translateProgress('zh-CN', input), input);
  }
});
test('first launch follows the OS language, saved explicit selection takes precedence', () => {
  const oldNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    for (const [language, stored, expected] of [['en-US', null, 'en-US'], ['zh-TW', null, 'zh-CN'], ['ja-JP', null, 'en-US'], ['en-US', 'zh-CN', 'zh-CN'], ['zh-CN', 'en-US', 'en-US'], ['en-US', 'invalid', 'en-US']]) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => stored } });
      assert.equal(getInitialLocale(), expected);
    }
  } finally {
    if (oldNav) Object.defineProperty(globalThis, 'navigator', oldNav); else delete globalThis.navigator;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
  }
});
test('translated JSX labels and tooltips all have dictionary entries; no untranslated JSX text', () => {
  const walkFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walkFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
  for (const file of walkFiles('src').filter(f => f.endsWith('.tsx'))) {
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = n => {
      if (ts.isJsxText(n)) assert.ok(!han.test(n.text), file + ': ' + n.text.trim());
      if (ts.isJsxAttribute(n) && n.initializer && ts.isStringLiteral(n.initializer)) assert.ok(!han.test(n.initializer.text), file + ': ' + n.initializer.text);
      if (ts.isCallExpression(n) && n.expression.getText(sf) === 'tr' && n.arguments.length && ts.isStringLiteral(n.arguments[0])) {
        const key = n.arguments[0].text.trim();
        if (han.test(key)) assert.ok(Object.hasOwn(uiEn, key), file + ': ' + key);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
});

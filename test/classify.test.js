import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTags,
  classifyImage,
  detectKeywords,
  evaluateAnalysis,
  extractModelText,
  normalizeAnalysis,
  parseJsonObject,
  sanitizeTag,
} from '../functions/_lib/classify.js';
import { approvedAnalysis, fakePng } from './helpers/fake-env.js';

test('OCR 关键词：容忍空格和标点，并排除正常词语里的“操”', () => {
  assert.deepEqual(detectKeywords('西 八！').strong, ['西八']);
  assert.deepEqual(detectKeywords('씨발').strong, ['씨발']);
  assert.deepEqual(detectKeywords('ㅅㅂ!').strong, ['ㅅㅂ']);
  assert.deepEqual(detectKeywords('操你').weak, ['操']);
  assert.deepEqual(detectKeywords('操作指南').weak, []);
  assert.deepEqual(detectKeywords('体操').weak, []);
  assert.deepEqual(detectKeywords('天气不错').strong, []);
});

test('领域规则：兔子 + 文字信号通过，单信号待审核，无信号拒绝', () => {
  const strong = evaluateAnalysis({ ...approvedAnalysis });
  assert.equal(strong.status, 'approved');
  assert.ok(strong.keywords.strong.includes('西八'));

  const weak = evaluateAnalysis({ ...approvedAnalysis, ocr_text: '操', labels: [] });
  assert.equal(weak.status, 'approved');
  assert.deepEqual(weak.keywords.weak, ['操']);

  const rabbitOnly = evaluateAnalysis({ ...approvedAnalysis, ocr_text: '可爱兔兔' });
  assert.equal(rabbitOnly.status, 'pending');
  assert.equal(rabbitOnly.reason, 'rabbit_without_keyword');

  const textOnly = evaluateAnalysis({ ...approvedAnalysis, is_rabbit: false });
  assert.equal(textOnly.status, 'pending');
  assert.equal(textOnly.reason, 'keyword_without_rabbit');

  const nothing = evaluateAnalysis({
    ...approvedAnalysis,
    is_rabbit: false,
    is_xiba_rabbit: false,
    ocr_text: '今天天气不错',
  });
  assert.equal(nothing.status, 'rejected');
  assert.equal(nothing.reason, 'no_rabbit_no_keyword');

  const lowConfidence = evaluateAnalysis({ ...approvedAnalysis, confidence: 0.5 });
  assert.equal(lowConfidence.status, 'pending');
  assert.equal(lowConfidence.reason, 'low_confidence');

  const nsfw = evaluateAnalysis({ ...approvedAnalysis, nsfw: true });
  assert.equal(nsfw.status, 'rejected');
  assert.equal(nsfw.reason, 'nsfw');
});

test('标签固定追加“西八”“兔子”，去重、限长、至少 3 个', () => {
  const tags = buildTags({ labels: ['无语', '暴躁', '无语', '西八', 'very cute!', '阴阳怪气', '搞笑'] });
  assert.equal(tags[0], '西八');
  assert.equal(tags[1], '兔子');
  assert.ok(tags.includes('无语'));
  assert.ok(tags.includes('暴躁'));
  assert.ok(tags.length >= 3 && tags.length <= 6);
  assert.equal(new Set(tags).size, tags.length);
  assert.ok(!tags.includes('very cute!'));
  assert.ok(!tags.includes('vcute'));

  const fallback = buildTags({ labels: [] });
  assert.deepEqual(fallback, ['西八', '兔子', '表情包']);
  assert.equal(sanitizeTag('  无语 / 爆炸! '), '无语爆炸');
  assert.equal(sanitizeTag('only english'), '');
});

test('模型输出解析：容忍代码块、常见响应结构与字符串格式', () => {
  const object = parseJsonObject('```json\n{"is_rabbit": true}\n```');
  assert.equal(object.is_rabbit, true);
  assert.throws(() => parseJsonObject('not json'), /INVALID_VISION_OUTPUT/);
  assert.equal(extractModelText({ response: '{"a":1}' }), '{"a":1}');
  assert.equal(
    extractModelText({ choices: [{ message: { content: [{ type: 'text', text: 'hello' }] } }] }),
    'hello',
  );
  const normalized = normalizeAnalysis({ confidence: 88, labels: 'not-array', is_rabbit: 'yes' });
  assert.equal(normalized.confidence, 0.88);
  assert.deepEqual(normalized.labels, []);
  assert.equal(normalized.is_rabbit, true);
});

test('Workers AI 输入默认使用 data URL，适配器要求原始 base64 时自动重试', async () => {
  const bytes = fakePng(7);
  let calls = 0;
  const env = {
    VISION_PROVIDER: 'workers-ai',
    VISION_MODEL: 'test-vision',
    AI: {
      async run(model, options) {
        calls += 1;
        assert.equal(model, 'test-vision');
        assert.equal(options.temperature, 0);
        assert.deepEqual(options.response_format, { type: 'json_object' });
        const image = options.messages[1].content[1].image_url.url;
        if (calls === 1) {
          assert.ok(image.startsWith('data:image/png;base64,'));
          throw new Error('data url rejected');
        }
        assert.ok(!image.startsWith('data:'));
        return { response: JSON.stringify(approvedAnalysis) };
      },
    },
  };

  const result = await classifyImage(env, { bytes, mime: 'image/png' });
  assert.equal(calls, 2);
  assert.equal(result.is_rabbit, true);
  assert.equal(result.ocr_text, '西八！');
});

test('未绑定 Workers AI 时给出明确错误', async () => {
  await assert.rejects(
    classifyImage({ VISION_PROVIDER: 'workers-ai' }, { bytes: fakePng(2), mime: 'image/png' }),
    /WORKERS_AI_NOT_BOUND|未绑定 Workers AI/,
  );
});

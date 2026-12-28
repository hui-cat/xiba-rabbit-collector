import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approveSticker,
  countApproved,
  deleteSticker,
  getDailySticker,
  getStickerById,
  ingestBytes,
  listAdminStickers,
  listGallery,
  markEventProcessed,
  parseTags,
  rejectSticker,
  shanghaiDate,
} from '../functions/_lib/store.js';
import { approvedAnalysis, createBaseEnv, fakePng } from './helpers/fake-env.js';

function classifyWith(analysis = approvedAnalysis) {
  return async () => analysis;
}

test('日期按北京时间划分，而不是 UTC', () => {
  assert.equal(shanghaiDate(new Date('2026-12-29T15:59:59Z')), '2026-12-29');
  assert.equal(shanghaiDate(new Date('2026-12-29T16:00:00Z')), '2026-12-30');
});

test('通过审核的图片写入 R2/D1，按 hash 去重且不保存发送者', async () => {
  const env = createBaseEnv();
  let classified = 0;
  const deps = {
    classify: async () => {
      classified += 1;
      return approvedAnalysis;
    },
    now: new Date('2026-12-29T01:00:00Z'),
  };
  const bytes = fakePng(10);
  const first = await ingestBytes(env, { bytes, mime: 'image/png', width: 200, height: 200, source: 'qq_group' }, deps);
  assert.equal(first.status, 'approved');
  assert.equal(first.sticker.status, 'approved');
  assert.equal(first.sticker.width, 200);
  assert.equal(first.sticker.source, 'qq_group');
  assert.deepEqual(parseTags(first.sticker.tags).slice(0, 2), ['西八', '兔子']);
  assert.ok(first.sticker.r2_key.startsWith('memes/'));
  assert.ok(env.IMAGES.objects.has(first.sticker.r2_key));
  assert.equal(classified, 1);

  const second = await ingestBytes(env, { bytes, mime: 'image/png', source: 'web' }, deps);
  assert.equal(second.status, 'duplicate');
  assert.equal(second.duplicate, true);
  assert.equal(second.sticker.id, first.sticker.id);
  assert.equal(classified, 1);

  const row = await getStickerById(env, first.sticker.id);
  assert.equal(row.status, 'approved');
  assert.equal(row.approved_at, '2026-12-29T01:00:00.000Z');
  assert.equal(row.r2_key, first.sticker.r2_key);
  assert.equal('group_openid' in row, false);
  assert.equal('author' in row, false);
});

test('待审核图片入库但不出现在公开图库；审核通过后出现，拒绝后删除图片', async () => {
  const env = createBaseEnv();
  const pending = await ingestBytes(
    env,
    { bytes: fakePng(20), mime: 'image/png', source: 'qq_group' },
    { classify: classifyWith({ ...approvedAnalysis, ocr_text: '可爱' }) },
  );
  assert.equal(pending.status, 'pending');
  assert.equal(await countApproved(env), 0);
  assert.equal((await listGallery(env)).total, 0);
  assert.ok(env.IMAGES.objects.has(pending.sticker.r2_key));

  const approved = await approveSticker(env, pending.sticker.id);
  assert.equal(approved.ok, true);
  assert.equal(approved.sticker.status, 'approved');
  assert.equal(await countApproved(env), 1);
  const gallery = await listGallery(env);
  assert.equal(gallery.total, 1);
  assert.equal(gallery.items[0].id, pending.sticker.id);
  assert.ok(!('source' in gallery.items[0]));
  assert.ok(!('ocr_text' in gallery.items[0]));

  const rejected = await rejectSticker(env, pending.sticker.id);
  assert.equal(rejected.ok, true);
  assert.equal(rejected.sticker.status, 'rejected');
  assert.equal(rejected.sticker.r2_key, null);
  assert.equal(env.IMAGES.objects.size, 0);
  assert.equal(await countApproved(env), 0);
  assert.equal((await listGallery(env)).total, 0);
});

test('不相关图片不保存字节和 OCR；分类服务失败会释放占位记录', async () => {
  const env = createBaseEnv();
  const rejected = await ingestBytes(
    env,
    { bytes: fakePng(30), mime: 'image/png', source: 'qq_group' },
    { classify: classifyWith({ ...approvedAnalysis, is_rabbit: false, is_xiba_rabbit: false, ocr_text: '今天天气不错', description: '普通截图' }) },
  );
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.sticker.r2_key, null);
  assert.equal(rejected.sticker.tags, '[]');
  assert.equal(rejected.sticker.ocr_text, '');
  assert.equal(rejected.sticker.description, '');
  assert.equal(env.IMAGES.objects.size, 0);

  const failingBytes = fakePng(31);
  await assert.rejects(
    ingestBytes(env, { bytes: failingBytes, mime: 'image/png', source: 'qq_group' }, {
      classify: async () => {
        throw new Error('WORKERS_AI_FAILED');
      },
    }),
    /WORKERS_AI_FAILED/,
  );
  const rows = await env.DB.prepare('SELECT COUNT(*) AS count FROM stickers').first();
  assert.equal(Number(rows.count), 1);
  assert.equal(env.IMAGES.objects.size, 0);
});

test('今日西八同一天固定，图片删除后自动重选；公开图库支持搜索和分页', async () => {
  const env = createBaseEnv();
  const one = await ingestBytes(env, { bytes: fakePng(40), mime: 'image/png', source: 'web' }, { classify: classifyWith(approvedAnalysis) });
  const two = await ingestBytes(
    env,
    { bytes: fakePng(41), mime: 'image/png', source: 'web' },
    { classify: classifyWith({ ...approvedAnalysis, labels: ['震惊', '搞笑'] }) },
  );
  assert.equal(one.status, 'approved');
  assert.equal(two.status, 'approved');

  const first = await getDailySticker(env, '2026-12-29');
  const second = await getDailySticker(env, '2026-12-29');
  assert.ok(first);
  assert.equal(first.id, second.id);

  await deleteSticker(env, first.id);
  const replacement = await getDailySticker(env, '2026-12-29');
  assert.ok(replacement);
  assert.notEqual(replacement.id, first.id);

  const gallery = await listGallery(env, { page: 1, pageSize: 1 });
  assert.equal(gallery.total, 1);
  assert.equal(gallery.totalPages, 1);
  assert.equal(gallery.items.length, 1);
  assert.equal(gallery.items[0].id, replacement.id);

  const search = await listGallery(env, { q: '西八' });
  assert.equal(search.total, 1);
  assert.equal(search.items[0].id, replacement.id);
  const noMatch = await listGallery(env, { q: '不存在的标签' });
  assert.equal(noMatch.total, 0);
});

test('管理列表计数、事件去重与 SQL LIKE 转义', async () => {
  const env = createBaseEnv();
  await ingestBytes(env, { bytes: fakePng(50), mime: 'image/png', source: 'web' }, { classify: classifyWith(approvedAnalysis) });
  await ingestBytes(
    env,
    { bytes: fakePng(51), mime: 'image/png', source: 'web' },
    { classify: classifyWith({ ...approvedAnalysis, is_rabbit: false, is_xiba_rabbit: false, ocr_text: '普通图片' }) },
  );
  const admin = await listAdminStickers(env, { status: '' });
  assert.equal(admin.counts.approved, 1);
  assert.equal(admin.counts.rejected, 1);
  assert.equal(admin.counts.pending, 0);
  assert.equal(admin.total, 2);

  // 用户输入中的 % 不应变成通配符。
  const percent = await listGallery(env, { q: '%' });
  assert.equal(percent.total, 0);

  assert.equal(await markEventProcessed(env, 'event-1'), true);
  assert.equal(await markEventProcessed(env, 'event-1'), false);
});

test('AUTO_APPROVE=false 时模型通过也必须人工审核', async () => {
  const env = createBaseEnv();
  env.AUTO_APPROVE = 'false';
  const result = await ingestBytes(
    env,
    { bytes: fakePng(55), mime: 'image/png', source: 'qq_group' },
    { classify: classifyWith(approvedAnalysis) },
  );
  assert.equal(result.status, 'pending');
  assert.equal(result.sticker.reason, 'manual_review_required');
  assert.equal(await countApproved(env), 0);
  assert.equal((await approveSticker(env, result.sticker.id)).ok, true);
  assert.equal(await countApproved(env), 1);
});

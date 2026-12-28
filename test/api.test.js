import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest as galleryHandler } from '../functions/api/gallery.js';
import { onRequest as imageHandler } from '../functions/img/[id].js';
import { onRequest as adminHandler } from '../functions/api/admin/[[path]].js';
import { onRequestGet as healthHandler } from '../functions/health.js';
import { ingestBytes } from '../functions/_lib/store.js';
import { approvedAnalysis, createBaseEnv, fakePng } from './helpers/fake-env.js';

function authHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
}

async function adminRequest(env, path, init = {}) {
  const request = new Request(`https://xiba.example/api/admin/${path}`, init);
  return adminHandler({ request, env });
}

test('公开图库 API 只返回通过审核的内容，不泄露 OCR/来源', async () => {
  const env = createBaseEnv();
  const approved = await ingestBytes(
    env,
    { bytes: fakePng(90), mime: 'image/png', width: 10, height: 10, source: 'qq_group' },
    { classify: async () => approvedAnalysis },
  );
  const pending = await ingestBytes(
    env,
    { bytes: fakePng(91), mime: 'image/png', source: 'web' },
    { classify: async () => ({ ...approvedAnalysis, ocr_text: '可爱兔兔' }) },
  );
  assert.equal(approved.status, 'approved');
  assert.equal(pending.status, 'pending');

  const response = await galleryHandler({
    request: new Request('https://xiba.example/api/gallery'),
    env,
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.total, 1);
  assert.equal(data.items[0].id, approved.sticker.id);
  assert.equal(data.items[0].imageUrl, `/img/${approved.sticker.id}`);
  assert.deepEqual(data.items[0].tags.slice(0, 2), ['西八', '兔子']);
  assert.ok(!('ocrText' in data.items[0]));
  assert.ok(!('source' in data.items[0]));
  assert.ok(!('confidence' in data.items[0]));

  const post = await galleryHandler({
    request: new Request('https://xiba.example/api/gallery', { method: 'POST' }),
    env,
  });
  assert.equal(post.status, 405);
});

test('图片端点只允许已审核图片，返回不可变缓存头', async () => {
  const env = createBaseEnv();
  const approved = await ingestBytes(
    env,
    { bytes: fakePng(92), mime: 'image/png', source: 'web' },
    { classify: async () => approvedAnalysis },
  );
  const pending = await ingestBytes(
    env,
    { bytes: fakePng(93), mime: 'image/png', source: 'web' },
    { classify: async () => ({ ...approvedAnalysis, ocr_text: '可爱兔兔' }) },
  );

  const ok = await imageHandler({
    request: new Request(`https://xiba.example/img/${approved.sticker.id}`),
    env,
    params: { id: approved.sticker.id },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.match(ok.headers.get('cache-control'), /immutable/);
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), fakePng(92));

  const hidden = await imageHandler({
    request: new Request(`https://xiba.example/img/${pending.sticker.id}`),
    env,
    params: { id: pending.sticker.id },
  });
  assert.equal(hidden.status, 404);

  const invalid = await imageHandler({
    request: new Request('https://xiba.example/img/not-a-hash'),
    env,
    params: { id: 'not-a-hash' },
  });
  assert.equal(invalid.status, 404);
});

test('管理 API 鉴权、列表、待审核预览、通过/拒绝/删除', async () => {
  const env = createBaseEnv();
  const pending = await ingestBytes(
    env,
    { bytes: fakePng(94), mime: 'image/png', source: 'qq_group' },
    { classify: async () => ({ ...approvedAnalysis, ocr_text: '可爱兔兔' }) },
  );
  const id = pending.sticker.id;

  const unauthorized = await adminRequest(env, 'list');
  assert.equal(unauthorized.status, 401);

  const listRes = await adminRequest(env, 'list?status=pending', {
    headers: authHeaders(env.ADMIN_TOKEN),
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.total, 1);
  assert.equal(listData.counts.pending, 1);
  assert.equal(listData.items[0].id, id);
  assert.equal(listData.items[0].hasImage, true);
  assert.ok(listData.items[0].ocrText.includes('可爱兔兔'));

  const imageRes = await adminRequest(env, `image/${id}`, {
    headers: authHeaders(env.ADMIN_TOKEN),
  });
  assert.equal(imageRes.status, 200);
  assert.deepEqual(new Uint8Array(await imageRes.arrayBuffer()), fakePng(94));

  const imageUnauthorized = await adminRequest(env, `image/${id}`);
  assert.equal(imageUnauthorized.status, 401);

  const approveRes = await adminRequest(env, 'action', {
    method: 'POST',
    headers: authHeaders(env.ADMIN_TOKEN),
    body: JSON.stringify({ action: 'approve', id }),
  });
  assert.equal(approveRes.status, 200);
  const approvedData = await approveRes.json();
  assert.equal(approvedData.item.status, 'approved');
  assert.equal(approvedData.item.tags.length, 4); // 固定 西八/兔子 + 无语/暴躁

  const publicGallery = await galleryHandler({
    request: new Request('https://xiba.example/api/gallery'),
    env,
  });
  assert.equal((await publicGallery.json()).total, 1);

  const rejectRes = await adminRequest(env, 'action', {
    method: 'POST',
    headers: authHeaders(env.ADMIN_TOKEN),
    body: JSON.stringify({ action: 'reject', id }),
  });
  assert.equal(rejectRes.status, 200);
  const rejectedData = await rejectRes.json();
  assert.equal(rejectedData.item.status, 'rejected');
  assert.equal(rejectedData.item.hasImage, false);
  assert.equal(env.IMAGES.objects.size, 0);

  const deleteRes = await adminRequest(env, 'action', {
    method: 'POST',
    headers: authHeaders(env.ADMIN_TOKEN),
    body: JSON.stringify({ action: 'delete', id }),
  });
  assert.equal(deleteRes.status, 200);

  const missingRes = await adminRequest(env, 'action', {
    method: 'POST',
    headers: authHeaders(env.ADMIN_TOKEN),
    body: JSON.stringify({ action: 'approve', id }),
  });
  assert.equal(missingRes.status, 404);

  const badMethod = await adminRequest(env, 'list', {
    method: 'POST',
    headers: authHeaders(env.ADMIN_TOKEN),
    body: '{}',
  });
  assert.equal(badMethod.status, 405);

  const unknown = await adminRequest(env, 'nope', {
    headers: authHeaders(env.ADMIN_TOKEN),
  });
  assert.equal(unknown.status, 404);
});

test('health 只暴露配置开关，不泄露密钥', async () => {
  const env = createBaseEnv();
  env.AI = {};
  const response = healthHandler({ env });
  const text = await response.text();
  const data = JSON.parse(text);
  assert.equal(data.ok, true);
  assert.equal(data.configured.qq, true);
  assert.equal(data.configured.images, true);
  assert.equal(data.configured.imageBackend, 'r2');
  assert.equal(data.configured.workersAi, true);
  assert.ok(!text.includes(env.QQ_APP_SECRET));
  assert.ok(!text.includes(env.ADMIN_TOKEN));
});

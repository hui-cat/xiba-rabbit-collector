import test from 'node:test';
import assert from 'node:assert/strict';
import { getBlobStore } from '../functions/_lib/blob-store.js';
import { approvedAnalysis, createBaseEnv, fakePng, TestKV } from './helpers/fake-env.js';
import { approveSticker, ingestBytes, listGallery } from '../functions/_lib/store.js';
import { getGalleryQr } from '../functions/_lib/qr.js';

test('图片存储抽象：R2 优先，无 R2 时退回 KV', async () => {
  const bytes = fakePng(80);
  const r2Env = createBaseEnv();
  const r2Store = getBlobStore(r2Env);
  assert.equal(r2Store.backend, 'r2');
  await r2Store.put('a/b.png', bytes, 'image/png');
  assert.deepEqual(r2Store.getBytes ? await r2Store.getBytes('a/b.png') : null, bytes);
  assert.equal((await r2Store.head('a/b.png'))?.size, bytes.length);
  await r2Store.delete('a/b.png');
  assert.equal(await r2Store.getBytes('a/b.png'), null);

  const kv = new TestKV();
  const kvStore = getBlobStore({ IMAGE_KV: kv });
  assert.equal(kvStore.backend, 'kv');
  await kvStore.put('a/b.png', bytes, 'image/png');
  assert.deepEqual(await kvStore.getBytes('a/b.png'), bytes);
  assert.equal((await kvStore.head('a/b.png'))?.size, bytes.length);
  await kvStore.delete('a/b.png');
  assert.equal(await kvStore.getBytes('a/b.png'), null);
  assert.equal(getBlobStore({}), null);
});

test('仅绑定 KV 时也能完成收录、审核与二维码缓存', async () => {
  const env = createBaseEnv();
  delete env.IMAGES;
  env.IMAGE_KV = new TestKV();

  const result = await ingestBytes(
    env,
    { bytes: fakePng(81), mime: 'image/png', source: 'web' },
    { classify: async () => approvedAnalysis },
  );
  assert.equal(result.status, 'approved');
  assert.ok(result.sticker.r2_key);
  assert.ok(env.IMAGE_KV.keys.has(result.sticker.r2_key));
  assert.equal((await listGallery(env)).total, 1);

  // 模拟后续重新审核时从 KV 读取二进制。
  const qr = await getGalleryQr(env, 'https://xiba.example/gallery/', {
    fetchImpl: async () => new Response(fakePng(82), { headers: { 'content-type': 'image/png' } }),
  });
  assert.equal(qr.cached, false);
  const cached = await getGalleryQr(env, 'https://xiba.example/gallery/', {
    fetchImpl: async () => {
      throw new Error('should not fetch again');
    },
  });
  assert.equal(cached.cached, true);
  const cleared = await approveSticker(env, result.sticker.id);
  assert.equal(cleared.ok, true);
});

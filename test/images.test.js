import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafePublicImageUrl,
  extractImageAttachments,
  fetchImage,
  extensionForMime,
  imageDataUrl,
  sniffImage,
} from '../functions/_lib/images.js';
import { fakePng } from './helpers/fake-env.js';

test('按文件头识别 PNG/JPG/GIF/WebP，并拒绝伪装内容', () => {
  assert.equal(sniffImage(fakePng())?.mime, 'image/png');
  assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]))?.mime, 'image/jpeg');
  assert.equal(sniffImage(new TextEncoder().encode('GIF89a123456'))?.mime, 'image/gif');
  assert.equal(sniffImage(new TextEncoder().encode('RIFF1234WEBP'))?.mime, 'image/webp');
  assert.equal(sniffImage(new TextEncoder().encode('<html>not image</html>')), null);
  assert.equal(sniffImage(new Uint8Array([1, 2, 3])), null);
  assert.equal(extensionForMime('image/jpeg'), 'jpg');
  assert.ok(imageDataUrl(fakePng(), 'image/png').startsWith('data:image/png;base64,'));
});

test('提取群消息图片附件：支持根附件、嵌套元素、去重并忽略非图片', () => {
  const event = {
    attachments: [
      { url: 'https://example.test/a.png', content_type: 'image/png', width: 100, height: 120 },
      { url: 'https://example.test/file.pdf', content_type: 'file' },
    ],
    msg_elements: [
      {
        attachments: [
          { url: 'https://example.test/a.png', content_type: 'image/png' },
          { url: 'https://example.test/b.gif', content_type: 'image/gif' },
        ],
      },
      {
        msg_elements: [
          { attachments: [{ url: 'https://example.test/c.webp', content_type: 'image/webp' }] },
        ],
      },
    ],
  };
  const found = extractImageAttachments(event);
  assert.deepEqual(found.map((item) => item.url), [
    'https://example.test/a.png',
    'https://example.test/b.gif',
    'https://example.test/c.webp',
  ]);
  assert.equal(found[0].width, 100);
  assert.equal(found[0].height, 120);
});

test('下载图片时限制大小与类型', async () => {
  const png = fakePng(3);
  const okResponse = new Response(png, {
    headers: { 'content-type': 'image/png', 'content-length': String(png.length) },
  });
  const result = await fetchImage('https://example.test/a.png', {
    fetchImpl: async () => okResponse,
  });
  assert.equal(result.mime, 'image/png');
  assert.equal(result.size, png.length);

  const tooLargeResponse = new Response(png, { headers: { 'content-length': '99999999' } });
  await assert.rejects(
    fetchImage('https://example.test/a.png', { fetchImpl: async () => tooLargeResponse }),
    /IMAGE_TOO_LARGE/,
  );

  const wrongType = new Response('<html>nope</html>', { headers: { 'content-type': 'text/html' } });
  await assert.rejects(
    fetchImage('https://example.test/a.png', { fetchImpl: async () => wrongType }),
    /UNSUPPORTED_IMAGE_FORMAT/,
  );

  await assert.rejects(
    fetchImage('https://example.test/a.png', { fetchImpl: async () => new Response('', { status: 404 }) }),
    /IMAGE_HTTP_404/,
  );
});

test('管理端 URL 来源拦截本机与内网地址', () => {
  assert.doesNotThrow(() => assertSafePublicImageUrl('https://example.com/xiba.png'));
  for (const url of [
    'http://localhost/a.png',
    'http://127.0.0.1/a.png',
    'http://10.1.2.3/a.png',
    'http://172.16.0.1/a.png',
    'http://192.168.1.2/a.png',
    'http://[::1]/a.png',
    'file:///etc/passwd',
    'ftp://example.com/a.png',
    'https://user:pass@example.com/a.png',
  ]) {
    assert.throws(() => assertSafePublicImageUrl(url), /INVALID_URL|URL_TOO_LONG|URL_HAS_CREDENTIALS|PRIVATE_HOST_NOT_ALLOWED/, url);
  }
});

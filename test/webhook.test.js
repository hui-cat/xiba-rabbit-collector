import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/qq/webhook.js';
import { signText } from '../functions/_lib/qq-crypto.js';
import { bytesToHex } from '../functions/_lib/bytes.js';

const SECRET = 'DG5g3B4j9X2KOErG';

function contextFor(body, { secret = SECRET, signature, timestamp = '1725442341', op } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const headers = { 'content-type': 'application/json' };
  if (signature) headers['x-signature-ed25519'] = signature;
  if (signature && timestamp) headers['x-signature-timestamp'] = timestamp;
  if (op === 13) {
    // 平台验证请求可能不带签名；这里默认不签名。
  }
  const tasks = [];
  const request = new Request('https://xiba.example/qq/webhook', {
    method: 'POST',
    headers,
    body: raw,
  });
  return {
    tasks,
    context: {
      request,
      env: { QQ_APP_SECRET: secret },
      waitUntil(promise) {
        tasks.push(promise);
      },
    },
  };
}

test('回调地址验证返回值与官方示例一致', async () => {
  const payload = { op: 13, d: { plain_token: 'Arq0D5A61EgUu4OxUvOp', event_ts: '1725442341' } };
  const { context } = contextFor(payload, { op: 13 });
  const response = await onRequestPost(context);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.plain_token, payload.d.plain_token);
  assert.equal(
    data.signature,
    '87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706',
  );
});

test('普通事件需要有效 Ed25519 签名，返回 op 12 ACK', async () => {
  const body = JSON.stringify({
    id: 'event-1',
    op: 0,
    t: 'GROUP_ADD_ROBOT',
    s: 1,
    d: {},
  });
  const timestamp = '1725442341';
  const signature = bytesToHex(signText(SECRET, `${timestamp}${body}`));
  const { context, tasks } = contextFor(body, { signature, timestamp });
  const response = await onRequestPost(context);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { op: 12, d: 0 });
  await Promise.all(tasks);
});

test('缺失或错误的签名被拒绝', async () => {
  const body = JSON.stringify({ op: 0, t: 'GROUP_ADD_ROBOT', d: {} });
  const noSig = contextFor(body);
  assert.equal((await onRequestPost(noSig.context)).status, 401);

  const unsignedBad = contextFor(body, { signature: '00'.repeat(64), timestamp: '1725442341' });
  assert.equal((await onRequestPost(unsignedBad.context)).status, 401);

  const wrongSecret = contextFor(body, {
    signature: bytesToHex(signText('other-secret', `1725442341${body}`)),
    timestamp: '1725442341',
  });
  assert.equal((await onRequestPost(wrongSecret.context)).status, 401);
});

test('未配置或非法请求体返回明确错误', async () => {
  const missingSecret = contextFor({ op: 13, d: {} }, { secret: '' });
  assert.equal((await onRequestPost(missingSecret.context)).status, 500);

  const invalidJson = contextFor('{not-json');
  assert.equal((await onRequestPost(invalidJson.context)).status, 400);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildValidationResponse,
  publicKeyFromSecret,
  signText,
  verifyCallback,
  verifyTextSignature,
} from '../functions/_lib/qq-crypto.js';
import { bytesToHex } from '../functions/_lib/bytes.js';

test('官方回调验证示例：签名结果逐字节匹配', () => {
  const secret = 'DG5g3B4j9X2KOErG';
  const response = buildValidationResponse(secret, 'Arq0D5A61EgUu4OxUvOp', '1725442341');
  assert.equal(
    response.signature,
    '87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706',
  );
  assert.equal(response.plain_token, 'Arq0D5A61EgUu4OxUvOp');
});

test('回调事件签名可验证，篡改 Body 或 secret 会失败', () => {
  const secret = 'DG5g3B4j9X2KOErG';
  const timestamp = '1725442341';
  const body = '{"op":0,"d":{},"t":"GROUP_MESSAGE_CREATE"}';
  const signature = bytesToHex(signText(secret, `${timestamp}${body}`));

  assert.equal(verifyCallback(secret, timestamp, body, signature), true);
  assert.equal(verifyCallback(secret, timestamp, `${body} `, signature), false);
  assert.equal(verifyCallback('different-secret', timestamp, body, signature), false);
  assert.equal(verifyCallback(secret, '', body, signature), false);
  assert.equal(verifyTextSignature(secret, `${timestamp}${body}`, '00'), false);
});

test('seed 补齐和密钥派生满足 QQ 文档规定', () => {
  const pub = publicKeyFromSecret('naOC0ocQE3shWLAfffVLB1rhYPG7');
  assert.equal(pub.length, 32);
  assert.throws(() => publicKeyFromSecret(''), /not configured/i);
});

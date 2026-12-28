import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex, hexToBytes, utf8 } from './bytes.js';

/**
 * QQ 官方文档规定：把 Bot Secret 按“循环翻倍直到至少 32 字节”的方式补齐，
 * 取前 32 字节作为 Ed25519 私钥 seed。
 */
export function secretSeed(secret) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('QQ_APP_SECRET is not configured');
  }
  let seed = secret;
  while (seed.length < 32) seed += seed;
  return utf8(seed.slice(0, 32));
}

export function publicKeyFromSecret(secret) {
  return ed25519.getPublicKey(secretSeed(secret));
}

export function signText(secret, text) {
  return ed25519.sign(utf8(text), secretSeed(secret));
}

export function verifyTextSignature(secret, text, signatureHex) {
  try {
    const signature = hexToBytes(signatureHex);
    if (signature.length !== 64) return false;
    return ed25519.verify(signature, utf8(text), publicKeyFromSecret(secret));
  } catch {
    return false;
  }
}

/**
 * 回调地址验证（op=13）。返回 QQ 开放平台要求的 plain_token + signature。
 */
export function buildValidationResponse(secret, plainToken, eventTs) {
  const message = `${eventTs}${plainToken}`;
  return {
    plain_token: plainToken,
    signature: bytesToHex(signText(secret, message)),
  };
}

/**
 * 普通事件验签：签名字符串 = X-Signature-Timestamp + 原始 HTTP Body。
 */
export function verifyCallback(secret, timestamp, rawBody, signatureHex) {
  if (!timestamp || !signatureHex) return false;
  return verifyTextSignature(secret, `${timestamp}${rawBody}`, signatureHex);
}

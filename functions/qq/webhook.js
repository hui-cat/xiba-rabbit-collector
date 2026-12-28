import { buildValidationResponse, verifyCallback } from '../_lib/qq-crypto.js';
import { handleEvent } from '../_lib/events.js';
import { json } from '../_lib/http.js';

const MAX_BODY_CHARS = 1_000_000;

function logTag(error) {
  if (typeof error?.code === 'string' || typeof error?.code === 'number') return String(error.code);
  if (typeof error?.message === 'string' && /^[A-Za-z0-9_]+$/.test(error.message)) return error.message;
  return error?.name || 'error';
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.QQ_APP_SECRET) {
    return json({ error: 'qq_not_configured' }, 500);
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_CHARS) return json({ error: 'payload_too_large' }, 413);

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  if (!payload || typeof payload !== 'object') return json({ error: 'invalid_payload' }, 400);

  const signature = request.headers.get('x-signature-ed25519') || '';
  const timestamp = request.headers.get('x-signature-timestamp') || '';

  // 回调地址验证（op=13）。如果平台带了签名，仍然验签；平台文档中的验证示例可不带签名。
  if (Number(payload.op) === 13) {
    if (signature && timestamp && !verifyCallback(env.QQ_APP_SECRET, timestamp, rawBody, signature)) {
      return json({ error: 'invalid_signature' }, 401);
    }
    const plainToken = payload.d?.plain_token;
    const eventTs = payload.d?.event_ts;
    if (!plainToken || !eventTs) return json({ error: 'invalid_validation_payload' }, 400);
    return json(buildValidationResponse(env.QQ_APP_SECRET, String(plainToken), String(eventTs)));
  }

  if (!signature || !timestamp || !verifyCallback(env.QQ_APP_SECRET, timestamp, rawBody, signature)) {
    return json({ error: 'invalid_signature' }, 401);
  }

  if (Number(payload.op) === 0 && payload.t && payload.d) {
    const origin = new URL(request.url).origin;
    const task = handleEvent(env, payload, { origin }).catch((error) => {
      console.warn('[xiba] event_processing_failed', logTag(error));
    });
    if (typeof context.waitUntil === 'function') context.waitUntil(task);
    else await task;
  }

  return json({ op: 12, d: 0 });
}

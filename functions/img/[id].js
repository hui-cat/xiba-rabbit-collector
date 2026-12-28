import { json, methodNotAllowed } from '../_lib/http.js';
import { getBlobStore } from '../_lib/blob-store.js';

const ID_PATTERN = /^[a-f0-9]{64}$/;

async function handleGet(context) {
  const { env, params } = context;
  const id = params?.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return json({ error: 'not_found' }, 404);
  if (!env.DB || !getBlobStore(env)) return json({ error: 'storage_not_configured' }, 503);

  let row;
  try {
    row = await env.DB.prepare(
      "SELECT id, r2_key, mime FROM stickers WHERE id = ? AND status = 'approved'",
    ).bind(id).first();
  } catch {
    return json({ error: 'storage_unavailable' }, 500);
  }
  if (!row?.r2_key) return json({ error: 'not_found' }, 404);

  const bytes = await getBlobStore(env).getBytes(row.r2_key);
  if (!bytes) return json({ error: 'not_found' }, 404);

  return new Response(bytes, {
    headers: {
      'content-type': row.mime || 'application/octet-stream',
      'content-length': String(bytes.length),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline',
    },
  });
}

export function onRequest(context) {
  return context.request.method === 'GET'
    ? handleGet(context)
    : methodNotAllowed('GET');
}

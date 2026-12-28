import {
  json,
  methodNotAllowed,
  requireAdmin,
  safeErrorCode,
} from '../../_lib/http.js';
import { getBlobStore } from '../../_lib/blob-store.js';
import {
  assertSafePublicImageUrl,
  fetchImage,
} from '../../_lib/images.js';
import { getGalleryQr } from '../../_lib/qr.js';
import {
  approveSticker,
  deleteSticker,
  ingestBytes,
  listAdminStickers,
  parseTags,
  reclassifySticker,
  rejectSticker,
} from '../../_lib/store.js';

const ID_PATTERN = /^[a-f0-9]{64}$/;

function adminPath(request) {
  const url = new URL(request.url);
  const prefix = '/api/admin/';
  if (!url.pathname.startsWith(prefix)) return '';
  return url.pathname.slice(prefix.length).replace(/\/+$/, '');
}

function adminItem(row) {
  return {
    id: row.id,
    status: row.status,
    mime: row.mime,
    width: row.width ?? null,
    height: row.height ?? null,
    size: row.size ?? 0,
    tags: parseTags(row.tags),
    description: row.description || '',
    ocrText: row.ocr_text || '',
    confidence: Number(row.confidence || 0),
    source: row.source || '',
    reason: row.reason || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    approvedAt: row.approved_at,
    hasImage: Boolean(row.r2_key) && row.status !== 'rejected',
  };
}

async function handleList(request, env) {
  const url = new URL(request.url);
  const result = await listAdminStickers(env, {
    status: url.searchParams.get('status') || '',
    q: url.searchParams.get('q') || '',
    page: url.searchParams.get('page'),
    pageSize: url.searchParams.get('pageSize'),
  });
  return json({
    items: result.items.map(adminItem),
    page: result.page,
    pageSize: result.pageSize,
    total: result.total,
    totalPages: result.totalPages,
    counts: result.counts,
  });
}

async function handleImage(env, id) {
  if (!ID_PATTERN.test(id)) return json({ error: 'not_found' }, 404);
  const row = await env.DB.prepare('SELECT r2_key, mime FROM stickers WHERE id = ?').bind(id).first();
  if (!row?.r2_key) return json({ error: 'not_found' }, 404);
  const bytes = await getBlobStore(env)?.getBytes(row.r2_key);
  if (!bytes) return json({ error: 'not_found' }, 404);
  return new Response(bytes, {
    headers: {
      'content-type': row.mime || 'application/octet-stream',
      'content-length': String(bytes.length),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function errorResponseForAction(result) {
  if (result.error === 'not_found') return json({ error: 'not_found' }, 404);
  if (result.error === 'image_missing') return json({ error: 'image_missing' }, 409);
  return json({ error: result.error || 'action_failed' }, 400);
}

async function handleAction(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const action = String(body?.action || '');
  const id = String(body?.id || '');
  if (!ID_PATTERN.test(id)) return json({ error: 'invalid_id' }, 400);

  let result;
  try {
    if (action === 'approve') result = await approveSticker(env, id);
    else if (action === 'reject') result = await rejectSticker(env, id);
    else if (action === 'delete') result = await deleteSticker(env, id);
    else if (action === 'reclassify') result = await reclassifySticker(env, id);
    else return json({ error: 'unknown_action' }, 400);
  } catch (error) {
    console.warn('[xiba] admin_action_failed', safeErrorCode(error, 'action_error'));
    return json({ error: safeErrorCode(error, 'action_error') }, 502);
  }

  if (!result.ok) return errorResponseForAction(result);
  return json({ ok: true, item: result.sticker ? adminItem(result.sticker) : null });
}

async function handleIngest(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const url = String(body?.url || '').trim();
  if (!url) return json({ error: 'url_required' }, 400);

  let safeUrl;
  try {
    safeUrl = assertSafePublicImageUrl(url);
  } catch (error) {
    return json({ error: error.message || 'invalid_url' }, 400);
  }
  if (!getBlobStore(env)) return json({ error: 'images_not_configured' }, 503);

  try {
    const image = await fetchImage(safeUrl.toString());
    const result = await ingestBytes(env, {
      bytes: image.bytes,
      mime: image.mime,
      width: null,
      height: null,
      source: 'web',
    });
    const sticker = result.sticker;
    return json({
      ok: true,
      status: result.status,
      duplicate: Boolean(result.duplicate),
      id: sticker?.id || null,
      stickerStatus: sticker?.status || null,
    });
  } catch (error) {
    console.warn('[xiba] admin_ingest_failed', safeErrorCode(error, 'ingest_failed'));
    const code = safeErrorCode(error, 'ingest_failed');
    const status = code.startsWith('IMAGE_') || code === 'UNSUPPORTED_IMAGE_FORMAT' || code.startsWith('INVALID_URL') || code === 'URL_TOO_LONG' || code === 'PRIVATE_HOST_NOT_ALLOWED' ? 400 : 502;
    return json({ error: code }, status);
  }
}

async function handleRefreshQr(request, env) {
  const base = String(env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/+$/, '');
  const galleryUrl = `${base}/gallery/`;
  try {
    const qr = await getGalleryQr(env, galleryUrl, { forceRefresh: true });
    return json({ ok: true, galleryUrl, bytes: qr.bytes.length, cached: qr.cached });
  } catch (error) {
    console.warn('[xiba] admin_qr_failed', safeErrorCode(error, 'qr_failed'));
    return json({ error: safeErrorCode(error, 'qr_failed') }, 502);
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  const authError = requireAdmin(request, env);
  if (authError) return authError;
  if (!env.DB) return json({ error: 'db_not_configured' }, 503);

  const path = adminPath(request);
  const method = request.method.toUpperCase();
  try {
    if (path === 'list') {
      if (method !== 'GET') return methodNotAllowed('GET');
      return await handleList(request, env);
    }
    if (path.startsWith('image/')) {
      if (method !== 'GET') return methodNotAllowed('GET');
      return await handleImage(env, path.slice('image/'.length));
    }
    if (path === 'action') {
      if (method !== 'POST') return methodNotAllowed('POST');
      return await handleAction(request, env);
    }
    if (path === 'ingest') {
      if (method !== 'POST') return methodNotAllowed('POST');
      return await handleIngest(request, env);
    }
    if (path === 'refresh-qr') {
      if (method !== 'POST') return methodNotAllowed('POST');
      return await handleRefreshQr(request, env);
    }
    return json({ error: 'not_found' }, 404);
  } catch (error) {
    console.error('[xiba] admin_request_failed', safeErrorCode(error, 'admin_failed'));
    return json({ error: safeErrorCode(error, 'admin_failed') }, 500);
  }
}

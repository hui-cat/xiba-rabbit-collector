import { json, methodNotAllowed } from '../_lib/http.js';
import { listGallery, parseTags } from '../_lib/store.js';

function publicItem(row) {
  return {
    id: row.id,
    tags: parseTags(row.tags),
    description: row.description || '',
    mime: row.mime,
    width: row.width ?? null,
    height: row.height ?? null,
    imageUrl: `/img/${row.id}`,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
  };
}

async function handleGet(context) {
  const { request, env } = context;
  if (!env.DB) return json({ error: 'db_not_configured' }, 503);
  const url = new URL(request.url);
  try {
    const result = await listGallery(env, {
      page: url.searchParams.get('page'),
      pageSize: url.searchParams.get('pageSize'),
      q: url.searchParams.get('q') || '',
    });
    return json({
      items: result.items.map(publicItem),
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
      totalPages: result.totalPages,
      query: result.query,
    });
  } catch (error) {
    console.error('[xiba] gallery_api_failed', error?.name || 'error');
    return json({ error: 'gallery_unavailable' }, 500);
  }
}

export function onRequest(context) {
  return context.request.method === 'GET'
    ? handleGet(context)
    : methodNotAllowed('GET');
}

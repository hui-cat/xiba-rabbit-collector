import { safeEqual } from './bytes.js';

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function text(message, status = 200, extraHeaders = {}) {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function methodNotAllowed(allow = 'GET') {
  return json({ error: 'method_not_allowed' }, 405, { allow });
}

/**
 * 管理端接口使用 Authorization: Bearer <ADMIN_TOKEN>。
 * 如果 ADMIN_TOKEN 没有配置，管理接口默认关闭。
 */
export function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Bearer ')) return false;
  return safeEqual(header.slice('Bearer '.length).trim(), env.ADMIN_TOKEN);
}

export function requireAdmin(request, env) {
  if (!env.ADMIN_TOKEN) {
    return json({ error: 'admin_disabled', message: 'ADMIN_TOKEN 尚未配置' }, 503);
  }
  if (!isAdmin(request, env)) {
    return json({ error: 'unauthorized' }, 401);
  }
  return null;
}

export function bearerToken(request) {
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Bearer ')) return '';
  return header.slice('Bearer '.length).trim();
}

export function safeErrorCode(error, fallback = 'internal_error') {
  if (!error) return fallback;
  if (typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)) return error.code;
  if (typeof error.code === 'number') return String(error.code);
  if (typeof error.message === 'string' && /^[A-Z][A-Z0-9_]*$/.test(error.message)) return error.message;
  if (typeof error.name === 'string' && /^[A-Za-z0-9_]+$/.test(error.name)) return error.name;
  return fallback;
}

import { bytesToBase64 } from './bytes.js';

export const QQ_API_BASE = 'https://api.bot.qq.com';

export class QQApiError extends Error {
  constructor(code, message = '', status = 0) {
    super(message || `QQ API error ${code}`);
    this.name = 'QQApiError';
    this.code = code;
    this.status = status;
  }
}

const tokenMemory = new Map();

export function clearTokenCache() {
  tokenMemory.clear();
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function assertCredentials(env) {
  if (!env.QQ_APP_ID || !env.QQ_APP_SECRET) {
    throw new QQApiError('QQ_CREDENTIALS_MISSING', 'QQ_APP_ID / QQ_APP_SECRET 未配置');
  }
}

async function readJson(response) {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { message: raw.slice(0, 200) };
  }
}

/**
 * 获取 access_token。优先用实例内存缓存，其次 D1，再请求 QQ。
 * 返回的 token 在过期前 60 秒会视为过期。
 */
export async function getAccessToken(env, { fetchImpl = fetch, forceRefresh = false, now = Date.now() } = {}) {
  assertCredentials(env);
  const cacheKey = `access_token:${env.QQ_APP_ID}`;
  const cached = tokenMemory.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt - 60_000 > now) return cached.token;

  if (!forceRefresh && env.DB) {
    try {
      const row = await env.DB.prepare(
        'SELECT value, expires_at FROM kv_store WHERE key = ?',
      ).bind(cacheKey).first();
      if (row && Number(row.expires_at) - 60_000 > now) {
        tokenMemory.set(cacheKey, { token: row.value, expiresAt: Number(row.expires_at) });
        return row.value;
      }
    } catch {
      // 缓存读取失败不应阻断发消息。
    }
  }

  const base = env.QQ_API_BASE || QQ_API_BASE;
  let response;
  try {
    response = await fetchImpl(`${base}/app/getAppAccessToken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: env.QQ_APP_ID, clientSecret: env.QQ_APP_SECRET }),
      signal: timeoutSignal(10000),
    });
  } catch (error) {
    throw new QQApiError('QQ_TOKEN_NETWORK', error instanceof Error ? error.message : 'token request failed');
  }
  const data = await readJson(response);
  if (!response.ok || !data.access_token) {
    throw new QQApiError(data.code || data.err_code || `QQ_TOKEN_HTTP_${response.status}`, data.message || '获取 access_token 失败', response.status);
  }

  const expiresIn = Number(data.expires_in);
  const ttlSeconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 7200;
  const expiresAt = now + ttlSeconds * 1000;
  tokenMemory.set(cacheKey, { token: data.access_token, expiresAt });

  if (env.DB) {
    try {
      await env.DB.prepare(
        `INSERT INTO kv_store (key, value, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
      ).bind(cacheKey, data.access_token, expiresAt).run();
    } catch {
      // 缓存写入失败不影响本次使用。
    }
  }
  return data.access_token;
}

async function qqRequest(env, path, { method = 'POST', body, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  assertCredentials(env);
  let token = await getAccessToken(env, { fetchImpl });
  const base = env.QQ_API_BASE || QQ_API_BASE;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          authorization: `QQBot ${token}`,
          'content-type': 'application/json; charset=utf-8',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: timeoutSignal(timeoutMs),
      });
    } catch (error) {
      throw new QQApiError('QQ_NETWORK', error instanceof Error ? error.message : 'QQ API network error');
    }
    const data = await readJson(response);
    const code = data.err_code ?? data.code;
    if (Number(code) === 40011027 && attempt === 0) {
      token = await getAccessToken(env, { fetchImpl, forceRefresh: true });
      continue;
    }
    if (!response.ok || (code !== undefined && Number(code) !== 0)) {
      throw new QQApiError(code || `QQ_HTTP_${response.status}`, data.message || '', response.status);
    }
    return data;
  }
  throw new QQApiError('QQ_RETRY_EXHAUSTED');
}

export function isUrlNotAllowedError(error) {
  if (!(error instanceof QQApiError)) return false;
  return ['40054010', '40034103', '40034028'].includes(String(error.code));
}

export async function sendGroupText(env, { groupOpenid, content, msgId, msgSeq }, options = {}) {
  if (!groupOpenid || !content || !msgId) {
    throw new QQApiError('INVALID_SEND_ARGUMENTS', '发送文本需要 groupOpenid、content、msgId');
  }
  return qqRequest(env, `/v2/groups/${encodeURIComponent(groupOpenid)}/messages`, {
    ...options,
    method: 'POST',
    body: {
      msg_type: 0,
      content,
      msg_id: msgId,
      msg_seq: msgSeq,
    },
  });
}

/**
 * 上传图片到群聊，返回 file_info。小图直接二进制直传（base64），
 * 群接口上传的文件只能用于同群发送。
 */
export async function uploadGroupImage(env, { groupOpenid, bytes, mime, fileName }, options = {}) {
  if (!groupOpenid || !bytes || !mime || !fileName) {
    throw new QQApiError('INVALID_UPLOAD_ARGUMENTS', '上传图片需要 groupOpenid、bytes、mime、fileName');
  }
  const data = await qqRequest(env, `/v2/groups/${encodeURIComponent(groupOpenid)}/files`, {
    ...options,
    method: 'POST',
    timeoutMs: 20000,
    body: {
      file_type: 1,
      file_name: fileName,
      file_data: bytesToBase64(bytes),
      srv_send_msg: false,
    },
  });
  if (!data.file_info) throw new QQApiError('QQ_FILE_INFO_MISSING', '上传接口未返回 file_info');
  return String(data.file_info);
}

export async function sendGroupMedia(env, { groupOpenid, fileInfo, msgId, msgSeq }, options = {}) {
  if (!groupOpenid || !fileInfo || !msgId) {
    throw new QQApiError('INVALID_SEND_ARGUMENTS', '发送图片需要 groupOpenid、fileInfo、msgId');
  }
  return qqRequest(env, `/v2/groups/${encodeURIComponent(groupOpenid)}/messages`, {
    ...options,
    method: 'POST',
    body: {
      msg_type: 7,
      media: { file_info: fileInfo },
      msg_id: msgId,
      msg_seq: msgSeq,
    },
  });
}

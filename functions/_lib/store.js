import { bytesToHex } from './bytes.js';
import { getBlobStore } from './blob-store.js';
import { buildTags, classifyImage, evaluateAnalysis } from './classify.js';
import { extensionForMime, MAX_IMAGE_BYTES } from './images.js';

export const STICKER_STATUSES = ['processing', 'pending', 'approved', 'rejected'];

export function nowIso(now = new Date()) {
  return (now instanceof Date ? now : new Date(now)).toISOString();
}

/**
 * “今日”按中国标准时间计算，避免 UTC 零点与北京时间错位。
 */
export function shanghaiDate(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function parseTags(value) {
  if (Array.isArray(value)) return value.filter((tag) => typeof tag === 'string');
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((tag) => typeof tag === 'string') : [];
  } catch {
    return [];
  }
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

export async function getStickerById(env, id) {
  if (!id) return null;
  return env.DB.prepare('SELECT * FROM stickers WHERE id = ?').bind(id).first();
}

/**
 * 先用 hash 占位，防止同一张图片并发重复调用 AI。
 * @returns {Promise<boolean>} true 表示本次成功占位
 */
export async function claimSticker(env, input) {
  const now = nowIso();
  const result = await env.DB.prepare(
    `INSERT OR IGNORE INTO stickers
      (id, hash, r2_key, mime, width, height, size, status, tags, ocr_text, description, confidence, source, reason, created_at, updated_at, approved_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, 'processing', '[]', '', '', 0, ?, '', ?, ?, NULL)`,
  ).bind(
    input.id,
    input.hash,
    input.mime,
    Number.isFinite(input.width) ? input.width : null,
    Number.isFinite(input.height) ? input.height : null,
    input.size,
    input.source,
    now,
    now,
  ).run();
  return Number(result?.meta?.changes ?? 0) > 0;
}

/**
 * 核心收录流程：下载后的图片字节 -> 去重 -> 视觉分类 -> 领域规则 -> R2 + D1。
 * 被拒绝的图片不保存字节，也不保存 OCR/描述等可能含隐私的内容，只留 hash 去重记录。
 */
export async function ingestBytes(env, input, deps = {}) {
  const bytes = input.bytes;
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('EMPTY_IMAGE');
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('IMAGE_TOO_LARGE');
  if (!input.mime) throw new Error('MISSING_MIME');

  const hash = await sha256Hex(bytes);
  const claimed = await claimSticker(env, {
    id: hash,
    hash,
    mime: input.mime,
    width: input.width,
    height: input.height,
    size: bytes.length,
    source: input.source || 'admin',
  });

  if (!claimed) {
    return { status: 'duplicate', duplicate: true, sticker: await getStickerById(env, hash) };
  }

  const classify = deps.classify || classifyImage;
  let r2Key = null;
  let imageStored = false;
  let finalized = false;

  try {
    const analysis = await classify(env, { bytes, mime: input.mime });
    const decision = applyReviewPolicy(env, evaluateAnalysis(analysis));
    const tags = decision.status === 'rejected' ? [] : buildTags(analysis);
    const keepImage = decision.status !== 'rejected';
    const keepMetadata = decision.status !== 'rejected';
    const timestamp = nowIso(deps.now ?? new Date());
    const blobs = getBlobStore(env);

    if (keepImage) {
      if (!blobs) throw new Error('BLOB_BINDING_MISSING');
      r2Key = `memes/${hash}.${extensionForMime(input.mime)}`;
      await blobs.put(r2Key, bytes, input.mime);
      imageStored = true;
    }

    await env.DB.prepare(
      `UPDATE stickers SET
        r2_key = ?, tags = ?, ocr_text = ?, description = ?, confidence = ?,
        status = ?, reason = ?, updated_at = ?, approved_at = ?
       WHERE id = ?`,
    ).bind(
      r2Key,
      JSON.stringify(tags),
      keepMetadata ? (analysis.ocr_text || '') : '',
      keepMetadata ? (analysis.description || '') : '',
      Number.isFinite(analysis.confidence) ? analysis.confidence : 0,
      decision.status,
      decision.reason,
      timestamp,
      decision.status === 'approved' ? timestamp : null,
      hash,
    ).run();
    finalized = true;

    return {
      status: decision.status,
      duplicate: false,
      reason: decision.reason,
      sticker: await getStickerById(env, hash),
      analysis: keepMetadata ? analysis : null,
    };
  } catch (error) {
    if (!finalized) {
      const blobs = getBlobStore(env);
      if (imageStored && r2Key && blobs) {
        try {
          await blobs.delete(r2Key);
        } catch {
          // 清理失败不覆盖原始错误。
        }
      }
      try {
        await env.DB.prepare("DELETE FROM stickers WHERE id = ? AND status = 'processing'").bind(hash).run();
      } catch {
        // 保留 processing 记录比丢失原错误更容易排查；这里忽略清理错误。
      }
    }
    throw error;
  }
}

export async function getRandomApprovedSticker(env) {
  return env.DB.prepare(
    "SELECT * FROM stickers WHERE status = 'approved' ORDER BY RANDOM() LIMIT 1",
  ).first();
}

/**
 * 每个自然日第一次调用时随机选定一张；整天返回同一张。
 * 如果当天选中的图后来被删除/拒绝，会自动重新选。
 */
export async function getDailySticker(env, date = shanghaiDate()) {
  const existing = await env.DB.prepare(
    `SELECT s.* FROM daily d
     JOIN stickers s ON s.id = d.sticker_id
     WHERE d.date = ? AND s.status = 'approved'`,
  ).bind(date).first();
  if (existing) return existing;

  const picked = await getRandomApprovedSticker(env);
  if (!picked) return null;

  await env.DB.prepare(
    `INSERT INTO daily (date, sticker_id, created_at) VALUES (?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET sticker_id = excluded.sticker_id, created_at = excluded.created_at`,
  ).bind(date, picked.id, nowIso()).run();
  return picked;
}

export async function countApproved(env) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM stickers WHERE status = 'approved'",
  ).first();
  return Number(row?.count ?? 0);
}

export async function listGallery(env, { page = 1, pageSize = 24, q = '' } = {}) {
  const safePage = clampInt(page, 1, 100000, 1);
  const safeSize = clampInt(pageSize, 1, 60, 24);
  const query = String(q || '').trim().slice(0, 60);
  const where = ["status = 'approved'"];
  const params = [];

  if (query) {
    const like = `%${escapeLike(query)}%`;
    where.push("(tags LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }

  const whereSql = where.join(' AND ');
  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM stickers WHERE ${whereSql}`,
  ).bind(...params).first();
  const total = Number(countRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const currentPage = Math.min(safePage, totalPages);
  const offset = (currentPage - 1) * safeSize;

  const result = await env.DB.prepare(
    `SELECT id, tags, description, mime, width, height, size, created_at, approved_at
     FROM stickers WHERE ${whereSql}
     ORDER BY approved_at DESC, created_at DESC, id DESC
     LIMIT ? OFFSET ?`,
  ).bind(...params, safeSize, offset).all();

  return {
    items: result.results || [],
    page: currentPage,
    pageSize: safeSize,
    total,
    totalPages,
    query,
  };
}

export async function listAdminStickers(env, { status = '', q = '', page = 1, pageSize = 24 } = {}) {
  const safePage = clampInt(page, 1, 100000, 1);
  const safeSize = clampInt(pageSize, 1, 60, 24);
  const query = String(q || '').trim().slice(0, 60);
  const safeStatus = STICKER_STATUSES.includes(status) ? status : '';
  const where = ['1 = 1'];
  const params = [];

  if (safeStatus) {
    where.push('status = ?');
    params.push(safeStatus);
  }
  if (query) {
    const like = `%${escapeLike(query)}%`;
    where.push("(hash LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR ocr_text LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like);
  }
  const whereSql = where.join(' AND ');

  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM stickers WHERE ${whereSql}`,
  ).bind(...params).first();
  const total = Number(countRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const currentPage = Math.min(safePage, totalPages);
  const offset = (currentPage - 1) * safeSize;

  const result = await env.DB.prepare(
    `SELECT id, hash, r2_key, mime, width, height, size, status, tags, ocr_text, description,
            confidence, source, reason, created_at, updated_at, approved_at
     FROM stickers WHERE ${whereSql}
     ORDER BY created_at DESC, id DESC
     LIMIT ? OFFSET ?`,
  ).bind(...params, safeSize, offset).all();

  const countsResult = await env.DB.prepare(
    'SELECT status, COUNT(*) AS count FROM stickers GROUP BY status',
  ).all();
  const counts = Object.fromEntries(STICKER_STATUSES.map((item) => [item, 0]));
  for (const row of countsResult.results || []) {
    if (row.status in counts) counts[row.status] = Number(row.count ?? 0);
  }

  return {
    items: result.results || [],
    page: currentPage,
    pageSize: safeSize,
    total,
    totalPages,
    counts,
  };
}

export async function approveSticker(env, id) {
  const row = await getStickerById(env, id);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.status === 'approved') return { ok: true, sticker: row };
  const blobs = getBlobStore(env);
  if (!row.r2_key || !blobs) return { ok: false, error: 'image_missing' };
  const object = await blobs.head(row.r2_key);
  if (!object) return { ok: false, error: 'image_missing' };

  const now = nowIso();
  await env.DB.prepare(
    "UPDATE stickers SET status = 'approved', reason = 'manual_approved', approved_at = ?, updated_at = ? WHERE id = ?",
  ).bind(now, now, id).run();
  return { ok: true, sticker: await getStickerById(env, id) };
}

export async function rejectSticker(env, id) {
  const row = await getStickerById(env, id);
  if (!row) return { ok: false, error: 'not_found' };
  const blobs = getBlobStore(env);
  if (row.r2_key && blobs) {
    try {
      await blobs.delete(row.r2_key);
    } catch {
      // 图片删除失败时不阻塞状态更新；管理页会提示仍可能被保留。
    }
  }
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE stickers SET status = 'rejected', reason = 'manual_rejected', r2_key = NULL, tags = '[]', ocr_text = '', description = '', approved_at = NULL, updated_at = ? WHERE id = ?",
    ).bind(now, id),
    env.DB.prepare('DELETE FROM daily WHERE sticker_id = ?').bind(id),
  ]);
  return { ok: true, sticker: await getStickerById(env, id) };
}

export async function deleteSticker(env, id) {
  const row = await getStickerById(env, id);
  if (!row) return { ok: false, error: 'not_found' };
  const blobs = getBlobStore(env);
  if (row.r2_key && blobs) {
    try {
      await blobs.delete(row.r2_key);
    } catch {
      // 见上：状态清理优先。
    }
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM daily WHERE sticker_id = ?').bind(id),
    env.DB.prepare('DELETE FROM stickers WHERE id = ?').bind(id),
  ]);
  return { ok: true };
}

export async function reclassifySticker(env, id, deps = {}) {
  const row = await getStickerById(env, id);
  if (!row) return { ok: false, error: 'not_found' };
  const blobs = getBlobStore(env);
  if (!row.r2_key || !blobs) return { ok: false, error: 'image_missing' };
  const bytes = await blobs.getBytes(row.r2_key);
  if (!bytes) return { ok: false, error: 'image_missing' };
  const analysis = await (deps.classify || classifyImage)(env, { bytes, mime: row.mime });
  const decision = applyReviewPolicy(env, evaluateAnalysis(analysis));
  const tags = decision.status === 'rejected' ? [] : buildTags(analysis);
  const keep = decision.status !== 'rejected';
  const now = nowIso();

  if (!keep) {
    try {
      await blobs.delete(row.r2_key);
    } catch {
      // ignore cleanup failure
    }
  }

  await env.DB.prepare(
    `UPDATE stickers SET
      status = ?, reason = ?, tags = ?, ocr_text = ?, description = ?, confidence = ?,
      r2_key = ?, approved_at = ?, updated_at = ?
     WHERE id = ?`,
  ).bind(
    decision.status,
    decision.reason,
    JSON.stringify(tags),
    keep ? (analysis.ocr_text || '') : '',
    keep ? (analysis.description || '') : '',
    Number.isFinite(analysis.confidence) ? analysis.confidence : 0,
    keep ? row.r2_key : null,
    decision.status === 'approved' ? now : null,
    now,
    id,
  ).run();
  if (!keep) {
    await env.DB.prepare('DELETE FROM daily WHERE sticker_id = ?').bind(id).run();
  }
  return { ok: true, sticker: await getStickerById(env, id), reason: decision.reason };
}

export async function markEventProcessed(env, eventId) {
  if (!eventId) return true;
  const result = await env.DB.prepare(
    'INSERT OR IGNORE INTO processed_events (id, created_at) VALUES (?, ?)',
  ).bind(String(eventId), nowIso()).run();
  return Number(result?.meta?.changes ?? 0) > 0;
}

/**
 * 开启审核门禁后，即使模型判定通过也只进入待审核，必须由管理员手动通过。
 */
function applyReviewPolicy(env, decision) {
  if (
    decision.status === 'approved' &&
    String(env.AUTO_APPROVE ?? 'true').trim().toLowerCase() === 'false'
  ) {
    return { ...decision, status: 'pending', reason: 'manual_review_required' };
  }
  return decision;
}

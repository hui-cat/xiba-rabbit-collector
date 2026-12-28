import { parseCommand, handleCommand } from './commands.js';
import {
  MAX_IMAGES_PER_MESSAGE,
  extractImageAttachments,
  fetchImage,
} from './images.js';
import { ingestBytes, markEventProcessed } from './store.js';

const SUPPORTED_EVENTS = new Set(['GROUP_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE']);

function logTag(error) {
  if (typeof error?.code === 'string' || typeof error?.code === 'number') return String(error.code);
  if (typeof error?.message === 'string' && /^[A-Za-z0-9_]+$/.test(error.message)) return error.message;
  return error?.name || 'error';
}

export function autoCollectEnabled(env) {
  return String(env.AUTO_COLLECT ?? 'true').trim().toLowerCase() !== 'false';
}

export function groupCollectionAllowed(env, groupOpenid) {
  const allowlist = String(env.COLLECT_GROUP_ALLOWLIST || '')
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (allowlist.length === 0) return true;
  return allowlist.includes(groupOpenid);
}

async function collectGroupImages(env, event, options = {}) {
  const attachments = extractImageAttachments(event).slice(0, MAX_IMAGES_PER_MESSAGE);
  for (const attachment of attachments) {
    try {
      const image = await fetchImage(attachment.url, { fetchImpl: options.fetchImpl });
      await ingestBytes(env, {
        bytes: image.bytes,
        mime: image.mime,
        width: attachment.width,
        height: attachment.height,
        source: 'qq_group',
      }, {
        classify: options.classify,
        fetchImpl: options.fetchImpl,
        now: options.now,
      });
    } catch (error) {
      // 不记录附件 URL / 发送者 / 群号，避免日志泄露群内信息。
      console.warn('[xiba] group_image_skipped', logTag(error));
    }
  }
}

/**
 * 处理单条 webhook 事件。调用方应在 ACK 之后用 waitUntil 执行。
 */
export async function handleEvent(env, payload, options = {}) {
  const event = payload?.d;
  if (!event || !SUPPORTED_EVENTS.has(payload.t)) return;
  if (!event.group_openid) return;
  if (event.author?.bot === true) return;

  const command = parseCommand(event.content);
  if (command) {
    const dedupId = payload.id || event.id;
    if (dedupId) {
      const fresh = await markEventProcessed(env, dedupId);
      if (!fresh) return;
    }
    await handleCommand(env, event, command, options);
    return;
  }

  if (!autoCollectEnabled(env)) return;
  if (!groupCollectionAllowed(env, event.group_openid)) return;
  await collectGroupImages(env, event, options);
}

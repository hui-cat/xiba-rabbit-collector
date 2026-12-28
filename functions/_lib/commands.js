import { getBlobStore } from './blob-store.js';
import { extensionForMime } from './images.js';
import {
  isUrlNotAllowedError,
  sendGroupMedia,
  sendGroupText,
  uploadGroupImage,
} from './qq-api.js';
import { getGalleryQr } from './qr.js';
import {
  countApproved,
  getDailySticker,
  getRandomApprovedSticker,
  parseTags,
  shanghaiDate,
} from './store.js';

const EMPTY_LIBRARY_TEXT = '西八库还是空的，先往群里丢几张西八兔子表情包吧。';

/**
 * 支持：今日西八 / 随机西八 / 查看西八，可选前导 /，允许被 @ 或前后空白。
 */
export function parseCommand(content) {
  if (typeof content !== 'string') return null;
  const cleaned = content
    .replace(/<@!?[^>]+>/g, ' ')
    .replace(/\u00a0/g, ' ')
    .trim()
    .replace(/^\/+/, '')
    .trim();
  const match = cleaned.match(/^(今日西八|随机西八|查看西八)$/);
  return match ? match[1] : null;
}

export function dailyCaption(sticker) {
  let tags = parseTags(sticker?.tags);
  if (tags.length === 0) tags = ['西八', '兔子'];
  return `今日西八是：${tags.join('、')}`;
}

function galleryUrlFor(env, origin) {
  const base = String(env.PUBLIC_BASE_URL || origin || '').replace(/\/+$/, '');
  return base ? `${base}/gallery/` : '';
}

function safeLogTag(error) {
  if (typeof error?.code === 'string' || typeof error?.code === 'number') return String(error.code);
  if (typeof error?.message === 'string' && /^[A-Za-z0-9_]+$/.test(error.message)) return error.message;
  return error?.name || 'error';
}

async function readStickerBytes(env, sticker) {
  if (!sticker?.r2_key) return null;
  const blobs = getBlobStore(env);
  if (!blobs) return null;
  return blobs.getBytes(sticker.r2_key);
}

/**
 * 被动回复一张图 + 可选文字。先上传图片，上传成功后再发文字和图片消息。
 * 所有发送都带原消息 msg_id 与递增 msg_seq，避免平台去重误判。
 */
async function sendSticker(env, event, sticker, { caption = null, seq, fetchImpl, captionOnImageFailure = false } = {}) {
  const groupOpenid = event.group_openid;
  const msgId = event.id;
  const bytes = await readStickerBytes(env, sticker);
  let fileInfo = null;
  if (bytes) {
    try {
      fileInfo = await uploadGroupImage(
        env,
        {
          groupOpenid,
          bytes,
          mime: sticker.mime,
          fileName: `${sticker.id}.${extensionForMime(sticker.mime)}`,
        },
        { fetchImpl },
      );
    } catch (error) {
      console.warn('[xiba] image_upload_failed', safeLogTag(error));
    }
  }

  if (caption) {
    try {
      await sendGroupText(env, { groupOpenid, content: caption, msgId, msgSeq: seq() }, { fetchImpl });
    } catch (error) {
      console.warn('[xiba] caption_send_failed', safeLogTag(error));
      if (!captionOnImageFailure) return false;
    }
  }

  if (!fileInfo) return false;
  try {
    await sendGroupMedia(env, { groupOpenid, fileInfo, msgId, msgSeq: seq() }, { fetchImpl });
    return true;
  } catch (error) {
    console.warn('[xiba] media_send_failed', safeLogTag(error));
    return false;
  }
}

async function handleDaily(env, event, { seq, fetchImpl, now }) {
  const sticker = await getDailySticker(env, shanghaiDate(now));
  if (!sticker) {
    await sendGroupText(env, {
      groupOpenid: event.group_openid,
      content: EMPTY_LIBRARY_TEXT,
      msgId: event.id,
      msgSeq: seq(),
    }, { fetchImpl });
    return;
  }
  await sendSticker(env, event, sticker, {
    caption: dailyCaption(sticker),
    captionOnImageFailure: true,
    seq,
    fetchImpl,
  });
}

async function handleRandom(env, event, { seq, fetchImpl }) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const sticker = await getRandomApprovedSticker(env);
    if (!sticker) {
      await sendGroupText(env, {
        groupOpenid: event.group_openid,
        content: EMPTY_LIBRARY_TEXT,
        msgId: event.id,
        msgSeq: seq(),
      }, { fetchImpl });
      return;
    }
    const sent = await sendSticker(env, event, sticker, { seq, fetchImpl });
    if (sent) return;
  }
  await sendGroupText(env, {
    groupOpenid: event.group_openid,
    content: '这张西八暂时发不出来，再试一次吧。',
    msgId: event.id,
    msgSeq: seq(),
  }, { fetchImpl });
}

async function sendQrReply(env, event, { total, galleryUrl, seq, fetchImpl }) {
  let qr;
  try {
    qr = await getGalleryQr(env, galleryUrl, { fetchImpl });
  } catch (error) {
    console.warn('[xiba] qr_generate_failed', safeLogTag(error));
    await sendGroupText(env, {
      groupOpenid: event.group_openid,
      content: '西八图库二维码暂时生成失败，请稍后再试。',
      msgId: event.id,
      msgSeq: seq(),
    }, { fetchImpl });
    return;
  }

  let fileInfo;
  try {
    fileInfo = await uploadGroupImage(env, {
      groupOpenid: event.group_openid,
      bytes: qr.bytes,
      mime: 'image/png',
      fileName: qr.fileName,
    }, { fetchImpl });
  } catch (error) {
    console.warn('[xiba] qr_upload_failed', safeLogTag(error));
    await sendGroupText(env, {
      groupOpenid: event.group_openid,
      content: '西八图库二维码暂时发不出去，请稍后再试。',
      msgId: event.id,
      msgSeq: seq(),
    }, { fetchImpl });
    return;
  }

  try {
    await sendGroupText(env, {
      groupOpenid: event.group_openid,
      content: `查看西八图库（共 ${total} 张），长按识别二维码：`,
      msgId: event.id,
      msgSeq: seq(),
    }, { fetchImpl });
  } catch (error) {
    console.warn('[xiba] gallery_hint_send_failed', safeLogTag(error));
  }
  try {
    await sendGroupMedia(env, {
      groupOpenid: event.group_openid,
      fileInfo,
      msgId: event.id,
      msgSeq: seq(),
    }, { fetchImpl });
  } catch (error) {
    console.warn('[xiba] qr_media_send_failed', safeLogTag(error));
  }
}

async function handleView(env, event, { seq, fetchImpl, origin }) {
  const total = await countApproved(env);
  if (total === 0) {
    await sendGroupText(env, {
      groupOpenid: event.group_openid,
      content: EMPTY_LIBRARY_TEXT,
      msgId: event.id,
      msgSeq: seq(),
    }, { fetchImpl });
    return;
  }

  const galleryUrl = galleryUrlFor(env, origin);
  if (!galleryUrl) {
    await sendGroupText(env, {
      groupOpenid: event.group_openid,
      content: '西八图库地址还没有配置，请联系管理员。',
      msgId: event.id,
      msgSeq: seq(),
    }, { fetchImpl });
    return;
  }

  const mode = String(env.GALLERY_LINK_MODE || 'qr').toLowerCase();
  if (mode === 'text') {
    try {
      await sendGroupText(env, {
        groupOpenid: event.group_openid,
        content: `查看西八图库（共 ${total} 张）：${galleryUrl}`,
        msgId: event.id,
        msgSeq: seq(),
      }, { fetchImpl });
      return;
    } catch (error) {
      if (!isUrlNotAllowedError(error)) {
        console.warn('[xiba] gallery_link_send_failed', safeLogTag(error));
        throw error;
      }
      // URL 未报备会被 QQ 拒绝（40054010 等），自动退回到二维码模式。
      console.warn('[xiba] gallery_link_not_allowed_fallback_qr');
    }
  }

  await sendQrReply(env, event, { total, galleryUrl, seq, fetchImpl });
}

export async function handleCommand(env, event, command, options = {}) {
  if (!event?.group_openid || !event?.id) return;
  let sequence = 0;
  const seq = () => {
    sequence += 1;
    return sequence;
  };
  const context = {
    seq,
    fetchImpl: options.fetchImpl || fetch,
    now: options.now ?? new Date(),
    origin: options.origin || '',
  };

  if (command === '今日西八') return handleDaily(env, event, context);
  if (command === '随机西八') return handleRandom(env, event, context);
  if (command === '查看西八') return handleView(env, event, context);
}

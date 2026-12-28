import { bytesToBase64 } from './bytes.js';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 3;

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

export function extensionForMime(mime) {
  return MIME_TO_EXT[mime] || 'bin';
}

/**
 * 只用文件头判断类型，不信任附件/HTTP 头里的 content-type。
 */
export function sniffImage(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  const b = bytes;

  if (
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  const head = String.fromCharCode(...b.subarray(0, 6));
  if (head === 'GIF87a' || head === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif' };
  }
  if (
    String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...b.subarray(8, 12)) === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

/**
 * 扫描群消息里的图片附件，包括嵌套的 msg_elements（引用/合并转发等结构）。
 */
export function extractImageAttachments(event) {
  const found = [];
  const seen = new Set();

  function add(attachment) {
    if (!attachment || typeof attachment !== 'object') return;
    if (typeof attachment.url !== 'string' || !attachment.url) return;
    const type = typeof attachment.content_type === 'string'
      ? attachment.content_type.toLowerCase()
      : '';
    // 只收明确的图片附件；不要把分享卡片 preview 或群文件当作表情。
    if (!type.startsWith('image/')) return;
    if (seen.has(attachment.url)) return;
    seen.add(attachment.url);
    found.push({
      url: attachment.url,
      contentType: type,
      filename: typeof attachment.filename === 'string' ? attachment.filename : '',
      width: Number.isFinite(attachment.width) ? attachment.width : null,
      height: Number.isFinite(attachment.height) ? attachment.height : null,
      size: Number.isFinite(attachment.size) ? attachment.size : null,
    });
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.attachments)) {
      for (const attachment of node.attachments) add(attachment);
    }
    if (Array.isArray(node.msg_elements)) {
      for (const element of node.msg_elements) walk(element);
    }
  }

  walk(event);
  return found;
}

function isPrivateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts.some((part) => part > 255)) return true;
    const [a, b] = parts;
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && parts[2] === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }

  if (host.includes(':')) {
    return host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd');
  }
  return false;
}

/**
 * 仅允许管理端通过 URL 收录时使用。阻止明显的内网/本机地址，降低 SSRF 风险。
 * 群聊附件 URL 来自 QQ 事件，不走这里的来源限制。
 */
export function assertSafePublicImageUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('INVALID_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('INVALID_URL_SCHEME');
  if (rawUrl.length > 2048) throw new Error('URL_TOO_LONG');
  if (url.username || url.password) throw new Error('URL_HAS_CREDENTIALS');
  if (isPrivateHost(url.hostname)) throw new Error('PRIVATE_HOST_NOT_ALLOWED');
  return url;
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/**
 * 下载并校验图片。限制大小，按文件头识别格式。
 */
export async function fetchImage(url, { fetchImpl = fetch, maxBytes = MAX_IMAGE_BYTES } = {}) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {
      accept: 'image/png,image/jpeg,image/gif,image/webp,image/*;q=0.8',
      'user-agent': 'Mozilla/5.0 (compatible; XibaRabbitCollector/0.1)',
    },
    redirect: 'follow',
    signal: timeoutSignal(15000),
  });
  if (!response.ok) throw new Error(`IMAGE_HTTP_${response.status}`);

  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader && Number(lengthHeader) > maxBytes) throw new Error('IMAGE_TOO_LARGE');

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > maxBytes) throw new Error('IMAGE_TOO_LARGE');

  const bytes = new Uint8Array(arrayBuffer);
  const type = sniffImage(bytes);
  if (!type) throw new Error('UNSUPPORTED_IMAGE_FORMAT');

  return {
    bytes,
    mime: type.mime,
    ext: type.ext,
    size: bytes.length,
  };
}

export function imageDataUrl(bytes, mime) {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

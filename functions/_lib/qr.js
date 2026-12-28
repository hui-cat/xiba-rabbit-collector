import { bytesToHex } from './bytes.js';
import { getBlobStore } from './blob-store.js';
import { sniffImage } from './images.js';

const MAX_QR_BYTES = 2 * 1024 * 1024;

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

async function shortUrlHash(url) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return bytesToHex(new Uint8Array(digest)).slice(0, 24);
}

export function buildQrServiceUrl(serviceBase, text) {
  const url = new URL(serviceBase || 'https://quickchart.io/qr');
  url.searchParams.set('text', text);
  url.searchParams.set('size', '480');
  url.searchParams.set('margin', '2');
  url.searchParams.set('ecLevel', 'M');
  url.searchParams.set('format', 'png');
  return url.toString();
}

/**
 * 生成/读取图库二维码 PNG。
 * QQ 官方群消息不允许直接发送 URL（40054010），所以默认发送二维码图片，
 * 由用户扫码打开外部图库。二维码会缓存到 R2，后续不再访问二维码服务。
 */
export async function getGalleryQr(env, galleryUrl, { fetchImpl = fetch, forceRefresh = false } = {}) {
  const key = `system/gallery-qr-${await shortUrlHash(galleryUrl)}.png`;
  const blobs = getBlobStore(env);
  if (!forceRefresh && blobs) {
    try {
      const bytes = await blobs.getBytes(key);
      if (bytes) {
        if (sniffImage(bytes)?.mime === 'image/png') {
          return { bytes, mime: 'image/png', fileName: 'xiba-gallery-qr.png', key, cached: true };
        }
      }
    } catch {
      // 缓存不可用时仍然可以走二维码服务。
    }
  }

  const endpoint = env.QR_SERVICE_URL || 'https://quickchart.io/qr';
  let response;
  try {
    response = await fetchImpl(buildQrServiceUrl(endpoint, galleryUrl), {
      headers: { accept: 'image/png' },
      signal: timeoutSignal(10000),
    });
  } catch (error) {
    throw new Error(`QR_SERVICE_NETWORK_${error?.name || 'ERROR'}`);
  }
  if (!response.ok) throw new Error(`QR_SERVICE_HTTP_${response.status}`);

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_QR_BYTES) throw new Error('QR_IMAGE_TOO_LARGE');
  const bytes = new Uint8Array(buffer);
  if (sniffImage(bytes)?.mime !== 'image/png') throw new Error('QR_SERVICE_NOT_PNG');

  if (blobs) {
    try {
      await blobs.put(key, bytes, 'image/png');
    } catch {
      // 缓存写入失败不影响本次发送。
    }
  }
  return { bytes, mime: 'image/png', fileName: 'xiba-gallery-qr.png', key, cached: false };
}

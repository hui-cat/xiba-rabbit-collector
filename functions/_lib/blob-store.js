/**
 * 图片二进制存储抽象。
 * 优先使用 R2（免费 10GB/月，但开通 R2 需要完成订阅流程）；
 * 如果没有 R2 binding，则退回 Workers KV（免费 1GB、1000 次写入/天，无需绑卡）。
 * D1 里的字段名仍叫 r2_key（历史命名），实际存放的是任一后端里的对象 key。
 */

function r2Adapter(bucket) {
  return {
    backend: 'r2',
    async getBytes(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      return new Uint8Array(await object.arrayBuffer());
    },
    async put(key, bytes, contentType) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } });
    },
    async delete(key) {
      await bucket.delete(key);
    },
    async head(key) {
      return bucket.head(key);
    },
  };
}

function kvAdapter(kv) {
  return {
    backend: 'kv',
    async getBytes(key) {
      const value = await kv.get(key, { type: 'arrayBuffer' });
      return value ? new Uint8Array(value) : null;
    },
    async put(key, bytes, contentType) {
      const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer;
      await kv.put(key, buffer, { metadata: { contentType } });
    },
    async delete(key) {
      await kv.delete(key);
    },
    async head(key) {
      // KV 没有 head 操作；目前只有审核时用来确认对象存在，读一次即可。
      const value = await kv.get(key, { type: 'arrayBuffer' });
      return value ? { key, size: value.byteLength } : null;
    },
  };
}

export function getBlobStore(env) {
  if (env?.IMAGES) return r2Adapter(env.IMAGES);
  if (env?.IMAGE_KV) return kvAdapter(env.IMAGE_KV);
  return null;
}

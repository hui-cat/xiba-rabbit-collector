import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const MIGRATION_URL = new URL('../../migrations/0001_init.sql', import.meta.url);

export function migrationSql() {
  return readFileSync(MIGRATION_URL, 'utf8');
}

class TestStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async first() {
    const row = this.db.prepare(this.sql).get(...this.params);
    return row ?? null;
  }

  async all() {
    return {
      results: this.db.prepare(this.sql).all(...this.params),
      success: true,
      meta: {},
    };
  }

  async run() {
    const result = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
      },
    };
  }
}

/**
 * 用 Node 24 内置 node:sqlite 做一个最小 D1 适配器，用来验证真实 SQL。
 */
export class TestD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(migrationSql());
  }

  prepare(sql) {
    return new TestStatement(this.db, sql);
  }

  async batch(statements) {
    const results = [];
    this.db.exec('BEGIN');
    try {
      for (const statement of statements) {
        results.push(await statement.run());
      }
      this.db.exec('COMMIT');
      return results;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}

export class TestR2 {
  constructor() {
    this.objects = new Map();
  }

  async put(key, value, options = {}) {
    const bytes = value instanceof Uint8Array
      ? value.slice()
      : new Uint8Array(value);
    this.objects.set(key, {
      bytes,
      httpMetadata: options.httpMetadata || {},
      httpEtag: `"${key}"`,
    });
    return { key };
  }

  async get(key) {
    const record = this.objects.get(key);
    if (!record) return null;
    const bytes = record.bytes.slice();
    return {
      body: new Blob([bytes]).stream(),
      arrayBuffer: async () => bytes.slice().buffer,
      size: record.bytes.length,
      httpMetadata: record.httpMetadata,
      httpEtag: record.httpEtag,
    };
  }

  async head(key) {
    const record = this.objects.get(key);
    if (!record) return null;
    return {
      key,
      size: record.bytes.length,
      httpMetadata: record.httpMetadata,
      httpEtag: record.httpEtag,
    };
  }

  async delete(key) {
    this.objects.delete(key);
  }
}

export class TestKV {
  constructor() {
    this.keys = new Map();
  }

  async get(key, options = {}) {
    const record = this.keys.get(key);
    if (!record) return null;
    if (options.type === 'arrayBuffer') return record.bytes.slice().buffer;
    if (options.type === 'stream') return new Blob([record.bytes]).stream();
    return new TextDecoder().decode(record.bytes);
  }

  async put(key, value, options = {}) {
    let bytes;
    if (value instanceof Uint8Array) bytes = value.slice();
    else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value).slice();
    else if (typeof value === 'string') bytes = new TextEncoder().encode(value);
    else throw new Error('unsupported fake KV value');
    this.keys.set(key, { bytes, metadata: options.metadata || {} });
  }

  async delete(key) {
    this.keys.delete(key);
  }
}

// 最小合法 PNG 文件头 + 尾部占位。视觉模型在单元测试里由 mock 替代。
export function fakePng(seed = 1) {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    seed & 0xff, 0x00, 0x00, 0x00,
  ]);
}

export function createBaseEnv() {
  const DB = new TestD1();
  return {
    DB,
    IMAGES: new TestR2(),
    QQ_APP_ID: 'test-app-id',
    QQ_APP_SECRET: 'test-app-secret-1234567890abcd',
    ADMIN_TOKEN: 'test-admin-token',
    PUBLIC_BASE_URL: 'https://xiba.example',
    GALLERY_LINK_MODE: 'qr',
    AUTO_COLLECT: 'true',
  };
}

export const approvedAnalysis = {
  is_rabbit: true,
  is_xiba_rabbit: true,
  has_profanity_text: true,
  ocr_text: '西八！',
  description: '一只骂骂咧咧的兔子',
  labels: ['无语', '暴躁'],
  nsfw: false,
  confidence: 0.93,
};

CREATE TABLE IF NOT EXISTS stickers (
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  r2_key TEXT,
  mime TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  size INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'pending', 'approved', 'rejected')),
  tags TEXT NOT NULL DEFAULT '[]',
  ocr_text TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_stickers_status ON stickers (status);
CREATE INDEX IF NOT EXISTS idx_stickers_approved ON stickers (status, approved_at DESC);

CREATE TABLE IF NOT EXISTS daily (
  date TEXT PRIMARY KEY,
  sticker_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv_store (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS processed_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

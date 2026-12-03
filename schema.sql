-- AI Pro Pass database (Cloudflare D1). Run once:
--   npx wrangler d1 execute aipropass --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',
  plan_expires_at INTEGER,
  banned INTEGER NOT NULL DEFAULT 0,
  lang TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS auth_attempts (k TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_auth_attempts ON auth_attempts(k, created_at);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  title TEXT, created_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id, updated_at);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL, content TEXT NOT NULL,
  endpoint_id INTEGER,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_msg_user_time ON messages(user_id, created_at);

CREATE TABLE IF NOT EXISTS api_endpoints (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  tool TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL,
  model TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'standard',
  is_free INTEGER NOT NULL DEFAULT 0,
  price_in REAL NOT NULL DEFAULT 0,
  price_out REAL NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  fail_count INTEGER NOT NULL DEFAULT 0,
  cooldown_until INTEGER NOT NULL DEFAULT 0,
  avg_ms REAL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_calls (
  id INTEGER PRIMARY KEY,
  endpoint_id INTEGER NOT NULL,
  user_id INTEGER,
  ok INTEGER NOT NULL,
  hard INTEGER NOT NULL DEFAULT 0,
  first_token_ms INTEGER, total_ms INTEGER,
  input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calls_ep_time ON api_calls(endpoint_id, created_at);
CREATE INDEX IF NOT EXISTS idx_calls_time ON api_calls(created_at);

CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  endpoint_id INTEGER, tool TEXT, tier TEXT, hard INTEGER NOT NULL DEFAULT 0, cost_usd REAL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_user_time ON usage_log(user_id, created_at);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  order_id TEXT UNIQUE NOT NULL,
  method TEXT NOT NULL,
  product_id TEXT NOT NULL,
  amount_usd REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  gateway_ref TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);

CREATE TABLE IF NOT EXISTS user_access (
  user_id INTEGER NOT NULL,
  ip TEXT NOT NULL,
  device_id TEXT NOT NULL,
  user_agent TEXT, country TEXT,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, ip, device_id)
);
CREATE INDEX IF NOT EXISTS idx_access_time ON user_access(last_seen);
CREATE TABLE IF NOT EXISTS warnings (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0,
  acknowledged INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_warn_user ON warnings(user_id, created_at);

CREATE TABLE IF NOT EXISTS promo_codes (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  plan TEXT NOT NULL DEFAULT 'basic',
  days INTEGER NOT NULL DEFAULT 30,
  max_uses INTEGER NOT NULL DEFAULT 0,      -- 0 = unlimited
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,                       -- NULL = never
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS promo_redemptions (
  code_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (code_id, user_id)
);

-- Added later (applied automatically by the app):
-- ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1;
-- ALTER TABLE users ADD COLUMN verify_token TEXT;
-- ALTER TABLE users ADD COLUMN verify_sent_at INTEGER;

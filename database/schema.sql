-- PostgreSQL schema for Paywave (target for the JSON files used today: registry.json, payments.json, ledger.json).
-- Money is stored as integer micro-USD (1 USD = 1,000,000). Never store private keys here.
-- Whole-document storage for the registry and the Merkle ledger, so a redeploy keeps them.
CREATE TABLE IF NOT EXISTS documents (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY, email text UNIQUE NOT NULL, role text NOT NULL CHECK (role IN ('buyer','provider','admin','auditor')),
  password_hash text NOT NULL, email_verified boolean NOT NULL DEFAULT false, email_token text, suspended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS api_categories (id text PRIMARY KEY, name text NOT NULL, sensitive boolean NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS providers (user_id text PRIMARY KEY REFERENCES users(id), display_name text, payout_wallet text CHECK (payout_wallet ~ '^0x[0-9a-fA-F]{40}$'));
CREATE TABLE IF NOT EXISTS apis (
  id text PRIMARY KEY, owner_id text NOT NULL REFERENCES users(id), name text NOT NULL, description text NOT NULL,
  category text NOT NULL REFERENCES api_categories(id), endpoint text NOT NULL, wallet text NOT NULL CHECK (wallet ~ '^0x[0-9a-fA-F]{40}$'),
  status text NOT NULL CHECK (status IN ('pending','ownership_verified','approved','published','suspended','rejected')),
  challenge text NOT NULL, ownership_verified_at timestamptz, wallet_proven boolean NOT NULL DEFAULT false, approved_by text REFERENCES users(id),
  last_health_ok boolean, last_health_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS api_pricing (api_id text REFERENCES apis(id), price_micro bigint NOT NULL CHECK (price_micro BETWEEN 100 AND 10000000), valid_from timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (api_id, valid_from));
CREATE TABLE IF NOT EXISTS wallets (address text PRIMARY KEY CHECK (address ~ '^0x[0-9a-fA-F]{40}$'), user_id text REFERENCES users(id), first_seen timestamptz NOT NULL DEFAULT now());
-- One row per paid call. idempotency_key makes a retried request safe (UNIQUE) instead of double-counting.
CREATE TABLE IF NOT EXISTS payments (
  id bigserial PRIMARY KEY, idempotency_key text UNIQUE NOT NULL, api_id text, route text NOT NULL, buyer text NOT NULL, provider_wallet text NOT NULL,
  amount_micro bigint NOT NULL, token text NOT NULL, network text NOT NULL, tier text, paid_at timestamptz NOT NULL DEFAULT now(),
  settlement_status text NOT NULL CHECK (settlement_status IN ('pending','settled','failed','reconciling')), receipt_id bigint);
CREATE INDEX IF NOT EXISTS payments_settlement_status_id_idx ON payments (settlement_status, id);
-- The real on-chain transfer behind a payment. A payment counts as revenue only when verified = true (see /verify-tx).
CREATE TABLE IF NOT EXISTS transactions (
  tx_hash text PRIMARY KEY CHECK (tx_hash ~ '^0x[0-9a-fA-F]{64}$'), payment_id bigint REFERENCES payments(id), network text NOT NULL,
  block_number bigint, verified boolean NOT NULL DEFAULT false, verified_at timestamptz, detail jsonb);
CREATE TABLE IF NOT EXISTS receipts (id bigserial PRIMARY KEY, payment_id bigint REFERENCES payments(id), commitment text NOT NULL, ledger_entry_id bigint, receipt_log_tx text);
CREATE TABLE IF NOT EXISTS block_anchors (height bigint PRIMARY KEY, prev_hash text NOT NULL, merkle_root text NOT NULL, hash text NOT NULL, entry_count int NOT NULL, sealed_at timestamptz NOT NULL, anchor_tx text, anchor_block bigint);
CREATE TABLE IF NOT EXISTS api_usage (api_id text REFERENCES apis(id), day date, calls bigint NOT NULL DEFAULT 0, earned_micro bigint NOT NULL DEFAULT 0, PRIMARY KEY (api_id, day));
CREATE TABLE IF NOT EXISTS audit_logs (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, action text NOT NULL, target text);
CREATE TABLE IF NOT EXISTS disputes (id bigserial PRIMARY KEY, payment_id bigint REFERENCES payments(id), opened_by text NOT NULL, reason text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','refunded','rejected')), opened_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS payments_buyer_idx ON payments (buyer); CREATE INDEX IF NOT EXISTS payments_api_id_paid_at_idx ON payments (api_id, paid_at); CREATE INDEX IF NOT EXISTS apis_status_idx ON apis (status);
INSERT INTO api_categories VALUES ('ai','AI & Machine Learning',false),('finance','Finance & Business',true),('data','Data & Analytics',false),('maps','Maps & Location',false),('weather','Weather & Environment',false),('developer','Developer Tools',false),('media','Media Processing',false),('research','Research & Education',false),('healthcare','Healthcare & Medical Data',true),('iot','IoT & Industrial',false),('communication','Communication & Notifications',false),('cloud','Cloud Computing',false),('automation','Automation & Productivity',false)
ON CONFLICT (id) DO NOTHING;

-- Several servers on one database (src/cluster.ts also creates this with CREATE TABLE IF NOT EXISTS, so running it by hand is optional).
CREATE TABLE IF NOT EXISTS cluster_locks (name text PRIMARY KEY, holder text NOT NULL, expires_at timestamptz NOT NULL);

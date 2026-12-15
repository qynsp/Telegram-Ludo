-- EthioLudo Arena Initial PostgreSQL Schema Migration
-- Compatible with Neon PostgreSQL and PGlite

CREATE TABLE IF NOT EXISTS _schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'super_admin',
  status TEXT NOT NULL DEFAULT 'active',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL UNIQUE,
  username TEXT,
  first_name TEXT NOT NULL,
  last_name TEXT,
  photo_url TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  games_played INTEGER NOT NULL DEFAULT 0,
  games_won INTEGER NOT NULL DEFAULT 0,
  games_lost INTEGER NOT NULL DEFAULT 0,
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_users_games_won ON users(games_won);

CREATE TABLE IF NOT EXISTS wallets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  available_cents BIGINT NOT NULL DEFAULT 0 CHECK (available_cents >= 0),
  reserved_cents BIGINT NOT NULL DEFAULT 0 CHECK (reserved_cents >= 0),
  total_deposited_cents BIGINT NOT NULL DEFAULT 0,
  total_withdrawn_cents BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  wallet_id INTEGER NOT NULL REFERENCES wallets(id),
  reference TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  balance_type TEXT NOT NULL,
  direction TEXT NOT NULL,
  available_after_cents BIGINT NOT NULL,
  reserved_after_cents BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  related_type TEXT,
  related_id TEXT,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_user_created ON wallet_transactions(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_type ON wallet_transactions(type);

CREATE TABLE IF NOT EXISTS deposits (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  reference TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  transaction_ref TEXT,
  voucher_code TEXT,
  sender_phone TEXT,
  screenshot_data TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_id INTEGER REFERENCES admin_users(id),
  admin_note TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_deposits_status_created ON deposits(status, created_at);
CREATE INDEX IF NOT EXISTS idx_deposits_user ON deposits(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_deposits_active_tx_ref
  ON deposits(method, transaction_ref)
  WHERE transaction_ref IS NOT NULL AND status <> 'rejected';

CREATE TABLE IF NOT EXISTS withdrawals (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  reference TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  account_number TEXT NOT NULL,
  account_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  payout_reference TEXT,
  admin_id INTEGER REFERENCES admin_users(id),
  admin_note TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status_created ON withdrawals(status, created_at);
CREATE INDEX IF NOT EXISTS idx_withdrawals_user ON withdrawals(user_id);

CREATE TABLE IF NOT EXISTS payment_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  telebirr_number TEXT NOT NULL DEFAULT '0911000000',
  telebirr_name TEXT NOT NULL DEFAULT 'EthioLudo Treasury',
  cbe_birr_number TEXT NOT NULL DEFAULT '1000000000000',
  cbe_birr_name TEXT NOT NULL DEFAULT 'EthioLudo Treasury',
  voucher_enabled BOOLEAN NOT NULL DEFAULT false,
  deposits_enabled BOOLEAN NOT NULL DEFAULT true,
  withdrawals_enabled BOOLEAN NOT NULL DEFAULT true,
  real_money_enabled BOOLEAN NOT NULL DEFAULT false,
  min_deposit_cents BIGINT NOT NULL DEFAULT 5000,
  max_deposit_cents BIGINT NOT NULL DEFAULT 1000000,
  min_withdrawal_cents BIGINT NOT NULL DEFAULT 10000,
  max_withdrawal_cents BIGINT NOT NULL DEFAULT 500000,
  payment_instructions TEXT NOT NULL DEFAULT 'Transfer the exact amount using Telebirr or CBE Birr, then enter your transaction reference and attach the transfer screenshot for treasury verification.',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_admin_id INTEGER REFERENCES admin_users(id)
);

CREATE TABLE IF NOT EXISTS game_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  entry_tiers_json JSONB NOT NULL DEFAULT '[1000, 2500, 5000, 10000, 25000]'::jsonb,
  two_player_enabled BOOLEAN NOT NULL DEFAULT true,
  four_player_enabled BOOLEAN NOT NULL DEFAULT true,
  commission_percent INTEGER NOT NULL DEFAULT 10,
  winner_payout_mode TEXT NOT NULL DEFAULT 'winner_takes_all',
  min_entry_cents BIGINT NOT NULL DEFAULT 500,
  max_entry_cents BIGINT NOT NULL DEFAULT 50000,
  turn_timeout_seconds INTEGER NOT NULL DEFAULT 30,
  reconnect_grace_seconds INTEGER NOT NULL DEFAULT 60,
  matchmaking_timeout_seconds INTEGER NOT NULL DEFAULT 90,
  max_concurrent_players INTEGER NOT NULL DEFAULT 500,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_admin_id INTEGER REFERENCES admin_users(id)
);

CREATE TABLE IF NOT EXISTS game_rooms (
  id SERIAL PRIMARY KEY,
  room_code TEXT NOT NULL UNIQUE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id),
  mode TEXT NOT NULL DEFAULT 'private',
  max_players INTEGER NOT NULL DEFAULT 2,
  entry_fee_cents BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_game_rooms_status ON game_rooms(status);

CREATE TABLE IF NOT EXISTS room_members (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seat_index INTEGER NOT NULL,
  is_ready BOOLEAN NOT NULL DEFAULT false,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_room_members_room_user ON room_members(room_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_room_members_room_seat ON room_members(room_id, seat_index);

CREATE TABLE IF NOT EXISTS matchmaking_queue (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  max_players INTEGER NOT NULL,
  entry_fee_cents BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'searching',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mm_queue_bucket ON matchmaking_queue(status, max_players, entry_fee_cents);

CREATE TABLE IF NOT EXISTS matches (
  id SERIAL PRIMARY KEY,
  match_code TEXT NOT NULL UNIQUE,
  room_id INTEGER REFERENCES game_rooms(id),
  mode TEXT NOT NULL,
  max_players INTEGER NOT NULL,
  entry_fee_cents BIGINT NOT NULL,
  prize_pool_cents BIGINT NOT NULL,
  commission_cents BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  current_turn_user_id INTEGER REFERENCES users(id),
  winner_user_id INTEGER REFERENCES users(id),
  turn_deadline_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_matches_status ON matches(status);
CREATE INDEX IF NOT EXISTS idx_matches_created ON matches(created_at);

CREATE TABLE IF NOT EXISTS match_players (
  id SERIAL PRIMARY KEY,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  seat_index INTEGER NOT NULL,
  color TEXT NOT NULL,
  entry_locked_cents BIGINT NOT NULL DEFAULT 0,
  entry_settled BOOLEAN NOT NULL DEFAULT false,
  is_ready BOOLEAN NOT NULL DEFAULT true,
  is_connected BOOLEAN NOT NULL DEFAULT true,
  disconnected_at TIMESTAMPTZ,
  consecutive_timeouts INTEGER NOT NULL DEFAULT 0,
  finished_rank INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_match_players_match_user ON match_players(match_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_match_players_match_seat ON match_players(match_id, seat_index);
CREATE INDEX IF NOT EXISTS idx_match_players_user ON match_players(user_id);

CREATE TABLE IF NOT EXISTS game_states (
  match_id INTEGER PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  state_json JSONB NOT NULL,
  turn_number INTEGER NOT NULL DEFAULT 1,
  phase TEXT NOT NULL DEFAULT 'waiting_roll',
  last_dice INTEGER,
  consecutive_sixes INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS game_events (
  id SERIAL PRIMARY KEY,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  user_id INTEGER REFERENCES users(id),
  event_type TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_game_events_match_seq ON game_events(match_id, seq);

CREATE TABLE IF NOT EXISTS match_results (
  id SERIAL PRIMARY KEY,
  match_id INTEGER NOT NULL UNIQUE REFERENCES matches(id) ON DELETE CASCADE,
  winner_user_id INTEGER REFERENCES users(id),
  prize_pool_cents BIGINT NOT NULL,
  commission_cents BIGINT NOT NULL,
  payout_cents BIGINT NOT NULL,
  settlement_status TEXT NOT NULL DEFAULT 'paid',
  finalized_by TEXT NOT NULL DEFAULT 'engine',
  finalized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id SERIAL PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admin_users(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON admin_audit_logs(created_at);

INSERT INTO payment_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
INSERT INTO game_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

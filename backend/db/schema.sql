-- BankMate AI: fake-money banking simulator schema (PostgreSQL / Neon)
-- All money is stored as integer cents to avoid floating-point errors.

CREATE TABLE IF NOT EXISTS users (
  id             SERIAL PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  full_name      TEXT NOT NULL,
  customer_type  TEXT NOT NULL CHECK (customer_type IN ('personal', 'business', 'admin')),
  business_name  TEXT,
  phone          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_number  TEXT NOT NULL UNIQUE,
  account_type    TEXT NOT NULL CHECK (account_type IN ('checking', 'savings', 'business')),
  nickname        TEXT,
  balance_cents   BIGINT NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
  currency        TEXT NOT NULL DEFAULT 'USD',
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS accounts_user_idx ON accounts(user_id);

-- Every movement of money. from_account_id is NULL for deposits (money entering the bank).
CREATE TABLE IF NOT EXISTS transactions (
  id               SERIAL PRIMARY KEY,
  reference        TEXT NOT NULL UNIQUE,
  from_account_id  INTEGER REFERENCES accounts(id),
  to_account_id    INTEGER NOT NULL REFERENCES accounts(id),
  amount_cents     BIGINT NOT NULL CHECK (amount_cents > 0),
  kind             TEXT NOT NULL CHECK (kind IN ('transfer', 'deposit', 'payment', 'payroll')),
  category         TEXT,
  description      TEXT,
  status           TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'failed', 'reversed')),
  initiated_by     INTEGER REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_account_id IS NULL OR from_account_id <> to_account_id)
);
CREATE INDEX IF NOT EXISTS tx_from_idx ON transactions(from_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tx_to_idx   ON transactions(to_account_id, created_at DESC);

-- Login sessions (opaque random tokens; only the SHA-256 hash is stored).
CREATE TABLE IF NOT EXISTS sessions (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  ip          TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ
);

-- Append-only record of everything that happens: logins, failed logins, transfers, sign-ups.
CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_user_idx ON audit_log(user_id, created_at DESC);

-- Reminders: created from chat, from the Reminders page, or suggested from detected patterns.
CREATE TABLE IF NOT EXISTS reminders (
  id                    SERIAL PRIMARY KEY,
  user_id               INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title                 TEXT NOT NULL,
  amount_cents          BIGINT CHECK (amount_cents IS NULL OR amount_cents > 0),
  recipient_account_id  INTEGER REFERENCES accounts(id),
  due_at                TIMESTAMPTZ NOT NULL,
  repeat                TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'weekly', 'monthly')),
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'cancelled')),
  source                TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'chat', 'suggested')),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at          TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS reminders_user_idx ON reminders(user_id, status, due_at);

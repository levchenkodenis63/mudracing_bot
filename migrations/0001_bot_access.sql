-- TSK-001. Доступ сотрудников и дедупликация Telegram updates.
--
-- Правила хранения:
--   * Telegram ID хранится как десятичная строка, чтобы не терять точность за пределами 32 бит;
--   * служебное время хранится в UTC в формате ISO-8601;
--   * private_chat_id заполняется только после успешного /start активного сотрудника.
--
-- Миграция идемпотентна: повторное применение не меняет схему.

CREATE TABLE IF NOT EXISTS bot_users (
  user_id TEXT PRIMARY KEY NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  is_subscribed INTEGER NOT NULL DEFAULT 0 CHECK (is_subscribed IN (0, 1)),
  private_chat_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS processed_updates (
  update_id TEXT PRIMARY KEY NOT NULL,
  owner_token TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_processed_updates_created_at
  ON processed_updates (created_at);

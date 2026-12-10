-- TSK-004. Сессия диалога бота: одна строка на пользователя.
--
-- Правила хранения:
--   * ключ — Telegram ID пользователя (десятичная строка), новая сессия заменяет прежнюю;
--   * token — короткий случайный идентификатор сессии, он входит в callback_data кнопок шага,
--     поэтому кнопки заменённой сессии не исполняются;
--   * expected_version — версия карточки, зафиксированная при открытии правки или фото;
--   * draft — JSON с черновиком шага; в логи не попадает;
--   * expires_at и updated_at — UTC, ISO-8601.
--
-- Миграция добавочная и идемпотентная: существующие таблицы не изменяются.

CREATE TABLE IF NOT EXISTS bot_sessions (
  user_id TEXT PRIMARY KEY NOT NULL,
  token TEXT NOT NULL,
  step TEXT NOT NULL,
  athlete_id TEXT,
  expected_version INTEGER,
  draft TEXT NOT NULL DEFAULT '{}',
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

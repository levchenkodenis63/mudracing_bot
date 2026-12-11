-- TSK-005. Журнал отправок уведомлений о днях рождения.
--
-- Правила хранения:
--   * ключ — получатель, вид уведомления, спортсмен и местный день отправки;
--   * athlete_id — пустая строка для сводки: в составном первичном ключе нет NULL,
--     поэтому «пустой» спортсмен кодируется пустой строкой, а не NULL;
--   * kind: reminder — сводка напоминаний об отсутствии фото, birthday — уведомление в день рождения;
--   * state: sending, sent, failed или uncertain;
--   * attempts — число попыток за день, не больше трёх; исход 403 сразу даёт предел;
--   * outcome — безопасный код исхода; имена, Telegram ID и file_id не хранятся;
--   * send_date — местная гражданская дата YYYY-MM-DD, updated_at — UTC, ISO-8601.
--
-- Миграция добавочная и идемпотентная: таблицы TSK-001–TSK-004 не изменяются,
-- повторное применение не меняет схему.

CREATE TABLE IF NOT EXISTS notification_deliveries (
  recipient_user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'birthday')),
  athlete_id TEXT NOT NULL DEFAULT '',
  send_date TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'failed', 'uncertain')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 3),
  outcome TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (recipient_user_id, kind, athlete_id, send_date)
) STRICT;

-- Оператору и очистке нужны записи в незавершённом или ошибочном состоянии по дню.
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_state
  ON notification_deliveries (state, send_date);

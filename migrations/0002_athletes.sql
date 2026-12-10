-- TSK-002. Реестр спортсменов: карточка, обратимая архивация и версия записи.
--
-- Правила хранения:
--   * внутренний ID — стабильная строка, которую выдаёт сервис, и он же последний ключ сортировки;
--   * внешний ID утверждённого реестра необязателен, уникален и сравнивается как точная строка;
--   * имя и фамилия обязательны, отчество необязательно;
--   * день и месяц рождения заданы вместе либо вместе отсутствуют, год не хранится;
--   * 29.02 допустимо: год не хранится, поэтому проверяется только существование дня в месяце;
--   * is_active — обратимая архивация, физического удаления в задаче нет;
--   * version увеличивается при каждой успешной записи карточки;
--   * служебное время хранится в UTC в формате ISO-8601.
--
-- Миграция добавочная и идемпотентная: таблицы TSK-001 не изменяются,
-- повторное применение не меняет схему.

CREATE TABLE IF NOT EXISTS athletes (
  id TEXT PRIMARY KEY NOT NULL,
  external_id TEXT,
  first_name TEXT NOT NULL CHECK (length(trim(first_name)) > 0),
  last_name TEXT NOT NULL CHECK (length(trim(last_name)) > 0),
  middle_name TEXT,
  birth_day INTEGER,
  birth_month INTEGER,
  photo_file_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (birth_day IS NULL AND birth_month IS NULL)
    OR (birth_day IS NOT NULL AND birth_month IS NOT NULL)
  ),
  CHECK (
    birth_month IS NULL
    OR (typeof(birth_month) = 'integer' AND birth_month BETWEEN 1 AND 12)
  ),
  CHECK (
    birth_day IS NULL
    OR (
      typeof(birth_day) = 'integer'
      AND birth_day >= 1
      AND birth_day <= CASE birth_month
          WHEN 2 THEN 29
          WHEN 4 THEN 30
          WHEN 6 THEN 30
          WHEN 9 THEN 30
          WHEN 11 THEN 30
          ELSE 31
        END
    )
  )
) STRICT;

-- Заданный внешний ID уникален, включая карточки в архиве.
-- Несколько NULL допускаются: карточка без внешнего ID — обычный случай.
CREATE UNIQUE INDEX IF NOT EXISTS idx_athletes_external_id
  ON athletes (external_id)
  WHERE external_id IS NOT NULL;

-- Основные запросы реестра: активные списки и порядок по имени и фамилии.
CREATE INDEX IF NOT EXISTS idx_athletes_active_name
  ON athletes (is_active, last_name, first_name, id);

-- Список без фото.
CREATE INDEX IF NOT EXISTS idx_athletes_active_photo
  ON athletes (is_active, photo_file_id);

-- Календарные подборки последующих задач: пара месяц/день.
CREATE INDEX IF NOT EXISTS idx_athletes_birth_date
  ON athletes (birth_month, birth_day);

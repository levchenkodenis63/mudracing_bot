/**
 * D1-адаптер локального импорта реестра (TSK-003).
 *
 * Операции ограничены импортом: чтение всех карточек вместе с архивом,
 * создание с заданным внутренним ID и условная правка имени и даты.
 * Поля фото, внешнего ID и активности здесь не изменяются.
 */

export interface ImportCardRow {
  id: string;
  first_name: string;
  last_name: string;
  middle_name: string | null;
  birth_day: number | null;
  birth_month: number | null;
  photo_file_id: string | null;
  is_active: number;
  version: number;
}

export const IMPORT_CARD_COLUMNS = `id,
  first_name,
  last_name,
  middle_name,
  birth_day,
  birth_month,
  photo_file_id,
  is_active,
  version`;

/**
 * Поиск совпадений учитывает архив, поэтому фильтра по активности нет.
 * Порядок по ID делает выбор первого совпадения детерминированным.
 */
export const SELECT_IMPORT_CARDS_SQL = `
SELECT ${IMPORT_CARD_COLUMNS}
  FROM athletes
 ORDER BY id
`;

export async function selectImportCards(db: D1Database): Promise<ImportCardRow[]> {
  const result = await db.prepare(SELECT_IMPORT_CARDS_SQL).all<ImportCardRow>();
  return result.results ?? [];
}

/**
 * Создание с внутренним ID из плана. `ON CONFLICT (id) DO NOTHING`
 * делает повторное применение плана безопасным: уже созданная строка
 * не перезаписывается, а любое другое нарушение ограничений остаётся ошибкой.
 */
export const INSERT_IMPORT_CARD_SQL = `
INSERT INTO athletes (
  id, external_id, first_name, last_name, middle_name, birth_day, birth_month,
  photo_file_id, is_active, version, created_at, updated_at
) VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, 1, 1, ?, ?)
ON CONFLICT (id) DO NOTHING
`;

export interface ImportCardInsert {
  id: string;
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  now: string;
}

export async function insertImportCard(
  db: D1Database,
  input: ImportCardInsert,
): Promise<boolean> {
  const result = await db
    .prepare(INSERT_IMPORT_CARD_SQL)
    .bind(
      input.id,
      input.firstName,
      input.lastName,
      input.middleName,
      input.birthDay,
      input.birthMonth,
      input.now,
      input.now,
    )
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

export const FIND_IMPORT_CARD_SQL = `
SELECT ${IMPORT_CARD_COLUMNS}
  FROM athletes
 WHERE id = ?
`;

export async function readImportCard(db: D1Database, id: string): Promise<ImportCardRow | null> {
  const row = await db.prepare(FIND_IMPORT_CARD_SQL).bind(id).first<ImportCardRow>();
  return row ?? null;
}

/**
 * Условная правка по ожидаемой версии. Фото, внешний ID, активность
 * и дата создания не входят в запрос. Архивная карточка не пишется.
 */
export const UPDATE_IMPORT_CARD_SQL = `
UPDATE athletes
   SET first_name = ?,
       last_name = ?,
       middle_name = ?,
       birth_day = ?,
       birth_month = ?,
       version = version + 1,
       updated_at = ?
 WHERE id = ?
   AND version = ?
   AND is_active = 1
`;

export interface ImportCardUpdate {
  id: string;
  expectedVersion: number;
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  now: string;
}

/** Возвращает число изменённых строк: 1 — правка выполнена, 0 — условие не совпало. */
export async function updateImportCard(
  db: D1Database,
  input: ImportCardUpdate,
): Promise<number> {
  const result = await db
    .prepare(UPDATE_IMPORT_CARD_SQL)
    .bind(
      input.firstName,
      input.lastName,
      input.middleName,
      input.birthDay,
      input.birthMonth,
      input.now,
      input.id,
      input.expectedVersion,
    )
    .run();
  return result.meta?.changes ?? 0;
}

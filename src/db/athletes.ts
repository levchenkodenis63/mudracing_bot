/**
 * SQL-операции реестра спортсменов.
 *
 * Все значения передаются параметрами. Динамически собираются только
 * статические фрагменты условий и сортировки. Содержимое карточек
 * не логируется: фотоидентификатор и персональные данные остаются в D1.
 */

export const ATHLETE_COLUMNS = `id,
  external_id,
  first_name,
  last_name,
  middle_name,
  birth_day,
  birth_month,
  photo_file_id,
  is_active,
  version,
  created_at,
  updated_at`;

export interface AthleteRow {
  id: string;
  external_id: string | null;
  first_name: string;
  last_name: string;
  middle_name: string | null;
  birth_day: number | null;
  birth_month: number | null;
  photo_file_id: string | null;
  is_active: number;
  version: number;
  created_at: string;
  updated_at: string;
}

/**
 * Пары для регистронезависимой свёртки кириллицы и латиницы.
 * Порядок важен: сначала строчные замены, затем «ё» приближается к «е».
 */
const FOLD_PAIRS: ReadonlyArray<readonly [upper: string, lower: string]> = [
  ['A', 'a'],
  ['B', 'b'],
  ['C', 'c'],
  ['D', 'd'],
  ['E', 'e'],
  ['F', 'f'],
  ['G', 'g'],
  ['H', 'h'],
  ['I', 'i'],
  ['J', 'j'],
  ['K', 'k'],
  ['L', 'l'],
  ['M', 'm'],
  ['N', 'n'],
  ['O', 'o'],
  ['P', 'p'],
  ['Q', 'q'],
  ['R', 'r'],
  ['S', 's'],
  ['T', 't'],
  ['U', 'u'],
  ['V', 'v'],
  ['W', 'w'],
  ['X', 'x'],
  ['Y', 'y'],
  ['Z', 'z'],
  ['А', 'а'],
  ['Б', 'б'],
  ['В', 'в'],
  ['Г', 'г'],
  ['Д', 'д'],
  ['Е', 'е'],
  ['Ё', 'ё'],
  ['Ж', 'ж'],
  ['З', 'з'],
  ['И', 'и'],
  ['Й', 'й'],
  ['К', 'к'],
  ['Л', 'л'],
  ['М', 'м'],
  ['Н', 'н'],
  ['О', 'о'],
  ['П', 'п'],
  ['Р', 'р'],
  ['С', 'с'],
  ['Т', 'т'],
  ['У', 'у'],
  ['Ф', 'ф'],
  ['Х', 'х'],
  ['Ц', 'ц'],
  ['Ч', 'ч'],
  ['Ш', 'ш'],
  ['Щ', 'щ'],
  ['Ъ', 'ъ'],
  ['Ы', 'ы'],
  ['Ь', 'ь'],
  ['Э', 'э'],
  ['Ю', 'ю'],
  ['Я', 'я'],
];

/**
 * Свёртка выражения SQL средствами самого запроса.
 *
 * Встроенные `lower()` и `COLLATE NOCASE` в SQLite работают только с ASCII,
 * поэтому регистронезависимый поиск по кириллице выполняется цепочкой
 * статических `replace()`. Данные при этом остаются параметрами.
 * Та же свёртка в TypeScript описана в `src/athletes/validation.ts`.
 */
export function foldSql(expression: string): string {
  let result = expression;
  for (const [upper, lower] of FOLD_PAIRS) {
    result = `replace(${result}, '${upper}', '${lower}')`;
  }
  return `replace(${result}, 'ё', 'е')`;
}

/** Единая детерминированная сортировка: фамилия, имя, затем внутренний ID. */
export const ATHLETE_ORDER_SQL = `${foldSql('last_name')}, ${foldSql('first_name')}, id`;

/** Поле поиска: имя, фамилия и, при наличии, отчество. */
const SEARCH_TEXT_SQL = foldSql(
  `first_name || ' ' || last_name || ' ' || coalesce(middle_name, '')`,
);

export interface AthleteFilter {
  /** `only` — активные, `archived` — только архив, `any` — без фильтра по активности. */
  active: 'only' | 'archived' | 'any';
  withoutPhoto?: boolean;
  /** Свёрнутые части запроса: каждая должна встретиться в имени целиком. */
  tokens?: readonly string[];
}

export interface AthleteQuery extends AthleteFilter {
  limit: number;
  offset: number;
}

function buildWhere(filter: AthleteFilter): { sql: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];

  if (filter.active === 'only') {
    clauses.push('is_active = 1');
  } else if (filter.active === 'archived') {
    clauses.push('is_active = 0');
  }
  if (filter.withoutPhoto === true) {
    clauses.push('photo_file_id IS NULL');
  }
  for (const token of filter.tokens ?? []) {
    clauses.push(`instr(${SEARCH_TEXT_SQL}, ?) > 0`);
    params.push(token);
  }

  return {
    sql: clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export async function selectAthletePage(
  db: D1Database,
  query: AthleteQuery,
): Promise<AthleteRow[]> {
  const where = buildWhere(query);
  const result = await db
    .prepare(
      `SELECT ${ATHLETE_COLUMNS}
         FROM athletes${where.sql}
        ORDER BY ${ATHLETE_ORDER_SQL}
        LIMIT ? OFFSET ?`,
    )
    .bind(...where.params, query.limit, query.offset)
    .all<AthleteRow>();
  return result.results ?? [];
}

export async function countAthletes(db: D1Database, filter: AthleteFilter): Promise<number> {
  const where = buildWhere(filter);
  const row = await db
    .prepare(`SELECT COUNT(*) AS total FROM athletes${where.sql}`)
    .bind(...where.params)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

export const ATHLETE_STATS_SQL = `
SELECT COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN photo_file_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS with_photo,
       COALESCE(SUM(CASE WHEN birth_day IS NULL THEN 1 ELSE 0 END), 0) AS without_birth_date
  FROM athletes
 WHERE is_active = 1
`;

export async function readAthleteStats(
  db: D1Database,
): Promise<{ total: number; withPhoto: number; withoutBirthDate: number }> {
  const row = await db
    .prepare(ATHLETE_STATS_SQL)
    .first<{ total: number; with_photo: number; without_birth_date: number }>();
  return {
    total: row?.total ?? 0,
    withPhoto: row?.with_photo ?? 0,
    withoutBirthDate: row?.without_birth_date ?? 0,
  };
}

/** Активные карточки с датой рождения: одним запросом для календарной подборки. */
export const LIST_WITH_BIRTH_DATE_SQL = `
SELECT ${ATHLETE_COLUMNS}
  FROM athletes
 WHERE is_active = 1
   AND birth_day IS NOT NULL
   AND birth_month IS NOT NULL
 ORDER BY ${ATHLETE_ORDER_SQL}
`;

export async function selectAthletesWithBirthDate(db: D1Database): Promise<AthleteRow[]> {
  const result = await db.prepare(LIST_WITH_BIRTH_DATE_SQL).all<AthleteRow>();
  return result.results ?? [];
}

/** Запись фото по ID и ожидаемой версии; архивная карточка не пишется. */
export const SET_PHOTO_SQL = `
UPDATE athletes
   SET photo_file_id = ?,
       version = version + 1,
       updated_at = ?
 WHERE id = ?
   AND version = ?
   AND is_active = 1
`;

export function setPhotoStatement(
  db: D1Database,
  values: { photoFileId: string; updatedAt: string; id: string; expectedVersion: number },
): D1PreparedStatement {
  return db
    .prepare(SET_PHOTO_SQL)
    .bind(values.photoFileId, values.updatedAt, values.id, values.expectedVersion);
}

export const FIND_ATHLETE_SQL = `
SELECT ${ATHLETE_COLUMNS}
  FROM athletes
 WHERE id = ?
`;

export const FIND_ATHLETE_BY_EXTERNAL_ID_SQL = `
SELECT ${ATHLETE_COLUMNS}
  FROM athletes
 WHERE external_id = ?
`;

export async function readAthleteRow(db: D1Database, id: string): Promise<AthleteRow | null> {
  const row = await db.prepare(FIND_ATHLETE_SQL).bind(id).first<AthleteRow>();
  return row ?? null;
}

export async function readAthleteRowByExternalId(
  db: D1Database,
  externalId: string,
): Promise<AthleteRow | null> {
  const row = await db
    .prepare(FIND_ATHLETE_BY_EXTERNAL_ID_SQL)
    .bind(externalId)
    .first<AthleteRow>();
  return row ?? null;
}

export const INSERT_ATHLETE_SQL = `
INSERT INTO athletes (
  id, external_id, first_name, last_name, middle_name, birth_day, birth_month,
  photo_file_id, is_active, version, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

export interface InsertAthleteValues {
  id: string;
  externalId: string | null;
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  photoFileId: string | null;
  isActive: 0 | 1;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export function insertAthleteStatement(
  db: D1Database,
  values: InsertAthleteValues,
): D1PreparedStatement {
  return db
    .prepare(INSERT_ATHLETE_SQL)
    .bind(
      values.id,
      values.externalId,
      values.firstName,
      values.lastName,
      values.middleName,
      values.birthDay,
      values.birthMonth,
      values.photoFileId,
      values.isActive,
      values.version,
      values.createdAt,
      values.updatedAt,
    );
}

/**
 * Условная запись по внутреннему ID и ожидаемой версии.
 * Фото, идентификатор и дата создания не меняются; архивная карточка не пишется.
 */
export const UPDATE_ATHLETE_SQL = `
UPDATE athletes
   SET external_id = ?,
       first_name = ?,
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

export interface UpdateAthleteValues {
  externalId: string | null;
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  updatedAt: string;
  id: string;
  expectedVersion: number;
}

export function updateAthleteStatement(
  db: D1Database,
  values: UpdateAthleteValues,
): D1PreparedStatement {
  return db
    .prepare(UPDATE_ATHLETE_SQL)
    .bind(
      values.externalId,
      values.firstName,
      values.lastName,
      values.middleName,
      values.birthDay,
      values.birthMonth,
      values.updatedAt,
      values.id,
      values.expectedVersion,
    );
}

/** Обратимая архивация: данные, фото и идентификатор сохраняются. */
export const ARCHIVE_ATHLETE_SQL = `
UPDATE athletes
   SET is_active = 0,
       version = version + 1,
       updated_at = ?
 WHERE id = ?
   AND version = ?
   AND is_active = 1
`;

/** Восстановление из архива. */
export const RESTORE_ATHLETE_SQL = `
UPDATE athletes
   SET is_active = 1,
       version = version + 1,
       updated_at = ?
 WHERE id = ?
   AND version = ?
   AND is_active = 0
`;

export function setAthleteActiveStatement(
  db: D1Database,
  input: { id: string; expectedVersion: number; now: string; active: boolean },
): D1PreparedStatement {
  return db
    .prepare(input.active ? RESTORE_ATHLETE_SQL : ARCHIVE_ATHLETE_SQL)
    .bind(input.now, input.id, input.expectedVersion);
}

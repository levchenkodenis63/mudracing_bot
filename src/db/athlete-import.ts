/**
 * D1-адаптер локального импорта реестра (TSK-003).
 *
 * Импорту нужно только чтение всех карточек вместе с архивом: решение
 * о пропуске принимается по текущему содержимому базы, запись выполняет
 * сервис карточки TSK-002.
 */

export interface ImportCardRow {
  id: string;
  first_name: string;
  last_name: string;
  middle_name: string | null;
  birth_day: number | null;
  birth_month: number | null;
}

export const IMPORT_CARD_COLUMNS = `id,
  first_name,
  last_name,
  middle_name,
  birth_day,
  birth_month`;

/**
 * Поиск совпадений учитывает архив, поэтому фильтра по активности нет.
 * Порядок по ID делает выбор совпадения детерминированным.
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

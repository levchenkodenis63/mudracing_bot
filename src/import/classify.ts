import type { ImportCardRow } from '../db/athlete-import';
import { nameKey } from './normalize';
import type { EvaluatedRow } from './rows';
import type { ImportReason, ImportStatus } from './types';

/**
 * Проверка строк CSV по текущему содержимому реестра.
 *
 * Ключ повтора — нормализованные ФИО и `ДД.ММ`. Совпадение с активной
 * или архивной карточкой означает пропуск. Повтор ключа внутри файла
 * отмечается дублем: обрабатывается первая валидная строка.
 *
 * Пустая дата полного ключа не даёт. Строка без даты пропускается, если
 * в реестре есть любое совпадение ФИО, а также если в файле есть строка
 * того же ФИО с датой — она имеет приоритет. Иначе карточка создаётся.
 */

export interface ClassifiedRow {
  line: number;
  status: ImportStatus;
  reason: ImportReason;
  /** Разобранная строка; `null` при ошибке разбора. */
  row: EvaluatedRow | null;
}

interface CardIndexEntry {
  /** Полные ключи дат `ДД.ММ` карточек с этим ФИО. */
  dates: Set<string>;
  /** Есть ли карточка с этим ФИО без даты. */
  hasUndated: boolean;
}

const KEY_SEPARATOR = '\u001e';

function dateKey(day: number, month: number): string {
  return `${day}.${month}`;
}

function cardDateKey(card: ImportCardRow): string | null {
  if (card.birth_day === null || card.birth_month === null) {
    return null;
  }
  return dateKey(card.birth_day, card.birth_month);
}

export function cardNameKey(card: ImportCardRow): string {
  return nameKey({
    lastName: card.last_name,
    firstName: card.first_name,
    middleName: card.middle_name,
  });
}

export function classifyRows(
  rows: readonly EvaluatedRow[],
  cards: readonly ImportCardRow[],
): ClassifiedRow[] {
  const byName = new Map<string, CardIndexEntry>();
  for (const card of cards) {
    const key = cardNameKey(card);
    let entry = byName.get(key);
    if (entry === undefined) {
      entry = { dates: new Set<string>(), hasUndated: false };
      byName.set(key, entry);
    }
    const date = cardDateKey(card);
    if (date === null) {
      entry.hasUndated = true;
    } else {
      entry.dates.add(date);
    }
  }

  // Строки с датой имеют приоритет независимо от порядка в файле.
  const fileDatedNames = new Set<string>();
  for (const row of rows) {
    if (row.ok && row.month !== null) {
      fileDatedNames.add(nameKey(row.name));
    }
  }

  const seenDatedKeys = new Set<string>();
  const seenUndatedNames = new Set<string>();
  const result: ClassifiedRow[] = [];

  for (const row of rows) {
    if (!row.ok) {
      result.push({ line: row.line, status: 'error', reason: row.issue, row: null });
      continue;
    }

    const name = nameKey(row.name);
    const cardEntry = byName.get(name);

    if (row.month !== null && row.day !== null) {
      const matchKey = `${name}${KEY_SEPARATOR}${dateKey(row.day, row.month)}`;
      if (seenDatedKeys.has(matchKey)) {
        result.push({
          line: row.line,
          status: 'duplicate',
          reason: 'duplicate_in_file',
          row,
        });
        continue;
      }
      seenDatedKeys.add(matchKey);

      if (cardEntry?.dates.has(dateKey(row.day, row.month)) === true) {
        result.push({
          line: row.line,
          status: 'skip',
          reason: 'already_in_registry',
          row,
        });
      } else if (cardEntry?.hasUndated === true) {
        result.push({
          line: row.line,
          status: 'skip',
          reason: 'dated_name_without_date',
          row,
        });
      } else {
        result.push({ line: row.line, status: 'create', reason: 'new_card', row });
      }
      continue;
    }

    if (fileDatedNames.has(name)) {
      result.push({
        line: row.line,
        status: 'skip',
        reason: 'file_has_dated_row',
        row,
      });
      continue;
    }
    if (seenUndatedNames.has(name)) {
      result.push({
        line: row.line,
        status: 'duplicate',
        reason: 'duplicate_in_file',
        row,
      });
      continue;
    }
    seenUndatedNames.add(name);

    if (cardEntry !== undefined) {
      result.push({
        line: row.line,
        status: 'skip',
        reason: 'undated_name_match',
        row,
      });
      continue;
    }
    result.push({ line: row.line, status: 'create', reason: 'new_card', row });
  }

  return result;
}

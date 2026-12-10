import type { ImportCardRow } from '../db/athlete-import';
import { nameKey } from './normalize';
import type { EvaluatedRow } from './rows';
import type { RowReason, RowStatus } from './types';

/**
 * Точное сопоставление строк реестра с карточками активной и архивной частей.
 *
 * Ключ повтора — нормализованные ФИО и `ДД.ММ`. Строка без даты полного
 * ключа не имеет: совпадение с карточкой без даты означает «без изменений»,
 * а создание новой карточки требует решения оператора. Тёзки с разными
 * днём или месяцем различаются. Карточки с тем же ФИО и датой считаются
 * совпадением даже при нескольких таких карточках.
 */

export interface ClassifiedRow {
  line: number;
  status: RowStatus;
  reason: RowReason;
  cardId: string | null;
  /** Разобранная строка; `null` при ошибке разбора. */
  row: EvaluatedRow | null;
}

const KEY_SEPARATOR = '\u001e';
const NO_DATE = 'no-date';

export function cardNameKey(card: ImportCardRow): string {
  return nameKey({
    lastName: card.last_name,
    firstName: card.first_name,
    middleName: card.middle_name,
  });
}

export function cardDateKey(card: ImportCardRow): string | null {
  if (card.birth_day === null || card.birth_month === null) {
    return null;
  }
  return `${card.birth_day}.${card.birth_month}`;
}

export function cardMatchKey(card: ImportCardRow): string {
  return `${cardNameKey(card)}${KEY_SEPARATOR}${cardDateKey(card) ?? NO_DATE}`;
}

export function rowDateKey(row: EvaluatedRow & { ok: true }): string {
  if (row.month === null || row.day === null) {
    return NO_DATE;
  }
  return `${row.day}.${row.month}`;
}

export function rowMatchKey(row: EvaluatedRow & { ok: true }): string {
  return `${nameKey(row.name)}${KEY_SEPARATOR}${rowDateKey(row)}`;
}

export function classifyRows(
  rows: readonly EvaluatedRow[],
  cards: readonly ImportCardRow[],
): ClassifiedRow[] {
  const byName = new Map<string, ImportCardRow[]>();
  for (const card of cards) {
    const key = cardNameKey(card);
    const bucket = byName.get(key);
    if (bucket === undefined) {
      byName.set(key, [card]);
    } else {
      bucket.push(card);
    }
  }

  // Конкурирующие строки: ФИО, которое в этом файле встречается с датой.
  const datedNames = new Set<string>();
  for (const row of rows) {
    if (row.ok && row.month !== null) {
      datedNames.add(nameKey(row.name));
    }
  }

  const seen = new Set<string>();
  const result: ClassifiedRow[] = [];

  for (const row of rows) {
    if (!row.ok) {
      result.push({ line: row.line, status: 'error', reason: row.issue, cardId: null, row: null });
      continue;
    }

    const matchKey = rowMatchKey(row);
    if (seen.has(matchKey)) {
      result.push({
        line: row.line,
        status: 'duplicate',
        reason: 'duplicate_in_file',
        cardId: null,
        row,
      });
      continue;
    }
    seen.add(matchKey);

    const sameName = byName.get(nameKey(row.name)) ?? [];
    const undated = sameName.filter((card) => cardDateKey(card) === null);
    const dated = sameName.filter((card) => cardDateKey(card) !== null);
    const dateKey = rowDateKey(row);

    if (dateKey === NO_DATE) {
      if (undated.length > 0) {
        result.push({
          line: row.line,
          status: 'existing',
          reason: 'card_exists',
          cardId: undated[0]?.id ?? null,
          row,
        });
      } else if (dated.length > 0) {
        result.push({
          line: row.line,
          status: 'needs_decision',
          reason: 'name_matches_dated_card',
          cardId: dated[0]?.id ?? null,
          row,
        });
      } else if (datedNames.has(nameKey(row.name))) {
        result.push({
          line: row.line,
          status: 'needs_decision',
          reason: 'name_conflict_in_file',
          cardId: null,
          row,
        });
      } else {
        result.push({
          line: row.line,
          status: 'needs_decision',
          reason: 'name_without_date',
          cardId: null,
          row,
        });
      }
      continue;
    }

    const exact = dated.find((card) => cardDateKey(card) === dateKey);
    if (exact !== undefined) {
      result.push({
        line: row.line,
        status: 'existing',
        reason: 'card_exists',
        cardId: exact.id,
        row,
      });
    } else if (undated.length > 0) {
      result.push({
        line: row.line,
        status: 'needs_decision',
        reason: 'name_matches_undated_card',
        cardId: undated[0]?.id ?? null,
        row,
      });
    } else {
      result.push({
        line: row.line,
        status: 'create',
        reason: 'new_card',
        cardId: null,
        row,
      });
    }
  }

  return result;
}

import { createAthlete } from '../athletes/service';
import { selectImportCards } from '../db/athlete-import';
import { classifyRows } from './classify';
import { parseRegistryCsv } from './csv';
import { evaluateRow, type EvaluatedRow } from './rows';
import type { CsvError, ReportRow } from './types';

/**
 * Один проход импорта: проверка CSV и, при `apply`, добавление новых карточек.
 *
 * Каждый запуск заново читает все активные и архивные карточки. Запись
 * выполняет сервис TSK-002, поэтому дата передаётся строго `ДД.ММ` или
 * отсутствует. Существующие карточки и фото не изменяются, удаления нет.
 */

export interface RunImportInput {
  csvText: string;
  db: D1Database;
  apply: boolean;
}

export type RunImportOutcome =
  | { ok: true; rows: ReportRow[] }
  | { ok: false; error: CsvError };

function birthDateOf(row: EvaluatedRow & { ok: true }): string | null {
  if (row.day === null || row.month === null) {
    return null;
  }
  const day = String(row.day).padStart(2, '0');
  const month = String(row.month).padStart(2, '0');
  return `${day}.${month}`;
}

export async function runImport(input: RunImportInput): Promise<RunImportOutcome> {
  const parsed = parseRegistryCsv(input.csvText);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  const cards = await selectImportCards(input.db);
  const classified = classifyRows(parsed.rows.map(evaluateRow), cards);
  const rows: ReportRow[] = [];

  for (const item of classified) {
    if (item.status !== 'create') {
      rows.push({ line: item.line, status: item.status, reason: item.reason });
      continue;
    }

    if (!input.apply) {
      rows.push({ line: item.line, status: 'create', reason: 'new_card' });
      continue;
    }

    const evaluated = item.row;
    if (evaluated === null || !evaluated.ok) {
      rows.push({ line: item.line, status: 'error', reason: 'save_failed' });
      continue;
    }

    const result = await createAthlete(input.db, {
      firstName: evaluated.name.firstName,
      lastName: evaluated.name.lastName,
      middleName: evaluated.name.middleName,
      birthDate: birthDateOf(evaluated),
    });
    rows.push(
      result.ok
        ? { line: item.line, status: 'created', reason: 'new_card' }
        : { line: item.line, status: 'error', reason: 'save_failed' },
    );
  }

  return { ok: true, rows };
}

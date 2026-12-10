import { MAX_NAME_LENGTH, isValidBirthDate } from '../athletes/validation';
import type { CsvRow } from './csv';
import { splitFullName } from './normalize';
import type { ImportName, RowIssue } from './types';

/**
 * Проверка одной строки CSV по правилам карточки TSK-002.
 * Дата принимается только целиком в формате `ДД.ММ`; пустая ячейка
 * означает отсутствие даты. Год во входе отсутствует.
 */

export type EvaluatedRow =
  | {
      line: number;
      ok: true;
      name: ImportName;
      day: number | null;
      month: number | null;
    }
  | { line: number; ok: false; issue: RowIssue };

const DATE_PATTERN = /^(\d{2})\.(\d{2})$/;

export function evaluateRow(raw: CsvRow): EvaluatedRow {
  if (raw.fields.length !== 2) {
    return { line: raw.line, ok: false, issue: 'columns' };
  }

  const rawName = raw.fields[0] ?? '';
  const name = splitFullName(rawName);
  if (name === null) {
    return { line: raw.line, ok: false, issue: 'name_parts' };
  }
  const parts = [name.lastName, name.firstName, name.middleName];
  if (parts.some((part) => part !== null && part.length > MAX_NAME_LENGTH)) {
    return { line: raw.line, ok: false, issue: 'name_too_long' };
  }

  const dateText = raw.fields[1] ?? '';
  if (dateText === '') {
    return { line: raw.line, ok: true, name, day: null, month: null };
  }

  const match = DATE_PATTERN.exec(dateText);
  if (match === null) {
    return { line: raw.line, ok: false, issue: 'date_format' };
  }
  const day = Number(match[1]);
  const month = Number(match[2]);
  if (!isValidBirthDate(day, month)) {
    return { line: raw.line, ok: false, issue: 'date_invalid' };
  }
  return { line: raw.line, ok: true, name, day, month };
}

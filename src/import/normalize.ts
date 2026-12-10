import type { ImportName } from './types';

/**
 * Нормализация для сопоставления ФИО: Unicode NFKC, регистр и пробелы.
 * «Е» и «ё» намеренно различаются, поэтому свёртка поиска TSK-002
 * (`foldText`) здесь не используется.
 */
export function normalizeNamePart(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

/** Ключ ФИО без даты: части сравниваются по отдельности, порядок фиксирован. */
export function nameKey(name: ImportName): string {
  return [
    normalizeNamePart(name.lastName),
    normalizeNamePart(name.firstName),
    name.middleName === null ? '' : normalizeNamePart(name.middleName),
  ].join('\u001f');
}

/**
 * Разбор `Ф.И.О.`: фамилия, имя и при наличии отчество через пробелы.
 * Допустимы ровно две или три непустые части; иной состав — ошибка строки.
 */
export function splitFullName(raw: string): ImportName | null {
  const parts = raw
    .trim()
    .split(/\s+/u)
    .filter((part) => part.length > 0);
  const [lastName = '', firstName = '', middleName] = parts;
  if (parts.length === 2) {
    return { lastName, firstName, middleName: null };
  }
  if (parts.length === 3 && middleName !== undefined) {
    return { lastName, firstName, middleName };
  }
  return null;
}
